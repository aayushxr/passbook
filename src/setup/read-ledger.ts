// Opens the ledger for the commands that only read it.

import type { Database } from "bun:sqlite";
import { assertSchemaSupported, ledgerProblem, openLedger } from "../ledger/index.ts";

/** Runs `read` on the ledger, opened read-only. Throws a one-line message that says what to do. */
export function readLedger<T>(path: string, read: (db: Database) => T): T {
  let db: Database | undefined;
  try {
    db = openLedger(path, { readonly: true });
    assertSchemaSupported(db);
    return read(db);
  } catch (error) {
    const problem = ledgerProblem(error, "try again");
    throw problem === null ? error : new Error(problem, { cause: error });
  } finally {
    db?.close();
  }
}

/** The same for a `read` that waits for something in between. */
export async function readLedgerAsync<T>(
  path: string,
  read: (db: Database) => Promise<T>,
): Promise<T> {
  let db: Database | undefined;
  try {
    db = openLedger(path, { readonly: true });
    assertSchemaSupported(db);
    return await read(db);
  } catch (error) {
    const problem = ledgerProblem(error, "try again");
    throw problem === null ? error : new Error(problem, { cause: error });
  } finally {
    db?.close();
  }
}
