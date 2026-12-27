import { describe, expect, test } from "bun:test";
import { type Entry, gapsOf, run, txOf } from "./testing.ts";

const currencyOf = (out: ReturnType<typeof run>, id: string) =>
  out.accounts.find((account) => account.id === id)?.currency;

/** Prints the amount's currency and leaves the balance bare. */
const bare: Entry = {
  at: "09:00",
  kind: "transfer_out",
  account: "SAV1",
  amountMinor: 10_00,
  currency: "USD",
  balanceMinor: 33_00,
};

describe("an account's currency", () => {
  test("is the one its texts give amounts in when no balance prints one", () => {
    const out = run([
      bare,
      { ...bare, at: "10:00", balanceMinor: 23_00 },
      { ...bare, at: "11:00", amountMinor: 5_00, currency: "QAR", balanceMinor: 21_60 },
    ]);
    expect(out.accounts).toMatchObject([
      { id: "alpha:SAV1", currency: "USD", balanceMinor: 21_60 },
    ]);
    expect(txOf(out, "m1")).toMatchObject({ balanceMinor: 33_00, balanceCurrency: "USD" });
    expect(txOf(out, "m3")).toMatchObject({ currency: "QAR", balanceCurrency: "USD" });
    expect(gapsOf(out)).toEqual([]);
  });

  test("is a printed balance currency before any amount's", () => {
    const out = run([bare, bare, { ...bare, balanceCurrency: "QAR", balanceMinor: 100_00 }]);
    expect(currencyOf(out, "alpha:SAV1")).toBe("QAR");
  });

  test("is the configured one before anything printed", () => {
    const out = run([{ ...bare, balanceCurrency: "QAR" }], {
      accounts: { "alpha:SAV1": { currency: "USD" } },
    });
    expect(currencyOf(out, "alpha:SAV1")).toBe("USD");
    // A balance printed in another currency is not this account's balance.
    expect(out.accounts).toMatchObject([{ balanceMinor: null }]);
    expect(txOf(out, "m1")).toMatchObject({ balanceMinor: 33_00, balanceCurrency: "QAR" });
  });

  test("is never taken from a card purchase, which may be abroad", () => {
    const out = run(
      [
        { at: "09:00", kind: "purchase", card: "DC1", amountMinor: 9_00, currency: "USD" },
        { ...bare, kind: "purchase", card: "CC1", account: undefined },
      ],
      { cards: { "alpha:DC1": { account: "alpha:SAV1" } } },
    );
    expect(currencyOf(out, "alpha:SAV1")).toBe("QAR");
    expect(currencyOf(out, "alpha:CC1")).toBe("QAR");
    expect(txOf(out, "m2")).toMatchObject({ currency: "USD", balanceCurrency: "QAR" });
  });

  test("is the pack's when nothing else says", () => {
    const out = run([{ at: "09:00", kind: "debit", account: "SAV1" }]);
    expect(currencyOf(out, "alpha:SAV1")).toBe("QAR");
  });
});

describe("money printed without a currency", () => {
  test("is read again in the decimal places of the account's currency", () => {
    // The pack reads a bare 33 as 33.00 riyals. In dinars it is 33.000.
    const out = run([{ ...bare, amountMinor: 1_000, currency: "KWD" }]);
    expect(txOf(out, "m1")).toMatchObject({ balanceMinor: 33_000, balanceCurrency: "KWD" });
    expect(out.accounts).toMatchObject([{ currency: "KWD", balanceMinor: 33_000 }]);
  });

  test("gives no balance when the account's currency cannot hold it", () => {
    const out = run([{ ...bare, currency: "JPY", balanceMinor: 33_50 }]);
    expect(txOf(out, "m1")).toMatchObject({ balanceMinor: null, balanceCurrency: null });
    expect(out.accounts).toMatchObject([{ currency: "JPY", balanceMinor: null }]);
  });

  test("an amount takes the account's currency too, and does not vote for it", () => {
    const credited: Entry = {
      at: "10:00",
      kind: "credit",
      account: "SAV1",
      amountMinor: 7_00,
      currency: "QAR",
      currencyAssumed: true,
    };
    const out = run([
      bare,
      { ...credited, balanceMinor: 40_00 },
      { ...credited, at: "11:00", balanceMinor: 47_00, balanceCurrency: "USD" },
    ]);
    expect(txOf(out, "m2")).toMatchObject({ amountMinor: 7_00, currency: "USD" });
    expect(currencyOf(out, "alpha:SAV1")).toBe("USD");
    expect(gapsOf(out)).toEqual([]);
  });

  test("with no account a bare balance is in the pack's currency, never the purchase's", () => {
    const out = run([
      {
        at: "09:00",
        kind: "purchase",
        card: "4321",
        amountMinor: 9_00,
        currency: "USD",
        balanceMinor: 80_00,
      },
    ]);
    expect(txOf(out, "m1")).toMatchObject({ currency: "USD", balanceCurrency: "QAR" });
  });
});

test("an event that prints a balance in another currency does not fall to the account", () => {
  const out = run([
    bare,
    {
      at: "10:00",
      kind: "transfer_out",
      amountMinor: 100_00,
      balanceMinor: 900_00,
      balanceCurrency: "QAR",
    },
  ]);
  expect(txOf(out, "m2")).toMatchObject({ accountId: null, accountResolution: "none" });
  expect(out.accounts).toMatchObject([{ currency: "USD", balanceMinor: 33_00 }]);
});
