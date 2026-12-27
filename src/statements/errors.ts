/** A statement that cannot be imported. The message is written for the user to read. */
export class StatementError extends Error {
  override name = "StatementError";
}
