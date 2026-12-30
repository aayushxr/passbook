// The devices that may connect, and the pairing codes that were not used yet (SPEC 21.6). Only
// hashes are kept: a token or a code cannot be read back.

import { Database } from "bun:sqlite";
import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { assertSchemaSupported, LedgerNotFoundError } from "./index.ts";

export interface Device {
  id: string;
  name: string;
  mayChange: boolean;
  /** Null only for the token in the Keychain, which is not in the ledger. */
  createdAt: string | null;
  lastSeenAt: string | null;
}

/** What the user chose for a device before it has paired. */
export type NewDevice = Pick<Device, "name" | "mayChange">;

interface DeviceRecord {
  id: string;
  name: string;
  token_hash: string;
  may_change: number;
  created_at: string;
  last_seen_at: string | null;
}

const fromRecord = (r: DeviceRecord): Device => ({
  id: r.id,
  name: r.name,
  mayChange: r.may_change !== 0,
  createdAt: r.created_at,
  lastSeenAt: r.last_seen_at,
});

const records = (db: Database): DeviceRecord[] =>
  db.query<DeviceRecord, []>("SELECT * FROM devices ORDER BY created_at, id").all();

export const listDevices = (db: Database): Device[] => records(db).map(fromRecord);

/** The device with this token. Every hash is compared, each in constant time. */
export function deviceByToken(db: Database, tokenHash: string): Device | null {
  const [found] = records(db).filter((r) => sameHash(r.token_hash, tokenHash));
  return found ? fromRecord(found) : null;
}

/** Compares two hex SHA-256 hashes in constant time. */
export function sameHash(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function insertDevice(
  db: Database,
  device: NewDevice & { id: string; createdAt: string },
  tokenHash: string,
): void {
  db.query(
    "INSERT INTO devices (id, name, token_hash, may_change, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(device.id, device.name, tokenHash, device.mayChange ? 1 : 0, device.createdAt);
}

/** False when there is no such device. */
export function allowDevice(db: Database, id: string, mayChange: boolean): boolean {
  return (
    db.query("UPDATE devices SET may_change = ? WHERE id = ?").run(mayChange ? 1 : 0, id).changes >
    0
  );
}

/** False when there is no such device. */
export function deleteDevice(db: Database, id: string): boolean {
  return db.query("DELETE FROM devices WHERE id = ?").run(id).changes > 0;
}

export function markSeen(db: Database, id: string, now: string): void {
  db.query("UPDATE devices SET last_seen_at = ? WHERE id = ?").run(now, id);
}

export function insertPairing(
  db: Database,
  device: NewDevice,
  codeHash: string,
  expiresAt: string,
): void {
  db.query(
    "INSERT INTO pairings (code_hash, name, may_change, expires_at) VALUES (?, ?, ?, ?)",
  ).run(codeHash, device.name, device.mayChange ? 1 : 0, expiresAt);
}

/** Whether the code would work now. Only `takePairing` settles it. */
export function hasPairing(db: Database, codeHash: string, now: string): boolean {
  return (
    db.query("SELECT 1 FROM pairings WHERE code_hash = ? AND expires_at > ?").get(codeHash, now) !==
    null
  );
}

/** Uses up a code. One statement, so of two callers with the same code only one gets it. */
export function takePairing(db: Database, codeHash: string, now: string): NewDevice | null {
  const row = db
    .query<{ name: string; may_change: number }, [string, string]>(
      "DELETE FROM pairings WHERE code_hash = ? AND expires_at > ? RETURNING name, may_change",
    )
    .get(codeHash, now);
  return row && { name: row.name, mayChange: row.may_change !== 0 };
}

export function deleteExpiredPairings(db: Database, now: string): void {
  db.query("DELETE FROM pairings WHERE expires_at <= ?").run(now);
}

// ---------------------------------------------------------------- small writes

const WRITE_TRIES = 100;
const WRITE_WAIT_MS = 50;

/** Another process held the ledger for all of the time a small write waits. */
export class LedgerBusyError extends Error {
  override name = "LedgerBusyError";
  constructor() {
    super("the ledger is busy. Try again in a moment");
  }
}

/**
 * Makes a change that the collector has no part in, so without its lock. It waits a few seconds
 * for a run that is writing, and other requests are answered meanwhile.
 */
export async function writeLedger<T>(path: string, write: (db: Database) => T): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return writeLedgerNow(path, write);
    } catch (error) {
      if (!isBusy(error)) throw error;
      if (tries >= WRITE_TRIES) throw new LedgerBusyError();
    }
    await Bun.sleep(WRITE_WAIT_MS);
  }
}

/** The same without waiting. It never creates or migrates a ledger. */
export function writeLedgerNow<T>(path: string, write: (db: Database) => T): T {
  if (!existsSync(path)) throw new LedgerNotFoundError(path);
  // Not `openLedger`: that opens and closes the file once more, which drops the locks that this
  // process holds on it for other requests.
  const db = new Database(path, { readwrite: true });
  try {
    db.run("PRAGMA busy_timeout = 0");
    db.run("PRAGMA secure_delete = ON");
    assertSchemaSupported(db);
    return db.transaction(() => write(db)).immediate();
  } finally {
    db.close();
  }
}

const isBusy = (error: unknown): boolean =>
  String((error as { code?: unknown } | null)?.code).startsWith("SQLITE_BUSY");
