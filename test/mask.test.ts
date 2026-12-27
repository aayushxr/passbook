// `passbook mask` from the command line down to the fixtures file, against a Messages
// database built for the test. Every message here is invented.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { labelsForSender, writeMaskedFixtures } from "../src/commands/mask.ts";
import { MessagesNotFoundError } from "../src/messages/index.ts";
import type { Pack } from "../src/types.ts";
import { createMessagesDb, encodeAttributedBody } from "./helpers/messages-db.ts";
import { seededRandom } from "./helpers/seeded-random.ts";

const REPO = join(import.meta.dir, "..");

const MERCHANTS = ["ZUBARA GROCERY", "Falcon Tea House", "DUNE PHARMACY", "Pearl Fuel Station"];
const AMOUNTS = ["7,724.00", "18.50", "301.75", "64.25"];
const PHONE = "44407777";

function purchase(index: number): string {
  return [
    "Your debit card has been used for a purchase, details:",
    `Card number: MDEBIT${index + 1}`,
    `Amount: QAR ${AMOUNTS[index]}`,
    `Location: ${MERCHANTS[index]}`,
    `In case the transaction is suspicious Please Call ${PHONE}.`,
  ].join("\n");
}

const PACK: Pack = {
  id: "testbank",
  name: "Test Bank",
  country: "QA",
  currency: "QAR",
  timezone: "Asia/Qatar",
  senders: ["testbank"],
  labels: [{ prefix: "MDEBIT", kind: "debit_card" }],
  templates: [],
  hash: "",
};

let dir: string;
let db: string;
let files = 0;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "passbook-mask-"));
  db = join(dir, "chat.db");
  createMessagesDb(db, [
    { sender: "TESTBANK", text: purchase(0) },
    { sender: "OTHERBANK", text: "Your statement for account 99887766 is ready" },
    { sender: "TESTBANK", text: purchase(1) },
    // Newer macOS keeps the body here and leaves `text` empty.
    { sender: "TESTBANK", text: null, attributedBody: encodeAttributedBody(purchase(2)) },
    { sender: "TESTBANK", text: null },
    { sender: "TESTBANK", text: purchase(3), isFromMe: true },
    { sender: "TESTBANK", text: "Dear Hamad Alpha, your cheque book 778812 is ready" },
    { sender: "TESTBANK", text: "Your one time code is 664812. Do not share it." },
    { sender: "TESTBANK", text: "Your one time code is 105533. Do not share it." },
  ]);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function outFile(): string {
  return join(dir, `fixtures-${++files}.json`);
}

/** Runs the command as a user would, with every path pointed into the temporary directory. */
function passbook(args: string[], messagesDb = db) {
  const result = Bun.spawnSync([process.execPath, join(REPO, "src", "cli.ts"), ...args], {
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      PASSBOOK_MESSAGES_DB: messagesDb,
      PASSBOOK_DATA_DIR: join(dir, "data"),
      PASSBOOK_CONFIG_DIR: join(dir, "config"),
    },
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function readFixtures(path: string): { id: string; sender: string; text: string }[] {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("writes masked fixtures for the sender and says what it skipped", () => {
  const out = outFile();
  const result = passbook(["mask", "--sender", "Test Bank", "--out", out]);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);

  const fixtures = readFixtures(out);
  expect(fixtures.map((fixture) => fixture.id)).toEqual(["m001", "m002", "m003"]);
  for (const fixture of fixtures) {
    expect(Object.keys(fixture)).toEqual(["id", "sender", "text"]);
    expect(fixture.sender).toBe("TESTBANK");
    expect(fixture.text).toMatch(
      /^Your debit card has been used for a purchase, details:\nCard number: \S+\nAmount: QAR [\d,.]+\nLocation: .+\nIn case the transaction is suspicious Please Call \d{8}\.$/,
    );
  }

  const written = readFileSync(out, "utf8");
  expect(written.endsWith("\n")).toBe(true);
  for (const secret of [PHONE, ...AMOUNTS, ...MERCHANTS, "Hamad", "778812", "664812", "99887766"]) {
    expect(written).not.toContain(secret);
  }

  expect(result.stdout).toContain(`Wrote 3 fixtures to ${out}, from 6 messages.`);
  expect(result.stdout).toContain("Skipped 2 groups with fewer than 3 messages.");
  expect(result.stdout).toContain("Read the file before you share it.");
  expect(result.stdout).toContain(
    "Kept these words: Your debit card has been used for a purchase details number",
  );
  // Words of skipped groups and replaced words are not among them.
  for (const text of ["Hamad", "code", "Falcon", PHONE]) {
    expect(result.stdout).not.toContain(text);
  }
});

test("--redact can be given more than once", () => {
  const out = outFile();
  const args = ["mask", "--sender", "testbank", "--out", out];
  const result = passbook([...args, "--redact", "debit", "--redact=Location"]);
  expect(result.exitCode).toBe(0);
  for (const { text } of readFixtures(out)) {
    expect(text).toMatch(/^Your [a-z]{5} card has been used/);
    expect(text).not.toMatch(/\bdebit\b|location/i);
  }
  expect(result.stdout).not.toContain("debit");
});

test("--min-count and --samples change what is written", () => {
  const out = outFile();
  const result = passbook([
    "mask",
    "--sender=testbank",
    `--out=${out}`,
    "--min-count",
    "2",
    "--samples",
    "1",
  ]);
  expect(result.exitCode).toBe(0);
  const fixtures = readFixtures(out);
  expect(fixtures).toHaveLength(2);
  expect(fixtures[1]?.text).toMatch(/^Your one time code is \d{6}\. Do not share it\.$/);
  expect(fixtures[1]?.text).not.toContain("664812");
  expect(fixtures[1]?.text).not.toContain("105533");
  expect(result.stdout).toContain("Wrote 2 fixtures");
  expect(result.stdout).toContain("Skipped 1 group with fewer than 2 messages.");
});

test("skips a local pack that does not load, and says so", () => {
  const packDir = join(dir, "config", "packs", "dunebank");
  mkdirSync(packDir, { recursive: true });
  writeFileSync(join(packDir, "pack.yaml"), "id: dunebank\n");
  const result = passbook(["mask", "--sender", "testbank", "--out", outFile()]);
  rmSync(packDir, { recursive: true });
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("passbook: skipped pack dunebank: name is missing\n");
});

test("fails with one line when an argument is missing or wrong", () => {
  const out = outFile();
  const cases: [string[], string][] = [
    [["mask", "--out", out], "--sender is required"],
    [["mask", "--sender", "testbank"], "--out is required"],
    [["mask", "--sender", "testbank", "--out"], "--out needs a value"],
    [["mask", "--sender", "testbank", "--out", out, "--min-count", "1"], "--min-count must be"],
    [["mask", "--sender", "testbank", "--out", out, "--samples", "0"], "--samples must be"],
    [["mask", "--sender", "testbank", "--out", out, "--samples", "2.5"], "--samples must be"],
    [["mask", "--sender", "testbank", "--out", out, "--redact", ""], "--redact needs a value"],
    [["mask", "--sender", "testbank", "--out", out, "--redact", " -"], "--redact must hold"],
    [["mask", "--sender", "a", "--sender", "b", "--out", out], "--sender is given twice"],
    [["mask", "--sender", "testbank", "--out", out, "--all"], 'unknown argument "--all"'],
  ];
  for (const [args, problem] of cases) {
    const result = passbook(args);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(problem);
    expect(result.stderr.trim().split("\n")).toHaveLength(1);
    expect(existsSync(out)).toBe(false);
  }
});

test("fails and writes nothing when Messages holds nothing from the sender", () => {
  const out = outFile();
  const result = passbook(["mask", "--sender", "NOBANK", "--out", out]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toBe('passbook: no messages from the sender "NOBANK"\n');
  expect(existsSync(out)).toBe(false);
});

test("fails with one line when there is no Messages database", () => {
  const out = outFile();
  const result = passbook(["mask", "--sender", "testbank", "--out", out], join(dir, "absent.db"));
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toStartWith("passbook: no Messages database at ");
  expect(result.stderr.trim().split("\n")).toHaveLength(1);
  expect(existsSync(out)).toBe(false);
  expect(() =>
    writeMaskedFixtures({
      messagesDb: join(dir, "absent.db"),
      sender: "testbank",
      out,
      minCount: 3,
      samples: 3,
      packs: [],
    }),
  ).toThrow(MessagesNotFoundError);
});

test("fails when the file cannot be written", () => {
  const out = join(dir, "no-such-directory", "fixtures.json");
  const result = passbook(["mask", "--sender", "testbank", "--out", out]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toStartWith("passbook: ");
  expect(result.stderr.trim().split("\n")).toHaveLength(1);
  expect(result.stderr).not.toContain("debit card");
});

test("keeps the labels of a pack that lists the sender", () => {
  const request = { messagesDb: db, sender: "TESTBANK", minCount: 3, samples: 3 };

  const withPack = outFile();
  const summary = writeMaskedFixtures({
    ...request,
    out: withPack,
    packs: [PACK],
    random: seededRandom(3),
  });
  expect(summary).toMatchObject({ messages: 6, fixtures: 3, skippedGroups: 2 });
  expect(
    readFixtures(withPack).map((fixture) => /Card number: (\S+)/.exec(fixture.text)?.[1]),
  ).toEqual(["MDEBIT1", "MDEBIT2", "MDEBIT3"]);

  const otherPack = outFile();
  writeMaskedFixtures({
    ...request,
    out: otherPack,
    packs: [{ ...PACK, senders: ["otherbank"] }],
    random: seededRandom(3),
  });
  const cards = readFixtures(otherPack).map(
    (fixture) => /Card number: (\S+)/.exec(fixture.text)?.[1] ?? "",
  );
  expect(cards.every((card) => /^MDEBIT\d$/.test(card))).toBe(true);
  expect(cards).not.toEqual(["MDEBIT1", "MDEBIT2", "MDEBIT3"]);
});

test("labelsForSender gathers the labels of every pack that lists the sender key", () => {
  const second: Pack = {
    ...PACK,
    id: "testbank-cards",
    labels: [{ prefix: "VISA", kind: "credit_card" }],
  };
  const other: Pack = { ...PACK, id: "other", senders: ["otherbank"] };
  expect(labelsForSender([PACK, second, other], "testbank")).toEqual([
    { prefix: "MDEBIT", kind: "debit_card" },
    { prefix: "VISA", kind: "credit_card" },
  ]);
  expect(labelsForSender([PACK], "nobank")).toEqual([]);
  expect(labelsForSender([], "testbank")).toEqual([]);
});
