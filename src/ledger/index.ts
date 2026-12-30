// The ledger: one SQLite file the collector writes and the MCP server reads (SPEC 3, 8.1).
// Reads for the MCP tools are in queries.ts.

import { Database } from "bun:sqlite";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import type {
  DeriveOutput,
  KnownPack,
  MatchedMessage,
  MessageRow,
  Outcome,
  PackSummary,
  ParsedEvent,
  RunSummary,
  SkippedPack,
} from "../types.ts";
import {
  type MessageRecord,
  messageFromRecord,
  TRANSACTION_COLUMNS,
  type TransactionRecord,
} from "./rows.ts";
import { MIGRATIONS, SCHEMA_VERSION } from "./schema.ts";

export { SCHEMA_VERSION } from "./schema.ts";

/** A read-only open found no ledger file. The collector has not run yet. */
export class LedgerNotFoundError extends Error {
  override name = "LedgerNotFoundError";
  constructor(readonly path: string) {
    super(`no ledger at ${path}`);
  }
}

/**
 * A read-only open found a file it cannot read. One known cause: the system SQLite on
 * macOS cannot open a WAL ledger read-only when its `-wal` and `-shm` files are gone,
 * which a collector run puts right.
 */
export class LedgerUnreadableError extends Error {
  override name = "LedgerUnreadableError";
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super(
      `cannot read the ledger at ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

/** The ledger was written by a newer passbook than this one. */
export class LedgerTooNewError extends Error {
  override name = "LedgerTooNewError";
  constructor(
    readonly found: number,
    readonly supported: number,
  ) {
    super(`the ledger has schema ${found} and this passbook understands up to ${supported}`);
  }
}

/** The ledger is older than this build and only the collector may migrate it. */
export class LedgerOutdatedError extends Error {
  override name = "LedgerOutdatedError";
  constructor(
    readonly found: number,
    readonly supported: number,
  ) {
    super(`the ledger has schema ${found} and this passbook needs ${supported}`);
  }
}

/**
 * One line that says what is wrong with a ledger this build cannot read and what to do
 * about it, or null for any other error. `next` is the step after that, such as
 * `try again`.
 */
export function ledgerProblem(error: unknown, next: string): string | null {
  if (error instanceof LedgerNotFoundError) {
    return (
      `there is no ledger at ${error.path} yet. Run \`passbook setup\`, or \`passbook collect\` ` +
      `once, then ${next}`
    );
  }
  if (error instanceof LedgerUnreadableError) {
    return (
      `the ledger at ${error.path} cannot be read. Run \`passbook collect\` once, or ` +
      `\`passbook setup\`, so the collector finishes creating it, then ${next}`
    );
  }
  if (error instanceof LedgerTooNewError) {
    return (
      `the ledger was written by a newer passbook (schema ${error.found}, and this one reads ` +
      `up to ${error.supported}). Upgrade passbook, then ${next}`
    );
  }
  if (error instanceof LedgerOutdatedError) {
    return (
      `the ledger is from an older passbook (schema ${error.found}, and this one needs ` +
      `${error.supported}). Run \`passbook collect\` once to bring it up to date, then ${next}`
    );
  }
  return null;
}

/**
 * Opens the ledger. A writable open creates the directory (0700) and the file (0600)
 * when they are missing, and turns on WAL so a reader never blocks the collector. A
 * read-only open never creates or changes anything. Neither applies migrations.
 */
export function openLedger(path: string, opts: { readonly?: boolean } = {}): Database {
  if (opts.readonly) {
    if (!existsSync(path)) throw new LedgerNotFoundError(path);
    const db = new Database(path, { readonly: true });
    try {
      db.run("PRAGMA busy_timeout = 5000");
      // SQLite opens the file on first use. Use it now, so a ledger that cannot be read
      // fails here and not in the middle of a query.
      db.query("SELECT COUNT(*) FROM sqlite_master").get();
    } catch (error) {
      db.close();
      throw new LedgerUnreadableError(path, error);
    }
    return db;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Create the file before SQLite does, so it never exists with a wider mode. SQLite
  // gives the -wal and -shm files the mode of the main file.
  closeSync(openSync(path, "a", 0o600));
  chmodSync(path, 0o600);
  const db = new Database(path);
  db.run("PRAGMA busy_timeout = 5000");
  db.run("PRAGMA journal_mode = WAL");
  // Overwrite freed pages, so text a row loses does not linger in the file.
  db.run("PRAGMA secure_delete = ON");
  return db;
}

/** The schema version the ledger holds. 0 for a file with no tables yet. */
export function schemaVersion(db: Database): number {
  const hasMeta = db
    .query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  if (!hasMeta) return 0;
  const value = getMeta(db, "schema_version");
  return value === null ? 0 : Number(value);
}

/**
 * The check a reader makes before it serves anything. Throws `LedgerTooNewError` for a
 * ledger from a newer passbook, and `LedgerOutdatedError` for one the collector has yet
 * to migrate.
 */
export function assertSchemaSupported(db: Database): void {
  const found = schemaVersion(db);
  if (found > SCHEMA_VERSION) throw new LedgerTooNewError(found, SCHEMA_VERSION);
  if (found < SCHEMA_VERSION) throw new LedgerOutdatedError(found, SCHEMA_VERSION);
}

/** Whether there is a ledger that the next `migrate` would bring up to date. */
export function awaitsUpgrade(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    const db = openLedger(path, { readonly: true });
    try {
      return schemaVersion(db) < SCHEMA_VERSION;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** Applies the migrations the ledger lacks, in order, in one transaction. */
export function migrate(db: Database): void {
  if (schemaVersion(db) === SCHEMA_VERSION) return;
  db.transaction(() => {
    // Read again inside the write lock. Another collector may have got here first.
    const found = schemaVersion(db);
    if (found > SCHEMA_VERSION) throw new LedgerTooNewError(found, SCHEMA_VERSION);
    for (const step of MIGRATIONS.slice(found)) db.run(step);
    setMeta(db, "schema_version", String(SCHEMA_VERSION));
  }).immediate();
}

// ---------------------------------------------------------------- meta

export function getMeta(db: Database, key: string): string | null {
  const row = db
    .query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?")
    .get(key);
  return row?.value ?? null;
}

export function setMeta(db: Database, key: string, value: string): void {
  db.query(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

/** What the last good collector run found out about the packs. */
export interface RecordedPacks {
  /** The packs it used. */
  loaded: PackSummary[];
  /** The local packs it could not use. */
  skipped: SkippedPack[];
  /** Every pack a stored message may have been matched by, loaded or not. */
  known: KnownPack[];
}

/** Empty lists when no run has recorded any. */
export function recordedPacks(db: Database): RecordedPacks {
  const read = (key: string) => JSON.parse(getMeta(db, key) ?? "[]");
  return { loaded: read("packs"), skipped: read("skipped_packs"), known: read("known_packs") };
}

export function recordPacks(db: Database, packs: RecordedPacks): void {
  setMeta(db, "packs", JSON.stringify(packs.loaded));
  setMeta(db, "skipped_packs", JSON.stringify(packs.skipped));
  setMeta(db, "known_packs", JSON.stringify(packs.known));
}

// ---------------------------------------------------------------- runs

/** Inserts an unfinished run row and returns its id. `startedAt` is UTC ISO. */
export function startRun(db: Database, startedAt: string): number {
  const result = db.query("INSERT INTO runs (started_at) VALUES (?)").run(startedAt);
  return Number(result.lastInsertRowid);
}

export function finishRun(db: Database, id: number, summary: RunSummary): void {
  const result = db
    .query(
      `UPDATE runs SET started_at = ?, finished_at = ?, ok = ?, error = ?,
              seen = ?, matched = ?, ignored = ?, unmatched = ?, rejected = ?
       WHERE id = ?`,
    )
    .run(
      summary.startedAt,
      summary.finishedAt,
      summary.ok ? 1 : 0,
      summary.error,
      summary.seen,
      summary.matched,
      summary.ignored,
      summary.unmatched,
      summary.rejected,
      id,
    );
  if (result.changes === 0) throw new Error(`no run with id ${id}`);
}

/** The id of the newest run, finished or not. 0 when none has been recorded. */
export function newestRunId(db: Database): number {
  if (schemaVersion(db) === 0) return 0;
  const row = db.query<{ id: number | null }, []>("SELECT MAX(id) AS id FROM runs").get();
  return row?.id ?? 0;
}

export interface FinishedRun {
  ok: boolean;
  error: string | null;
  seen: number;
}

/** The first finished run after the one with this id. Null while there is none. */
export function finishedRunAfter(db: Database, id: number): FinishedRun | null {
  // The collector creates the tables on its first run ever.
  if (schemaVersion(db) === 0) return null;
  const row = db
    .query<{ ok: number; error: string | null; seen: number }, [number]>(
      `SELECT ok, error, seen FROM runs
       WHERE id > ? AND finished_at IS NOT NULL ORDER BY id LIMIT 1`,
    )
    .get(id);
  return row && { ...row, ok: row.ok !== 0 };
}

// ---------------------------------------------------------------- messages

/**
 * Inserts messages, or replaces the rows that share a guid, in one transaction.
 *
 * This is where SPEC 2 rule 1 is enforced: a row whose outcome is not `matched` is
 * stored with no text and no parsed event, whatever the caller passed. A matched row
 * must carry its pack, template, text and parsed event.
 */
export function upsertMessages(db: Database, rows: MessageRow[]): void {
  if (rows.length === 0) return;
  const upsert = db.query(
    `INSERT INTO messages
       (guid, rowid, sender, received_at, pack_id, outcome, template_id, shape_hash, raw_text, parsed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (guid) DO UPDATE SET
       rowid = excluded.rowid, sender = excluded.sender, received_at = excluded.received_at,
       pack_id = excluded.pack_id, outcome = excluded.outcome,
       template_id = excluded.template_id, shape_hash = excluded.shape_hash,
       raw_text = excluded.raw_text, parsed = excluded.parsed`,
  );
  db.transaction(() => {
    for (const row of rows) {
      const matched = row.outcome === "matched";
      if (
        matched &&
        (row.packId === null ||
          row.templateId === null ||
          row.rawText === null ||
          row.parsed === null)
      ) {
        throw new Error(`matched message ${row.guid} lacks a pack, template, text or event`);
      }
      upsert.run(
        row.guid,
        row.rowId,
        row.sender,
        row.receivedAt,
        row.packId,
        row.outcome,
        row.templateId,
        row.shapeHash,
        matched ? row.rawText : null,
        matched ? JSON.stringify(row.parsed) : null,
      );
    }
  }).immediate();
}

/** Ingest log rows in `received_at`, then `rowid` order, of one outcome or of all. */
export function listMessages(db: Database, outcome?: Outcome): MessageRow[] {
  const sql =
    "SELECT guid, rowid, sender, received_at, pack_id, outcome, template_id, shape_hash, " +
    "raw_text, parsed FROM messages" +
    (outcome === undefined ? "" : " WHERE outcome = ?") +
    " ORDER BY received_at, rowid, guid";
  return db
    .prepare<MessageRecord, string[]>(sql)
    .all(...(outcome === undefined ? [] : [outcome]))
    .map(messageFromRecord);
}

/** Every matched message, in the order the derivation walks them (SPEC 10). */
export function listMatched(db: Database): MatchedMessage[] {
  interface Row {
    guid: string;
    rowid: number;
    pack_id: string;
    template_id: string;
    received_at: string;
    parsed: string;
  }
  return db
    .query<Row, []>(
      `SELECT guid, rowid, pack_id, template_id, received_at, parsed FROM messages
       WHERE outcome = 'matched' ORDER BY received_at, rowid, guid`,
    )
    .all()
    .map((r) => ({
      guid: r.guid,
      rowId: r.rowid,
      packId: r.pack_id,
      templateId: r.template_id,
      receivedAt: r.received_at,
      event: JSON.parse(r.parsed) as ParsedEvent,
    }));
}

// ---------------------------------------------------------------- derived tables

/**
 * Replaces `accounts`, `cards` and `transactions` with a fresh derivation, in one
 * transaction. A reader sees the old tables or the new ones, never a mix. What differs
 * between them goes into `changes` (SPEC 21.7).
 */
export function replaceDerived(db: Database, out: DeriveOutput): void {
  const insertAccount = db.query(
    `INSERT INTO accounts (id, bank, label, kind, currency, nickname, credit_limit_minor,
                           limit_id, balance_minor, balance_at, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertCard = db.query(
    "INSERT INTO cards (id, bank, label, kind, account_id, link_source) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const insertTransaction = db.query(
    `INSERT INTO transactions
       (id, message_guid, bank, account_id, card_id, kind, direction, status, amount_minor,
        currency, approximate, merchant, counterparty, balance_minor, balance_currency,
        reference, occurred_at, value_date, template_id, account_resolution, internal,
        window_start, source, posted_on, text_amount_minor, text_currency, foreign_amount_minor,
        foreign_currency, statement_name, possible_duplicate, added_minor,
        fee_id, fee_minor, fee_of, category_id, category_source, shop, note, excluded, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    const before = storedTransactions(db);
    db.run("DELETE FROM transactions");
    db.run("DELETE FROM cards");
    db.run("DELETE FROM accounts");
    for (const a of out.accounts) {
      insertAccount.run(
        a.id,
        a.bank,
        a.label,
        a.kind,
        a.currency,
        a.nickname,
        a.creditLimitMinor,
        a.limitId,
        a.balanceMinor,
        a.balanceAt,
        a.firstSeenAt,
        a.lastSeenAt,
      );
    }
    for (const c of out.cards) {
      insertCard.run(c.id, c.bank, c.label, c.kind, c.accountId, c.linkSource);
    }
    for (const [position, t] of out.transactions.entries()) {
      insertTransaction.run(
        t.id,
        t.messageGuid,
        t.bank,
        t.accountId,
        t.cardId,
        t.kind,
        t.direction,
        t.status,
        t.amountMinor,
        t.currency,
        t.approximate ? 1 : 0,
        t.merchant,
        t.counterparty,
        t.balanceMinor,
        t.balanceCurrency,
        t.reference,
        t.occurredAt,
        t.valueDate,
        t.templateId,
        t.accountResolution,
        t.internal ? 1 : 0,
        t.windowStart,
        t.source,
        t.postedOn,
        t.textAmountMinor,
        t.textCurrency,
        t.foreignAmountMinor,
        t.foreignCurrency,
        t.statementName,
        t.possibleDuplicate ? 1 : 0,
        t.addedMinor,
        t.feeId,
        t.feeMinor,
        t.feeOf,
        t.categoryId,
        t.categorySource,
        t.shop,
        t.note,
        t.excluded ? 1 : 0,
        position,
      );
    }
    recordChanges(db, before, storedTransactions(db));
  }).immediate();
}

/** Every transaction as it is stored, by id and in order, without its `position`. */
function storedTransactions(db: Database): Map<string, string> {
  const records = db
    .query<TransactionRecord, []>(
      `SELECT ${TRANSACTION_COLUMNS} FROM transactions ORDER BY position`,
    )
    .all();
  return new Map(records.map(({ position, ...seen }) => [seen.id, JSON.stringify(seen)]));
}

/** Gives each transaction that is new, different or gone the next `seq`. */
function recordChanges(
  db: Database,
  before: Map<string, string>,
  after: Map<string, string>,
): void {
  const gone = [...before.keys()].filter((id) => !after.has(id));
  const changed = [...after].filter(([id, seen]) => before.get(id) !== seen);
  if (gone.length === 0 && changed.length === 0) return;
  // REPLACE deletes the row the transaction had, so the new one gets a number of its own.
  const record = db.query("INSERT OR REPLACE INTO changes (transaction_id, gone) VALUES (?, ?)");
  for (const id of gone) record.run(id, 1);
  for (const [id] of changed) record.run(id, 0);
  db.run("INSERT INTO change_marks (mark) VALUES (lower(hex(randomblob(16))))");
}
