import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ledgerContents, type TestHome, testHome } from "../../test/helpers/home.ts";
import { addMessages, createMessagesDb } from "../../test/helpers/messages-db.ts";
import * as deriveModule from "../derive/index.ts";
import { getMeta, listMessages, openLedger, recordedPacks } from "../ledger/index.ts";
import { ledgerStatus } from "../ledger/queries.ts";
import { collect } from "./index.ts";
import { takeLock } from "./lock.ts";

// A made-up bank. Tests edit the pack to change what it recognises.
const PAID =
  '{ id: paid, kind: purchase, text: "Paid {amount:money} at {merchant:text}. Balance {balance:money}" }';
const OTP = '{ id: otp, kind: ignore, text: "Your code is {_:digits}" }';
const GOT = '{ id: got, kind: credit, text: "Got {amount:money}" }';

const pack = (templates: string[], senders = "SBX", id = "sbx") => `
id: ${id}
name: Sandbox Bank
country: QA
currency: QAR
timezone: Asia/Qatar
senders: [${senders}]
templates:
${templates.map((template) => `  - ${template}`).join("\n")}
`;

const sms = (text: string | null, extra = {}) => ({ sender: "SBX", text, ...extra });
const PAID_TEXT = "Paid 12.50 at Zebra Cafe. Balance 100.00";

let home: TestHome;
beforeEach(() => {
  home = testHome();
  home.writePack("sbx", pack([PAID, OTP]));
});
afterEach(() => home.cleanup());

const run = (rebuild = false) => collect({ paths: home.paths, rebuild });

function read<T>(query: (db: Database) => T): T {
  const db = openLedger(home.paths.ledgerDb);
  try {
    return query(db);
  } finally {
    db.close();
  }
}
const messages = () => read((db) => listMessages(db));
const outcomes = () => Object.fromEntries(messages().map((row) => [row.guid, row.outcome]));
const transactionCount = () => read((db) => ledgerStatus(db).transactions);
const runCount = () =>
  read((db) => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM runs").get()?.n);

describe("a run", () => {
  test("stores each outcome, and text only for a match", async () => {
    createMessagesDb(home.paths.messagesDb, [
      sms(PAID_TEXT),
      sms("Your code is 991122"),
      sms("Hello there"),
      sms("Paid 1.00 at Shop https://bad.example. Balance 2.00"),
      sms(null),
      { sender: "Friend", text: PAID_TEXT },
    ]);
    const times = ["2025-02-01T00:00:00.000Z", "2025-02-01T00:00:01.000Z"];
    const result = await collect({ paths: home.paths, now: () => new Date(times.shift() ?? 0) });
    expect(result).toEqual({
      ok: true,
      error: null,
      problem: null,
      skipped: false,
      reparsed: 0,
      skippedPacks: [],
      startedAt: "2025-02-01T00:00:00.000Z",
      finishedAt: "2025-02-01T00:00:01.000Z",
      seen: 5,
      matched: 1,
      ignored: 1,
      unmatched: 2,
      rejected: 1,
    });
    expect(outcomes()).toEqual({
      "guid-1": "matched",
      "guid-2": "ignored",
      "guid-3": "unmatched",
      "guid-4": "rejected",
      "guid-5": "unmatched",
    });
    expect(messages().map((row) => row.rawText)).toEqual([PAID_TEXT, null, null, null, null]);
    expect(read((db) => ledgerStatus(db)).lastRun).toMatchObject({ ok: true, seen: 5, matched: 1 });
    expect(transactionCount()).toBe(1);
    expect(statSync(home.paths.dataDir).mode & 0o777).toBe(0o700);
  });

  test("with nothing new changes only the runs table", async () => {
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT), sms("Hello")]);
    await run();
    const before = ledgerContents(home.paths.ledgerDb);
    const changes = () => read((db) => db.query("SELECT * FROM changes").all());
    const changed = changes();
    expect(changed).toHaveLength(1);
    expect(await run()).toMatchObject({ ok: true, seen: 0, reparsed: 0 });
    expect(ledgerContents(home.paths.ledgerDb)).toEqual(before);
    expect(await run(true)).toMatchObject({ ok: true, seen: 0, reparsed: 0 });
    expect(ledgerContents(home.paths.ledgerDb)).toEqual(before);
    expect(runCount()).toBe(3);
    expect(changes()).toEqual(changed);
  });

  test("picks up only what arrived since the last one", async () => {
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT)]);
    await run();
    addMessages(home.paths.messagesDb, [sms("Paid 1.00 at Shop. Balance 99.00")]);
    expect(await run()).toMatchObject({ seen: 1, matched: 1 });
    expect(transactionCount()).toBe(2);
  });

  test("records the loaded packs", async () => {
    createMessagesDb(home.paths.messagesDb, []);
    await run();
    const packs = JSON.parse(read((db) => getMeta(db, "packs")) ?? "null");
    expect(packs).toContainEqual({ id: "sbx", name: "Sandbox Bank", templates: 2 });
  });
});

describe("since", () => {
  // Midnight on 10 March in Qatar is 21:00 UTC the day before.
  const beforeMidnight = new Date("2025-03-09T20:59:59Z");
  const midnight = new Date("2025-03-09T21:00:00Z");
  const since = (date: string) => home.writeConfig(`[banks.sbx]\nsince = "${date}"\n`);

  beforeEach(() => {
    createMessagesDb(home.paths.messagesDb, [
      sms(PAID_TEXT, { receivedAt: beforeMidnight }),
      sms(PAID_TEXT, { receivedAt: midnight }),
    ]);
  });

  test("is a date in the config's timezone", async () => {
    since("2025-03-10");
    expect(await run()).toMatchObject({ seen: 1 });
    expect(Object.keys(outcomes())).toEqual(["guid-2"]);
  });

  test("moved earlier brings in messages below the cursor", async () => {
    since("2025-03-10");
    await run();
    since("2025-03-09");
    expect(await run()).toMatchObject({ seen: 1 });
    expect(transactionCount()).toBe(2);
  });

  test("moved later hides older transactions and keeps their messages", async () => {
    await run();
    expect(transactionCount()).toBe(2);
    since("2025-03-10");
    await run();
    expect(transactionCount()).toBe(1);
    expect(messages()).toHaveLength(2);
  });
});

describe("a pack change", () => {
  beforeEach(async () => {
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT), sms("Got 5.00"), sms("Hello")]);
    await run();
  });

  test("gives a row that now matches its text and event", async () => {
    home.writePack("sbx", pack([PAID, OTP, GOT]));
    expect(await run()).toMatchObject({ seen: 0, reparsed: 1 });
    const row = messages().find((m) => m.guid === "guid-2");
    expect(row).toMatchObject({ outcome: "matched", templateId: "got", rawText: "Got 5.00" });
    expect(row?.parsed?.amountMinor).toBe(500);
    expect(transactionCount()).toBe(2);
  });

  test("takes the text from a row that no longer matches, and from the files", async () => {
    home.writePack("sbx", pack([OTP]));
    expect(await run()).toMatchObject({ reparsed: 1 });
    // Before anything else opens the ledger, which could tidy its files.
    for (const file of readdirSync(home.paths.dataDir)) {
      expect(readFileSync(join(home.paths.dataDir, file)).includes("Zebra Cafe")).toBe(false);
    }
    expect(messages().map((m) => [m.outcome, m.rawText, m.parsed])).toEqual(
      Array(3).fill(["unmatched", null, null]),
    );
    expect(transactionCount()).toBe(0);
  });

  test("parses a match from stored text after Messages deleted it, and leaves the rest", async () => {
    createMessagesDb(home.paths.messagesDb, []);
    home.writePack("sbx", pack([PAID.replace("id: paid", "id: bought"), GOT]));
    expect(await run()).toMatchObject({ ok: true, reparsed: 1 });
    expect(messages().map((m) => [m.outcome, m.templateId])).toEqual([
      ["matched", "bought"],
      ["unmatched", null],
      ["unmatched", null],
    ]);
    expect(transactionCount()).toBe(1);
  });

  test("that adds a sender or a pack brings in messages below the cursor", async () => {
    createMessagesDb(
      home.paths.messagesDb,
      [
        { sender: "SBX2", text: PAID_TEXT },
        { sender: "OTHER", text: PAID_TEXT },
        sms(PAID_TEXT),
      ].map((message, i) => ({ ...message, guid: `new-${i}` })),
    );
    // The cursor is 3, so nothing here is new to a plain run.
    expect(await run()).toMatchObject({ seen: 0 });
    home.writePack("sbx", pack([PAID], "SBX, SBX2"));
    expect(await run()).toMatchObject({ seen: 2 });
    home.writePack("other", pack([PAID], "OTHER", "other"));
    expect(await run()).toMatchObject({ seen: 1 });
  });
});

describe("a matched message that no longer matches", () => {
  const gone = pack([OTP]);
  beforeEach(async () => {
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT)]);
    await run();
  });

  test("keeps its text and event when Messages no longer has it", async () => {
    const before = messages();
    createMessagesDb(home.paths.messagesDb, []);
    home.writePack("sbx", gone);
    expect(await run()).toMatchObject({ ok: true, reparsed: 0 });
    expect(messages()).toEqual(before);
    expect(transactionCount()).toBe(1);
  });

  test("keeps them when Messages has the row and no text", async () => {
    const before = messages();
    createMessagesDb(home.paths.messagesDb, [sms(null)]);
    home.writePack("sbx", gone);
    await run();
    expect(messages()).toEqual(before);
  });

  test("keeps the account's currency and labels when its pack is gone too", async () => {
    const dinars = pack([PAID]).replace("currency: QAR", "currency: KWD");
    createMessagesDb(home.paths.messagesDb, [{ sender: "DNR", text: PAID_TEXT }]);
    home.writePack("dnr", dinars.replace("id: sbx", "id: dnr").replace("[SBX]", "[DNR]"));
    home.writeConfig('[banks.dnr]\ndefault_account = "MAIN1"\n');
    // The guid is taken by the message of the first pack.
    read((db) => db.run("DELETE FROM messages"));
    await run();
    const before = ledgerContents(home.paths.ledgerDb).transactions;
    expect(before).toMatchObject([{ currency: "KWD", amount_minor: 12500, balance_minor: 100000 }]);
    createMessagesDb(home.paths.messagesDb, []);
    rmSync(join(home.paths.configDir, "packs", "dnr"), { recursive: true });
    await run();
    expect(ledgerContents(home.paths.ledgerDb).transactions).toEqual(before);
  });

  test("still loses its text when a template now ignores it or it holds a link", async () => {
    createMessagesDb(home.paths.messagesDb, []);
    home.writePack(
      "sbx",
      pack(['{ id: notice, kind: ignore, text: "Paid {_:money} at {_:text}. Balance {_:money}" }']),
    );
    expect(await run()).toMatchObject({ reparsed: 1 });
    expect(messages()).toMatchObject([{ outcome: "ignored", rawText: null, parsed: null }]);
  });
});

describe("a local pack that does not load", () => {
  const OTHER = { sender: "OTHER", text: PAID_TEXT };
  const BROKEN = "id: sbx\nname: Sandbox Bank\n";
  const skippedPacks = [{ dir: "sbx", error: "pack sbx: country is missing" }];

  beforeEach(async () => {
    home.writePack("other", pack([PAID], "OTHER", "other"));
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT), sms("Hello"), OTHER]);
    await run();
    expect(transactionCount()).toBe(2);
  });

  test("is skipped and reported, and its stored messages keep their text", async () => {
    const before = ledgerContents(home.paths.ledgerDb);
    home.writePack("sbx", BROKEN);
    addMessages(home.paths.messagesDb, [
      { sender: "OTHER", text: "Paid 1.00 at Shop. Balance 99.00" },
      sms("Paid 2.00 at Shop. Balance 98.00"),
    ]);
    expect(await run()).toMatchObject({ ok: true, seen: 1, matched: 1, reparsed: 0, skippedPacks });
    const after = ledgerContents(home.paths.ledgerDb);
    expect(after.messages).toEqual(expect.arrayContaining(before.messages ?? []));
    expect(after.transactions).toEqual(
      expect.arrayContaining(
        (before.transactions ?? []).map((row) => expect.objectContaining({ ...(row as object) })),
      ),
    );
    expect(transactionCount()).toBe(3);
    expect(read((db) => recordedPacks(db)).skipped).toEqual(skippedPacks);

    // A forced rebuild, and a second run, keep them as well.
    expect(await run(true)).toMatchObject({ ok: true, reparsed: 0 });
    expect(ledgerContents(home.paths.ledgerDb)).toEqual(after);

    // Once the pack loads again, so does the message that waited for it.
    home.writePack("sbx", pack([PAID, OTP]));
    expect(await run()).toMatchObject({ seen: 1, matched: 1, skippedPacks: [] });
    expect(transactionCount()).toBe(4);
    expect(read((db) => recordedPacks(db)).skipped).toEqual([]);
  });

  test("is known by its directory when its file cannot be read at all", async () => {
    const before = messages();
    for (const text of ["id: [sbx", "- not a pack", ""]) {
      home.writePack("sbx", text);
      expect((await run()).skippedPacks.map(({ dir }) => dir)).toEqual(["sbx"]);
      expect(messages()).toEqual(before);
    }
  });

  test("loses its messages' text once it is deleted, as any deleted pack does", async () => {
    home.writePack("sbx", BROKEN);
    await run();
    rmSync(join(home.paths.configDir, "packs", "sbx"), { recursive: true });
    await run();
    expect(messages().find((row) => row.guid === "guid-1")?.rawText).toBeNull();
  });

  test("leaves the built-in pack with its id at work, and its stored messages alone", async () => {
    // A private QNB pack that knows one more wording.
    home.writePack("qnb", pack([PAID], "QNB", "qnb"));
    addMessages(home.paths.messagesDb, [{ sender: "QNB", text: PAID_TEXT }]);
    await run();
    const stored = () => messages().find((row) => row.sender === "QNB");
    const before = stored();
    expect(before?.outcome).toBe("matched");
    home.writePack("qnb", "id: qnb\n");
    expect(await run()).toMatchObject({ ok: true, reparsed: 0 });
    expect(stored()).toEqual(before);
    expect(read((db) => recordedPacks(db)).loaded.map(({ id }) => id)).toContain("qnb");
  });
});

test("--rebuild parses again without a pack change", async () => {
  createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT), sms("Hello")]);
  await run();
  const good = ledgerContents(home.paths.ledgerDb);
  read((db) => {
    db.run("UPDATE messages SET template_id = 'stale' WHERE guid = 'guid-1'");
    db.run("DELETE FROM messages WHERE guid = 'guid-2'");
  });
  expect(await run()).toMatchObject({ seen: 0, reparsed: 0 });
  expect(await run(true)).toMatchObject({ seen: 1, reparsed: 1 });
  expect(ledgerContents(home.paths.ledgerDb)).toEqual(good);
});

describe("a failed run", () => {
  test("without Messages is recorded and leaves the tables alone", async () => {
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT)]);
    await run();
    const before = ledgerContents(home.paths.ledgerDb);
    home.writePack("sbx", pack([OTP]));
    for (const suffix of ["", "-wal", "-shm"])
      rmSync(home.paths.messagesDb + suffix, { force: true });
    expect(await run()).toMatchObject({ ok: false, error: "MessagesNotFoundError", seen: 0 });
    expect(ledgerContents(home.paths.ledgerDb)).toEqual(before);
    expect(read((db) => ledgerStatus(db)).lastRun).toMatchObject({
      ok: false,
      error: "MessagesNotFoundError",
    });
  });

  test.skipIf(process.getuid?.() === 0)("without permission says to grant access", async () => {
    createMessagesDb(home.paths.messagesDb, []);
    chmodSync(home.paths.messagesDb, 0);
    const result = await run();
    expect(result).toMatchObject({ ok: false, error: "MessagesPermissionError" });
    expect(result.problem).toContain(`Grant Full Disk Access to ${process.execPath}`);
  });

  test("for a bad config is recorded, and names the key", async () => {
    createMessagesDb(home.paths.messagesDb, []);
    home.writeConfig('timezone = "Mars/Olympus"\n');
    const config = await run();
    expect(config).toMatchObject({ ok: false, error: "ConfigError" });
    expect(config.problem).toContain("timezone");
  });

  test("part way through stores nothing, quotes nothing, and the next one catches up", async () => {
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT)]);
    const broken = spyOn(deriveModule, "derive").mockImplementation(() => {
      throw new TypeError(`cannot read ${PAID_TEXT}`);
    });
    const failed = await run();
    broken.mockRestore();
    expect(failed).toMatchObject({ ok: false, error: "TypeError", seen: 0 });
    expect(failed.problem).not.toContain("Zebra");
    expect(messages()).toEqual([]);
    expect(read((db) => getMeta(db, "cursor_rowid"))).toBeNull();
    expect(await run()).toMatchObject({ ok: true, seen: 1 });
  });
});

describe("overlapping runs", () => {
  const lockPath = () => join(home.paths.dataDir, "collect.lock");

  test("the second does nothing, not even a runs row", async () => {
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT)]);
    const release = takeLock(lockPath());
    expect(release).not.toBeNull();
    expect(await run()).toMatchObject({ ok: true, skipped: true, seen: 0 });
    expect(await Bun.file(home.paths.ledgerDb).exists()).toBe(false);
    release?.();
    expect(await run()).toMatchObject({ ok: true, skipped: false, seen: 1 });
  });

  test("started together, exactly one works", async () => {
    createMessagesDb(home.paths.messagesDb, [sms(PAID_TEXT)]);
    const results = await Promise.all([run(), run()]);
    expect(results.map((result) => result.skipped).sort()).toEqual([false, true]);
    expect(runCount()).toBe(1);
  });

  test("a killed process holds the lock until it dies and no longer", async () => {
    const script = `
      import { takeLock } from ${JSON.stringify(join(import.meta.dir, "lock.ts"))};
      globalThis.held = takeLock(${JSON.stringify(lockPath())});
      console.log(globalThis.held ? "held" : "busy");
      setInterval(() => {}, 1000);`;
    const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe" });
    const { value } = await child.stdout.getReader().read();
    expect(new TextDecoder().decode(value)).toBe("held\n");
    expect(takeLock(lockPath())).toBeNull();
    child.kill("SIGKILL");
    await child.exited;
    const release = takeLock(lockPath());
    expect(release).not.toBeNull();
    release?.();
  });
});
