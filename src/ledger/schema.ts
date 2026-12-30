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
  // 3: bank statements (SPEC 18). Like messages, these are a source of truth: a rebuild
  // reads them and never changes them.
  `
  CREATE TABLE statements (
    id            TEXT PRIMARY KEY NOT NULL,
    bank          TEXT NOT NULL,
    account_id    TEXT NOT NULL,
    -- Never the account number itself.
    number_hash   TEXT NOT NULL,
    last4         TEXT NOT NULL,
    file_name     TEXT NOT NULL,
    file_hash     TEXT NOT NULL UNIQUE,
    currency      TEXT NOT NULL,
    opening_minor INTEGER NOT NULL,
    closing_minor INTEGER NOT NULL,
    starts_on     TEXT NOT NULL,
    ends_on       TEXT NOT NULL,
    imported_at   TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE statement_lines (
    statement_id         TEXT NOT NULL REFERENCES statements (id),
    position             INTEGER NOT NULL,
    posted_on            TEXT NOT NULL,
    occurred_at          TEXT,
    purchased_on         TEXT,
    amount_minor         INTEGER NOT NULL,
    balance_minor        INTEGER NOT NULL,
    kind                 TEXT NOT NULL,
    name                 TEXT,
    reference            TEXT,
    foreign_amount_minor INTEGER,
    foreign_currency     TEXT,
    PRIMARY KEY (statement_id, position)
  ) WITHOUT ROWID;

  -- What the user said an unclear line is. A null transaction means none of them.
  CREATE TABLE statement_picks (
    statement_id   TEXT NOT NULL REFERENCES statements (id),
    position       INTEGER NOT NULL,
    transaction_id TEXT,
    PRIMARY KEY (statement_id, position)
  ) WITHOUT ROWID;

  ALTER TABLE transactions ADD COLUMN source TEXT NOT NULL DEFAULT 'text';
  ALTER TABLE transactions ADD COLUMN posted_on TEXT;
  ALTER TABLE transactions ADD COLUMN text_amount_minor INTEGER;
  ALTER TABLE transactions ADD COLUMN text_currency TEXT;
  ALTER TABLE transactions ADD COLUMN foreign_amount_minor INTEGER;
  ALTER TABLE transactions ADD COLUMN foreign_currency TEXT;
  ALTER TABLE transactions ADD COLUMN statement_name TEXT;
  ALTER TABLE transactions ADD COLUMN possible_duplicate INTEGER NOT NULL DEFAULT 0;
  `,
  // 4: what the user said about gaps (SPEC 20). A source of truth, like the statements.
  `
  CREATE TABLE gap_notes (
    gap_id       TEXT PRIMARY KEY NOT NULL,
    -- The note holds only while the gap has this amount.
    amount_minor INTEGER NOT NULL,
    kind         TEXT,
    name         TEXT,
    happened_on  TEXT,
    purchase_id  TEXT,
    created_at   TEXT NOT NULL,
    -- A gap is named, or it is part of a purchase.
    CHECK ((kind IS NULL) = (purchase_id IS NOT NULL))
  ) WITHOUT ROWID;

  ALTER TABLE transactions ADD COLUMN added_minor INTEGER;
  `,
  // 5: categories and notes (SPEC 21). The three tables are a source of truth.
  `
  -- The user's own categories, and the built-in ones they renamed or hid.
  CREATE TABLE categories (
    id     TEXT PRIMARY KEY NOT NULL,
    name   TEXT NOT NULL,
    hidden INTEGER NOT NULL
  ) WITHOUT ROWID;

  -- A null category means that the shop has none.
  CREATE TABLE category_rules (
    match       TEXT PRIMARY KEY NOT NULL,
    category_id TEXT,
    created_at  TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE transaction_notes (
    transaction_id TEXT PRIMARY KEY NOT NULL,
    category_id    TEXT,
    -- Tells "no category" from nothing said.
    sets_category  INTEGER NOT NULL,
    note           TEXT,
    created_at     TEXT NOT NULL
  ) WITHOUT ROWID;

  ALTER TABLE transactions ADD COLUMN category_id TEXT;
  ALTER TABLE transactions ADD COLUMN category_source TEXT;
  ALTER TABLE transactions ADD COLUMN shop TEXT;
  ALTER TABLE transactions ADD COLUMN note TEXT;
  `,
  // 6: devices, pairing and sync (SPEC 21.6, 21.7)
  `
  CREATE TABLE devices (
    id           TEXT PRIMARY KEY NOT NULL,
    name         TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    may_change   INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    last_seen_at TEXT
  ) WITHOUT ROWID;

  -- Codes that were shown and not used yet.
  CREATE TABLE pairings (
    code_hash  TEXT PRIMARY KEY NOT NULL,
    name       TEXT NOT NULL,
    may_change INTEGER NOT NULL,
    expires_at TEXT NOT NULL
  ) WITHOUT ROWID;

  -- Each transaction once, at its newest change. A number is never used again.
  CREATE TABLE changes (
    seq            INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id TEXT NOT NULL UNIQUE,
    gone           INTEGER NOT NULL
  );
  INSERT INTO changes (transaction_id, gone) SELECT id, 0 FROM transactions ORDER BY position;
  INSERT INTO meta (key, value) VALUES ('ledger_id', lower(hex(randomblob(16))));

  -- A random mark for each rebuild that changed something. A cursor holds the newest one, so a
  -- ledger that was put back from an older copy does not know it.
  CREATE TABLE change_marks (
    id   INTEGER PRIMARY KEY,
    mark TEXT NOT NULL
  );
  INSERT INTO change_marks (mark) VALUES (lower(hex(randomblob(16))));
  `,
  // 7: a transfer and its fee (SPEC 10.5). The next rebuild fills them in.
  `
  ALTER TABLE transactions ADD COLUMN fee_id TEXT;
  ALTER TABLE transactions ADD COLUMN fee_minor INTEGER;
  ALTER TABLE transactions ADD COLUMN fee_of TEXT;
  `,
  // 8: banks and accounts the user took out (SPEC 22). A source of truth.
  `
  CREATE TABLE removed (
    -- A bank's pack id, or an account's id.
    id         TEXT PRIMARY KEY NOT NULL,
    removed_at TEXT NOT NULL
  ) WITHOUT ROWID;
  `,
  // 9: keep the user's choice on rebuild and copy it alongside the other derived fields (SPEC 21).
  `
  ALTER TABLE transaction_notes ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE transactions ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0;
  `,
];

/** The schema this build reads and writes. */
export const SCHEMA_VERSION = MIGRATIONS.length;
