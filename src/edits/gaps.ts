// Saying what a gap was, for the Mac app, the API and MCP (SPEC 20).

import { deleteNotes, GAP_KINDS, saveNote } from "../gaps/index.ts";
import { getTransaction, NotFoundError, QueryError } from "../ledger/queries.ts";
import { localDate } from "../time.ts";
import type { GapNote } from "../types.ts";
import { changeLedger, type EditContext } from "./change.ts";

/** Saves what a gap was, and refuses what would change nothing. */
export async function explainGap(
  id: string,
  is: GapNote["is"],
  context: EditContext,
): Promise<void> {
  await changeLedger(
    context,
    (db, { timezone }) => {
      const gap = getTransaction(db, id, { includeText: false });
      if (!gap) throw new NotFoundError("this gap is no longer there");
      if (gap.status !== "inferred" || gap.amountMinor === null) {
        throw new QueryError(
          "this gap is no longer there. If the user said what it was, forget that first",
        );
      }
      if ("kind" in is) {
        if (!GAP_KINDS[gap.direction].includes(is.kind)) {
          throw new QueryError(`money ${gap.direction === "debit" ? "out" : "in"} cannot be that`);
        }
        const from = localDate(gap.windowStart ?? gap.occurredAt, timezone);
        const to = localDate(gap.occurredAt, timezone);
        if (is.happenedOn !== null && (is.happenedOn < from || is.happenedOn > to)) {
          throw new QueryError("the day has to be between the two texts around the gap");
        }
      }
      saveNote(db, { gapId: id, amountMinor: gap.amountMinor, is }, context.now);
    },
    // The rebuild decides whether a note holds, so ask it.
    ({ transactions }) => {
      if (transactions.some((tx) => tx.id === id && tx.status === "inferred")) {
        throw new QueryError("the gap cannot be added to that purchase");
      }
    },
  );
}

/** Makes a named row a gap again, or takes every added gap out of a purchase. */
export async function forgetGap(id: string, context: EditContext): Promise<void> {
  await changeLedger(context, (db) => {
    if (!deleteNotes(db, id)) throw new NotFoundError("nothing was said about this one");
  });
}
