// `passbook app`: what the Mac app talks to (SPEC 19). It is not in the help, because it is
// of no use in a terminal.

import { homedir } from "node:os";
import { createApp } from "../app/index.ts";
import { serveLines } from "../app/protocol.ts";
import { resolvePaths } from "../paths.ts";
import { compiledBinary, realSystem } from "../setup/system.ts";

export async function run(args: string[]): Promise<number> {
  if (args.length > 0) throw new Error("usage: passbook app");
  if (process.stdin.isTTY) throw new Error("the passbook app runs this. It does nothing here");
  const handle = createApp({
    paths: resolvePaths(),
    binary: compiledBinary(),
    system: realSystem,
    home: homedir(),
    now: () => new Date(),
  });
  await serveLines(Bun.stdin.stream(), (line) => process.stdout.write(line), handle);
  return 0;
}
