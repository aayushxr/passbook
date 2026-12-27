// Reads incoming messages from the macOS Messages database (SPEC section 7).
// The database is only ever opened read-only, and only the collector opens it.

import { Database } from "bun:sqlite";
import { closeSync, openSync } from "node:fs";
import { senderKey } from "../text.ts";
import type { IncomingMessage } from "../types.ts";
import { decodeAttributedBody } from "./attributed-body.ts";

/** An open, read-only Messages database. Close it with `close()`. */
export type MessagesDb = Database;

/**
 * The Messages database is there but this process may not read it. On macOS that means
 * the binary lacks Full Disk Access.
 */
export class MessagesPermissionError extends Error {
  override name = "MessagesPermissionError";
  constructor(
    readonly path: string,
    options?: ErrorOptions,
  ) {
    super(`no permission to read the Messages database at ${path}`, options);
  }
}

/** There is no Messages database at the path. */
export class MessagesNotFoundError extends Error {
  override name = "MessagesNotFoundError";
  constructor(
    readonly path: string,
    options?: ErrorOptions,
  ) {
    super(`no Messages database at ${path}`, options);
  }
}

/** `message.date` counts from 2001-01-01 UTC. */
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);

/** Below this `message.date` is in seconds, from older macOS versions. Above, nanoseconds. */
const SECONDS_BELOW = 100_000_000_000;

/** Stays far below SQLite's limit on bound parameters. */
const GUIDS_PER_QUERY = 500;

/**
 * Opens the Messages database read-only. Throws `MessagesPermissionError` when the file
 * is there but cannot be opened, and `MessagesNotFoundError` when it is not there.
 */
export function openMessages(path: string): MessagesDb {
  // SQLite reports a missing file and a forbidden one as the same error, so ask the
  // file system first.
  try {
    closeSync(openSync(path, "r"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new MessagesNotFoundError(path, { cause: error });
    }
    if (code === "EACCES" || code === "EPERM") {
      throw new MessagesPermissionError(path, { cause: error });
    }
    throw error;
  }

  let db: Database | undefined;
  try {
    db = new Database(path, { readonly: true });
    // Messages may be writing when launchd starts the collector.
    db.run("PRAGMA busy_timeout = 2000");
    // SQLite reads nothing until asked. This reads the header and the schema, and with
    // them the -wal and -shm files, so a failure surfaces here and not in the first read.
    db.query("SELECT count(*) FROM sqlite_master").get();
    return db;
  } catch (error) {
    db?.close();
    if (isSqlitePermissionError(error)) throw new MessagesPermissionError(path, { cause: error });
    throw error;
  }
}

/**
 * Incoming messages from the given senders with a `ROWID` above the cursor, in `ROWID`
 * order. `senderKeys` have already passed through `senderKey()`.
 */
export function readMessages(
  db: MessagesDb,
  opts: { senderKeys: string[]; afterRowId: number },
): IncomingMessage[] {
  // A sender has one handle row per service, and its spelling can differ between them.
  const wanted = new Set(opts.senderKeys);
  const handleIds = db
    .query<{ rowId: number; id: string }, []>("SELECT ROWID AS rowId, id FROM handle")
    .all()
    .filter((handle) => wanted.has(senderKey(handle.id)))
    .map((handle) => handle.rowId);
  if (handleIds.length === 0) return [];

  return db
    .query<MessageRow, number[]>(
      `${SELECT_MESSAGES}
         AND m.handle_id IN (${placeholders(handleIds.length)})
         AND m.ROWID > ?
       ORDER BY m.ROWID`,
    )
    .all(...handleIds, opts.afterRowId)
    .map(toIncomingMessage);
}

/**
 * The incoming messages with the given guids that Messages still holds, in `ROWID` order.
 * A guid that is gone is left out.
 */
export function readByGuids(db: MessagesDb, guids: string[]): IncomingMessage[] {
  const unique = [...new Set(guids)];
  const rows: MessageRow[] = [];
  for (let start = 0; start < unique.length; start += GUIDS_PER_QUERY) {
    const chunk = unique.slice(start, start + GUIDS_PER_QUERY);
    rows.push(
      ...db
        .query<MessageRow, string[]>(
          `${SELECT_MESSAGES} AND m.guid IN (${placeholders(chunk.length)})`,
        )
        .all(...chunk),
    );
  }
  return rows.sort((a, b) => a.rowId - b.rowId).map(toIncomingMessage);
}

interface MessageRow {
  rowId: number;
  guid: string;
  sender: string;
  text: string | null;
  attributedBody: Uint8Array | null;
  /** Milliseconds since 2001-01-01 UTC. */
  appleMs: number;
}

// The date is scaled in SQL because nanoseconds since 2001 do not fit a JavaScript number.
// The blob is fetched only when there is no text to use.
const SELECT_MESSAGES = `
  SELECT m.ROWID AS rowId,
         m.guid AS guid,
         h.id AS sender,
         m.text AS text,
         CASE WHEN m.text IS NULL OR m.text = '' THEN m.attributedBody END AS attributedBody,
         CASE WHEN coalesce(m.date, 0) < ${SECONDS_BELOW}
              THEN coalesce(m.date, 0) * 1000
              ELSE m.date / 1000000
         END AS appleMs
    FROM message m
    JOIN handle h ON h.ROWID = m.handle_id
   WHERE m.is_from_me = 0`;

function toIncomingMessage(row: MessageRow): IncomingMessage {
  const text = row.text || (row.attributedBody && decodeAttributedBody(row.attributedBody));
  return {
    rowId: row.rowId,
    guid: row.guid,
    sender: row.sender,
    text: text || null,
    receivedAt: new Date(APPLE_EPOCH_MS + row.appleMs),
  };
}

function placeholders(count: number): string {
  return Array(count).fill("?").join(", ");
}

/** The SQLite results that mean the file, or its -wal or -shm, could not be opened. */
function isSqlitePermissionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "SQLITE_CANTOPEN" || code === "SQLITE_AUTH" || code === "SQLITE_PERM";
}
