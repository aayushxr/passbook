// `passbook remove`: takes a bank or an account out of the ledger (SPEC 22).

import { createInterface } from "node:readline/promises";
import { putBack, removeFromLedger } from "../edits/removals.ts";
import { listAccounts } from "../ledger/queries.ts";
import { isAccountId, listRemoved } from "../ledger/removed.ts";
import { type Paths, resolvePaths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";

const USAGE = "usage: passbook remove <bank or account> | list | undo <bank or account>";

interface Options {
  paths: Paths;
  print: (line: string) => void;
  /** Null when nobody is there to answer. */
  ask: ((question: string) => Promise<string>) | null;
}

const real = (): Options => ({
  paths: resolvePaths(),
  print: (line) => void process.stdout.write(`${line}\n`),
  ask: process.stdin.isTTY && process.stdout.isTTY ? askTerminal : null,
});

async function askTerminal(question: string): Promise<string> {
  const lines = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await lines.question(question);
  } finally {
    lines.close();
  }
}

export async function run(args: string[], options = real()): Promise<number> {
  const [first, second, ...rest] = args;
  const { paths, print, ask } = options;
  if (!first || first.startsWith("-") || rest.length > 0) throw new Error(USAGE);

  if (first === "list" && second === undefined) {
    const { accounts, removed } = readLedger(paths.ledgerDb, (db) => ({
      accounts: listAccounts(db),
      removed: listRemoved(db),
    }));
    const banks = Map.groupBy(accounts, ({ bank }) => bank);
    for (const [bank, own] of banks) {
      print(bank);
      for (const { id, nickname } of own) print(`  ${id}${nickname ? `  ${nickname}` : ""}`);
    }
    if (removed.length > 0) print("Removed:");
    for (const { id } of removed) print(`  ${id}`);
    return 0;
  }

  if (first === "undo" && second !== undefined) {
    await putBack(second, { paths, now: new Date() });
    print(
      isAccountId(second)
        ? `${second} is back.`
        : `passbook reads the texts of ${second} again at its next check, within 15 minutes.`,
    );
    return 0;
  }

  if (second !== undefined || first === "undo") throw new Error(USAGE);
  if (ask === null) throw new Error("remove asks first, so run it yourself in a terminal");
  print(
    isAccountId(first)
      ? `This takes ${first} and its transactions out of passbook. Its texts stay in the ledger ` +
          "file, because your other balances are worked out with them."
      : `This deletes every text, statement, note and transaction of ${first} from the ledger. ` +
          "Only what Messages still has can come back.",
  );
  const answer = (await ask(`Remove ${first}? [y/N] `)).trim().toLowerCase();
  if (answer !== "y" && answer !== "yes") {
    print("Nothing was removed.");
    return 1;
  }
  await removeFromLedger(first, { paths, now: new Date() });
  print(`Removed. \`passbook remove undo ${first}\` lets it in again.`);
  return 0;
}
