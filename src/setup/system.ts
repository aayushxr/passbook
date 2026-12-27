// Everything setup does outside the file system goes through a `System`, so that tests can
// stand in for launchd, System Settings and the clock.

import { realpathSync } from "node:fs";
import { normalise } from "../text.ts";

export interface CommandResult {
  code: number;
  /** One line, for an error message. Empty when the command printed nothing on stderr. */
  problem: string;
}

export interface CommandOutput extends CommandResult {
  stdout: string;
}

export interface RunOptions {
  /** Written to the command's standard input, which is empty otherwise. */
  stdin?: string;
  /** The command is stopped after this long, and its code is then not 0. */
  timeoutMs?: number;
}

export interface System {
  platform: string;
  /** The user whose launchd domain holds the agent. */
  uid: number;
  launchctl(args: string[]): Promise<CommandResult>;
  /** Opens a URL as `open` does. */
  open(url: string): Promise<CommandResult>;
  /** Runs any other command. Throws when there is no such program. */
  run(command: string[], options?: RunOptions): Promise<CommandOutput>;
  /** The full path of an installed program, or null. */
  which(program: string): string | null;
  /** GETs a URL as JSON. Null when nothing answered with a 200 and JSON. */
  getJson(url: string): Promise<unknown>;
  /** Milliseconds since some fixed moment. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realSystem: System = {
  platform: process.platform,
  uid: process.getuid?.() ?? -1,
  launchctl: (args) => runCommand(["/bin/launchctl", ...args]),
  open: (url) => runCommand(["/usr/bin/open", url]),
  run: runForOutput,
  which: (program) => Bun.which(program),
  async getJson(url) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
      return response.ok ? await response.json() : null;
    } catch {
      return null;
    }
  },
  now: () => performance.now(),
  sleep: (ms) => Bun.sleep(ms),
};

async function runCommand(command: string[]): Promise<CommandResult> {
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const [stderr, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return { code, problem: normalise(stderr) };
}

async function runForOutput(
  command: string[],
  { stdin, timeoutMs }: RunOptions = {},
): Promise<CommandOutput> {
  const child = Bun.spawn(command, {
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: timeoutMs,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, problem: normalise(stderr) };
}

/**
 * The path of this passbook binary with symlinks resolved, or null when it runs from
 * source. From source the executable is `bun`, which must never be installed as the agent
 * or given Full Disk Access.
 */
export function compiledBinary(): string | null {
  return Bun.isStandaloneExecutable ? realpathSync(process.execPath) : null;
}
