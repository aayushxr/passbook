import { describe, expect, test } from "bun:test";
import {
  type FakeLine,
  type FakeStatement,
  statementRows,
} from "../../test/helpers/statement-pdf.ts";
import { builtinPacks } from "../packs/builtin.ts";
import { parsePack } from "../packs/index.ts";
import { readStatement } from "./read.ts";

const packs = Object.entries(builtinPacks).map(([name, yaml]) => parsePack(yaml, name));
const read = (fake: FakeStatement) => readStatement(statementRows(fake), packs);
const line = (over: Partial<FakeLine>) =>
  read({ lines: [{ date: "05/03/2026", type: "NAPS-PURCHASE", amount: -1250, ...over }] }).statement
    .lines[0];

describe("a QNB savings statement", () => {
  test("gives the account, the period, the balances and every line across pages", () => {
    const lines = Array.from({ length: 30 }, (_, i) => ({
      date: `${String(i + 1).padStart(2, "0")}/03/2026`,
      type: "INT/PFT",
      amount: i % 2 ? 150 : -100,
    }));
    const { pack, layout, statement, last4 } = read({ lines, opening: 500 });
    expect([pack.id, layout.id, last4]).toEqual(["qnb", "savings", "2333"]);
    expect(statement).toMatchObject({
      currency: "QAR",
      openingMinor: 500,
      closingMinor: 1250,
      startsOn: "2026-03-01",
      endsOn: "2026-03-30",
    });
    expect(statement.lines.map((l) => l.amountMinor)).toEqual(lines.map((l) => l.amount));
  });

  test("reads the shop, the time and the reference of a purchase in Qatar", () => {
    expect(
      line({
        details: ["444455555XXXXXX1234", "POS ZEBRA CAFE DOHA", "04/03 2315 634 123456789012"],
      }),
    ).toEqual({
      postedOn: "2026-03-05",
      occurredAt: "2026-03-04T20:15:00.000Z",
      purchasedOn: "2026-03-04",
      amountMinor: -1250,
      balanceMinor: 98_750,
      kind: "purchase",
      name: "ZEBRA CAFE DOHA",
      reference: "123456789012",
      foreignAmountMinor: null,
      foreignCurrency: null,
    });
    const other = ["444455555XXXXXX1234", "T00001", "ZEBRA CAFE", "04/03 2315 634A 123456789012"];
    expect(line({ type: "POS-PURCHASE", details: other })?.name).toBe("ZEBRA CAFE");
  });

  test("reads the amount in the currency of a purchase abroad", () => {
    const details = (paid: string) => [
      "444455XXXXXX1234 AUTH VISA 000111",
      paid,
      "MADEUP.EXAMPLE",
      "12345678901234567890123",
    ];
    expect(line({ type: "POS-PURCHASE", details: details("840 3.40 03032026") })).toMatchObject({
      name: "MADEUP.EXAMPLE",
      occurredAt: null,
      purchasedOn: "2026-03-03",
      foreignAmountMinor: 340,
      foreignCurrency: "USD",
    });
    expect(
      line({ type: "POS-PURCHASE", details: details("634 12.50 03032026") })?.foreignCurrency,
    ).toBeNull();
    expect(
      line({ type: "POS-PURCHASE", details: details("392 1,200.00 03032026") })?.foreignAmountMinor,
    ).toBe(1200);
  });

  test("reads the person of a transfer and leaves account numbers out", () => {
    const statement = read({
      lines: [
        {
          date: "05/03/2026",
          type: "FAWRAN DR",
          amount: -5000,
          details: ["AB111122223333", "QA00TEST000000000000000000001", "SAMPLE PERSON", "99887766"],
        },
      ],
    });
    expect(statement.statement.lines[0]).toMatchObject({
      kind: "transfer_out",
      name: "SAMPLE PERSON",
      reference: "99887766",
    });
    expect(JSON.stringify(statement.statement)).not.toContain("QA00");
    expect(JSON.stringify(statement.statement)).not.toContain("222222");
  });

  test("puts a purchase from December on a January statement in the old year", () => {
    const details = ["4XXX1234", "POS SHOP", "31/12 1000 634 1234"];
    expect(line({ date: "02/01/2026", details })?.purchasedOn).toBe("2025-12-31");
  });

  test("keeps a line of a type the pack does not list", () => {
    expect(line({ type: "SOMETHING NEW", details: ["PRIVATE NOTE"] })).toMatchObject({
      kind: "debit",
      name: null,
    });
    expect(line({ type: "SOMETHING NEW", amount: 5 })?.kind).toBe("credit");
  });
});

describe("a statement that is wrong", () => {
  const lines: FakeLine[] = [
    { date: "01/03/2026", type: "INT/PFT", amount: 100 },
    { date: "02/03/2026", type: "SALARY", amount: 900 },
    { date: "03/03/2026", type: "Charges/Fees", amount: -50 },
  ];
  const drop =
    (start: string): FakeStatement["edit"] =>
    (pages) => {
      const page = pages[0] ?? [];
      page.splice(
        page.findIndex((row) => row.some(({ text }) => text.startsWith(start))),
        1,
      );
    };
  const change =
    (from: string, to: string): FakeStatement["edit"] =>
    (pages) => {
      const cell = pages.flat(2).findLast(({ text }) => text === from);
      if (cell) cell.text = to;
    };

  test.each([
    ["a line that is missing", drop("02/03/2026"), "balance on line 2, of 2026-03-03"],
    ["a changed amount", change("9.00", "8.00"), "balance on line 2, of 2026-03-02"],
    ["a changed closing balance", change("1,009.50", "1,009.60"), "closing balance"],
    ["a missing end", drop("CLOSING BALANCE"), 'no "CLOSING BALANCE" row'],
    ["dates out of order", change("03/03/2026", "01/01/2026"), "dated before the line above it"],
    ["a date that is not one", change("02/03/2026", "42/03/2026"), "line 2 has no date"],
    ["an unreadable amount", change("9.00", "9.0.0"), "needs one amount and a balance"],
    ["headings that are missing", drop("Date"), "not a statement passbook knows"],
  ])("refuses %s", (_, edit, problem) => {
    expect(() => read({ lines, edit })).toThrow(problem);
  });

  test("refuses a currency the pack does not list, and an empty table", () => {
    expect(() => read({ lines, currency: "SHELLS" })).toThrow('is in "SHELLS"');
    expect(() => read({ lines: [] })).toThrow("no transactions");
  });
});
