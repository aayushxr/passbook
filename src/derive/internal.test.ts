import { describe, expect, test } from "bun:test";
import { at, type Entry, gapsOf, inferredOf, run, txOf } from "./testing.ts";

const out500: Entry = { at: "10:00", kind: "transfer_out", account: "SAV1", amountMinor: 500_00 };
const in500: Entry = { at: "10:03", kind: "transfer_in", account: "CUR1", amountMinor: 500_00 };

function internal(entries: Entry[]): boolean[] {
  const out = run(entries);
  return entries.map((_, i) => txOf(out, `m${i + 1}`).internal);
}

describe("internal transfers", () => {
  test("a debit and a matching credit on another account are one move", () => {
    expect(internal([out500, in500])).toEqual([true, true]);
  });

  test("the credit may come first", () => {
    expect(internal([{ ...in500, at: "09:55" }, out500])).toEqual([true, true]);
  });

  test("ten minutes apart still pairs, a second more does not", () => {
    expect(internal([out500, { ...in500, at: "10:10:00" }])).toEqual([true, true]);
    expect(internal([out500, { ...in500, at: "10:10:01" }])).toEqual([false, false]);
  });

  test("the bank's printed time decides, not the arrival time", () => {
    expect(internal([out500, { ...in500, at: "10:30", printed: "10:02" }])).toEqual([true, true]);
  });

  test("the two sides can be at different banks", () => {
    expect(internal([out500, { ...in500, account: "SAV1", pack: "beta" }])).toEqual([true, true]);
  });

  test("nothing pairs on the same account, in another amount or currency", () => {
    expect(internal([out500, { ...in500, account: "SAV1" }])).toEqual([false, false]);
    expect(internal([out500, { ...in500, amountMinor: 500_01 }])).toEqual([false, false]);
    expect(internal([out500, { ...in500, currency: "USD" }])).toEqual([false, false]);
  });

  test("two debits or two credits never pair", () => {
    expect(internal([out500, { ...out500, at: "10:01", account: "CUR1" }])).toEqual([false, false]);
  });

  test("a declined row or a row without an account never pairs", () => {
    expect(internal([{ ...out500, status: "declined" }, in500])).toEqual([false, false]);
    expect(internal([out500, { ...in500, account: undefined, card: "4321" }])).toEqual([
      false,
      false,
    ]);
  });

  test("each row pairs once, nearest pairs first", () => {
    // The 10:00 debit takes the 10:01 credit, which leaves the 10:04 credit for the 10:08 debit.
    expect(
      internal([
        out500,
        { ...in500, at: "10:04" },
        { ...in500, at: "10:01", account: "CUR2" },
        { ...out500, at: "10:08", account: "SAV2" },
      ]),
    ).toEqual([true, true, true, true]);
  });

  test("the nearest candidate wins even when it is not the first", () => {
    expect(
      internal([
        { ...in500, at: "10:00" },
        { ...out500, at: "10:05" },
        { ...in500, at: "10:06", account: "CUR2" },
      ]),
    ).toEqual([false, true, true]);
  });

  test("a leftover candidate stays external", () => {
    expect(
      internal([out500, { ...in500, at: "10:04" }, { ...in500, at: "10:01", account: "CUR2" }]),
    ).toEqual([true, false, true]);
  });
});

describe("kinds that take part", () => {
  test("a purchase, a cash withdrawal and a fee are never one side of a move", () => {
    for (const kind of ["purchase", "cash_withdrawal", "fee"] as const) {
      expect(internal([{ ...out500, kind }, in500])).toEqual([false, false]);
    }
    for (const kind of ["salary", "refund"] as const) {
      expect(internal([out500, { ...in500, kind }])).toEqual([false, false]);
    }
  });

  test("generic debits and credits and card payments are", () => {
    for (const [debit, credit] of [
      ["debit", "credit"],
      ["debit", "card_payment"],
    ] as const) {
      expect(
        internal([
          { ...out500, kind: debit },
          { ...in500, kind: credit },
        ]),
      ).toEqual([true, true]);
    }
  });
});

describe("gap rows in internal transfers", () => {
  // A card payment leaves the deposit account with a text. The card's side sends none,
  // and shows up only as a gap at the card's next purchase.
  const payment: Entry[] = [
    { at: "09:00", kind: "purchase", card: "CC1", amountMinor: 100_00, balanceMinor: 4000_00 },
    { at: "12:00", kind: "debit", account: "SAV1", amountMinor: 500_00, balanceMinor: 250_00 },
    { at: "15:00", kind: "purchase", card: "CC1", amountMinor: 100_00, balanceMinor: 4400_00 },
  ];

  test("a gap row is the other side of a move inside its window", () => {
    const out = run(payment);
    expect(inferredOf(out)).toMatchObject([
      {
        kind: "card_payment",
        accountId: "alpha:CC1",
        direction: "credit",
        amountMinor: 500_00,
        windowStart: at("09:00"),
        occurredAt: at("15:00"),
        internal: true,
      },
    ]);
    expect(txOf(out, "m2").internal).toBe(true);
    expect(txOf(out, "m1").internal).toBe(false);
    expect(txOf(out, "m3").internal).toBe(false);
  });

  test("a purchase inside a long window stays spending", () => {
    const [first, pay, last] = payment;
    if (!first || !pay || !last) throw new Error("three entries expected");
    const out = run([
      first,
      { ...pay, kind: "purchase", at: "8 12:00" },
      { ...last, at: "20 15:00" },
    ]);
    expect(gapsOf(out)).toMatchObject([{ amountMinor: 500_00, internal: false }]);
    expect(txOf(out, "m2").internal).toBe(false);
  });

  test("a move more than ten minutes outside the window is not paired", () => {
    const [first, pay, last] = payment;
    if (!first || !pay || !last) throw new Error("three entries expected");
    const out = run([first, last, { ...pay, at: "15:10:01" }]);
    expect(gapsOf(out)).toMatchObject([{ internal: false }]);
    expect(txOf(out, "m3").internal).toBe(false);
  });

  test("a real row is preferred to a gap row", () => {
    const out = run([
      ...payment,
      { at: "12:05", kind: "transfer_in", account: "CUR1", amountMinor: 500_00 },
    ]);
    expect(txOf(out, "m2").internal).toBe(true);
    expect(txOf(out, "m4").internal).toBe(true);
    expect(gapsOf(out)).toMatchObject([{ internal: false }]);
  });

  test("two gap rows on deposit accounts never pair", () => {
    const out = run([
      { at: "09:00", kind: "credit", account: "SAV1", amountMinor: 1_00, balanceMinor: 900_00 },
      { at: "09:01", kind: "credit", account: "CUR1", amountMinor: 1_00, balanceMinor: 100_00 },
      { at: "15:00", kind: "debit", account: "SAV1", amountMinor: 10_00, balanceMinor: 390_00 },
      { at: "15:01", kind: "debit", account: "CUR1", amountMinor: 10_00, balanceMinor: 590_00 },
    ]);
    expect(gapsOf(out)).toMatchObject([
      { accountId: "alpha:SAV1", direction: "debit", amountMinor: 500_00, internal: false },
      { accountId: "alpha:CUR1", direction: "credit", amountMinor: 500_00, internal: false },
    ]);
  });
});

describe("a card payment that sent no text on either side", () => {
  const savings = (time: string, balance: number, account = "SAV1"): Entry => ({
    at: time,
    kind: "debit",
    account,
    amountMinor: 1_00,
    balanceMinor: balance,
  });
  const card = (time: string, balance: number, label = "CC1"): Entry => ({
    at: time,
    kind: "purchase",
    card: label,
    amountMinor: 1_00,
    balanceMinor: balance,
  });
  // 500.00 leaves the account between 09:00 and 15:00, and reaches the card between 11:00
  // and 13:00.
  const account = [savings("09:00", 900_00), savings("15:00", 399_00)];
  const visa = [card("11:00", 100_00), card("13:00", 599_00)];
  const kinds = (entries: Entry[]) =>
    inferredOf(run(entries)).map(({ kind, internal }) => `${kind} ${internal}`);
  const gap = "gap false";

  test("both gaps become the payment", () => {
    expect(inferredOf(run([...account, ...visa]))).toMatchObject([
      { accountId: "alpha:CC1", direction: "credit", kind: "card_payment", internal: true },
      { accountId: "alpha:SAV1", direction: "debit", kind: "card_payment", internal: true },
    ]);
  });

  test("not when the windows do not overlap", () => {
    expect(kinds([...account, card("15:01", 100_00), card("16:00", 599_00)])).toEqual([gap, gap]);
  });

  test("not in another amount", () => {
    expect(kinds([...account, card("11:00", 100_00), card("13:00", 598_00)])).toEqual([gap, gap]);
  });

  test("not when the money went from the card to the account", () => {
    expect(
      kinds([
        savings("09:00", 100_00),
        savings("15:00", 599_00),
        card("11:00", 900_00),
        card("13:00", 399_00),
      ]),
    ).toEqual([gap, gap]);
  });

  test("not at another bank", () => {
    expect(kinds([...account, ...visa.map((entry) => ({ ...entry, pack: "beta" }))])).toEqual([
      gap,
      gap,
    ]);
  });

  test("not when two cards or two accounts could be the other side", () => {
    expect(
      kinds([...account, ...visa, card("11:05", 100_00, "CC2"), card("13:05", 599_00, "CC2")]),
    ).toEqual([gap, gap, gap]);
    expect(
      kinds([
        ...account,
        ...visa,
        savings("09:05", 900_00, "CUR1"),
        savings("15:05", 399_00, "CUR1"),
      ]),
    ).toEqual([gap, gap, gap]);
  });
});
