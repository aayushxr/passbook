// `passbook uninstall`: removes the background collector and nothing else (SPEC 13).

import { resolvePaths } from "../paths.ts";
import { uninstall } from "../setup/index.ts";
import { realSystem, type System } from "../setup/system.ts";

export async function run(args: string[], system: System = realSystem): Promise<number> {
  if (args.length > 0) throw new Error("usage: passbook uninstall");
  await uninstall({
    paths: resolvePaths(),
    system,
    print: (line) => process.stdout.write(`${line}\n`),
  });
  return 0;
}
