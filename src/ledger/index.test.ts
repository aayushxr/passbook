import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DeriveOutput, Outcome, RunSummary } from "../types.ts";
import {
  assertSchemaSupported,
  finishRun,
  getMeta,
  LedgerNotFoundError,
  LedgerOutdatedError,
  LedgerTooNewError,
  LedgerUnreadableError,
  listMatched,
  listMessages,
  migrate,
  openLedger,
  replaceDerived,
  SCHEMA_VERSION,
  schemaVersion,
  setMeta,
  startRun,
  upsertMessages,
} from "./index.ts";
import { getTransaction, listAccounts, listTransactions } from "./queries.ts";
import { MIGRATIONS } from "./schema.ts";
import {
  makeAccount,
  makeCard,
  makeEvent,
  makeMessage,
  makeTransaction,
  type TempLedger,
  tempLedger,
  txId,
} from "./testing.ts";

let ledger: TempLedger;
beforeEach(() => {
  ledger = tempLedger();
});
afterEach(() => {
  ledger.cleanup();
});

const mode = (path: string): number => statSync(path).mode & 0o777;

describe("openLedger", () => {
  test("creates a private directory and file, in WAL mode", () => {
    expect(mode(dirname(ledger.path))).toBe(0o700);
    expect(mode(ledger.path)).toBe(0o600);
    expect(ledger.db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    // The write-ahead log holds the same data, so it must be as private as the file.
    expect(mode(`${ledger.path}-wal`)).toBe(0o600);
  });

  test("creates missing parent directories", () => {
    const path = join(ledger.dir, "a", "b", "ledger.db");
    const db = openLedger(path);
    db.close();
    expect(mode(join(ledger.dir, "a", "b"))).toBe(0o700);
    expect(mode(path)).toBe(0o600);
  });

  test("opens an existing ledger again without losing it", () => {
    setMeta(ledger.db, "cursor_rowid", "41");
    ledger.db.close();
    ledger.db = openLedger(ledger.path);
    expect(getMeta(ledger.db, "cursor_rowid")).toBe("41");
    expect(mode(ledger.path)).toBe(0o600);
  });

  test("read-only does not create a ledger", () => {
    const path = join(ledger.dir, "missing", "ledger.db");
    expect(() => openLedger(path, { readonly: true })).toThrow(LedgerNotFoundError);
    expect(existsSync(dirname(path))).toBe(false);
  });

  test("read-only reads what the writer commits and cannot write", () => {
    const reader = openLedger(ledger.path, { readonly: true });
    try {
      setMeta(ledger.db, "packs_hash", "abc");
      expect(getMeta(reader, "packs_hash")).toBe("abc");
      expect(() => setMeta(reader, "packs_hash", "def")).toThrow();
      expect(getMeta(ledger.db, "packs_hash")).toBe("abc");
    } finally {
      reader.close();
    }
  });

  test("read-only opens a ledger no writer has open", () => {
    setMeta(ledger.db, "config_hash", "abc");
    ledger.db.close();
    const reader = openLedger(ledger.path, { readonly: true });
    expect(getMeta(reader, "config_hash")).toBe("abc");
    reader.close();
    ledger.db = openLedger(ledger.path);
  });
});

describe("migrate", () => {
  test("brings an empty file to the current schema", () => {
    const db = openLedger(join(ledger.dir, "fresh", "ledger.db"));
    expect(schemaVersion(db)).toBe(0);
    migrate(db);
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(getMeta(db, "schema_version")).toBe(String(SCHEMA_VERSION));
    const tables = db
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    for (const name of ["meta", "messages", "runs", "accounts", "cards", "transactions"]) {
      expect(tables).toContain(name);
    }
    db.close();
  });

  test("does nothing to a current ledger", () => {
    upsertMessages(ledger.db, [makeMessage("g1")]);
    migrate(ledger.db);
    migrate(ledger.db);
    expect(schemaVersion(ledger.db)).toBe(SCHEMA_VERSION);
    expect(listMessages(ledger.db)).toHaveLength(1);
  });

  test("brings a ledger from the first schema up to date and keeps its rows", () => {
    const db = openLedger(join(ledger.dir, "first", "ledger.db"));
    db.run(MIGRATIONS[0] ?? "");
    setMeta(db, "schema_version", "1");
    upsertMessages(db, [makeMessage("g1")]);
    db.run(
      `INSERT INTO accounts (id, bank, label, kind, currency, first_seen_at, last_seen_at)
       VALUES ('qnb:VISA2', 'qnb', 'VISA2', 'credit_card', 'QAR', '2025-01-01', '2025-01-01')`,
    );
    migrate(db);
    expect(schemaVersion(db)).toBe(SCHEMA_VERSION);
    expect(listMessages(db)).toHaveLength(1);
    expect(listAccounts(db)).toMatchObject([{ id: "qnb:VISA2", limitId: null }]);
    db.close();
  });

  test("existing transactions and notes start included in reports", () => {
    const db = openLedger(join(ledger.dir, "previous", "ledger.db"));
    try {
      for (const sql of MIGRATIONS.slice(0, 8)) db.run(sql);
      setMeta(db, "schema_version", "8");
      db.run(`INSERT INTO transaction_notes (transaction_id, sets_category, note, created_at)
              VALUES ('x', 0, 'For the cat', '2025-01-01')`);
      db.run(`INSERT INTO transactions (id, bank, kind, direction, status, currency, approximate,
                  occurred_at, account_resolution, internal, position, note)
              VALUES ('x', 'sample', 'purchase', 'debit', 'posted', 'QAR', 0,
                  '2025-01-01T00:00:00.000Z', 'none', 0, 0, 'For the cat')`);
      migrate(db);
      expect(db.query("SELECT excluded, note FROM transaction_notes").get()).toEqual({
        excluded: 0,
        note: "For the cat",
      });
      expect(
        listTransactions(db, { timezone: "UTC", spendingOnly: true }).transactions,
      ).toMatchObject([{ id: "x", note: "For the cat", excluded: false }]);
    } finally {
      db.close();
    }
  });

  test("refuses a ledger from a newer passbook", () => {
    setMeta(ledger.db, "schema_version", String(SCHEMA_VERSION + 1));
    expect(() => migrate(ledger.db)).toThrow(LedgerTooNewError);
    expect(() => assertSchemaSupported(ledger.db)).toThrow(LedgerTooNewError);
    expect(schemaVersion(ledger.db)).toBe(SCHEMA_VERSION + 1);
  });

  test("the reader's check passes a current ledger and names an unmigrated one", () => {
    const reader = openLedger(ledger.path, { readonly: true });
    expect(() => assertSchemaSupported(reader)).not.toThrow();
    reader.close();

    const old = openLedger(join(ledger.dir, "old", "ledger.db"));
    expect(() => assertSchemaSupported(old)).toThrow(LedgerOutdatedError);
    old.close();
  });

  test("a reader never gets to serve a ledger that was created and not migrated", () => {
    const path = join(ledger.dir, "old", "ledger.db");
    openLedger(path).close();
    // The system SQLite on macOS cannot open this file read-only at all. Elsewhere the
    // open works and the schema check refuses. Either way the reader stops.
    let refusal: unknown = null;
    try {
      const old = openLedger(path, { readonly: true });
      try {
        assertSchemaSupported(old);
      } finally {
        old.close();
      }
    } catch (error) {
      refusal = error;
    }
    expect(refusal instanceof LedgerUnreadableError || refusal instanceof LedgerOutdatedError).toBe(
      true,
    );
  });
});

describe("meta", () => {
  test("a missing key is null, and a set key is overwritten", () => {
    expect(getMeta(ledger.db, "cursor_rowid")).toBeNull();
    setMeta(ledger.db, "cursor_rowid", "10");
    setMeta(ledger.db, "cursor_rowid", "25");
    expect(getMeta(ledger.db, "cursor_rowid")).toBe("25");
  });
});

describe("runs", () => {
  const read = (id: number) => ledger.db.query("SELECT * FROM runs WHERE id = ?").get(id);

  test("a run starts unfinished and finishes with its counts", () => {
    const first = startRun(ledger.db, "2025-03-10T09:00:00.000Z");
    const second = startRun(ledger.db, "2025-03-10T09:05:00.000Z");
    expect(second).toBeGreaterThan(first);
    expect(read(first)).toMatchObject({ finished_at: null, ok: null, error: null, seen: 0 });

    const summary: RunSummary = {
      ok: true,
      error: null,
      startedAt: "2025-03-10T09:00:00.000Z",
      finishedAt: "2025-03-10T09:00:02.000Z",
      seen: 9,
      matched: 5,
      ignored: 2,
      unmatched: 1,
      rejected: 1,
    };
    finishRun(ledger.db, first, summary);
    expect(read(first)).toEqual({
      id: first,
      started_at: "2025-03-10T09:00:00.000Z",
      finished_at: "2025-03-10T09:00:02.000Z",
      ok: 1,
      error: null,
      seen: 9,
      matched: 5,
      ignored: 2,
      unmatched: 1,
      rejected: 1,
    });
    expect(read(second)).toMatchObject({ finished_at: null, ok: null });
  });

  test("a failed run keeps its error name", () => {
    const id = startRun(ledger.db, "2025-03-10T09:00:00.000Z");
    finishRun(ledger.db, id, {
      ok: false,
      error: "MessagesPermissionError",
      startedAt: "2025-03-10T09:00:00.000Z",
      finishedAt: "2025-03-10T09:00:01.000Z",
      seen: 0,
      matched: 0,
      ignored: 0,
      unmatched: 0,
      rejected: 0,
    });
    expect(read(id)).toMatchObject({ ok: 0, error: "MessagesPermissionError" });
  });

  test("finishing a run that does not exist is an error", () => {
    expect(() =>
      finishRun(ledger.db, 99, {
        ok: true,
        error: null,
        startedAt: "2025-03-10T09:00:00.000Z",
        finishedAt: "2025-03-10T09:00:01.000Z",
        seen: 0,
        matched: 0,
        ignored: 0,
        unmatched: 0,
        rejected: 0,
      }),
    ).toThrow("no run with id 99");
  });
});

describe("messages", () => {
  test("a matched message round-trips with its text and event", () => {
    const event = makeEvent({
      card: "MDEBIT2",
      merchant: "NOOR MINI MART",
      amountMinor: 772400,
      balanceMinor: 7400,
    });
    const row = makeMessage("g1", {
      rowId: 7,
      receivedAt: "2025-03-10T09:00:00.000Z",
      shapeHash: "aaaaaaaaaaaaaaaa",
      rawText: "made-up purchase text",
      parsed: event,
    });
    upsertMessages(ledger.db, [row]);
    expect(listMessages(ledger.db)).toEqual([row]);
  });

  test("only a matched message keeps text, whatever the caller passes", () => {
    upsertMessages(ledger.db, [
      makeMessage("g-ignored", { outcome: "ignored", templateId: "login-notice" }),
      makeMessage("g-unmatched", { outcome: "unmatched", rawText: "made-up text", rowId: 2 }),
      makeMessage("g-rejected", {
        outcome: "rejected",
        rawText: "made-up text",
        parsed: makeEvent(),
        rowId: 3,
      }),
    ]);
    const rows = ledger.db
      .query<{ guid: string; raw_text: string | null; parsed: string | null }, []>(
        "SELECT guid, raw_text, parsed FROM messages",
      )
      .all();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.raw_text).toBeNull();
      expect(row.parsed).toBeNull();
    }
  });

  test("the table itself refuses text on a message that did not match", () => {
    expect(() =>
      ledger.db.run(
        `INSERT INTO messages (guid, rowid, sender, received_at, outcome, raw_text)
         VALUES ('g1', 1, 'QNB', '2025-03-10T09:00:00.000Z', 'unmatched', 'made-up text')`,
      ),
    ).toThrow();
  });

  test("an upsert replaces the row with the same guid", () => {
    upsertMessages(ledger.db, [makeMessage("g1", { outcome: "unmatched" })]);
    upsertMessages(ledger.db, [makeMessage("g1", { rawText: "made-up text, now matched" })]);
    expect(listMessages(ledger.db)).toEqual([
      makeMessage("g1", { rawText: "made-up text, now matched" }),
    ]);

    // A pack change can also take a match away. The text goes with it.
    upsertMessages(ledger.db, [makeMessage("g1", { outcome: "unmatched" })]);
    expect(listMessages(ledger.db)).toEqual([makeMessage("g1", { outcome: "unmatched" })]);
    expect(listMatched(ledger.db)).toEqual([]);
  });

  test("a matched message with no text or event is refused, and the batch with it", () => {
    expect(() =>
      upsertMessages(ledger.db, [makeMessage("g1"), makeMessage("g2", { rawText: null })]),
    ).toThrow("matched message g2");
    expect(() => upsertMessages(ledger.db, [makeMessage("g3", { parsed: null })])).toThrow();
    expect(() => upsertMessages(ledger.db, [makeMessage("g4", { templateId: null })])).toThrow();
    expect(() => upsertMessages(ledger.db, [makeMessage("g5", { packId: null })])).toThrow();
    expect(listMessages(ledger.db)).toEqual([]);
  });

  test("listMessages gives every row or those of one outcome, in arrival order", () => {
    upsertMessages(ledger.db, [
      makeMessage("g3", { rowId: 3, receivedAt: "2025-03-10T09:00:02.000Z" }),
      makeMessage("g1", { rowId: 1, receivedAt: "2025-03-10T09:00:00.000Z", outcome: "ignored" }),
      makeMessage("g2", {
        rowId: 2,
        receivedAt: "2025-03-10T09:00:01.000Z",
        outcome: "unmatched",
        sender: "CBQ",
        packId: "cbq",
      }),
      makeMessage("g4", {
        rowId: 4,
        receivedAt: "2025-03-10T09:00:03.000Z",
        outcome: "rejected",
        sender: "CBQ",
        packId: "cbq",
      }),
    ]);
    const guids = (outcome?: Outcome) => listMessages(ledger.db, outcome).map((m) => m.guid);

    expect(guids()).toEqual(["g1", "g2", "g3", "g4"]);
    expect(guids("unmatched")).toEqual(["g2"]);
  });

  test("listMatched returns matched events by arrival time, then rowid", () => {
    upsertMessages(ledger.db, [
      makeMessage("g-late", { rowId: 1, receivedAt: "2025-03-10T09:00:05.000Z" }),
      makeMessage("g-b", { rowId: 12, receivedAt: "2025-03-10T09:00:00.000Z" }),
      makeMessage("g-a", {
        rowId: 11,
        receivedAt: "2025-03-10T09:00:00.000Z",
        templateId: "fawran-out",
        parsed: makeEvent({ kind: "transfer_out", counterparty: "FALCON TRADING" }),
      }),
      makeMessage("g-skip", { rowId: 2, outcome: "ignored" }),
    ]);
    expect(listMatched(ledger.db)).toEqual([
      {
        guid: "g-a",
        rowId: 11,
        packId: "qnb",
        templateId: "fawran-out",
        receivedAt: "2025-03-10T09:00:00.000Z",
        event: makeEvent({ kind: "transfer_out", counterparty: "FALCON TRADING" }),
      },
      {
        guid: "g-b",
        rowId: 12,
        packId: "qnb",
        templateId: "debit-card-purchase",
        receivedAt: "2025-03-10T09:00:00.000Z",
        event: makeEvent(),
      },
      {
        guid: "g-late",
        rowId: 1,
        packId: "qnb",
        templateId: "debit-card-purchase",
        receivedAt: "2025-03-10T09:00:05.000Z",
        event: makeEvent(),
      },
    ]);
  });
});

describe("replaceDerived", () => {
  const TZ = "Asia/Qatar";
  const first: DeriveOutput = {
    accounts: [
      makeAccount({
        id: "qnb:SAVPLUS1",
        nickname: "Savings",
        balanceMinor: 983500,
        balanceAt: "2025-03-10T09:00:00.000Z",
        lastSeenAt: "2025-03-10T09:00:00.000Z",
      }),
      makeAccount({ id: "qnb:VISA2", kind: "credit_card", creditLimitMinor: 2000000 }),
    ],
    cards: [
      makeCard({ id: "qnb:MDEBIT2", accountId: "qnb:SAVPLUS1", linkSource: "config" }),
      makeCard({
        id: "qnb:VISA2",
        kind: "credit_card",
        accountId: "qnb:VISA2",
        linkSource: "self",
      }),
    ],
    transactions: [
      makeTransaction("g1", {
        accountId: "qnb:SAVPLUS1",
        cardId: "qnb:MDEBIT2",
        amountMinor: 12000,
        approximate: true,
        merchant: "NOOR MINI MART",
        balanceMinor: 983500,
        occurredAt: "2025-03-10T09:00:00.000Z",
        valueDate: "2025-03-10",
        accountResolution: "card_link",
        internal: true,
      }),
      makeTransaction("g2", {
        id: "gap_0123456789abcdef",
        messageGuid: null,
        accountId: "qnb:SAVPLUS1",
        kind: "gap",
        status: "inferred",
        amountMinor: 1500,
        templateId: null,
        occurredAt: "2025-03-11T09:00:00.000Z",
        windowStart: "2025-03-10T09:00:00.000Z",
        accountResolution: "label",
      }),
    ],
  };

  const allTransactions = () =>
    listTransactions(ledger.db, { timezone: TZ, sortOrder: "asc", limit: 100 }).transactions;

  test("stores every field of every row", () => {
    replaceDerived(ledger.db, first);
    expect(allTransactions()).toEqual(first.transactions);
    const accounts = listAccounts(ledger.db);
    expect(
      accounts.map(
        ({ cards, availableCreditMinor, outstandingMinor, sharesLimitWith, ...account }) => account,
      ),
    ).toEqual(first.accounts);
    expect(accounts.flatMap((a) => a.cards)).toEqual(first.cards);
  });

  test("replaces what was there", () => {
    replaceDerived(ledger.db, first);
    replaceDerived(ledger.db, {
      accounts: [makeAccount({ id: "cbq:CURRENT9" })],
      cards: [],
      transactions: [makeTransaction("g9", { bank: "cbq", accountId: "cbq:CURRENT9" })],
    });
    expect(listAccounts(ledger.db).map((a) => a.id)).toEqual(["cbq:CURRENT9"]);
    expect(allTransactions().map((t) => t.id)).toEqual([txId("g9")]);
    expect(ledger.db.query("SELECT COUNT(*) AS n FROM cards").get()).toEqual({ n: 0 });
  });

  test("leaves the old tables alone when a write fails", () => {
    replaceDerived(ledger.db, first);
    expect(() =>
      replaceDerived(ledger.db, {
        accounts: [makeAccount({ id: "cbq:CURRENT9" })],
        cards: [],
        transactions: [makeTransaction("g9"), makeTransaction("g9")],
      }),
    ).toThrow();
    expect(listAccounts(ledger.db).map((a) => a.id)).toEqual(["qnb:SAVPLUS1", "qnb:VISA2"]);
    expect(allTransactions()).toEqual(first.transactions);
  });

  test("a rebuild keeps ids stable", () => {
    replaceDerived(ledger.db, first);
    const before = allTransactions();
    const reader = openLedger(ledger.path, { readonly: true });

    // The collector derives again from the same messages, plus one that arrived since.
    replaceDerived(ledger.db, {
      ...first,
      transactions: [
        ...first.transactions,
        makeTransaction("g3", { occurredAt: "2025-03-12T09:00:00.000Z" }),
      ],
    });

    expect(allTransactions().slice(0, 2)).toEqual(before);
    expect(allTransactions().map((t) => t.id)).toEqual([
      txId("g1"),
      "gap_0123456789abcdef",
      txId("g3"),
    ]);
    // An id handed out before the rebuild still names the same transaction after it.
    for (const tx of before) {
      expect(getTransaction(reader, tx.id, { includeText: false })).toEqual(tx);
    }
    reader.close();
  });
});
