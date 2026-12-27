import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testPack } from "./index.ts";

// A made-up bank. `wide` overlaps `greeting` on purpose.
const PACK = `
id: sbx
name: Sandbox Bank
country: QA
currency: QAR
timezone: Asia/Qatar
senders: [SBX]
labels:
  - { prefix: DEBIT, kind: debit_card }
templates:
  - id: purchase
    kind: purchase
    text: "Card {card:label} paid {currency:currency} {amount:money} at {merchant:text}. Balance {balance:money}"
  - id: otp
    kind: ignore
    text: "Your code is {_:digits}"
  - id: greeting
    kind: ignore
    text: "Hello {_:word}"
  - id: wide
    kind: ignore
    text: "Hello {_:text}"
`;

type Fixture = Record<string, unknown>;

const purchase: Fixture = {
  id: "f1",
  sender: "SBX",
  text: "Card DEBIT2 paid QAR 12.50 at CORNER SHOP. Balance 74",
  expect: {
    outcome: "matched",
    template: "purchase",
    fields: {
      card: "DEBIT2",
      currency: "QAR",
      amount: 1250,
      merchant: "CORNER SHOP",
      balance: 7400,
    },
  },
};
const otp: Fixture = {
  id: "f2",
  sender: "sbx",
  text: "Your code is 123456",
  expect: { outcome: "ignored", template: "otp" },
};
const greeting: Fixture = {
  id: "f3",
  sender: "SBX",
  text: "Hello  to you",
  expect: { outcome: "ignored", template: "wide" },
};
const unknown: Fixture = {
  id: "f4",
  sender: "SBX",
  text: "Visit our new branch",
  expect: { outcome: "unmatched" },
};
const link: Fixture = {
  id: "f5",
  sender: "SBX",
  text: "Your code is 1 https://sbx.example",
  expect: { outcome: "rejected" },
};
const noText: Fixture = { id: "f6", sender: "SBX", text: null, expect: { outcome: "unmatched" } };
/** Reaches `greeting`, which `wide` matches too. */
const overlap: Fixture = {
  id: "f7",
  sender: "SBX",
  text: "Hello you",
  expect: { outcome: "ignored", template: "greeting" },
};

const passing = [purchase, otp, greeting, unknown, link, noText];

let root: string;
let count = 0;

/** Writes a pack directory and runs it. */
async function run(fixtures: unknown, pack: string | null = PACK) {
  const dir = join(root, `pack-${count++}`);
  await mkdir(dir, { recursive: true });
  if (pack !== null) await Bun.write(join(dir, "pack.yaml"), pack);
  if (fixtures !== undefined) {
    const text = typeof fixtures === "string" ? fixtures : JSON.stringify(fixtures);
    await Bun.write(join(dir, "fixtures.json"), text);
  }
  return { dir, ...(await testPack(dir)) };
}

/** The failures of one fixture run beside the passing ones, without the overlap noise. */
async function failuresOf(fixture: Fixture): Promise<string[]> {
  const { failures } = await run([...passing, overlap, fixture]);
  return failures.filter((line) => !line.startsWith("f7: matches more than one template"));
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "passbook-fixtures-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

test("fixtures that agree with the pack pass, once every template is exercised", async () => {
  const { fixtures, failures } = await run(passing);
  expect(fixtures).toBe(6);
  expect(failures).toEqual(["template greeting: no fixture exercises it"]);
});

test("a fixture that matches two templates fails", async () => {
  const { fixtures, failures } = await run([...passing, overlap]);
  expect(fixtures).toBe(7);
  expect(failures).toEqual(["f7: matches more than one template: greeting, wide"]);
});

test("a fixture with no expect fails", async () => {
  const { expect: _expect, ...bare } = purchase;
  expect(await failuresOf({ ...bare, id: "g1" })).toEqual(["g1: no expect yet"]);
  expect(await failuresOf({ ...bare, id: "g1", expect: {} })).toEqual(["g1: no expect yet"]);
});

test("the wrong outcome fails", async () => {
  expect(
    await failuresOf({ ...unknown, id: "g1", expect: { outcome: "ignored", template: "otp" } }),
  ).toEqual(["g1: expected ignored by otp, got unmatched"]);
  expect(await failuresOf({ ...otp, id: "g1", expect: { outcome: "unmatched" } })).toEqual([
    "g1: expected unmatched, got ignored by otp",
  ]);
  expect(await failuresOf({ ...link, id: "g1", expect: { outcome: "unmatched" } })).toEqual([
    "g1: expected unmatched, got rejected for a link",
  ]);
});

test("the wrong template fails", async () => {
  expect(
    await failuresOf({ ...otp, id: "g1", expect: { outcome: "ignored", template: "greeting" } }),
  ).toEqual(["g1: expected ignored by greeting, got ignored by otp"]);
});

test("fields that differ fail, one phrase per field", async () => {
  const fields = {
    card: "DEBIT2",
    currency: "QAR",
    amount: 125,
    merchant: "CORNER SHOP",
    pending: true,
  };
  expect(
    await failuresOf({ ...purchase, id: "g1", expect: { ...(purchase.expect as object), fields } }),
  ).toEqual([
    "g1: fields differ: amount expected 125, got 1250; pending expected true, not given; balance not expected, got 7400",
  ]);
});

test("an expect that is not one of the four shapes fails", async () => {
  const bad = (expected: unknown) => failuresOf({ ...otp, id: "g1", expect: expected });
  expect(await bad({ outcome: "matched", template: "otp" })).toEqual([
    "g1: expect.fields must list the fields",
  ]);
  expect(await bad({ outcome: "ignored" })).toEqual(["g1: expect.template must name a template"]);
  expect(await bad({ outcome: "skipped" })).toEqual([
    "g1: expect.outcome must be matched, ignored, unmatched or rejected",
  ]);
  expect(await bad({ outcome: "unmatched", template: "otp" })).toEqual([
    "g1: expect.template does not belong with unmatched",
  ]);
  expect(await bad({ outcome: "ignored", template: "otp", fields: {} })).toEqual([
    "g1: expect.fields does not belong with ignored",
  ]);
  expect(await bad({ outcome: "ignored", template: "otp", note: "x" })).toEqual([
    "g1: expect has an unknown key note",
  ]);
});

test("a fixture from a sender the pack does not claim fails", async () => {
  expect(await failuresOf({ ...otp, id: "g1", sender: "OTHER" })).toEqual([
    "g1: sender OTHER is not one of the pack's senders",
  ]);
});

test("a malformed fixture fails", async () => {
  expect(await failuresOf({ sender: "SBX", text: "Your code is 1" })).toEqual([
    "fixture #8: must be a mapping with id, sender, text and expect",
  ]);
  expect(await failuresOf({ ...otp, id: "g1", sender: 7 })).toEqual(["g1: sender must be text"]);
  expect(await failuresOf({ ...otp, id: "g1", text: 7 })).toEqual([
    "g1: text must be text or null",
  ]);
  expect(await failuresOf({ ...otp })).toEqual(["f2: this id is used twice"]);
});

test("a pack that does not load is one failure", async () => {
  const broken = await run(passing, PACK.replace("kind: purchase", "kind: payment"));
  expect(broken.fixtures).toBe(0);
  expect(broken.failures).toHaveLength(1);
  expect(broken.failures[0]).toMatch(/pack\.yaml, template purchase: kind must be one of/);

  const missing = await run(passing, null);
  expect(missing).toMatchObject({
    fixtures: 0,
    failures: [`${join(missing.dir, "pack.yaml")}: not found`],
  });
});

test("fixtures that cannot be read are one failure", async () => {
  const absent = await run(undefined);
  expect(absent.failures).toEqual([`${join(absent.dir, "fixtures.json")}: not found`]);

  const broken = await run("[{");
  expect(broken.failures).toHaveLength(1);
  expect(broken.failures[0]).toStartWith(`${join(broken.dir, "fixtures.json")}: not valid JSON`);

  const wrong = await run({ fixtures: [] });
  expect(wrong.failures).toEqual([
    `${join(wrong.dir, "fixtures.json")}: must be a list of fixtures`,
  ]);
});

test("a transaction fixture with a passcode in its text fails", async () => {
  const withMerchant = (merchant: string, id: string): Fixture => ({
    ...purchase,
    id,
    text: `Card DEBIT2 paid QAR 12.50 at ${merchant}. Balance 74`,
    expect: {
      outcome: "matched",
      template: "purchase",
      fields: { card: "DEBIT2", currency: "QAR", amount: 1250, merchant, balance: 7400 },
    },
  });
  const secrets = [
    "SHOP with OTP 4321",
    "SHOP otp4321",
    "SHOP one-time password 4321",
    "SHOP One Time\nPasscode 4321",
    "SHOP passcode 4321",
    "SHOP PIN: 4321",
    "SHOP security code 4321",
    "SHOP رمز التحقق 4321",
  ].map((merchant) => merchant.replace("\n", " "));
  for (const merchant of secrets) {
    const { failures } = await run([withMerchant(merchant, "f9")]);
    expect(failures).toContain(
      "f9: a transaction must not hold a passcode or PIN, because its text is stored",
    );
  }
  for (const merchant of ["PINK SPINNER", "HOTPOT HOUSE", "TOP PINE", "BARCODE CAFE"]) {
    const { failures } = await run([withMerchant(merchant, "f9")]);
    expect(failures.filter((failure) => failure.startsWith("f9"))).toEqual([]);
  }
});
