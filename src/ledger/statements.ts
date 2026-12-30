// Imported statements in the ledger (SPEC 18.1). They are a source of truth beside the
// messages: a rebuild reads them, and only an import or an undo changes them.

import type { Database } from "bun:sqlite";
import type { EventKind, Statement, StatementLine } from "../types.ts";
import { removedIds } from "./removed.ts";

interface StatementRecord {
  id: string;
  bank: string;
  account_id: string;
  number_hash: string;
  last4: string;
  file_name: string;
  file_hash: string;
  currency: string;
  opening_minor: number;
  closing_minor: number;
  starts_on: string;
  ends_on: string;
  imported_at: string;
}

interface LineRecord {
  statement_id: string;
  posted_on: string;
  occurred_at: string | null;
  purchased_on: string | null;
  amount_minor: number;
  balance_minor: number;
  kind: EventKind;
  name: string | null;
  reference: string | null;
  foreign_amount_minor: number | null;
  foreign_currency: string | null;
}

interface PickRecord {
  statement_id: string;
  position: number;
  transaction_id: string | null;
}

/** Every imported statement with its lines, in the order they were imported. */
export function listStatements(db: Database): Statement[] {
  const lines = Map.groupBy(
    db.query<LineRecord, []>("SELECT * FROM statement_lines ORDER BY statement_id, position").all(),
    (r) => r.statement_id,
  );
  const picks = Map.groupBy(
    db.query<PickRecord, []>("SELECT * FROM statement_picks").all(),
    (r) => r.statement_id,
  );
  return db
    .query<StatementRecord, []>("SELECT * FROM statements ORDER BY imported_at, id")
    .all()
    .map((r) => ({
      id: r.id,
      bank: r.bank,
      accountId: r.account_id,
      numberHash: r.number_hash,
      last4: r.last4,
      fileName: r.file_name,
      fileHash: r.file_hash,
      currency: r.currency,
      openingMinor: r.opening_minor,
      closingMinor: r.closing_minor,
      startsOn: r.starts_on,
      endsOn: r.ends_on,
      importedAt: r.imported_at,
      lines: (lines.get(r.id) ?? []).map(
        (l): StatementLine => ({
          postedOn: l.posted_on,
          occurredAt: l.occurred_at,
          purchasedOn: l.purchased_on,
          amountMinor: l.amount_minor,
          balanceMinor: l.balance_minor,
          kind: l.kind,
          name: l.name,
          reference: l.reference,
          foreignAmountMinor: l.foreign_amount_minor,
          foreignCurrency: l.foreign_currency,
        }),
      ),
      picks: new Map((picks.get(r.id) ?? []).map((p) => [p.position, p.transaction_id])),
    }));
}

/** The ones to show: without those of an account the user removed. */
export function visibleStatements(db: Database): Statement[] {
  const removed = removedIds(db);
  return listStatements(db).filter(({ accountId }) => !removed.has(accountId));
}

/** Adds a statement. The caller rebuilds the derived tables in the same transaction. */
export function insertStatement(db: Database, s: Statement): void {
  db.query("INSERT INTO statements VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    s.id,
    s.bank,
    s.accountId,
    s.numberHash,
    s.last4,
    s.fileName,
    s.fileHash,
    s.currency,
    s.openingMinor,
    s.closingMinor,
    s.startsOn,
    s.endsOn,
    s.importedAt,
  );
  const insertLine = db.query(
    "INSERT INTO statement_lines VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const [position, l] of s.lines.entries()) {
    insertLine.run(
      s.id,
      position,
      l.postedOn,
      l.occurredAt,
      l.purchasedOn,
      l.amountMinor,
      l.balanceMinor,
      l.kind,
      l.name,
      l.reference,
      l.foreignAmountMinor,
      l.foreignCurrency,
    );
  }
  const insertPick = db.query("INSERT INTO statement_picks VALUES (?, ?, ?)");
  for (const [position, transactionId] of s.picks) insertPick.run(s.id, position, transactionId);
}

/** Removes a statement with everything that came from it. False when there is none. */
export function deleteStatement(db: Database, id: string): boolean {
  db.query("DELETE FROM statement_picks WHERE statement_id = ?").run(id);
  db.query("DELETE FROM statement_lines WHERE statement_id = ?").run(id);
  return db.query("DELETE FROM statements WHERE id = ?").run(id).changes > 0;
}
