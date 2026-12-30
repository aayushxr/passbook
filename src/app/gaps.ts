// Saying what a gap was from the Mac app (SPEC 20).

import { rebuild } from "../collect/rebuild.ts";
import { loadConfig } from "../config.ts";
import { deleteNotes, GAP_KINDS, purchasesFor, saveNote } from "../gaps/index.ts";
import { recordedPacks, replaceDerived } from "../ledger/index.ts";
import { getTransaction, listAccounts } from "../ledger/queries.ts";
import { listStatements } from "../ledger/statements.ts";
import { presentTransaction } from "../mcp/present.ts";
import type { Paths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";
import { withLedger } from "../statements/import.ts";
import { localDate } from "../time.ts";
import type { GapNote } from "../types.ts";

/** The purchases the gap could be part of. */
export function gapPurchases(id: string, paths: Paths) {
  const { timezone } = loadConfig(paths.configDir);
  return readLedger(paths.ledgerDb, (db) => {
    const gap = getTransaction(db, id, { includeText: false });
    const found =
      gap?.status === "inferred" ? purchasesFor(db, gap, listAccounts(db), timezone) : [];
    return { purchases: found.map((tx) => presentTransaction(tx, timezone)) };
  });
}

/** Saves what a gap was, and refuses what would change nothing. */
export async function explainGap(
  id: string,
  is: GapNote["is"],
  paths: Paths,
  now: Date,
): Promise<void> {
  const config = loadConfig(paths.configDir);
  await withLedger(paths, (db) =>
    db
      .transaction(() => {
        const gap = getTransaction(db, id, { includeText: false });
        if (gap?.status !== "inferred" || gap.amountMinor === null) {
          throw new Error("this gap is no longer there");
        }
        if ("kind" in is) {
          if (!GAP_KINDS[gap.direction].includes(is.kind)) {
            throw new Error(`money ${gap.direction === "debit" ? "out" : "in"} cannot be that`);
          }
          const day = (time: string) => localDate(time, config.timezone);
          const from = day(gap.windowStart ?? gap.occurredAt);
          if (is.happenedOn !== null) {
            if (is.happenedOn < from || is.happenedOn > day(gap.occurredAt)) {
              throw new Error("the day has to be between the two texts around the gap");
            }
          }
        }
        saveNote(db, { gapId: id, amountMinor: gap.amountMinor, is }, now);
        const known = recordedPacks(db).known;
        const { output } = rebuild(db, config, known, listStatements(db));
        // The rebuild decides whether a note holds, so ask it. Throwing takes the note back.
        if (output.transactions.some((tx) => tx.id === id && tx.status === "inferred")) {
          throw new Error("the gap cannot be added to that purchase");
        }
        replaceDerived(db, output);
      })
      .immediate(),
  );
}

/** Makes a named row a gap again, or takes every added gap out of a purchase. */
export async function forgetGap(id: string, paths: Paths): Promise<void> {
  const config = loadConfig(paths.configDir);
  await withLedger(paths, (db) =>
    db
      .transaction(() => {
        if (!deleteNotes(db, id)) throw new Error("nothing was said about this one");
        const known = recordedPacks(db).known;
        replaceDerived(db, rebuild(db, config, known, listStatements(db)).output);
      })
      .immediate(),
  );
}
