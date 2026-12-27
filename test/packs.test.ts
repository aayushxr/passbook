// Runs the fixtures of every pack in `packs/`, and checks that each is embedded.

import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseConfig } from "../src/config.ts";
import { derive } from "../src/derive/index.ts";
import { builtinPacks } from "../src/packs/builtin.ts";
import { loadPacks, matchMessage, testPack } from "../src/packs/index.ts";
import { sha256 } from "../src/text.ts";

const PACKS_DIR = join(import.meta.dir, "..", "packs");

/** The directories under `packs/` that hold a `pack.yaml`. One without is not a pack yet. */
const packs = readdirSync(PACKS_DIR)
  .sort()
  .filter((name) => existsSync(join(PACKS_DIR, name, "pack.yaml")));

for (const name of packs) {
  test(`pack ${name} passes its fixtures`, async () => {
    const { fixtures, failures } = await testPack(join(PACKS_DIR, name));
    expect(failures).toEqual([]);
    expect(fixtures).toBeGreaterThan(0);
  });
}

test("every pack in packs/ is embedded through src/packs/builtin.ts, and no other", async () => {
  expect(Object.keys(builtinPacks).sort()).toEqual(packs);
  for (const name of packs) {
    const onDisk = await Bun.file(join(PACKS_DIR, name, "pack.yaml")).text();
    expect(sha256(builtinPacks[name] ?? "")).toBe(sha256(onDisk));
  }
});

test("a credit card payment that names no card puts no limit on the only account", async () => {
  const [pack] = (await loadPacks({})).packs.filter(({ id }) => id === "cbq");
  if (!pack) throw new Error("the Commercial Bank pack did not load");
  const texts = [
    "CUR1 debited with QAR 100.00 for Cheque Paid at 10:00, 01-Mar-25.CUR1 Balance: QAR 900.00.\nEnquiries 44490000.",
    "Thank you for your Credit Card bill payment of\nQAR 50.00 at 10:05, 01-Mar-25.\nYour available limit: QAR 7,000.00.",
  ];
  const messages = texts.map((text, index) => {
    const result = matchMessage([pack], "cbsms", text);
    if (result.outcome !== "matched") throw new Error(`text ${index} is ${result.outcome}`);
    return {
      guid: `m${index}`,
      rowId: index,
      receivedAt: `2025-03-01T07:0${index}:00.000Z`,
      packId: "cbq",
      templateId: result.templateId,
      event: result.event,
    };
  });
  const { accounts, transactions } = derive({
    messages,
    packs: [pack],
    config: parseConfig("", "/nonexistent"),
  });
  expect(accounts).toMatchObject([{ id: "cbq:CUR1", balanceMinor: 900_00 }]);
  expect(transactions).toMatchObject([
    { accountId: "cbq:CUR1" },
    { accountId: null, accountResolution: "none", balanceMinor: null, amountMinor: 50_00 },
  ]);
});

test("the built-in packs load together", async () => {
  const { packs: loaded } = await loadPacks({});
  expect(loaded).toHaveLength(packs.length);
});
