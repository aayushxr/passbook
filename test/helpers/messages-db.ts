// Builds a stand-in for the macOS Messages database, with the `message` and `handle`
// tables and the columns `src/messages` reads. Tests use this and never the real one.

import { Database } from "bun:sqlite";
import { rmSync } from "node:fs";

export interface TestMessage {
  /** `handle.id`, for example `QNB`. */
  sender: string;
  /** `message.text`. Null leaves the body to `attributedBody`, as newer macOS does. */
  text: string | null;
  /** `message.attributedBody`. Build one with `encodeAttributedBody()`. */
  attributedBody?: Uint8Array | null;
  /** Default: one minute after the previous row, starting 2025-01-01T09:00:00Z. */
  receivedAt?: Date;
  /** The raw `message.date`, in place of `receivedAt`. Null stores no date. */
  rawDate?: number | bigint | null;
  /** Default: the next free `ROWID`. */
  rowId?: number;
  /** Default: `guid-<rowId>`. */
  guid?: string;
  /** Default: false. */
  isFromMe?: boolean;
  /** Default: `SMS`. A sender has one handle row per service. */
  service?: string;
}

/** What a row was stored as, with the defaults filled in. */
export interface StoredMessage {
  rowId: number;
  guid: string;
  sender: string;
  /** Null when `rawDate` was given. */
  receivedAt: Date | null;
}

const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);
const FIRST_RECEIVED_MS = Date.UTC(2025, 0, 1, 9, 0, 0);

// The columns the reader uses, declared as Messages declares them.
const SCHEMA = `
  PRAGMA journal_mode = WAL;
  CREATE TABLE handle (
    ROWID INTEGER PRIMARY KEY AUTOINCREMENT UNIQUE,
    id TEXT NOT NULL,
    service TEXT NOT NULL,
    UNIQUE (id, service)
  );
  CREATE TABLE message (
    ROWID INTEGER PRIMARY KEY AUTOINCREMENT,
    guid TEXT UNIQUE NOT NULL,
    text TEXT,
    attributedBody BLOB,
    handle_id INTEGER DEFAULT 0,
    service TEXT,
    date INTEGER,
    is_from_me INTEGER DEFAULT 0
  );
`;

/**
 * Creates a Messages database at `path`, replacing any file there, and stores `messages`
 * in order. Returns what each one was stored as.
 */
export function createMessagesDb(path: string, messages: TestMessage[]): StoredMessage[] {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  const db = new Database(path);
  try {
    db.exec(SCHEMA);
    return insert(db, messages);
  } finally {
    db.close();
  }
}

/** Adds messages to a database `createMessagesDb()` made, as if they had just arrived. */
export function addMessages(path: string, messages: TestMessage[]): StoredMessage[] {
  const db = new Database(path, { readwrite: true });
  try {
    return insert(db, messages);
  } finally {
    db.close();
  }
}

function insert(db: Database, messages: TestMessage[]): StoredMessage[] {
  const insertHandle = db.query("INSERT OR IGNORE INTO handle (id, service) VALUES (?, ?)");
  const findHandle = db.query<{ rowId: number }, [string, string]>(
    "SELECT ROWID AS rowId FROM handle WHERE id = ? AND service = ?",
  );
  const insertMessage = db.query(
    `INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, service, date, is_from_me)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const last = db
    .query<{ rowId: number }, []>("SELECT coalesce(max(ROWID), 0) AS rowId FROM message")
    .get();
  let nextRowId = (last?.rowId ?? 0) + 1;

  return db.transaction(() =>
    messages.map((message): StoredMessage => {
      const rowId = message.rowId ?? nextRowId;
      nextRowId = Math.max(nextRowId, rowId + 1);
      const guid = message.guid ?? `guid-${rowId}`;
      const service = message.service ?? "SMS";
      const hasRawDate = message.rawDate !== undefined;
      const receivedAt = hasRawDate
        ? null
        : (message.receivedAt ?? new Date(FIRST_RECEIVED_MS + (rowId - 1) * 60_000));
      const date = receivedAt ? appleNanoseconds(receivedAt) : (message.rawDate ?? null);

      insertHandle.run(message.sender, service);
      const handle = findHandle.get(message.sender, service);
      if (!handle) throw new Error(`no handle row for ${message.sender}`);
      insertMessage.run(
        rowId,
        guid,
        message.text,
        message.attributedBody ?? null,
        handle.rowId,
        service,
        date,
        message.isFromMe ? 1 : 0,
      );
      return { rowId, guid, sender: message.sender, receivedAt };
    }),
  )();
}

/** `message.date` as current macOS writes it: nanoseconds since 2001-01-01 UTC. */
export function appleNanoseconds(date: Date): bigint {
  return BigInt(date.getTime() - APPLE_EPOCH_MS) * 1_000_000n;
}

/**
 * The bytes Messages stores in `attributedBody` for a plain text: an NSAttributedString
 * with no attributes, archived as NSArchiver archives it.
 */
export function encodeAttributedBody(text: string): Uint8Array {
  const body = new TextEncoder().encode(text);
  const parts: (string | number[] | Uint8Array)[] = [
    "\x04\x0bstreamtyped",
    [0x81, 0xe8, 0x03, 0x84, 0x01, 0x40],
    [0x84, 0x84, 0x84, 0x12],
    "NSAttributedString",
    [0x00, 0x84, 0x84, 0x08],
    "NSObject",
    [0x00, 0x85, 0x92, 0x84, 0x84, 0x84, 0x08],
    "NSString",
    [0x01, 0x94, 0x84, 0x01, 0x2b],
    typedstreamInt(body.length),
    body,
    [0x86],
  ];
  if (text.length > 0) {
    // One attribute run that covers the string, counted in UTF-16 units, with no attributes.
    parts.push(
      [0x84, 0x02],
      "iI",
      [0x01],
      typedstreamInt(text.length),
      [0x92, 0x84, 0x84, 0x84, 0x0c],
      "NSDictionary",
      [0x00, 0x94, 0x84, 0x01, 0x69, 0x00, 0x86],
    );
  }
  parts.push([0x86]);
  return Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? Array.from(part, (char) => char.charCodeAt(0)) : Array.from(part),
    ),
  );
}

function typedstreamInt(value: number): number[] {
  if (value <= 0x7f) return [value];
  if (value <= 0x7fff) return [0x81, value & 0xff, value >> 8];
  return [0x82, value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff];
}
