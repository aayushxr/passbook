// The launchd agents that run the collector (SPEC 15) and the server (SPEC 17): their plists
// and the launchctl calls.

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  APP_BUNDLE_ID,
  LAUNCH_AGENT_LABEL,
  type Paths,
  resolvePaths,
  SERVER_AGENT_LABEL,
  TUNNEL_AGENT_LABEL,
} from "../paths.ts";
import type { CommandResult, System } from "./system.ts";

/** Runs the collector when nothing in Messages has changed. */
const FALLBACK_SECONDS = 15 * 60;
/** The least time between two starts. */
const THROTTLE_SECONDS = 10;

/** EALREADY, which launchctl exits with when there is nothing left to start. */
const ALREADY_RUNNING = 37;

const STOP_TIMEOUT_MS = 15_000;
const STOP_POLL_MS = 100;

export interface Agent {
  label: string;
  /** What messages call it. */
  name: string;
}

export const COLLECTOR: Agent = { label: LAUNCH_AGENT_LABEL, name: "background collector" };
export const SERVER: Agent = { label: SERVER_AGENT_LABEL, name: "local server" };
export const TUNNEL: Agent = { label: TUNNEL_AGENT_LABEL, name: "Cloudflare tunnel" };

/** The plist of an agent that runs `<binary> collect`. */
export function agentPlist(binary: string, paths: Paths): string {
  const messagesDb = resolve(paths.messagesDb);
  return plistFile({
    Label: COLLECTOR.label,
    ProgramArguments: [binary, "collect"],
    ...owningApp(binary),
    ...environment(paths),
    WatchPaths: [messagesDb, `${messagesDb}-wal`],
    StartInterval: FALLBACK_SECONDS,
    ThrottleInterval: THROTTLE_SECONDS,
    StandardOutPath: paths.collectLog,
    StandardErrorPath: paths.collectLog,
  });
}

/** The plist of an agent that keeps `<binary> serve` running. */
export function serverPlist(binary: string, paths: Paths): string {
  return plistFile({
    Label: SERVER.label,
    ProgramArguments: [binary, "serve"],
    ...owningApp(binary),
    ...environment(paths),
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: THROTTLE_SECONDS,
    StandardOutPath: paths.serverLog,
    StandardErrorPath: paths.serverLog,
  });
}

/** The plist of an agent that keeps `<cloudflared> tunnel run` running. */
export function tunnelPlist(cloudflared: string, paths: Paths): string {
  return plistFile({
    Label: TUNNEL.label,
    ProgramArguments: [
      cloudflared,
      "tunnel",
      "--config",
      resolve(paths.tunnelConfig),
      "--pidfile",
      resolve(paths.tunnelPid),
      // Homebrew updates it.
      "--no-autoupdate",
      // Its errors quote the whole address of a request, filters included (SPEC 2, rule 3).
      "--loglevel",
      "fatal",
      "run",
    ],
    RunAtLoad: true,
    KeepAlive: true,
    ThrottleInterval: THROTTLE_SECONDS,
    StandardOutPath: paths.tunnelLog,
    StandardErrorPath: paths.tunnelLog,
  });
}

/**
 * Ties an agent to the Mac app when it runs the app's own passbook, so that one Full Disk
 * Access switch covers both and System Settings lists the agent under the app's name.
 */
function owningApp(binary: string): { AssociatedBundleIdentifiers?: string[] } {
  return binary.includes(".app/Contents/") ? { AssociatedBundleIdentifiers: [APP_BUNDLE_ID] } : {};
}

/** The program an installed agent runs, or null when there is no plist. */
export function agentProgram(plist: string): string | null {
  let xml: string;
  try {
    xml = readFileSync(plist, "utf8");
  } catch {
    return null;
  }
  const program = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(
    xml,
  )?.[1];
  return program?.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&") ?? null;
}

/** Writes a plist where launchd will take it, which is one that others cannot write. */
export function writePlist(path: string, xml: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, xml);
  chmodSync(path, 0o644);
}

function plistFile(value: { [key: string]: PlistValue }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(value, "")}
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

type PlistValue = string | number | boolean | string[] | { [key: string]: PlistValue };

function plistValue(value: PlistValue, indent: string): string {
  const inner = `${indent}  `;
  if (typeof value === "string") return `${indent}<string>${escapeXml(value)}</string>`;
  if (typeof value === "number") return `${indent}<integer>${value}</integer>`;
  if (typeof value === "boolean") return `${indent}<${value}/>`;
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
export const agentTarget = (system: System, agent: Agent = COLLECTOR): string =>
  `${domain(system)}/${agent.label}`;

/** Starts a running agent again, with whatever program its plist leads to now. */
export async function restartAgent(system: System, agent: Agent): Promise<void> {
  if (await isLoaded(system, agent)) {
    await system.launchctl(["kickstart", "-k", agentTarget(system, agent)]);
  }
}

async function isLoaded(system: System, agent: Agent): Promise<boolean> {
  return (await system.launchctl(["print", agentTarget(system, agent)])).code === 0;
}

/**
 * Unloads the agent and waits until launchd has let go of it, which happens some time
 * after `bootout` returns. Returns false when it was not loaded.
 */
export async function unloadAgent(system: System, agent: Agent = COLLECTOR): Promise<boolean> {
  if (!(await isLoaded(system, agent))) return false;
  const bootout = await system.launchctl(["bootout", agentTarget(system, agent)]);
  const deadline = system.now() + STOP_TIMEOUT_MS;
  while (await isLoaded(system, agent)) {
    if (system.now() >= deadline) throw launchctlError(`unload the ${agent.name}`, bootout);
    await system.sleep(STOP_POLL_MS);
  }
  return true;
}

/** Loads the agent from its plist. It must not be loaded already. */
export async function loadAgent(
  system: System,
  plist: string,
  agent: Agent = COLLECTOR,
): Promise<void> {
  // `launchctl disable` outlives an uninstall, and a disabled agent does not load.
  await system.launchctl(["enable", agentTarget(system, agent)]);
  const result = await system.launchctl(["bootstrap", domain(system), plist]);
  if (result.code !== 0) throw launchctlError(`load the ${agent.name}`, result);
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
