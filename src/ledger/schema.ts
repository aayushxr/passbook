// The ledger's tables (SPEC 8.1). A migration is one numbered SQL step. Never edit a step
// that has shipped. Add a new one at the end.

export const MIGRATIONS: readonly string[] = [
  // 1
  `
  CREATE TABLE meta (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  ) WITHOUT ROWID;

  -- The ingest log. WITHOUT ROWID makes "rowid" an ordinary column that holds the
  -- Messages ROWID, with no hidden SQLite one beside it.
  CREATE TABLE messages (
    guid        TEXT PRIMARY KEY NOT NULL,
    rowid       INTEGER NOT NULL,
    sender      TEXT NOT NULL,
    received_at TEXT NOT NULL,
    pack_id     TEXT,
    outcome     TEXT NOT NULL CHECK (outcome IN ('matched', 'ignored', 'unmatched', 'rejected')),
    template_id TEXT,
    shape_hash  TEXT,
    raw_text    TEXT,
    parsed      TEXT,
    -- SPEC 2, rule 1: only a matched message keeps its text.
    CHECK (outcome = 'matched' OR (raw_text IS NULL AND parsed IS NULL))
  ) WITHOUT ROWID;
  CREATE INDEX messages_by_time ON messages (received_at, rowid);
  CREATE INDEX messages_by_outcome ON messages (outcome, received_at, rowid);

  CREATE TABLE runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at  TEXT NOT NULL,
    finished_at TEXT,
    ok          INTEGER,
    error       TEXT,
    seen        INTEGER NOT NULL DEFAULT 0,
    matched     INTEGER NOT NULL DEFAULT 0,
    ignored     INTEGER NOT NULL DEFAULT 0,
    unmatched   INTEGER NOT NULL DEFAULT 0,
    rejected    INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE accounts (
    id                 TEXT PRIMARY KEY NOT NULL,
    bank               TEXT NOT NULL,
    label              TEXT NOT NULL,
    kind               TEXT NOT NULL,
    currency           TEXT NOT NULL,
    nickname           TEXT,
    credit_limit_minor INTEGER,
    balance_minor      INTEGER,
    balance_at         TEXT,
    first_seen_at      TEXT NOT NULL,
    last_seen_at       TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE cards (
    id          TEXT PRIMARY KEY NOT NULL,
    bank        TEXT NOT NULL,
    label       TEXT NOT NULL,
    -- NULL when no text says what a card named by its last four digits is.
    kind        TEXT,
    account_id  TEXT,
    link_source TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX cards_by_account ON cards (account_id);

  CREATE TABLE transactions (
    id                 TEXT PRIMARY KEY NOT NULL,
    message_guid       TEXT,
    bank               TEXT NOT NULL,
    account_id         TEXT,
    card_id            TEXT,
    kind               TEXT NOT NULL,
    direction          TEXT NOT NULL,
    status             TEXT NOT NULL,
    amount_minor       INTEGER,
    currency           TEXT NOT NULL,
    approximate        INTEGER NOT NULL,
    merchant           TEXT,
    counterparty       TEXT,
    balance_minor      INTEGER,
    -- Not always the currency of the amount: a card used abroad is one example.
    balance_currency   TEXT,
    reference          TEXT,
    occurred_at        TEXT NOT NULL,
    value_date         TEXT,
    template_id        TEXT,
    account_resolution TEXT NOT NULL,
    internal           INTEGER NOT NULL,
    window_start       TEXT,
    -- Place in the order the rows were derived in, which settles equal times.
    position           INTEGER NOT NULL,
    CHECK ((balance_minor IS NULL) = (balance_currency IS NULL))
  ) WITHOUT ROWID;
  CREATE INDEX transactions_by_time ON transactions (occurred_at, position);
  CREATE INDEX transactions_by_account ON transactions (account_id, occurred_at, position);
  `,
  // 2: credit cards that share a limit. The next rebuild fills it in.
  "ALTER TABLE accounts ADD COLUMN limit_id TEXT",
];

/** The schema this build reads and writes. */
export const SCHEMA_VERSION = MIGRATIONS.length;
