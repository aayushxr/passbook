// Works out every derived row from what the ledger holds. The collector and the statement
// importer both end in this (SPEC 9 step 6, 18.3).

import type { Database } from "bun:sqlite";
import { categorise } from "../categories/index.ts";
import { linkFees } from "../derive/fees.ts";
import { derive } from "../derive/index.ts";
import { explainGaps, listNotes } from "../gaps/index.ts";
import { listMatched } from "../ledger/index.ts";
import { type Reconciled, reconcile } from "../statements/reconcile.ts";
import { startOfDayUtc } from "../time.ts";
import type { Config, KnownPack, MessageRow, Statement } from "../types.ts";

/** Whether a message arrived on or after its bank's `since`, a date in the config's zone. */
export function sinceFilter(
  config: Config,
): (row: Pick<MessageRow, "packId" | "receivedAt">) => boolean {
  const starts = new Map<string, number>();
  for (const [bank, { since }] of Object.entries(config.banks)) {
    if (since !== undefined) starts.set(bank, Date.parse(startOfDayUtc(since, config.timezone)));
  }
  return ({ packId, receivedAt }) =>
    Date.parse(receivedAt) >= (starts.get(packId ?? "") ?? Number.NEGATIVE_INFINITY);
}

/**
 * Reads the matched messages, lays the statements over what they give, links fees to their
 * transfers, lays over what the user said about gaps, and gives each row its category. Writes
 * nothing.
 */
export function rebuild(
  db: Database,
  config: Config,
  packs: KnownPack[],
  statements: Statement[],
): Reconciled {
  const messages = listMatched(db).filter(sinceFilter(config));
  const notes = listNotes(db);
  const explained = new Map(notes.map(({ gapId, amountMinor }) => [gapId, amountMinor]));
  const derived = derive({ messages, packs, config, explained });
  const { output, results } = reconcile(derived, statements, config.timezone, explained);
  const explainedOutput = explainGaps(linkFees(output, packs), notes, config.timezone);
  return { output: categorise(db, explainedOutput), results };
}
