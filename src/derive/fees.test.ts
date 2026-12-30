import { describe, expect, test } from "bun:test";
import { makeTransaction } from "../ledger/testing.ts";
import type { DeriveOutput, PackFacts, Transaction } from "../types.ts";
import { linkFees } from "./fees.ts";

const PACK: PackFacts = {
  id: "qnb",
  currency: "QAR",
  labels: [],
  fees: [{ transfer: "sent", fee: "debited", upToMinor: 500, currency: "QAR" }],
};

const time = (seconds: number) => new Date(Date.UTC(2026, 2, 1, 10, 0, seconds)).toISOString();
const row = (id: string, seconds: number, over: Partial<Transaction>): Transaction =>
  makeTransaction(id, {
    id,
    bank: "qnb",
    accountId: "qnb:SAV1",
    occurredAt: time(seconds),
    ...over,
  });
const transfer = (id: string, seconds: number, over: Partial<Transaction> = {}) =>
  row(id, seconds, { kind: "transfer_out", templateId: "sent", amountMinor: 1000, ...over });
const debit = (id: string, seconds: number, over: Partial<Transaction> = {}) =>
  row(id, seconds, { kind: "debit", templateId: "debited", amountMinor: 50, ...over });

const link = (rows: Transaction[], packs = [PACK]): DeriveOutput =>
  linkFees({ accounts: [], cards: [], transactions: rows }, packs);
/** Each linked fee with its transfer. */
const linked = (rows: Transaction[], packs = [PACK]) =>
  link(rows, packs).transactions.flatMap(({ id, feeOf }) => (feeOf === null ? [] : [[id, feeOf]]));

describe("the fee of a transfer", () => {
  test("links the two rows and changes neither amount", () => {
    const before = [debit("f", 0), transfer("t", 1)];
    const [fee, sent] = link(before).transactions;
    expect(fee).toEqual({ ...debit("f", 0), kind: "fee", feeOf: "t" });
    expect(sent).toEqual({ ...transfer("t", 1), feeId: "f", feeMinor: 50 });
    expect(before[0]?.kind).toBe("debit");
  });

  test("the fee can come after, and a statement can have named it already", () => {
    expect(linked([transfer("t", 0), debit("f", 60, { kind: "fee", source: "both" })])).toEqual([
      ["f", "t"],
    ]);
  });

  test("two transfers in a row each get their own", () => {
    const rows = [debit("f1", 0), transfer("t1", 1), debit("f2", 20), transfer("t2", 21)];
    expect(linked(rows)).toEqual([
      ["f1", "t1"],
      ["f2", "t2"],
    ]);
  });

  test("one transfer takes one fee, the nearest", () => {
    expect(linked([debit("far", 0), debit("near", 9), transfer("t", 10)])).toEqual([["near", "t"]]);
  });

  test("leaves every other debit alone", () => {
    const others: Partial<Transaction>[] = [
      { amountMinor: 501 },
      { amountMinor: null },
      { currency: "USD" },
      { accountId: "qnb:SAV2" },
      { bank: "other" },
      { templateId: "card" },
      { kind: "purchase" },
      { internal: true },
      { status: "not_on_statement" },
      { possibleDuplicate: true },
      { occurredAt: time(61) },
    ];
    for (const over of others) {
      expect(linked([transfer("t", 0), debit("f", 1, over)]), JSON.stringify(over)).toEqual([]);
    }
    expect(linked([transfer("t", 0, { status: "declined" }), debit("f", 1)])).toEqual([]);
  });

  test("a pack that names no fees links nothing", () => {
    const { fees: _, ...plain } = PACK;
    expect(linked([transfer("t", 0), debit("f", 1)], [plain])).toEqual([]);
  });
});
