import { describe, expect, test } from "bun:test";
import { at, type Entry, run } from "../derive/testing.ts";
import { isSpending } from "../ledger/queries.ts";
import type { DeriveOutput, Statement, StatementLine, Transaction } from "../types.ts";
import { checkOverlap } from "./import.ts";
import { coverage, reconcile, similarNames } from "./reconcile.ts";

interface Line extends Partial<StatementLine> {
  /** Day of March 2026. */
  day: number;
  amount: number;
}

const date = (day: number) => `2026-03-${String(day).padStart(2, "0")}`;

function statement(lines: Line[], over: Partial<Statement> = {}): Statement {
  let balance = over.openingMinor ?? 100_000;
  const built = lines.map(({ day, amount, ...rest }): StatementLine => {
    balance += amount;
    return {
      postedOn: date(day),
      occurredAt: null,
      purchasedOn: null,
      amountMinor: amount,
      balanceMinor: balance,
      kind: amount < 0 ? "purchase" : "credit",
      name: null,
      reference: null,
      foreignAmountMinor: null,
      foreignCurrency: null,
      ...rest,
    };
  });
  return {
    id: "s1",
    bank: "alpha",
    accountId: "alpha:SAV1",
    numberHash: "n1",
    last4: "0001",
    fileName: "march.pdf",
    fileHash: "f1",
    currency: "QAR",
    openingMinor: 100_000,
    closingMinor: balance,
    startsOn: built[0]?.postedOn ?? date(1),
    endsOn: built.at(-1)?.postedOn ?? date(1),
    importedAt: "2026-04-01T00:00:00.000Z",
    lines: built,
    picks: new Map(),
    ...over,
  };
}

const paid = (
  time: string,
  amount: number,
  merchant: string,
  over: Partial<Entry> = {},
): Entry => ({
  at: time,
  kind: "purchase",
  account: "SAV1",
  amountMinor: amount,
  merchant,
  ...over,
});

const lay = (entries: Entry[], ...statements: Statement[]) =>
  reconcile(run(entries), statements, "Asia/Qatar");
const rowsOf = ({ transactions }: DeriveOutput) => transactions;
const byGuid = (rows: Transaction[], guid: string) => rows.find((tx) => tx.messageGuid === guid);
/** A first and a last line that no text fits, so that the statement covers 1 to 28 March. */
const month = (...lines: Line[]): Line[] => [
  { day: 1, amount: 1 },
  ...lines,
  { day: 28, amount: 2 },
];

describe("matching", () => {
  test("a text and its line become one row with the statement's amount and the text's time", () => {
    const { output } = lay(
      [paid("5 10:00", 1000, "Zebra Cafe", { approximate: true, status: "pending" })],
      statement([{ day: 7, amount: -1000, name: "ZEBRA CAFE DOHA", reference: "77" }]),
    );
    expect(rowsOf(output)).toHaveLength(1);
    expect(rowsOf(output)[0]).toMatchObject({
      messageGuid: "m1",
      source: "both",
      status: "posted",
      approximate: false,
      amountMinor: 1000,
      merchant: "Zebra Cafe",
      statementName: "ZEBRA CAFE DOHA",
      reference: "77",
      occurredAt: at("5 10:00"),
      postedOn: date(7),
      textAmountMinor: null,
    });
  });

  test("the printed time decides between equal amounts", () => {
    const { output } = lay(
      [paid("5 10:00", 1000, "Kiosk"), paid("5 18:00", 1000, "Kiosk")],
      statement([{ day: 6, amount: -1000, occurredAt: at("5 18:01"), purchasedOn: date(5) }]),
    );
    expect(byGuid(rowsOf(output), "m1")?.source).toBe("text");
    expect(byGuid(rowsOf(output), "m2")?.source).toBe("both");
  });

  test("the shop's name decides between equal amounts", () => {
    const { output } = lay(
      [paid("5 10:00", 1000, "Zebra"), paid("5 11:00", 1000, "Kiosk")],
      statement([
        { day: 6, amount: -1000, name: "KIOSK DOHA" },
        { day: 6, amount: -1000, name: "ZEBRA DOHA" },
      ]),
    );
    expect(byGuid(rowsOf(output), "m1")?.statementName).toBe("ZEBRA DOHA");
    expect(byGuid(rowsOf(output), "m2")?.statementName).toBe("KIOSK DOHA");
  });

  test("a foreign amount matches, and the text's own is kept", () => {
    const { output } = lay(
      [paid("5 10:00", 340, "Madeup", { currency: "USD" })],
      statement([
        { day: 7, amount: -1250, name: "OTHER", foreignAmountMinor: 340, foreignCurrency: "USD" },
      ]),
    );
    expect(rowsOf(output)[0]).toMatchObject({
      amountMinor: 1250,
      currency: "QAR",
      textAmountMinor: 340,
      textCurrency: "USD",
      foreignAmountMinor: 340,
    });
  });

  test("an amount that was not final can move by 5% when the shop agrees", () => {
    const settle = (amount: number, name: string, status: Entry["status"] = "pending") =>
      rowsOf(
        lay([paid("5 10:00", 1000, "Zebra", { status })], statement([{ day: 7, amount, name }]))
          .output,
      ).length;
    expect(settle(-1050, "ZEBRA DOHA")).toBe(1);
    expect(settle(-1051, "ZEBRA DOHA")).toBe(2);
    expect(settle(-1050, "KIOSK DOHA")).toBe(2);
    expect(settle(-1050, "ZEBRA DOHA", "posted")).toBe(2);
  });

  test.each([
    [4, 1],
    [12, 1],
    [3, 2],
    [13, 2],
  ])("a text of the 5th and a line of the %ith give %i rows", (day, rows) => {
    const { output } = lay([paid("5 10:00", 1000, "Zebra")], statement([{ day, amount: -1000 }]));
    expect(rowsOf(output)).toHaveLength(rows);
  });

  test("a debit never matches a credit, nor a text of another account", () => {
    const { output } = lay(
      [paid("5 10:00", 1000, "Zebra"), paid("5 10:00", 2000, "Zebra", { account: "CUR1" })],
      statement([
        { day: 5, amount: 1000 },
        { day: 5, amount: -2000 },
      ]),
    );
    expect(rowsOf(output)).toHaveLength(4);
  });
});

describe("a line that could be several texts", () => {
  const texts = [paid("5 10:00", 1000, "Zebra"), paid("5 11:00", 1000, "Kiosk")];
  const lines = month({ day: 6, amount: -1000, name: "SOMETHING ELSE" });

  test("is kept beside them, and only its own row counts as spending", () => {
    const { output, results } = lay(texts, statement(lines));
    expect(results.get("s1")?.[1]?.options).toHaveLength(2);
    const doubtful = rowsOf(output).filter((tx) => tx.possibleDuplicate);
    expect(doubtful.map((tx) => tx.source).sort()).toEqual(["statement", "text", "text"]);
    expect(
      rowsOf(output)
        .filter(isSpending)
        .map((tx) => tx.source),
    ).toEqual(["statement"]);
  });

  test("follows what the user said", () => {
    const kiosk = byGuid(run(texts).transactions, "m2")?.id ?? "";
    const picked = lay(texts, statement(lines, { picks: new Map([[1, kiosk]]) }));
    expect(byGuid(rowsOf(picked.output), "m2")?.source).toBe("both");
    expect(byGuid(rowsOf(picked.output), "m1")?.status).toBe("not_on_statement");
    const none = lay(texts, statement(lines, { picks: new Map([[1, null]]) }));
    expect(none.results.get("s1")?.[1]).toMatchObject({ matched: false, options: [] });
    expect(rowsOf(none.output).some((tx) => tx.possibleDuplicate)).toBe(false);
  });

  test("is no question when the texts are alike: the first one takes it", () => {
    const { output, results } = lay(
      [paid("5 10:00", 1000, "Zebra"), paid("5 11:00", 1000, "Zebra")],
      statement(month({ day: 6, amount: -1000 })),
    );
    expect(results.get("s1")?.[1]?.options).toEqual([]);
    expect(byGuid(rowsOf(output), "m1")?.source).toBe("both");
  });
});

describe("what the statement does not have", () => {
  test("a text whose every possible day is covered stops counting as spending", () => {
    const { output } = lay(
      [
        paid("5 10:00", 1000, "Zebra"),
        paid("22 10:00", 2000, "Zebra"),
        paid("1 10:00", 3000, "Zebra"),
      ],
      statement(month()),
    );
    const status = (guid: string) => byGuid(rowsOf(output), guid)?.status;
    expect(status("m1")).toBe("not_on_statement");
    // Its line can still come on the next statement, or have been on the one before.
    expect(status("m2")).toBe("posted");
    expect(status("m3")).toBe("posted");
  });

  test("a gap goes when it lies wholly inside the period", () => {
    const entries = [2, 10, 20, 30].map((day, i) =>
      paid(`${day} 10:00`, 100, "Zebra", { balanceMinor: 50_000 - i * 5000 }),
    );
    expect(run(entries).transactions.filter((tx) => tx.kind === "gap")).toHaveLength(3);
    const left = rowsOf(lay(entries, statement(month())).output).filter((tx) => tx.kind === "gap");
    expect(left.map((tx) => tx.occurredAt)).toEqual([at("30 10:00")]);
  });

  test("a line no text told of is a row of its own, in the order of time", () => {
    const { output } = lay(
      [paid("5 10:00", 1000, "Zebra"), paid("9 10:00", 1000, "Zebra")],
      statement([
        { day: 5, amount: -1000 },
        { day: 7, amount: -500, kind: "transfer_out", name: "SAMPLE PERSON" },
        { day: 9, amount: -1000 },
      ]),
    );
    expect(rowsOf(output)[1]).toMatchObject({
      messageGuid: null,
      source: "statement",
      accountResolution: "statement",
      counterparty: "SAMPLE PERSON",
      merchant: null,
      balanceMinor: null,
      occurredAt: "2026-03-06T21:00:00.000Z",
    });
    expect(rowsOf(output)[1]?.id).toMatch(/^st_[0-9a-f]{16}$/);
  });
});

test("a transfer only the statement tells of still pairs with the other account", () => {
  const { output } = lay(
    [
      { at: "7 10:00", kind: "transfer_in", account: "CUR1", amountMinor: 500 },
      paid("5 10:00", 100, "Zebra"),
    ],
    statement([
      { day: 5, amount: -100 },
      { day: 7, amount: -500, kind: "transfer_out" },
    ]),
  );
  expect(rowsOf(output).filter((tx) => tx.internal)).toHaveLength(2);
});

test("a card payment worked out from two gaps is a gap again when the statement rules it out", () => {
  const entries: Entry[] = [
    paid("8 10:00", 100, "Zebra", { balanceMinor: 90_000 }),
    paid("8 11:00", 100, "Zebra", { account: undefined, card: "CC1", balanceMinor: 10_000 }),
    paid("8 13:00", 100, "Zebra", { account: undefined, card: "CC1", balanceMinor: 59_900 }),
    paid("8 15:00", 100, "Zebra", { balanceMinor: 39_900 }),
  ];
  const inferred = (rows: Transaction[]) =>
    rows.filter((tx) => tx.status === "inferred").map((tx) => `${tx.accountId} ${tx.kind}`);
  expect(inferred(run(entries).transactions)).toEqual([
    "alpha:CC1 card_payment",
    "alpha:SAV1 card_payment",
  ]);
  const without = lay(entries, statement(month())).output;
  expect(inferred(rowsOf(without))).toEqual(["alpha:CC1 gap"]);
  const paidOnIt = statement([...month(), { day: 8, amount: -50_000, kind: "transfer_out" }]);
  expect(inferred(rowsOf(lay(entries, paidOnIt).output))).toEqual(["alpha:CC1 card_payment"]);
});

describe("several statements", () => {
  test("a line two of them have is one row", () => {
    const first = statement([
      { day: 1, amount: -100 },
      { day: 5, amount: -200 },
    ]);
    const second = statement(
      [
        { day: 5, amount: -200 },
        { day: 9, amount: -300 },
      ],
      { id: "s2", openingMinor: 99_900 },
    );
    const { output, results } = lay([], first, second);
    expect(rowsOf(output).map((tx) => tx.amountMinor)).toEqual([100, 200, 300]);
    expect(results.get("s2")?.[0]?.transaction).toBe(
      results.get("s1")?.[1]?.transaction as Transaction,
    );
    expect(output.accounts.map(({ id }) => id)).toEqual(["alpha:SAV1"]);
  });

  test("two repeats of one line in a statement stay two rows", () => {
    const back = statement([
      { day: 5, amount: -100 },
      { day: 5, amount: 100 },
      { day: 5, amount: -100 },
    ]);
    expect(new Set(rowsOf(lay([], back).output).map((tx) => tx.id)).size).toBe(3);
  });

  test("they join up when they touch, or when one ends on the balance the next begins with", () => {
    const one = (from: number, to: number, openingMinor: number, closingMinor: number) =>
      statement([], { startsOn: date(from), endsOn: date(to), openingMinor, closingMinor });
    expect(coverage([one(9, 20, 7, 8), one(1, 10, 5, 7)])).toEqual([
      { from: date(1), to: date(20) },
    ]);
    expect(coverage([one(1, 5, 5, 7), one(9, 20, 7, 8)])).toEqual([
      { from: date(1), to: date(20) },
    ]);
    expect(coverage([one(1, 5, 5, 7), one(9, 20, 6, 8)])).toHaveLength(2);
  });

  test("they may overlap only where they agree", () => {
    const lines: Line[] = [
      { day: 1, amount: -100 },
      { day: 5, amount: -200 },
      { day: 5, amount: -300 },
      { day: 9, amount: -400 },
    ];
    const full = statement(lines);
    // Made during the 5th, before the last payment of that day.
    expect(() => checkOverlap(statement(lines.slice(0, 2)), [full])).not.toThrow();
    expect(() => checkOverlap(full, [statement(lines.slice(0, 2))])).not.toThrow();
    const without = statement(lines.toSpliced(1, 1));
    expect(() => checkOverlap(without, [full])).toThrow("different transactions");
  });
});

test("nothing changes without a statement, and the input never does", () => {
  const derived = run([paid("5 10:00", 1000, "Zebra", { status: "pending" })]);
  expect(reconcile(derived, [], "Asia/Qatar").output).toBe(derived);
  const before = structuredClone(derived);
  reconcile(derived, [statement([{ day: 5, amount: -1000 }])], "Asia/Qatar");
  expect(derived).toEqual(before);
});

test.each([
  ["Zebra Cafe", "ZEBRA CAFE DOHA QA", true],
  ["Zebra", "ZEBRACAFE", true],
  ["The Zebra", "ZEBRA", true],
  ["Kiosk Doha", "ZEBRA DOHA", false],
  ["AB", "ABC", false],
  [null, "ZEBRA", false],
])("%p and %p look alike: %p", (a, b, alike) => {
  expect(similarNames(a, b)).toBe(alike);
});
