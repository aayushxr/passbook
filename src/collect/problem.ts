// What to tell the user when a run fails.

import { ConfigError } from "../config.ts";
import { MessagesNotFoundError, MessagesPermissionError } from "../messages/index.ts";
import { PackError } from "../packs/index.ts";

/** The name a run row records for an error. */
export function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

/**
 * One line that names the problem and what to do about it. launchd sends it to the
 * collector log, so an error this function does not know is given by name alone: its
 * message could quote a bank text (SPEC 2, rule 3).
 */
export function describeProblem(error: unknown): string {
  if (error instanceof MessagesPermissionError) {
    return (
      `${error.message}. Grant Full Disk Access to ${process.execPath} in System Settings, ` +
      "Privacy & Security, then run `passbook collect` again"
    );
  }
  if (error instanceof MessagesNotFoundError) {
    return `${error.message}. Turn on Messages on this Mac, then run \`passbook collect\` again`;
  }
  if (error instanceof ConfigError) {
    // Without a key the message carries the TOML parser's, which can quote the file.
    return error.key === null
      ? "config.toml is not valid TOML. Correct it, then run `passbook collect` again"
      : oneLine(error.message);
  }
  if (error instanceof PackError) return oneLine(error.message);
  return `the run failed with ${errorName(error)}, and nothing was changed. Run \`passbook collect\` again`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
