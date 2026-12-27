import { describe, expect, test } from "bun:test";
import { type Entry, gapsOf, run, txOf } from "./testing.ts";

/** Two deposit accounts with different balances, so nothing resolves by `sole`. */
const TWO_ACCOUNTS: Entry[] = [
  { at: "09:00", kind: "salary", account: "SAV1", amountMinor: 500_00, balanceMinor: 1000_00 },
  { at: "09:01", kind: "credit", account: "CUR1", amountMinor: 100_00, balanceMinor: 400_00 },
];

describe("the resolution table", () => {
  test("a deposit label resolves to that account", () => {
    const out = run([
      { at: "09:00", kind: "salary", account: "SAV1", amountMinor: 500_00, balanceMinor: 1000_00 },
    ]);
    expect(txOf(out, "m1")).toMatchObject({
      accountId: "alpha:SAV1",
      cardId: null,
      accountResolution: "label",
    });
    expect(out.accounts).toMatchObject([
      { id: "alpha:SAV1", bank: "alpha", label: "SAV1", kind: "deposit", balanceMinor: 1000_00 },
    ]);
    expect(out.cards).toEqual([]);
  });

  test("a credit card label resolves to the card's own account", () => {
    const out = run([
      { at: "09:00", kind: "purchase", card: "CC1", amountMinor: 20_00, balanceMinor: 480_00 },
    ]);
    expect(txOf(out, "m1")).toMatchObject({
      accountId: "alpha:CC1",
      cardId: "alpha:CC1",
      accountResolution: "label",
    });
    expect(out.cards).toEqual([
      {
        id: "alpha:CC1",
        bank: "alpha",
        label: "CC1",
        kind: "credit_card",
        accountId: "alpha:CC1",
        linkSource: "self",
      },
    ]);
  });

  test("a debit card label resolves to the card's linked account", () => {
    const out = run(
      [{ at: "09:00", kind: "purchase", card: "DC1", amountMinor: 20_00, balanceMinor: 480_00 }],
      { cards: { "alpha:DC1": { account: "alpha:SAV1" } } },
    );
    expect(txOf(out, "m1")).toMatchObject({
      accountId: "alpha:SAV1",
      cardId: "alpha:DC1",
      accountResolution: "card_link",
    });
  });

  test("an unlinked debit card's events have no account", () => {
    const out = run([
      ...TWO_ACCOUNTS,
      { at: "09:05", kind: "purchase", card: "DC1", amountMinor: 20_00, balanceMinor: 77_00 },
    ]);
    expect(txOf(out, "m3")).toMatchObject({
      accountId: null,
      cardId: "alpha:DC1",
      accountResolution: "none",
    });
    expect(out.cards).toEqual([
      {
        id: "alpha:DC1",
        bank: "alpha",
        label: "DC1",
        kind: "debit_card",
        accountId: null,
        linkSource: "none",
      },
    ]);
  });

  test("a label is spelled the way the pack spells it", () => {
    const out = run([
      { at: "09:00", kind: "credit", account: "sav1", amountMinor: 5_00, balanceMinor: 10_00 },
    ]);
    expect(txOf(out, "m1").accountId).toBe("alpha:SAV1");
    expect(out.accounts.map((account) => account.label)).toEqual(["SAV1"]);
  });
});

describe("a card printed as four digits", () => {
  test("gets a card id, no account and no card row", () => {
    const out = run([
      { at: "09:00", kind: "salary", account: "SAV1", amountMinor: 500_00, balanceMinor: 1000_00 },
      { at: "09:05", kind: "purchase", card: "4321", amountMinor: 20_00, balanceMinor: 980_00 },
    ]);
    expect(txOf(out, "m2")).toMatchObject({
      accountId: null,
      cardId: "alpha:4321",
      accountResolution: "none",
    });
    expect(out.cards).toEqual([]);
    expect(out.accounts.map((account) => account.id)).toEqual(["alpha:SAV1"]);
  });
});

describe("debit card inference", () => {
  const purchases: Entry[] = [
    { at: "10:00", kind: "purchase", card: "DC1", amountMinor: 50_00, balanceMinor: 950_00 },
    { at: "11:00", kind: "purchase", card: "DC1", amountMinor: 20_00, balanceMinor: 930_00 },
    { at: "12:00", kind: "purchase", card: "DC1", amountMinor: 30_00, balanceMinor: 900_00 },
  ];

  test("links the card to the account its events keep continuing", () => {
    const out = run([...TWO_ACCOUNTS, ...purchases]);
    expect(out.cards).toMatchObject([
      { id: "alpha:DC1", accountId: "alpha:SAV1", linkSource: "chain" },
    ]);
    for (const guid of ["m3", "m4", "m5"]) {
      expect(txOf(out, guid)).toMatchObject({
        accountId: "alpha:SAV1",
        accountResolution: "card_link",
      });
    }
    expect(gapsOf(out)).toEqual([]);
    expect(out.accounts.find((account) => account.id === "alpha:SAV1")?.balanceMinor).toBe(900_00);
  });

  test("leaves the card unlinked below three continuations", () => {
    const out = run([...TWO_ACCOUNTS, ...purchases.slice(0, 2)]);
    expect(out.cards).toMatchObject([{ id: "alpha:DC1", accountId: null, linkSource: "none" }]);
    expect(txOf(out, "m3")).toMatchObject({ accountId: null, accountResolution: "none" });
  });

  test("leaves the card unlinked when the runner-up is too close", () => {
    // Both accounts stand at the same balance, so every purchase continues both.
    const out = run([
      { at: "09:00", kind: "salary", account: "SAV1", amountMinor: 500_00, balanceMinor: 1000_00 },
      { at: "09:01", kind: "credit", account: "CUR1", amountMinor: 100_00, balanceMinor: 1000_00 },
      ...purchases,
    ]);
    expect(out.cards).toMatchObject([{ id: "alpha:DC1", accountId: null, linkSource: "none" }]);
  });

  test("does not count a card's events against another bank's accounts", () => {
    const out = run([
      { at: "09:00", kind: "salary", account: "SAV1", amountMinor: 500_00, balanceMinor: 1000_00 },
      ...purchases.map((entry): Entry => ({ ...entry, pack: "beta" })),
    ]);
    expect(out.cards).toMatchObject([{ id: "beta:DC1", accountId: null, linkSource: "none" }]);
  });

  test("config overrides what the chain says", () => {
    const out = run([...TWO_ACCOUNTS, ...purchases], {
      cards: { "alpha:DC1": { account: "alpha:CUR1" } },
    });
    expect(out.cards).toMatchObject([
      { id: "alpha:DC1", accountId: "alpha:CUR1", linkSource: "config" },
    ]);
    expect(txOf(out, "m3")).toMatchObject({
      accountId: "alpha:CUR1",
      accountResolution: "card_link",
    });
  });
});

describe("an event with no label", () => {
  const transfer: Entry = {
    at: "10:00",
    kind: "transfer_out",
    amountMinor: 100_00,
    balanceMinor: 300_00,
    counterparty: "ALIAS ONE",
  };

  test("chain: the one account whose balance it continues", () => {
    const out = run([...TWO_ACCOUNTS, transfer], { banks: { alpha: { defaultAccount: "SAV1" } } });
    expect(txOf(out, "m3")).toMatchObject({
      accountId: "alpha:CUR1",
      accountResolution: "chain",
    });
    expect(gapsOf(out)).toEqual([]);
  });

  test("chain follows the purchases of a linked card", () => {
    const out = run(
      [
        ...TWO_ACCOUNTS,
        { at: "09:30", kind: "purchase", card: "DC1", amountMinor: 250_00, balanceMinor: 750_00 },
        { ...transfer, balanceMinor: 650_00 },
      ],
      { cards: { "alpha:DC1": { account: "alpha:SAV1" } } },
    );
    expect(txOf(out, "m4")).toMatchObject({
      accountId: "alpha:SAV1",
      accountResolution: "chain",
    });
  });

  test("default: the bank's default account when no balance fits", () => {
    const out = run([...TWO_ACCOUNTS, { ...transfer, balanceMinor: 55_00 }], {
      banks: { alpha: { defaultAccount: "SAV1" } },
    });
    expect(txOf(out, "m3")).toMatchObject({
      accountId: "alpha:SAV1",
      accountResolution: "default",
    });
  });

  test("default: makes the account even when no label ever named it", () => {
    const out = run([transfer], { banks: { alpha: { defaultAccount: "SAV9" } } });
    expect(txOf(out, "m1").accountId).toBe("alpha:SAV9");
    expect(out.accounts).toMatchObject([
      { id: "alpha:SAV9", label: "SAV9", kind: "deposit", balanceMinor: 300_00 },
    ]);
  });

  test("sole: the bank's only deposit account", () => {
    const out = run([
      { at: "09:00", kind: "salary", account: "SAV1", amountMinor: 500_00, balanceMinor: 1000_00 },
      {
        at: "09:01",
        kind: "credit",
        account: "CUR1",
        amountMinor: 1_00,
        balanceMinor: 2_00,
        pack: "beta",
      },
      { ...transfer, balanceMinor: undefined },
    ]);
    expect(txOf(out, "m3")).toMatchObject({
      accountId: "alpha:SAV1",
      accountResolution: "sole",
    });
  });

  test("none: no balance fits, no default and more than one account", () => {
    const out = run([...TWO_ACCOUNTS, { ...transfer, balanceMinor: 55_00 }]);
    expect(txOf(out, "m3")).toMatchObject({ accountId: null, accountResolution: "none" });
  });

  test("none: two accounts fit, so the chain cannot choose", () => {
    const out = run([
      { at: "09:00", kind: "salary", account: "SAV1", amountMinor: 500_00, balanceMinor: 400_00 },
      { at: "09:01", kind: "credit", account: "CUR1", amountMinor: 100_00, balanceMinor: 400_00 },
      transfer,
    ]);
    expect(txOf(out, "m3")).toMatchObject({ accountId: null, accountResolution: "none" });
  });
});
