/** A statement that cannot be imported. The message is written for the user to read. */
export class StatementError extends Error {
  override name = "StatementError";
}

/** A collector run holds the ledger, so nothing was changed. */
export class LedgerBusyError extends StatementError {
  override name = "LedgerBusyError";
}
