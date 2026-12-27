import { describe, expect, test } from "bun:test";
import { at, type Entry, gapsOf, run, txOf } from "./testing.ts";

const OPENING: Entry = {
  at: "09:00",
  kind: "salary",
  account: "SAV1",
  amountMinor: 500_00,
  balanceMinor: 1000_00,
};

function account(out: ReturnType<typeof run>, id: string) {
  const found = out.accounts.find((candidate) => candidate.id === id);
  if (found === undefined) throw new Error(`no account ${id}`);
  return found;
}

describe("the balance chain", () => {
  test("holds when every balance follows from the one before", () => {
    const out = run([
      OPENING,
      { at: "10:00", kind: "debit", account: "SAV1", amountMinor: 100_00, balanceMinor: 900_00 },
      { at: "11:00", kind: "credit", account: "SAV1", amountMinor: 50_00, balanceMinor: 950_00 },
      // One minor unit of rounding is allowed.
      { at: "12:00", kind: "fee", account: "SAV1", amountMinor: 10_00, balanceMinor: 939_99 },
    ]);
    expect(gapsOf(out)).toEqual([]);
    expect(out.transactions.map((tx) => tx.messageGuid)).toEqual(["m1", "m2", "m3", "m4"]);
    expect(account(out, "alpha:SAV1")).toMatchObject({
      balanceMinor: 939_99,
      balanceAt: at("12:00"),
      currency: "QAR",
    });
  });

  test("the first event of an account starts the chain without a gap", () => {
    const out = run([OPENING]);
    expect(gapsOf(out)).toEqual([]);
  });

  test("a balance lower than expected makes a debit gap", () => {
    const out = run([
      OPENING,
      { at: "10:00", kind: "debit", account: "SAV1", amountMinor: 100_00, balanceMinor: 700_00 },
    ]);
    expect(gapsOf(out)).toEqual([
      {
        id: expect.stringMatching(/^gap_[0-9a-f]{16}$/),
        messageGuid: null,
        bank: "alpha",
        accountId: "alpha:SAV1",
        cardId: null,
        kind: "gap",
        direction: "debit",
        status: "inferred",
        amountMinor: 200_00,
        currency: "QAR",
        approximate: false,
        merchant: null,
        counterparty: null,
        balanceMinor: null,
        occurredAt: at("10:00"),
        valueDate: null,
        templateId: null,
        accountResolution: "chain",
        internal: false,
        windowStart: at("09:00"),
      },
    ]);
    // The gap row sits between the two events it separates.
    expect(out.transactions.map((tx) => tx.messageGuid)).toEqual(["m1", null, "m2"]);
  });

  test("a balance higher than expected makes a credit gap", () => {
    const out = run([
      OPENING,
      { at: "10:00", kind: "debit", account: "SAV1", amountMinor: 100_00, balanceMinor: 1200_00 },
    ]);
    expect(gapsOf(out)).toMatchObject([
      { direction: "credit", amountMinor: 300_00, accountId: "alpha:SAV1" },
    ]);
  });

  test("a difference of two minor units is a gap", () => {
    const out = run([
      OPENING,
      { at: "10:00", kind: "debit", account: "SAV1", amountMinor: 100_00, balanceMinor: 899_98 },
    ]);
    expect(gapsOf(out)).toMatchObject([{ direction: "debit", amountMinor: 2 }]);
  });

  test("each account has its own chain", () => {
    const out = run([
      OPENING,
      { at: "09:30", kind: "credit", account: "CUR1", amountMinor: 5_00, balanceMinor: 40_00 },
      { at: "10:00", kind: "debit", account: "SAV1", amountMinor: 100_00, balanceMinor: 900_00 },
      { at: "10:30", kind: "debit", account: "CUR1", amountMinor: 10_00, balanceMinor: 30_00 },
    ]);
    expect(gapsOf(out)).toEqual([]);
  });
});

describe("texts that arrive out of order", () => {
  // The 50 was spent after the 100, but its text arrived first.
  const late = (seconds: string): Entry[] => [
    OPENING,
    { at: "10:05:00", kind: "debit", account: "SAV1", amountMinor: 50_00, balanceMinor: 850_00 },
    {
      at: `10:0${seconds}`,
      kind: "debit",
      account: "SAV1",
      amountMinor: 100_00,
      balanceMinor: 900_00,
    },
  ];

  test("are swapped when they came within 120 seconds and both then hold", () => {
    const out = run(late("7:00"));
    expect(gapsOf(out)).toEqual([]);
    expect(account(out, "alpha:SAV1")).toMatchObject({
      balanceMinor: 850_00,
      balanceAt: at("10:05:00"),
    });
  });

  test("are left alone when they came further apart", () => {
    const out = run(late("7:01"));
    expect(gapsOf(out)).toMatchObject([
      { direction: "debit", amountMinor: 100_00 },
      { direction: "credit", amountMinor: 150_00 },
    ]);
  });

  test("are left alone when the later text does not follow the event before them", () => {
    // 880 then 830 hold between themselves, but 880 does not follow 1000 less 100.
    const out = run([
      OPENING,
      { at: "10:05", kind: "debit", account: "SAV1", amountMinor: 50_00, balanceMinor: 830_00 },
      { at: "10:06", kind: "debit", account: "SAV1", amountMinor: 100_00, balanceMinor: 880_00 },
    ]);
    expect(gapsOf(out)).toMatchObject([
      { direction: "debit", amountMinor: 120_00 },
      { direction: "credit", amountMinor: 150_00 },
    ]);
  });

  test("are left alone when the earlier text does not follow the later one", () => {
    // 900 follows 1000 less 100, but 840 does not follow 900 less 50.
    const out = run([
      OPENING,
      { at: "10:05", kind: "debit", account: "SAV1", amountMinor: 50_00, balanceMinor: 840_00 },
      { at: "10:06", kind: "debit", account: "SAV1", amountMinor: 100_00, balanceMinor: 900_00 },
    ]);
    expect(gapsOf(out)).toMatchObject([
      { direction: "debit", amountMinor: 110_00 },
      { direction: "credit", amountMinor: 160_00 },
    ]);
  });

  test("the chain carries on from the swapped pair", () => {
    const out = run([
      ...late("7:00"),
      { at: "11:00", kind: "credit", account: "SAV1", amountMinor: 25_00, balanceMinor: 875_00 },
    ]);
    expect(gapsOf(out)).toEqual([]);
  });
});

describe("a credit card account", () => {
  const card: Entry[] = [
    { at: "09:00", kind: "purchase", card: "CC1", amountMinor: 100_00, balanceMinor: 4900_00 },
    { at: "10:00", kind: "purchase", card: "CC1", amountMinor: 200_00, balanceMinor: 4700_00 },
    { at: "11:00", kind: "card_payment", card: "CC1", amountMinor: 500_00, balanceMinor: 5200_00 },
  ];

  test("a purchase lowers available credit and a payment raises it", () => {
    const out = run(card, {
      accounts: { "alpha:CC1": { nickname: "Card", creditLimitMinor: 6000_00 } },
    });
    expect(gapsOf(out)).toEqual([]);
    expect(out.accounts).toEqual([
      {
        id: "alpha:CC1",
        bank: "alpha",
        label: "CC1",
        kind: "credit_card",
        currency: "QAR",
        nickname: "Card",
        creditLimitMinor: 6000_00,
        balanceMinor: 5200_00,
        balanceAt: at("11:00"),
        firstSeenAt: at("09:00"),
        lastSeenAt: at("11:00"),
      },
    ]);
    expect(out.cards).toMatchObject([
      { id: "alpha:CC1", kind: "credit_card", accountId: "alpha:CC1", linkSource: "self" },
    ]);
  });

  test("credit that fell without a text is a debit gap", () => {
    const out = run([
      ...card,
      { at: "12:00", kind: "purchase", card: "CC1", amountMinor: 50_00, balanceMinor: 5000_00 },
    ]);
    expect(gapsOf(out)).toMatchObject([
      { accountId: "alpha:CC1", direction: "debit", amountMinor: 150_00 },
    ]);
  });

  test("is never a candidate for an event with no label", () => {
    const out = run([
      { at: "09:00", kind: "purchase", card: "CC1", amountMinor: 100_00, balanceMinor: 400_00 },
      { at: "10:00", kind: "transfer_out", amountMinor: 100_00, balanceMinor: 300_00 },
    ]);
    expect(txOf(out, "m2")).toMatchObject({ accountId: null, accountResolution: "none" });
  });
});

describe("events the chain skips", () => {
  test("a declined event keeps its account and moves no balance", () => {
    const out = run([
      OPENING,
      {
        at: "10:00",
        kind: "purchase",
        status: "declined",
        account: "SAV1",
        amountMinor: 300_00,
        balanceMinor: 12_00,
      },
      { at: "10:30", kind: "purchase", status: "declined", account: "SAV1", amountMinor: null },
      { at: "11:00", kind: "debit", account: "SAV1", amountMinor: 100_00, balanceMinor: 900_00 },
    ]);
    expect(gapsOf(out)).toEqual([]);
    expect(txOf(out, "m2")).toMatchObject({
      status: "declined",
      accountId: "alpha:SAV1",
      amountMinor: 300_00,
    });
    expect(txOf(out, "m3")).toMatchObject({ status: "declined", amountMinor: null });
    expect(account(out, "alpha:SAV1").balanceMinor).toBe(900_00);
  });

  test("a declined event as the latest one leaves the balance alone", () => {
    const out = run([
      OPENING,
      {
        at: "10:00",
        kind: "purchase",
        status: "declined",
        account: "SAV1",
        amountMinor: 300_00,
        balanceMinor: 12_00,
      },
    ]);
    expect(account(out, "alpha:SAV1")).toMatchObject({
      balanceMinor: 1000_00,
      balanceAt: at("09:00"),
      lastSeenAt: at("10:00"),
    });
  });

  test("an event without a balance is skipped, so its money shows as a gap", () => {
    const out = run([
      OPENING,
      { at: "10:00", kind: "debit", account: "SAV1", amountMinor: 100_00 },
      { at: "11:00", kind: "debit", account: "SAV1", amountMinor: 50_00, balanceMinor: 850_00 },
    ]);
    expect(txOf(out, "m2")).toMatchObject({ accountId: "alpha:SAV1", balanceMinor: null });
    expect(gapsOf(out)).toMatchObject([
      {
        direction: "debit",
        amountMinor: 100_00,
        windowStart: at("09:00"),
        occurredAt: at("11:00"),
      },
    ]);
    expect(out.transactions.map((tx) => tx.messageGuid)).toEqual(["m1", "m2", null, "m3"]);
  });

  test("an account with no balance at all has none", () => {
    const out = run([{ at: "10:00", kind: "debit", account: "SAV1", amountMinor: 100_00 }]);
    expect(account(out, "alpha:SAV1")).toMatchObject({
      balanceMinor: null,
      balanceAt: null,
      currency: "QAR",
    });
  });
});

describe("an amount in another currency than the balance", () => {
  test("restarts the chain at its balance instead of making a gap", () => {
    const out = run([
      OPENING,
      {
        at: "10:00",
        kind: "purchase",
        account: "SAV1",
        amountMinor: 10_00,
        currency: "USD",
        balanceMinor: 963_50,
        balanceCurrency: "QAR",
      },
      { at: "11:00", kind: "debit", account: "SAV1", amountMinor: 13_50, balanceMinor: 950_00 },
    ]);
    expect(gapsOf(out)).toEqual([]);
    expect(txOf(out, "m2")).toMatchObject({ currency: "USD", amountMinor: 10_00 });
    expect(account(out, "alpha:SAV1")).toMatchObject({ balanceMinor: 950_00, currency: "QAR" });
  });
});
