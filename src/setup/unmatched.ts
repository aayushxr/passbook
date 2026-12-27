// The text of `passbook unmatched`. The ledger holds no text for these messages, so
// showing them means reading Messages again (SPEC 2, rules 1 and 5).

import {
  MessagesNotFoundError,
  MessagesPermissionError,
  openMessages,
  readByGuids,
} from "../messages/index.ts";
import { count, firstWords, openingKey, senderKey } from "../text.ts";
import { localTime } from "../time.ts";
import type { IncomingMessage, MessageRow } from "../types.ts";

/** One line per sender, the most messages first. No message text. */
export function unmatchedCounts(rows: MessageRow[]): string {
  if (rows.length === 0) return "No unmatched messages\n";
  const senders = largestFirst(groupBy(rows, (row) => senderKey(row.sender)));
  return senders.map((group) => `${senderHeading(group)}\n`).join("");
}

/** The messages themselves, by sender and then by first words. */
export function unmatchedTexts(rows: MessageRow[], messagesDb: string, timezone: string): string {
  if (rows.length === 0) return unmatchedCounts(rows);
  const found = new Map(readAgain(rows, messagesDb).map((message) => [message.guid, message]));
  return largestFirst(groupBy(rows, (row) => senderKey(row.sender)))
    .map((group) => senderSection(group, found, timezone))
    .join("\n");
}

export interface UnmatchedSender {
  sender: string;
  count: number;
  /** Fewer than `count` when some were deleted from Messages. The newest first. */
  messages: { received_at: string; text: string }[];
}

/** The same messages for the Mac app, the sender with the most first. */
export function unmatchedBySender(
  rows: MessageRow[],
  messagesDb: string,
  timezone: string,
): UnmatchedSender[] {
  if (rows.length === 0) return [];
  const found = new Map(readAgain(rows, messagesDb).map((message) => [message.guid, message]));
  return largestFirst(groupBy(rows, (row) => senderKey(row.sender))).map((group) => ({
    sender: printable(group.at(-1)?.sender ?? ""),
    count: group.length,
    messages: group
      .flatMap((row) => {
        const text = found.get(row.guid)?.text;
        return text
          ? [{ received_at: localTime(row.receivedAt, timezone), text: printable(text) }]
          : [];
      })
      .reverse(),
  }));
}

function readAgain(rows: MessageRow[], path: string): IncomingMessage[] {
  try {
    const db = openMessages(path);
    try {
      return readByGuids(
        db,
        rows.map((row) => row.guid),
      );
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof MessagesPermissionError) {
      throw new Error(
        `${error.message}. A command in a terminal has the terminal's permission, so give your ` +
          "terminal app Full Disk Access in System Settings, Privacy & Security, to use --show",
        { cause: error },
      );
    }
    if (error instanceof MessagesNotFoundError) throw new Error(error.message, { cause: error });
    throw error;
  }
}

function senderSection(
  rows: MessageRow[],
  found: Map<string, IncomingMessage>,
  timezone: string,
): string {
  const readable = rows.flatMap((row) => {
    const text = found.get(row.guid)?.text;
    return text ? [{ receivedAt: row.receivedAt, text }] : [];
  });
  const lines = [senderHeading(rows)];
  for (const group of largestFirst(groupBy(readable, ({ text }) => openingKey(text)))) {
    const opening = firstWords(printable(group[0]?.text ?? ""));
    lines.push("", `  ${count(group.length, "message")} like "${opening}"`);
    for (const { receivedAt, text } of group) {
      lines.push("", `    ${localTime(receivedAt, timezone)}`);
      lines.push(
        ...printable(text)
          .split("\n")
          .map((line) => `    ${line}`.trimEnd()),
      );
    }
  }
  const missing = rows.length - readable.length;
  if (missing > 0) {
    lines.push("", `  ${count(missing, "message")} deleted from Messages or without readable text`);
  }
  return `${lines.join("\n")}\n`;
}

function senderHeading(rows: MessageRow[]): string {
  return `${printable(rows.at(-1)?.sender ?? "")}: ${count(rows.length, "message")}`;
}

/** Anyone can send a text, so drop the control characters that would drive a terminal. */
function printable(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/(?![\n\t])\p{Cc}/gu, "");
}

function groupBy<T>(items: T[], key: (item: T) => string): T[][] {
  return [...Map.groupBy(items, key).values()];
}

/** Groups of one size keep their order. */
function largestFirst<T>(groups: T[][]): T[][] {
  return groups.sort((a, b) => b.length - a.length);
}
