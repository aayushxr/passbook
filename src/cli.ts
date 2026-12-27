#!/usr/bin/env bun
// Argument parsing only. Each subcommand lives in src/commands and returns an exit code.

import { run as collect } from "./commands/collect.ts";
import { run as mask } from "./commands/mask.ts";
import { run as mcp } from "./commands/mcp.ts";
import { run as packTest } from "./commands/pack-test.ts";
import { run as setup } from "./commands/setup.ts";
import { run as status } from "./commands/status.ts";
import { run as uninstall } from "./commands/uninstall.ts";
import { run as unmatched } from "./commands/unmatched.ts";

type Command = (args: string[]) => Promise<number>;

const USAGE = `passbook <command>

  collect [--rebuild]                 read new bank messages into the ledger
  mcp                                 serve the ledger over MCP on stdio
  status                              what the ledger holds and when it last ran
  unmatched [--show]                  bank messages no template matched
  pack test <dir>                     run a pack's fixtures
  mask --sender <name> --out <file>   write masked fixtures for a sender
       [--redact <word>]...           replace this word everywhere, such as your name
       [--min-count <n>]              messages a wording needs, default 3
       [--samples <n>]                fixtures for each wording, default 3
  setup                               install the background collector
  uninstall                           remove the background collector
`;

const commands: Record<string, Command> = {
  collect,
  mcp,
  status,
  unmatched,
  mask,
  setup,
  uninstall,
};

async function main(argv: string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (!name || name === "help" || name === "--help" || name === "-h") {
    process.stdout.write(USAGE);
    return name ? 0 : 1;
  }
  if (name === "pack" && rest[0] === "test") return packTest(rest.slice(1));
  const command = commands[name];
  if (!command) {
    process.stderr.write(`passbook: unknown command "${name}"\n\n${USAGE}`);
    return 1;
  }
  return command(rest);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`passbook: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
