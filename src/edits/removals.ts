// Taking a bank or an account out of the ledger, and putting it back (SPEC 22).

import type { Database } from "bun:sqlite";
import { rebuild } from "../collect/rebuild.ts";
import { recordedPacks, setMeta } from "../ledger/index.ts";
import { NotFoundError } from "../ledger/queries.ts";
import { deleteRemoved, insertRemoved, isAccountId, listRemoved } from "../ledger/removed.ts";
import { deleteStatement, listStatements } from "../ledger/statements.ts";
import { withLedger } from "../statements/import.ts";
import type { Config } from "../types.ts";
import { changeLedger, type EditContext } from "./change.ts";

const has = (db: Database, sql: string, id: string): boolean => db.query(sql).get(id) !== null;

/** Deletes every message of the bank, its statements and what the user said about its rows. */
function eraseBank(db: Database, config: Config, bank: string): void {
  // The rows of an account that was removed before are not in the table, but can have notes.
  const before = listRemoved(db).filter(({ id }) => id.startsWith(`${bank}:`));
  for (const { id } of before) deleteRemoved(db, id);
  const statements = listStatements(db);
  const { transactions } = rebuild(db, config, recordedPacks(db).known, statements).output;
  for (const { id, removedAt } of before) insertRemoved(db, id, new Date(removedAt));

  const forget = [
    db.query("DELETE FROM transaction_notes WHERE transaction_id = ?1"),
    db.query("DELETE FROM gap_notes WHERE gap_id = ?1 OR purchase_id = ?1"),
  ];
  for (const { id } of transactions.filter((tx) => tx.bank === bank)) {
    for (const query of forget) query.run(id);
  }
  for (const { id } of statements.filter((s) => s.bank === bank)) deleteStatement(db, id);
  db.query("DELETE FROM messages WHERE pack_id = ?").run(bank);
}

/**
 * Takes out a bank, or one account or credit card, and keeps it out. A bank's texts are deleted
 * from the ledger. An account's stay in the file, because the balances of the others are worked
 * out with them, and are shown nowhere.
 */
export async function removeFromLedger(id: string, context: EditContext): Promise<void> {
  const bank = !isAccountId(id);
  await changeLedger(context, (db, config) => {
    const known = bank
      ? has(db, "SELECT 1 FROM messages WHERE pack_id = ?1 LIMIT 1", id) ||
        has(db, "SELECT 1 FROM accounts WHERE bank = ?1 LIMIT 1", id)
      : has(db, "SELECT 1 FROM accounts WHERE id = ?1", id);
    if (!known) throw new NotFoundError(`the ledger has no bank or account "${id}"`);
    if (bank) eraseBank(db, config, id);
    insertRemoved(db, id, context.now);
  });
  if (!bank) return;
  // The write-ahead log still has the old pages. With a reader attached a later one empties it.
  await withLedger(
    context.paths,
    (db) => db.query("PRAGMA wal_checkpoint(TRUNCATE)").get(),
    context.lockWaitMs,
  );
}

/**
 * Lets it in again. An account is back at once. A bank's texts come with the next collector run,
 * as far as Messages still has them.
 */
export async function putBack(id: string, context: EditContext): Promise<void> {
  await changeLedger(context, (db) => {
    if (!deleteRemoved(db, id)) throw new NotFoundError(`"${id}" was not removed`);
    // Has the next run read Messages from the start.
    if (!isAccountId(id)) setMeta(db, "config_hash", "");
  });
}
