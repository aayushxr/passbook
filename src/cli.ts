#!/usr/bin/env bun
// Argument parsing only. Each subcommand lives in src/commands and returns an exit code.

import { run as app } from "./commands/app.ts";
import { run as collect } from "./commands/collect.ts";
import { run as device } from "./commands/device.ts";
import { run as expose } from "./commands/expose.ts";
import { run as importStatement } from "./commands/import.ts";
import { run as mask } from "./commands/mask.ts";
import { run as mcp } from "./commands/mcp.ts";
import { run as packTest } from "./commands/pack-test.ts";
import { run as remove } from "./commands/remove.ts";
import { run as serve } from "./commands/serve.ts";
import { run as setup } from "./commands/setup.ts";
import { run as status } from "./commands/status.ts";
import { run as uninstall } from "./commands/uninstall.ts";
import { run as unmatched } from "./commands/unmatched.ts";

type Command = (args: string[]) => Promise<number>;

const USAGE = `passbook <command>

  collect [--rebuild]                 read new bank messages into the ledger
  import <file>                       add a bank statement, after showing what it changes
  import list                         the statements added so far
  import undo <id>                    take one out again
  mcp                                 serve the ledger over MCP on stdio
  serve                               serve the ledger over HTTP to programs on this Mac
  serve install | uninstall           keep that server running in the background, or remove it
  expose [status]                     whether other devices can reach the server
  expose tailscale | funnel           let your own Tailscale devices reach it, or anyone with
       [--port <n>]                   a token. HTTPS port 443, 8443 or 10000, default 443
  expose cloudflare <host name>       the same with a token, at a name on your own domain
  expose off                          stop that
  expose token [--new]                print the first token, or replace it
  device add <name>                   make a token for a device, which can only read
       [--allow-changes]              unless you let it change categories and notes
  device list                         the devices that have a token
  device remove <id>                  end the access of one
  remove <bank or account>            take a bank, account or card out of the ledger
  remove list                         the ids, and what is removed
  remove undo <bank or account>       let it in again
  status                              what the ledger holds and when it last ran
  unmatched [--show]                  bank messages no template matched
  pack test <dir>                     run a pack's fixtures
  mask --sender <name> --out <file>   write masked fixtures for a sender
       [--redact <word>]...           replace this word everywhere, such as your name
       [--min-count <n>]              messages a wording needs, default 3
       [--samples <n>]                fixtures for each wording, default 3
  setup                               install the background collector
  uninstall                           remove the background collector and server
`;

const commands: Record<string, Command> = {
  app,
  collect,
  import: importStatement,
  mcp,
  serve,
  expose,
  device,
  remove,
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
