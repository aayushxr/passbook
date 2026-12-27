// Works out every derived row from what the ledger holds. The collector and the statement
// importer both end in this (SPEC 9 step 6, 18.3).

import type { Database } from "bun:sqlite";
import { derive } from "../derive/index.ts";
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

/** Reads the matched messages and lays the statements over what they give. Writes nothing. */
export function rebuild(
  db: Database,
  config: Config,
  packs: KnownPack[],
  statements: Statement[],
): Reconciled {
  const messages = listMatched(db).filter(sinceFilter(config));
  return reconcile(derive({ messages, packs, config }), statements, config.timezone);
}
