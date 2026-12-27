// Keeps two collector runs from overlapping (SPEC 9).

import { Database } from "bun:sqlite";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Takes the collector lock and returns the function that releases it, or null when
 * another run holds it.
 *
 * The lock is an exclusive SQLite transaction on an empty file that is never written. The
 * operating system drops it when the process ends, however it ends, so a run that crashed
 * leaves nothing behind to clean up. The file itself stays.
 */
export function takeLock(path: string): (() => void) | null {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    // Only when it is missing: closing a second handle on a locked file drops the lock.
    closeSync(openSync(path, "wx", 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const db = new Database(path, { readwrite: true });
  try {
    db.run("PRAGMA busy_timeout = 0");
    db.run("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if (String((error as { code?: unknown }).code).startsWith("SQLITE_BUSY")) return null;
    throw error;
  }
  return () => db.close();
}
