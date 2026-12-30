// Saying what a gap was from the Mac app (SPEC 20).

import { loadConfig } from "../config.ts";
import { deleteNotes, GAP_KINDS, purchasesFor, saveNote } from "../gaps/index.ts";
import { getTransaction, listAccounts } from "../ledger/queries.ts";
import { presentTransaction } from "../mcp/present.ts";
import type { Paths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";
import { localDate } from "../time.ts";
import type { GapNote } from "../types.ts";
import { changeLedger } from "./change.ts";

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
  await changeLedger(
    paths,
    (db, { timezone }) => {
      const gap = getTransaction(db, id, { includeText: false });
      if (gap?.status !== "inferred" || gap.amountMinor === null) {
        throw new Error("this gap is no longer there");
      }
      if ("kind" in is) {
        if (!GAP_KINDS[gap.direction].includes(is.kind)) {
          throw new Error(`money ${gap.direction === "debit" ? "out" : "in"} cannot be that`);
        }
        const from = localDate(gap.windowStart ?? gap.occurredAt, timezone);
        const to = localDate(gap.occurredAt, timezone);
        if (is.happenedOn !== null && (is.happenedOn < from || is.happenedOn > to)) {
          throw new Error("the day has to be between the two texts around the gap");
        }
      }
      saveNote(db, { gapId: id, amountMinor: gap.amountMinor, is }, now);
    },
    // The rebuild decides whether a note holds, so ask it.
    ({ transactions }) => {
      if (transactions.some((tx) => tx.id === id && tx.status === "inferred")) {
        throw new Error("the gap cannot be added to that purchase");
      }
    },
  );
}

/** Makes a named row a gap again, or takes every added gap out of a purchase. */
export async function forgetGap(id: string, paths: Paths): Promise<void> {
  await changeLedger(paths, (db) => {
    if (!deleteNotes(db, id)) throw new Error("nothing was said about this one");
  });
}
