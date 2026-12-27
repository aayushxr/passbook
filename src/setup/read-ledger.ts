// Opens the ledger for the commands that only read it.

import type { Database } from "bun:sqlite";
import {
  assertSchemaSupported,
  LedgerNotFoundError,
  LedgerOutdatedError,
  LedgerTooNewError,
  LedgerUnreadableError,
  openLedger,
} from "../ledger/index.ts";

/** Runs `read` on the ledger, opened read-only. Throws a one-line message that says what to do. */
export function readLedger<T>(path: string, read: (db: Database) => T): T {
  let db: Database | undefined;
  try {
    db = openLedger(path, { readonly: true });
    assertSchemaSupported(db);
    return read(db);
  } catch (error) {
    throw explain(error, path);
  } finally {
    db?.close();
  }
}

function explain(error: unknown, path: string): unknown {
  const because = { cause: error };
  if (error instanceof LedgerNotFoundError) {
    return new Error(`there is no ledger at ${path} yet. Run \`passbook setup\` first`, because);
  }
  if (error instanceof LedgerUnreadableError) {
    return new Error(
      `the ledger at ${path} cannot be read. Run \`passbook collect\`, then try again`,
      because,
    );
  }
  if (error instanceof LedgerTooNewError) {
    return new Error(`${error.message}. Upgrade passbook`, because);
  }
  if (error instanceof LedgerOutdatedError) {
    return new Error(
      "the ledger is from an older passbook. Run `passbook collect`, then try again",
      because,
    );
  }
  return error;
}
