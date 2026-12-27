// `passbook status` and `passbook unmatched`, run as child processes in a temporary home.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { collect } from "../src/collect/index.ts";
import { migrate, openLedger, setMeta, startRun } from "../src/ledger/index.ts";
import { builtinPacks } from "../src/packs/builtin.ts";
import { ledgerContents, type TestHome, testHome } from "./helpers/home.ts";
import { createMessagesDb } from "./helpers/messages-db.ts";

/** How `status` lists the built-in packs. A new bank should not break these tests. */
const BUILTIN = Object.keys(builtinPacks)
  .sort()
  .map((id) => `${id} (N templates)`)
  .join(", ");

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

let home: TestHome;
beforeEach(() => {
  home = testHome();
});
afterEach(() => home.cleanup());

async function passbook(...args: string[]) {
  const child = Bun.spawn([process.execPath, CLI, ...args], {
    env: home.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

const collectAt = (time: string) =>
  collect({ paths: home.paths, now: () => new Date(`2025-01-02T${time}Z`) });

const failure = (problem: string) => ({ stdout: "", stderr: `passbook: ${problem}\n`, code: 1 });

const MESSAGES = [
  { sender: "QNB", text: "Offer 12 for you: win a prize" },
  { sender: "QNB", text: "Offer 99 for you: win a car\r\n\r\nReply \x1b[2JSTOP" },
  { sender: "QNB", text: "Visit us today" },
  { sender: "QNB", text: null },
  { sender: "CB SMS", text: "Season's greetings" },
];

describe("status", () => {
  test("prints the facts of get_status", async () => {
    createMessagesDb(home.paths.messagesDb, MESSAGES);
    await collectAt("09:00:00");
    const { stdout, stderr, code } = await passbook("status");
    expect({ stderr, code }).toEqual({ stderr: "", code: 0 });
    expect(
      stdout.replace(/\d+ templates/g, "N templates").replace(BUILTIN, "<built-in packs>"),
    ).toBe(
      `Last message        2025-01-01T12:04:00+03:00
Last run            2025-01-02T12:00:00+03:00, ok, 5 new: 0 matched, 0 ignored, 5 unmatched, 0 rejected
Messages            0 matched, 0 ignored, 5 unmatched, 0 rejected
Unknown wordings    4
Accounts            0
Transactions        0
Without an account  0
Gaps                0
Packs               <built-in packs>
Timezone            Asia/Qatar
`,
    );
  });

  test("names each pack it skipped and why", async () => {
    createMessagesDb(home.paths.messagesDb, []);
    home.writePack("dunebank", "id: dunebank\n");
    await collectAt("09:00:00");
    expect((await passbook("status")).stdout).toContain(
      "\nSkipped pack        dunebank: name is missing\n",
    );
  });

  test("shows a last run that failed, had nothing to do or did not finish", async () => {
    const lastRun = async () => (await passbook("status")).stdout.match(/^Last run +(.*)$/m)?.[1];
    await collectAt("09:00:00");
    expect(await lastRun()).toBe("2025-01-02T12:00:00+03:00, failed with MessagesNotFoundError");
    createMessagesDb(home.paths.messagesDb, []);
    await collectAt("10:00:00");
    expect(await lastRun()).toBe("2025-01-02T13:00:00+03:00, ok, 0 new");
    const db = openLedger(home.paths.ledgerDb);
    startRun(db, "2025-01-02T11:00:00.000Z");
    db.close();
    expect(await lastRun()).toBe("2025-01-02T14:00:00+03:00, not finished");
  });

  test("says what to do about a ledger it cannot use", async () => {
    const { ledgerDb } = home.paths;
    expect(await passbook("status")).toEqual(
      failure(
        `there is no ledger at ${ledgerDb} yet. Run \`passbook setup\`, or \`passbook collect\` ` +
          "once, then try again",
      ),
    );
    const db = openLedger(ledgerDb);
    // The SQLite in macOS cannot read a ledger with no tables yet. Others find it outdated.
    const empty = await passbook("status");
    expect(empty).toMatchObject({ stdout: "", code: 1 });
    expect(empty.stderr).toMatch(/^passbook: [^\n]+Run `passbook collect` once[^\n]+try again\n$/);
    migrate(db);
    setMeta(db, "schema_version", "0");
    const outdated = await passbook("status");
    expect(outdated.stderr).toMatch(
      /^passbook: the ledger is from an older passbook [^\n]+Run `passbook collect` once[^\n]+\n$/,
    );
    setMeta(db, "schema_version", "999");
    db.close();
    const tooNew = await passbook("status");
    expect(tooNew.stderr).toMatch(
      /^passbook: the ledger was written by a newer passbook \(schema 999[^\n]+Upgrade passbook[^\n]+\n$/,
    );
    expect(await passbook("status", "--all")).toEqual(failure("usage: passbook status"));
  });
});

describe("unmatched", () => {
  test("prints counts by sender and no text", async () => {
    createMessagesDb(home.paths.messagesDb, MESSAGES);
    await collectAt("09:00:00");
    expect(await passbook("unmatched")).toEqual({
      stdout: "QNB: 4 messages\nCB SMS: 1 message\n",
      stderr: "",
      code: 0,
    });
  });

  test("--show prints the texts by sender and first words, and writes nothing", async () => {
    createMessagesDb(home.paths.messagesDb, MESSAGES);
    await collectAt("09:00:00");
    // Bun keeps a cache in the home directory when it runs from source, and SQLite's own
    // -wal and -shm files come and go with a reader on some platforms.
    const files = () =>
      readdirSync(home.dir, { recursive: true, encoding: "utf8" })
        .filter((path) => !/^(Library|\.bun)|-(wal|shm)$/.test(path))
        .sort();
    const before = { files: files(), ledger: ledgerContents(home.paths.ledgerDb) };
    const messagesBefore = readFileSync(home.paths.messagesDb);
    const result = await passbook("unmatched", "--show");
    expect(result).toEqual({
      stdout: `QNB: 4 messages

  2 messages like "Offer 12 for you: win"

    2025-01-01T12:00:00+03:00
    Offer 12 for you: win a prize

    2025-01-01T12:01:00+03:00
    Offer 99 for you: win a car

    Reply [2JSTOP

  1 message like "Visit us today"

    2025-01-01T12:02:00+03:00
    Visit us today

  1 message deleted from Messages or without readable text

CB SMS: 1 message

  1 message like "Season's greetings"

    2025-01-01T12:04:00+03:00
    Season's greetings
`,
      stderr: "",
      code: 0,
    });
    expect({ files: files(), ledger: ledgerContents(home.paths.ledgerDb) }).toEqual(before);
    expect(readFileSync(home.paths.messagesDb)).toEqual(messagesBefore);
  });

  test("handles nothing to show and failures in one line", async () => {
    expect((await passbook("unmatched")).stderr).toMatch(/^passbook: there is no ledger at .*\n$/);
    createMessagesDb(home.paths.messagesDb, []);
    await collectAt("09:00:00");
    for (const args of [[], ["--show"]]) {
      const none = { stdout: "No unmatched messages\n", stderr: "", code: 0 };
      expect(await passbook("unmatched", ...args)).toEqual(none);
    }
    expect(await passbook("unmatched", "--all")).toEqual(
      failure("usage: passbook unmatched [--show]"),
    );
  });
});
