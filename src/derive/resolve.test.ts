import { describe, expect, test } from "bun:test";
import type { Config } from "../types.ts";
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
  const SOLE: Entry = {
    at: "09:00",
    kind: "salary",
    account: "SAV1",
    amountMinor: 500_00,
    balanceMinor: 1000_00,
  };
  const spend = (time: string, amountMinor: number, balanceMinor: number): Entry => ({
    at: time,
    kind: "purchase",
    card: "4321",
    amountMinor,
    balanceMinor,
  });
  const three = [
    spend("10:00", 50_00, 950_00),
    spend("11:00", 20_00, 930_00),
    spend("12:00", 30_00, 900_00),
  ];

  test("gets a card row, and never falls to the default or the only account", () => {
    const out = run([SOLE, spend("10:00", 20_00, 7000_00)], {
      banks: { alpha: { defaultAccount: "SAV1" } },
    });
    expect(txOf(out, "m2")).toMatchObject({
      accountId: null,
      cardId: "alpha:4321",
      accountResolution: "none",
    });
    expect(out.cards).toEqual([
      {
        id: "alpha:4321",
        bank: "alpha",
        label: "4321",
        kind: null,
        accountId: null,
        linkSource: "none",
      },
    ]);
    expect(out.accounts).toMatchObject([{ id: "alpha:SAV1", balanceMinor: 1000_00 }]);
  });

  test("is linked by the chain like a debit card", () => {
    const out = run([...TWO_ACCOUNTS, ...three]);
    expect(out.cards).toMatchObject([
      { id: "alpha:4321", kind: null, accountId: "alpha:SAV1", linkSource: "chain" },
    ]);
    expect(txOf(out, "m3")).toMatchObject({
      accountId: "alpha:SAV1",
      accountResolution: "card_link",
    });
    expect(gapsOf(out)).toEqual([]);
  });

  test("is linked by config, to a deposit account or to a credit card's", () => {
    for (const account of ["alpha:SAV1", "alpha:CC1"]) {
      const out = run([spend("10:00", 20_00, 480_00)], { cards: { "alpha:4321": { account } } });
      expect(out.cards).toMatchObject([
        { id: "alpha:4321", accountId: account, linkSource: "config" },
      ]);
      expect(out.accounts).toMatchObject([
        {
          id: account,
          kind: account === "alpha:CC1" ? "credit_card" : "deposit",
          balanceMinor: 480_00,
        },
      ]);
    }
  });

  test("says its kind when a text does", () => {
    const kinds = (...cardKinds: Entry["cardKind"][]) =>
      run(
        cardKinds.map((cardKind, i) => ({ ...spend(`1${i}:00`, 1_00, 9_00), cardKind })),
      ).cards.map((card) => card.kind);
    expect(kinds("debit_card", undefined)).toEqual(["debit_card"]);
    expect(kinds(undefined, "credit_card")).toEqual(["credit_card"]);
    // Two cards can end in the same digits.
    expect(kinds("debit_card", "credit_card")).toEqual([null]);
  });

  test("never puts a credit card's limit on a deposit account, linked or not", () => {
    const credit = three.map((entry): Entry => ({ ...entry, cardKind: "credit_card" }));
    const linked: Config["cards"] = { "alpha:4321": { account: "alpha:SAV1" } };
    for (const cards of [{}, linked]) {
      const out = run([SOLE, ...credit], { cards });
      expect(txOf(out, "m2")).toMatchObject({ accountId: null, accountResolution: "none" });
      expect(out.cards).toMatchObject([{ accountId: null, linkSource: "none" }]);
      expect(out.accounts).toMatchObject([{ id: "alpha:SAV1", balanceMinor: 1000_00 }]);
      expect(gapsOf(out)).toEqual([]);
    }
  });

  test("never puts a debit card's balance on a credit card account", () => {
    const out = run([{ ...spend("10:00", 1_00, 9_00), cardKind: "debit_card" }], {
      cards: { "alpha:4321": { account: "alpha:CC1" } },
    });
    expect(txOf(out, "m1").accountId).toBeNull();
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

describe("a credit card payment that names no card", () => {
  // Prints the card's available limit, or nothing the pack keeps.
  const payment: Entry = { at: "10:00", kind: "card_payment", amountMinor: 100_00 };

  test("is not placed on a deposit account by default, sole or chain", () => {
    const opening = TWO_ACCOUNTS.slice(0, 1);
    const banks = { alpha: { defaultAccount: "SAV1" } };
    for (const entry of [payment, { ...payment, balanceMinor: 1100_00 }]) {
      for (const settings of [{}, { banks }]) {
        const out = run([...opening, entry], settings);
        expect(txOf(out, "m2")).toMatchObject({ accountId: null, accountResolution: "none" });
        expect(out.accounts).toMatchObject([{ id: "alpha:SAV1", balanceMinor: 1000_00 }]);
      }
    }
  });

  test("the account side of a payment still resolves", () => {
    const out = run([...TWO_ACCOUNTS, { ...payment, direction: "debit", balanceMinor: 900_00 }]);
    expect(txOf(out, "m3")).toMatchObject({ accountId: "alpha:SAV1", accountResolution: "chain" });
  });
});

describe("texts that arrive out of order", () => {
  const first: Entry = { at: "10:01", kind: "debit", amountMinor: 100_00, balanceMinor: 900_00 };
  const second: Entry = { at: "10:00", kind: "debit", amountMinor: 50_00, balanceMinor: 850_00 };
  const label = { account: "SAV1" };

  test("resolve in the order the chain uses, whichever of the two has no label", () => {
    for (const [early, late] of [
      [second, { ...first, ...label }],
      [{ ...second, ...label }, first],
      [second, first],
    ] as [Entry, Entry][]) {
      const out = run([...TWO_ACCOUNTS, early, late], {
        banks: { alpha: { defaultAccount: "CUR1" } },
      });
      expect([txOf(out, "m3").accountId, txOf(out, "m4").accountId]).toEqual([
        "alpha:SAV1",
        "alpha:SAV1",
      ]);
      expect(gapsOf(out)).toEqual([]);
      expect(out.transactions.map((tx) => tx.messageGuid)).toEqual(["m1", "m2", "m4", "m3"]);
      expect(out.accounts.find((a) => a.id === "alpha:SAV1")?.balanceMinor).toBe(850_00);
    }
  });

  test("count towards a card's link", () => {
    const card = { card: "DC1" };
    const out = run([
      ...TWO_ACCOUNTS,
      { ...second, ...card },
      { ...first, ...card },
      { at: "11:00", kind: "purchase", ...card, amountMinor: 10_00, balanceMinor: 840_00 },
    ]);
    expect(out.cards).toMatchObject([{ accountId: "alpha:SAV1", linkSource: "chain" }]);
    expect(gapsOf(out)).toEqual([]);
  });

  test("are not swapped when they came more than 120 seconds apart", () => {
    const out = run([...TWO_ACCOUNTS, second, { ...first, ...label, at: "10:02:01" }]);
    expect(txOf(out, "m3").accountId).toBeNull();
  });
});
