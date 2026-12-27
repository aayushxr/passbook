// `passbook setup` and `passbook uninstall` (SPEC 13, 15).

import type { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { EXAMPLE_CONFIG, loadConfig } from "../config.ts";
import { LedgerTooNewError, openLedger, SCHEMA_VERSION, schemaVersion } from "../ledger/index.ts";
import type { Paths } from "../paths.ts";
import {
  agentPlist,
  agentTarget,
  loadAgent,
  pathOverrides,
  startAgent,
  unloadAgent,
} from "./agent.ts";
import type { System } from "./system.ts";

/** The first run reads the whole history, so it gets longer than a usual run needs. */
const RUN_TIMEOUT_MS = 90_000;
const RUN_POLL_MS = 250;

const FULL_DISK_ACCESS_PANE =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";

export interface SetupOptions {
  paths: Paths;
  /** The compiled passbook, or null when this process runs from source. */
  binary: string | null;
  system: System;
  /** Receives each line of progress. */
  print: (line: string) => void;
}

/**
 * Installs the agent and reports on the run it makes. Safe to repeat: a loaded agent is
 * replaced, and an existing config or ledger is kept. Throws an error with a one-line
 * message when anything is wrong, including a run that failed.
 */
export async function setup({ paths, binary, system, print }: SetupOptions): Promise<void> {
  requireMac(system, "setup");
  if (binary === null) {
    throw new Error(
      "setup needs the compiled passbook, because running from source would install bun as the " +
        "background collector. Run `bun run build`, then `dist/passbook setup`",
    );
  }
  if (system.uid === 0) {
    throw new Error("run setup as yourself, not as root. The collector reads your own Messages");
  }

  mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.configDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.logDir, { recursive: true, mode: 0o700 });
  const isNewConfig = writeExampleConfig(paths.configFile);
  // The run row holds an error's name only. Here a bad config can still name its key.
  loadConfig(paths.configDir);
  print(`${isNewConfig ? "Wrote an example config to" : "Kept the config at"} ${paths.configFile}`);

  // Open for the whole wait, so the agent's writes are seen through one connection.
  const ledger = openLedger(paths.ledgerDb);
  try {
    const schema = schemaVersion(ledger);
    if (schema > SCHEMA_VERSION) throw new LedgerTooNewError(schema, SCHEMA_VERSION);

    mkdirSync(dirname(paths.launchAgentPlist), { recursive: true });
    // launchd refuses a plist that others can write.
    writeFileSync(paths.launchAgentPlist, agentPlist(binary, paths));
    chmodSync(paths.launchAgentPlist, 0o644);

    // Read the newest run after the old agent is gone, or a last run of the old agent
    // would pass for one of the new.
    const wasLoaded = await unloadAgent(system);
    const previousRun = newestRunId(ledger);
    await loadAgent(system, paths.launchAgentPlist);
    print(
      `${wasLoaded ? "Replaced" : "Installed"} the background collector: ${paths.launchAgentPlist}`,
    );

    await startAgent(system);
    print("Waiting for its first run");
    const run = await waitForRun(ledger, previousRun, paths, system);
    if (!run.ok) await failForRun(run.error, binary, paths, system);
    print(`It can read Messages. New messages in that run: ${run.seen}`);
  } finally {
    ledger.close();
  }

  print("");
  print("To add passbook to Claude Code, run:");
  print(`  ${registerCommand(binary, paths)}`);
}

/** Returns false, and leaves the file alone, when there is one. */
function writeExampleConfig(path: string): boolean {
  try {
    writeFileSync(path, EXAMPLE_CONFIG, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** The command that registers the MCP server for every project of this user. */
export function registerCommand(binary: string, paths: Paths): string {
  const env = Object.entries(pathOverrides(paths)).flatMap(([name, value]) => [
    "-e",
    `${name}=${value}`,
  ]);
  const words = ["claude", "mcp", "add", "passbook", "--scope", "user", ...env];
  return [...words, "--", binary, "mcp"].map(shellQuote).join(" ");
}

function shellQuote(word: string): string {
  return /^[A-Za-z0-9_\-./=:@%+,]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

// ---------------------------------------------------------------- the agent's run

interface FinishedRun {
  ok: number;
  error: string | null;
  seen: number;
}

/** 0 when no run has been recorded. */
function newestRunId(ledger: Database): number {
  if (schemaVersion(ledger) === 0) return 0;
  const row = ledger.query<{ id: number | null }, []>("SELECT MAX(id) AS id FROM runs").get();
  return row?.id ?? 0;
}

async function waitForRun(
  ledger: Database,
  previousRun: number,
  paths: Paths,
  system: System,
): Promise<FinishedRun> {
  const deadline = system.now() + RUN_TIMEOUT_MS;
  for (;;) {
    const run = finishedRunAfter(ledger, previousRun);
    if (run) return run;
    if (system.now() >= deadline) break;
    await system.sleep(RUN_POLL_MS);
  }
  const seconds = RUN_TIMEOUT_MS / 1000;
  if (newestRunId(ledger) > previousRun) {
    throw new Error(
      `the background collector started but did not finish within ${seconds} seconds. Run ` +
        "`passbook status` later to see how it ended, or `passbook setup` to check again",
    );
  }
  throw new Error(
    `the background collector recorded no run within ${seconds} seconds. See ${paths.collectLog} ` +
      `and \`launchctl print ${agentTarget(system)}\`, then run \`passbook setup\` again`,
  );
}

function finishedRunAfter(ledger: Database, id: number): FinishedRun | null {
  // The agent creates the tables when this is its first run ever.
  if (schemaVersion(ledger) === 0) return null;
  return ledger
    .query<FinishedRun, [number]>(
      `SELECT ok, error, seen FROM runs
       WHERE id > ? AND finished_at IS NOT NULL ORDER BY id LIMIT 1`,
    )
    .get(id);
}

async function failForRun(
  error: string | null,
  binary: string,
  paths: Paths,
  system: System,
): Promise<never> {
  if (error === "MessagesPermissionError") {
    // When it does not open, the message still says where to go.
    await system.open(FULL_DISK_ACCESS_PANE);
    throw new Error(
      "the background collector may not read Messages. In System Settings, Privacy & Security, " +
        `Full Disk Access, add and turn on ${binary}, then run \`passbook setup\` again`,
    );
  }
  if (error === "MessagesNotFoundError") {
    throw new Error(
      `there is no Messages database at ${paths.messagesDb}. Turn on Messages on this Mac, then ` +
        "run `passbook setup` again",
    );
  }
  throw new Error(
    `the background collector failed with ${error ?? "an unnamed error"}. See ` +
      `${paths.collectLog}, then run \`passbook setup\` again`,
  );
}

// ---------------------------------------------------------------- uninstall

/** Removes the agent and its plist, and nothing else. Safe to repeat. */
export async function uninstall({
  paths,
  system,
  print,
}: Omit<SetupOptions, "binary">): Promise<void> {
  requireMac(system, "uninstall");
  const wasLoaded = await unloadAgent(system);
  const hadPlist = existsSync(paths.launchAgentPlist);
  rmSync(paths.launchAgentPlist, { force: true });
  print(
    wasLoaded || hadPlist
      ? "Removed the background collector"
      : "The background collector was not installed",
  );
  for (const [name, path] of [
    ["ledger", paths.ledgerDb],
    ["config", paths.configFile],
    ["log", paths.collectLog],
  ] as const) {
    if (existsSync(path)) print(`Left the ${name} at ${path}`);
  }
}

function requireMac(system: System, command: string): void {
  if (system.platform !== "darwin") throw new Error(`${command} works only on macOS`);
}
