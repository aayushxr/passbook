// `passbook pack test <dir>`: runs a pack's fixtures and prints one line per failure.

import { testPack } from "../packs/index.ts";

export async function run(args: string[]): Promise<number> {
  const [dir, ...extra] = args;
  if (dir === undefined || extra.length > 0) {
    process.stderr.write("passbook: usage: passbook pack test <dir>\n");
    return 1;
  }
  const { fixtures, failures } = await testPack(dir);
  for (const failure of failures) process.stderr.write(`${failure}\n`);
  if (failures.length > 0) {
    process.stderr.write(
      `passbook: ${count(failures.length, "failure")} in ${count(fixtures, "fixture")}\n`,
    );
    return 1;
  }
  process.stdout.write(`ok: ${count(fixtures, "fixture")}\n`);
  return 0;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
