// `passbook status`: what the ledger holds and when it last ran (SPEC 13).

import { loadConfig } from "../config.ts";
import { resolvePaths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";
import { statusText } from "../setup/status.ts";

export async function run(args: string[]): Promise<number> {
  if (args.length > 0) throw new Error("usage: passbook status");
  const paths = resolvePaths();
  const { timezone } = loadConfig(paths.configDir);
  process.stdout.write(readLedger(paths.ledgerDb, (db) => statusText(db, timezone)));
  return 0;
}
