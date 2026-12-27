// The launchd agent that runs the collector (SPEC 15): its plist and the launchctl calls.

import { resolve } from "node:path";
import { LAUNCH_AGENT_LABEL, type Paths, resolvePaths } from "../paths.ts";
import type { CommandResult, System } from "./system.ts";

/** Runs the collector when nothing in Messages has changed. */
const FALLBACK_SECONDS = 15 * 60;
/** The least time between two starts. */
const THROTTLE_SECONDS = 10;

/** EALREADY, which launchctl exits with when there is nothing left to start. */
const ALREADY_RUNNING = 37;

const STOP_TIMEOUT_MS = 15_000;
const STOP_POLL_MS = 100;

/** The plist of an agent that runs `<binary> collect`. */
export function agentPlist(binary: string, paths: Paths): string {
  const messagesDb = resolve(paths.messagesDb);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(
  {
    Label: LAUNCH_AGENT_LABEL,
    ProgramArguments: [binary, "collect"],
    ...environment(paths),
    WatchPaths: [messagesDb, `${messagesDb}-wal`],
    StartInterval: FALLBACK_SECONDS,
    ThrottleInterval: THROTTLE_SECONDS,
    StandardOutPath: paths.collectLog,
    StandardErrorPath: paths.collectLog,
  },
  "",
)}
</plist>
`;
}

function environment(paths: Paths): { EnvironmentVariables?: Record<string, string> } {
  const overrides = pathOverrides(paths);
  return Object.keys(overrides).length > 0 ? { EnvironmentVariables: overrides } : {};
}

/**
 * The environment variables that lead another process to these paths. launchd and an MCP
 * client do not see the environment of the shell setup ran in, so without them they would
 * use the default ledger and config. They start in other directories, so each path is absolute.
 */
export function pathOverrides(paths: Paths): Record<string, string> {
  const defaults = resolvePaths({});
  const overrides: Record<string, string> = {};
  if (paths.messagesDb !== defaults.messagesDb)
    overrides.PASSBOOK_MESSAGES_DB = resolve(paths.messagesDb);
  if (paths.dataDir !== defaults.dataDir) overrides.PASSBOOK_DATA_DIR = resolve(paths.dataDir);
  if (paths.configDir !== defaults.configDir)
    overrides.PASSBOOK_CONFIG_DIR = resolve(paths.configDir);
  return overrides;
}

type PlistValue = string | number | string[] | { [key: string]: PlistValue };

function plistValue(value: PlistValue, indent: string): string {
  const inner = `${indent}  `;
  if (typeof value === "string") return `${indent}<string>${escapeXml(value)}</string>`;
  if (typeof value === "number") return `${indent}<integer>${value}</integer>`;
  if (Array.isArray(value)) {
    const items = value.map((item) => plistValue(item, inner));
    return [`${indent}<array>`, ...items, `${indent}</array>`].join("\n");
  }
  const entries = Object.entries(value).map(
    ([key, entry]) => `${inner}<key>${escapeXml(key)}</key>\n${plistValue(entry, inner)}`,
  );
  return [`${indent}<dict>`, ...entries, `${indent}</dict>`].join("\n");
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// ---------------------------------------------------------------- launchctl

const domain = (system: System): string => `gui/${system.uid}`;
export const agentTarget = (system: System): string => `${domain(system)}/${LAUNCH_AGENT_LABEL}`;

async function isLoaded(system: System): Promise<boolean> {
  return (await system.launchctl(["print", agentTarget(system)])).code === 0;
}

/**
 * Unloads the agent and waits until launchd has let go of it, which happens some time
 * after `bootout` returns. Returns false when it was not loaded.
 */
export async function unloadAgent(system: System): Promise<boolean> {
  if (!(await isLoaded(system))) return false;
  const bootout = await system.launchctl(["bootout", agentTarget(system)]);
  const deadline = system.now() + STOP_TIMEOUT_MS;
  while (await isLoaded(system)) {
    if (system.now() >= deadline) throw launchctlError("unload the background collector", bootout);
    await system.sleep(STOP_POLL_MS);
  }
  return true;
}

/** Loads the agent from its plist. It must not be loaded already. */
export async function loadAgent(system: System, plist: string): Promise<void> {
  // `launchctl disable` outlives an uninstall, and a disabled agent does not load.
  await system.launchctl(["enable", agentTarget(system)]);
  const result = await system.launchctl(["bootstrap", domain(system), plist]);
  if (result.code !== 0) throw launchctlError("load the background collector", result);
}

/** Has launchd start one run now. A new text may have started one already, which will do. */
export async function startAgent(system: System): Promise<void> {
  const result = await system.launchctl(["kickstart", agentTarget(system)]);
  if (result.code !== 0 && result.code !== ALREADY_RUNNING)
    throw launchctlError("start the background collector", result);
}

function launchctlError(action: string, result: CommandResult): Error {
  const detail = result.problem || `launchctl exited with ${result.code}`;
  return new Error(`could not ${action}: ${detail}`);
}
