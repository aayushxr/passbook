import { Database } from "bun:sqlite";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addMessages,
  appleNanoseconds,
  createMessagesDb,
  encodeAttributedBody,
  type TestMessage,
} from "../../test/helpers/messages-db.ts";
import {
  MessagesNotFoundError,
  MessagesPermissionError,
  openMessages,
  readByGuids,
  readMessages,
} from "./index.ts";

let dir: string;
let files = 0;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "passbook-messages-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Builds a database from `messages` and hands it, open, to `use`. */
function withMessages<T>(messages: TestMessage[], use: (db: ReturnType<typeof openMessages>) => T) {
  const path = join(dir, `chat-${++files}.db`);
  createMessagesDb(path, messages);
  const db = openMessages(path);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

test("reads the wanted senders above the cursor, in ROWID order", () => {
  const messages: TestMessage[] = [
    { rowId: 40, sender: "QNB", text: "fourth" },
    { rowId: 10, sender: "QNB", text: "first" },
    { rowId: 30, sender: "OTHERBANK", text: "not wanted" },
    { rowId: 20, sender: "QNB", text: "second" },
    { rowId: 35, sender: "CBQ", text: "third" },
  ];
  withMessages(messages, (db) => {
    const all = readMessages(db, { senderKeys: ["qnb", "cbq"], afterRowId: 0 });
    expect(all.map((m) => [m.rowId, m.sender, m.text])).toEqual([
      [10, "QNB", "first"],
      [20, "QNB", "second"],
      [35, "CBQ", "third"],
      [40, "QNB", "fourth"],
    ]);

    const afterCursor = readMessages(db, { senderKeys: ["qnb", "cbq"], afterRowId: 20 });
    expect(afterCursor.map((m) => m.rowId)).toEqual([35, 40]);
    expect(readMessages(db, { senderKeys: ["qnb", "cbq"], afterRowId: 40 })).toEqual([]);
  });
});

test("returns every field of a message", () => {
  const receivedAt = new Date("2025-03-04T05:06:07.890Z");
  withMessages(
    [{ sender: "QNB", text: "Line one\r\nLine two", guid: "ABC-1", receivedAt }],
    (db) => {
      expect(readMessages(db, { senderKeys: ["qnb"], afterRowId: 0 })).toEqual([
        { rowId: 1, guid: "ABC-1", sender: "QNB", text: "Line one\r\nLine two", receivedAt },
      ]);
    },
  );
});

test("compares senders by sender key and returns them as stored", () => {
  const messages: TestMessage[] = [
    { sender: "Cb SMS", text: "a" },
    { sender: "cb sms", text: "b" },
    { sender: "CBSMS2", text: "c" },
  ];
  withMessages(messages, (db) => {
    const read = readMessages(db, { senderKeys: ["cbsms"], afterRowId: 0 });
    expect(read.map((m) => m.sender)).toEqual(["Cb SMS", "cb sms"]);
  });
});

test("reads a sender that has a handle on more than one service", () => {
  const messages: TestMessage[] = [
    { sender: "QNB", text: "a", service: "SMS" },
    { sender: "QNB", text: "b", service: "RCS" },
  ];
  withMessages(messages, (db) => {
    const read = readMessages(db, { senderKeys: ["qnb"], afterRowId: 0 });
    expect(read.map((m) => m.text)).toEqual(["a", "b"]);
  });
});

test("returns nothing when no sender is wanted or known", () => {
  withMessages([{ sender: "QNB", text: "a" }], (db) => {
    expect(readMessages(db, { senderKeys: [], afterRowId: 0 })).toEqual([]);
    expect(readMessages(db, { senderKeys: ["cbq"], afterRowId: 0 })).toEqual([]);
  });
});

test("skips messages the user sent", () => {
  const messages: TestMessage[] = [
    { sender: "QNB", text: "incoming" },
    { sender: "QNB", text: "a reply", isFromMe: true },
  ];
  withMessages(messages, (db) => {
    const read = readMessages(db, { senderKeys: ["qnb"], afterRowId: 0 });
    expect(read.map((m) => m.text)).toEqual(["incoming"]);
    expect(readByGuids(db, ["guid-1", "guid-2"]).map((m) => m.guid)).toEqual(["guid-1"]);
  });
});

test("reads dates in nanoseconds and, from older macOS, in seconds", () => {
  const instant = new Date("2025-06-15T12:34:56.789Z");
  const secondsSince2001 = (Date.UTC(2015, 4, 6, 7, 8, 9) - Date.UTC(2001, 0, 1)) / 1000;
  const messages: TestMessage[] = [
    { sender: "QNB", text: "nanoseconds", rawDate: appleNanoseconds(instant) + 123_456n },
    { sender: "QNB", text: "seconds", rawDate: secondsSince2001 },
    { sender: "QNB", text: "last second counted as seconds", rawDate: 99_999_999_999 },
    { sender: "QNB", text: "no date", rawDate: null },
  ];
  withMessages(messages, (db) => {
    const read = readMessages(db, { senderKeys: ["qnb"], afterRowId: 0 });
    expect(read.map((m) => m.receivedAt.toISOString())).toEqual([
      "2025-06-15T12:34:56.789Z",
      "2015-05-06T07:08:09.000Z",
      new Date(Date.UTC(2001, 0, 1) + 99_999_999_999_000).toISOString(),
      "2001-01-01T00:00:00.000Z",
    ]);
  });
});

test("falls back to attributedBody when there is no text", () => {
  const body = "Your card MDEBIT2 was used.\nمبلغ 12.50";
  const messages: TestMessage[] = [
    { sender: "QNB", text: null, attributedBody: encodeAttributedBody(body) },
    { sender: "QNB", text: "", attributedBody: encodeAttributedBody("from the blob") },
    { sender: "QNB", text: "from the column", attributedBody: encodeAttributedBody("ignored") },
    { sender: "QNB", text: null, attributedBody: Uint8Array.of(1, 2, 3, 4) },
    { sender: "QNB", text: null, attributedBody: encodeAttributedBody("") },
    { sender: "QNB", text: null },
    { sender: "QNB", text: "" },
  ];
  withMessages(messages, (db) => {
    const read = readMessages(db, { senderKeys: ["qnb"], afterRowId: 0 });
    expect(read.map((m) => m.text)).toEqual([
      body,
      "from the blob",
      "from the column",
      null,
      null,
      null,
      null,
    ]);
  });
});

test("reads by guid in ROWID order and leaves out guids that are gone", () => {
  const messages: TestMessage[] = [
    { sender: "QNB", text: "a", guid: "A" },
    { sender: "OTHERBANK", text: "b", guid: "B" },
    { sender: "QNB", text: null, guid: "C", attributedBody: encodeAttributedBody("c") },
  ];
  withMessages(messages, (db) => {
    const read = readByGuids(db, ["C", "GONE", "B", "C", "A"]);
    expect(read.map((m) => [m.rowId, m.guid, m.sender, m.text])).toEqual([
      [1, "A", "QNB", "a"],
      [2, "B", "OTHERBANK", "b"],
      [3, "C", "QNB", "c"],
    ]);
    expect(readByGuids(db, [])).toEqual([]);
    expect(readByGuids(db, ["GONE"])).toEqual([]);
  });
});

test("reads more guids than one query holds", () => {
  const messages = Array.from({ length: 1203 }, (_, i) => ({ sender: "QNB", text: `m${i + 1}` }));
  withMessages(messages, (db) => {
    const guids = messages.map((_, i) => `guid-${i + 1}`).reverse();
    const read = readByGuids(db, guids);
    expect(read).toHaveLength(1203);
    expect(read.map((m) => m.rowId)).toEqual(messages.map((_, i) => i + 1));
    expect(read.at(-1)?.text).toBe("m1203");
  });
});

test("sees messages that arrive after the database was opened", () => {
  const path = join(dir, "arriving.db");
  createMessagesDb(path, [{ sender: "QNB", text: "first" }]);
  const db = openMessages(path);
  try {
    expect(readMessages(db, { senderKeys: ["qnb"], afterRowId: 0 })).toHaveLength(1);
    const [added] = addMessages(path, [{ sender: "QNB", text: "second" }]);
    expect(added?.rowId).toBe(2);
    const read = readMessages(db, { senderKeys: ["qnb"], afterRowId: 1 });
    expect(read.map((m) => m.text)).toEqual(["second"]);
  } finally {
    db.close();
  }
});

test("opens the database read-only", () => {
  withMessages([{ sender: "QNB", text: "a" }], (db) => {
    expect(() => db.run("DELETE FROM message")).toThrow();
    expect(readMessages(db, { senderKeys: ["qnb"], afterRowId: 0 })).toHaveLength(1);
  });
});

test("throws MessagesNotFoundError when there is no database", () => {
  const missing = join(dir, "nowhere", "chat.db");
  expect(() => openMessages(missing)).toThrow(MessagesNotFoundError);
  try {
    openMessages(missing);
  } catch (error) {
    expect(error).not.toBeInstanceOf(MessagesPermissionError);
    expect((error as Error).name).toBe("MessagesNotFoundError");
    expect((error as Error).message).toContain(missing);
  }
});

// Root reads any file, so the permission cannot be taken away from it.
test.skipIf(process.getuid?.() === 0)(
  "throws MessagesPermissionError when the database cannot be read",
  () => {
    const path = join(dir, "forbidden.db");
    createMessagesDb(path, [{ sender: "QNB", text: "a" }]);
    chmodSync(path, 0o000);
    try {
      expect(() => openMessages(path)).toThrow(MessagesPermissionError);
      try {
        openMessages(path);
      } catch (error) {
        expect((error as Error).name).toBe("MessagesPermissionError");
        expect((error as Error).message).toContain(path);
      }
    } finally {
      chmodSync(path, 0o600);
    }
  },
);

test.skipIf(process.getuid?.() === 0)(
  "throws MessagesPermissionError when the write-ahead log cannot be read",
  () => {
    const path = join(dir, "forbidden-wal.db");
    createMessagesDb(path, [{ sender: "QNB", text: "a" }]);
    // An open writer, as Messages is, keeps the -wal and -shm files in place.
    const writer = new Database(path, { readwrite: true });
    try {
      writer.run("INSERT INTO handle (id, service) VALUES ('CBQ', 'SMS')");
      chmodSync(`${path}-wal`, 0o000);
      chmodSync(`${path}-shm`, 0o000);
      expect(() => openMessages(path)).toThrow(MessagesPermissionError);
    } finally {
      chmodSync(`${path}-wal`, 0o600);
      chmodSync(`${path}-shm`, 0o600);
      writer.close();
    }
  },
);

test("throws SQLite's own error for a file that is not a database", () => {
  const path = join(dir, "notes.db");
  writeFileSync(path, "not a database ".repeat(100));
  try {
    openMessages(path);
    throw new Error("openMessages did not throw");
  } catch (error) {
    expect(error).not.toBeInstanceOf(MessagesPermissionError);
    expect(error).not.toBeInstanceOf(MessagesNotFoundError);
    expect((error as { code?: string }).code).toBe("SQLITE_NOTADB");
  }
});
