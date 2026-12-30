// The banks and accounts the user took out of the ledger (SPEC 22). A source of truth, like the
// categories: a rebuild reads it, and only the user changes it.

import type { Database } from "bun:sqlite";

export interface Removed {
  /** A bank's pack id, or an account's id, which has a colon in it. */
  id: string;
  removedAt: string;
}

export const isAccountId = (id: string): boolean => id.includes(":");

/** What was taken out, by id. */
export function listRemoved(db: Database): Removed[] {
  return db.query<Removed, []>("SELECT id, removed_at AS removedAt FROM removed ORDER BY id").all();
}

/** The same ids, to ask whether one is in there. */
export function removedIds(db: Database): Set<string> {
  return new Set(listRemoved(db).map(({ id }) => id));
}

export function insertRemoved(db: Database, id: string, now: Date): void {
  db.query("INSERT OR IGNORE INTO removed (id, removed_at) VALUES (?, ?)").run(
    id,
    now.toISOString(),
  );
}

/** False when it was not taken out. */
export function deleteRemoved(db: Database, id: string): boolean {
  return db.query("DELETE FROM removed WHERE id = ?").run(id).changes > 0;
}
