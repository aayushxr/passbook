// What is installed on this Mac and which passbook it runs, for the Mac app (SPEC 19.2).

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../config.ts";
import { MessagesNotFoundError, MessagesPermissionError, openMessages } from "../messages/index.ts";
import type { Paths } from "../paths.ts";
import { publicUrl, readExposure } from "../serve/state.ts";
import { agentProgram } from "../setup/agent.ts";
import type { System } from "../setup/system.ts";

export interface AppDeps {
  paths: Paths;
  /** The compiled passbook this process runs from, or null from source. */
  binary: string | null;
  system: System;
  /** The user's home directory. */
  home: string;
  now: () => Date;
}

/** Whether this process, and so the app that started it, can read Messages. */
export function messagesAccess(path: string): "ok" | "denied" | "missing" {
  try {
    openMessages(path).close();
    return "ok";
  } catch (error) {
    if (error instanceof MessagesPermissionError) return "denied";
    if (error instanceof MessagesNotFoundError) return "missing";
    throw error;
  }
}

export async function installedState({ paths, binary, system, home }: AppDeps) {
  const collector = agentProgram(paths.launchAgentPlist);
  const server = agentProgram(paths.serverAgentPlist);
  const { serverPort } = loadConfig(paths.configDir);
  const health = (await system.getJson(`http://127.0.0.1:${serverPort}/healthz`)) as {
    name?: string;
  } | null;
  const exposure = readExposure(paths.exposeFile);
  return {
    ledger: existsSync(paths.ledgerDb),
    ledger_file: paths.ledgerDb,
    messages: messagesAccess(paths.messagesDb),
    collector: { program: collector, ours: isOurs(collector, binary) },
    server: {
      program: server,
      ours: isOurs(server, binary),
      running: health?.name === "passbook",
      port: serverPort,
    },
    sharing: exposure && { mode: exposure.mode, url: publicUrl(exposure) },
    command: commandState(home, binary),
    claude_code: claudeState(home, binary, system),
  };
}

function isOurs(program: string | null, binary: string | null): boolean {
  if (program === null || binary === null) return false;
  try {
    return realpathSync(program) === binary;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- the passbook command

const commandPath = (home: string): string => join(home, ".local", "bin", "passbook");

function commandState(home: string, binary: string | null) {
  const path = commandPath(home);
  return { path, exists: existsSync(path), ours: isOurs(path, binary) };
}

/** Makes `~/.local/bin/passbook` run the app's passbook, in place of an older one. */
export async function linkCommand({ home, binary, system, paths }: AppDeps): Promise<void> {
  if (binary === null) throw new Error("this works only from the passbook app");
  const path = commandPath(home);
  if (existsSync(path) && !isOurs(path, binary)) {
    if (!isOurs(agentProgram(paths.launchAgentPlist), binary)) {
      throw new Error("let the app take over reading your texts first");
    }
    const help = await system.run([path, "help"], { timeoutMs: 10_000 }).catch(() => null);
    if (!help?.stdout.startsWith("passbook <command>")) {
      throw new Error(`${path} is some other program, so passbook left it alone`);
    }
  }
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.new-${process.pid}`;
  symlinkSync(binary, partial);
  renameSync(partial, path);
}

// ---------------------------------------------------------------- Claude Code

function findClaude(home: string, system: System): string | null {
  const places = [
    join(home, ".local", "bin", "claude"),
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
  ];
  return system.which("claude") ?? places.find((path) => existsSync(path)) ?? null;
}

function claudeState(home: string, binary: string | null, system: System) {
  let command: string | null = null;
  try {
    const settings = JSON.parse(readFileSync(join(home, ".claude.json"), "utf8")) as {
      mcpServers?: { passbook?: { command?: unknown } };
    };
    const found = settings.mcpServers?.passbook?.command;
    if (typeof found === "string") command = found;
  } catch {
    // No settings means nothing is connected.
  }
  return {
    installed: findClaude(home, system) !== null,
    connected: command !== null,
    ours: isOurs(command, binary),
  };
}

/** Registers the app's passbook with Claude Code, in place of an older registration. */
export async function connectClaude({ home, binary, system }: AppDeps): Promise<void> {
  if (binary === null) throw new Error("this works only from the passbook app");
  const claude = findClaude(home, system);
  if (claude === null) throw new Error("Claude Code is not installed on this Mac");
  const run = (args: string[]) => system.run([claude, "mcp", ...args], { timeoutMs: 60_000 });
  // Fails when there is none, which is fine.
  await run(["remove", "--scope", "user", "passbook"]);
  const added = await run(["add", "--scope", "user", "passbook", "--", binary, "mcp"]);
  if (added.code !== 0) {
    throw new Error(`Claude Code did not accept passbook: ${added.problem || "no reason given"}`);
  }
}
