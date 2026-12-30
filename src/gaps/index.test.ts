import { describe, expect, test } from "bun:test";
import { derive } from "../derive/index.ts";
import { config, type Entry, history, inferredOf, PACKS, run } from "../derive/testing.ts";
import { replaceDerived } from "../ledger/index.ts";
import { tempLedger } from "../ledger/testing.ts";
import type { GapNote, Transaction } from "../types.ts";
import { explainGaps, purchasesFor } from "./index.ts";

const row = (at: string, amountMinor: number, balanceMinor: number, over = {}): Entry => ({
  at,
  kind: "purchase",
  account: "SAV1",
  amountMinor,
  balanceMinor,
  ...over,
});

/** The rows after saying `is` about the first gap. */
function explain(
  entries: Entry[],
  is: (rows: Transaction[]) => GapNote["is"],
  amount?: number,
): Transaction[] {
  const before = run(entries);
  const [gap] = inferredOf(before);
  if (gap?.amountMinor == null) throw new Error("a gap expected");
  const note = {
    gapId: gap.id,
    amountMinor: amount ?? gap.amountMinor,
    is: is(before.transactions),
  };
  const explained = new Map([[note.gapId, note.amountMinor]]);
  const out = derive({ messages: history(...entries), packs: PACKS, config: config(), explained });
  return explainGaps(out, [note], "Asia/Qatar").transactions;
}
const first = (rows: Transaction[]) => ({ purchaseId: rows[0]?.id ?? "" });
const named = () => ({ kind: "purchase" as const, name: "Zebra", happenedOn: null });

describe("adding a gap to a purchase", () => {
  test("money that came back lowers it", () => {
    const back = [row("09:00", 50_00, 100_00), row("10:00", 1_00, 119_00)];
    expect(explain(back, first)).toMatchObject([
      { amountMinor: 30_00, addedMinor: -20_00 },
      { amountMinor: 1_00, addedMinor: null },
    ]);
  });

  test("a purchase left out of reports is still offered for a gap", () => {
    const out = run([row("09:00", 50_00, 100_00), row("10:00", 1_00, 119_00)]);
    const [gap] = inferredOf(out);
    const [purchase] = out.transactions;
    if (!gap || !purchase) throw new Error("a purchase and a gap expected");
    purchase.excluded = true;
    const ledger = tempLedger();
    try {
      replaceDerived(ledger.db, out);
      expect(purchasesFor(ledger.db, gap, out.accounts, "Asia/Qatar")).toEqual([purchase]);
    } finally {
      ledger.cleanup();
    }
  });

  test("never to nothing or less", () => {
    const back = [row("09:00", 20_00, 100_00), row("10:00", 1_00, 119_00)];
    expect(explain(back, first)[1]).toMatchObject({ kind: "gap", amountMinor: 20_00 });
  });

  test("only on the same account", () => {
    const other = [
      row("08:00", 5_00, 100_00, { account: "CUR1" }),
      row("09:00", 5_00, 100_00),
      row("10:00", 1_00, 89_00),
    ];
    expect(explain(other, first)[2]).toMatchObject({ kind: "gap", amountMinor: 10_00 });
  });
});

test("a note does nothing once the gap has another amount", () => {
  const entries = [row("09:00", 5_00, 100_00), row("10:00", 1_00, 89_00)];
  expect(explain(entries, named)[1]).toMatchObject({ kind: "purchase", merchant: "Zebra" });
  expect(explain(entries, named, 9_00)[1]).toMatchObject({ kind: "gap", merchant: null });
});

test("what the user said goes before a card payment passbook worked out", () => {
  const card = { account: undefined, card: "CC1" };
  const rows = explain(
    [
      row("09:00", 1_00, 100_00, card),
      row("09:05", 1_00, 900_00),
      row("12:00", 1_00, 599_00, card),
      row("13:00", 1_00, 399_00),
    ],
    () => ({ kind: "transfer_in", name: "Sample", happenedOn: null }),
  );
  expect(rows.filter((tx) => tx.windowStart !== null)).toMatchObject([
    { kind: "transfer_in", counterparty: "Sample", source: "manual", internal: false },
    { kind: "gap", status: "inferred", internal: false },
  ]);
});
