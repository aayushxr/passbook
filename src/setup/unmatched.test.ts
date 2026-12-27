import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { type TestHome, testHome } from "../../test/helpers/home.ts";
import { createMessagesDb } from "../../test/helpers/messages-db.ts";
import type { MessageRow } from "../types.ts";
import { unmatchedCounts, unmatchedTexts } from "./unmatched.ts";

const row = (guid: string, sender: string): MessageRow => ({
  guid,
  rowId: 1,
  sender,
  receivedAt: "2025-01-01T09:00:00.000Z",
  packId: "cbq",
  outcome: "unmatched",
  templateId: null,
  shapeHash: null,
  rawText: null,
  parsed: null,
});

let home: TestHome;
beforeEach(() => {
  home = testHome();
});
afterEach(() => home.cleanup());

test("spellings of one sender are counted together", () => {
  expect(unmatchedCounts([row("a", "QNB"), row("b", "CB SMS"), row("c", "cb sms")])).toBe(
    "cb sms: 2 messages\nQNB: 1 message\n",
  );
});

test("a missing or forbidden Messages database is one line", () => {
  const show = () => unmatchedTexts([row("a", "QNB")], home.paths.messagesDb, "Asia/Qatar");
  expect(show).toThrow(`no Messages database at ${home.paths.messagesDb}`);
  createMessagesDb(home.paths.messagesDb, []);
  if (process.getuid?.() === 0) return; // root may read anything
  chmodSync(home.paths.messagesDb, 0o000);
  expect(show).toThrow(/^no permission to read .* give your terminal app Full Disk Access/);
});
