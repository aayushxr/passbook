// `passbook setup`: installs the background collector and checks its permission (SPEC 15).

import { resolvePaths } from "../paths.ts";
import { setup } from "../setup/index.ts";
import { compiledBinary, realSystem, type System } from "../setup/system.ts";

export async function run(args: string[], system: System = realSystem): Promise<number> {
  if (args.length > 0) throw new Error("usage: passbook setup");
  await setup({
    paths: resolvePaths(),
    binary: compiledBinary(),
    system,
    print: (line) => process.stdout.write(`${line}\n`),
  });
  return 0;
}
