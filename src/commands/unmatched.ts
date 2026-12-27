// `passbook unmatched [--show]`: bank messages no template matched (SPEC 13). Only --show
// prints their texts, and it writes them nowhere else (SPEC 2, rule 5).

import { loadConfig } from "../config.ts";
import { listMessages } from "../ledger/index.ts";
import { resolvePaths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";
import { unmatchedCounts, unmatchedTexts } from "../setup/unmatched.ts";

export async function run(args: string[]): Promise<number> {
  if (args.some((arg) => arg !== "--show")) throw new Error("usage: passbook unmatched [--show]");
  const paths = resolvePaths();
  const rows = readLedger(paths.ledgerDb, (db) => listMessages(db, { outcomes: ["unmatched"] }));
  process.stdout.write(
    args.length > 0
      ? unmatchedTexts(rows, paths.messagesDb, loadConfig(paths.configDir).timezone)
      : unmatchedCounts(rows),
  );
  return 0;
}
