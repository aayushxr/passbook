import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { DeriveOutput, Transaction } from "../types.ts";
import { finishRun, openLedger, replaceDerived, startRun, upsertMessages } from "./index.ts";
import {
  balanceHistory,
  cashFlow,
  getTransaction,
  isSpending,
  type ListTransactionsParams,
  ledgerStatus,
  listAccounts,
  listTransactions,
  netWorth,
  QueryError,
  spendingSummary,
  type TransactionPage,
} from "./queries.ts";
import {
  makeAccount,
  makeCard,
  makeMessage,
  makeTransaction,
  type TempLedger,
  tempLedger,
  txId,
} from "./testing.ts";

// Every date filter below is read in Qatar time, three hours ahead of UTC all year. The
// day 2025-03-10 therefore starts at 2025-03-09T21:00:00Z.
const TZ = "Asia/Qatar";

const SAV = "qnb:SAVPLUS1";
const VISA = "qnb:VISA2";

const GAP_ID = "gap_0123456789abcdef";

/** The seeded transactions by a short name, oldest first. All of it is made up. */
const SEED: Record<string, Transaction> = {
  // One second before midnight in Qatar on 9 March.
  a: makeTransaction("g-a", {
    accountId: SAV,
    cardId: "qnb:MDEBIT2",
    amountMinor: 4500,
    merchant: "NOOR MINI MART",
    balanceMinor: 995500,
    occurredAt: "2025-03-09T20:59:59.000Z",
    accountResolution: "card_link",
  }),
  // Midnight exactly, so the first instant of 10 March.
  b: makeTransaction("g-b", {
    accountId: SAV,
    cardId: "qnb:MDEBIT2",
    amountMinor: 12000,
    merchant: "NOOR MINI MART",
    balanceMinor: 983500,
    occurredAt: "2025-03-09T21:00:00.000Z",
    accountResolution: "card_link",
  }),
  c: makeTransaction("g-c", {
    accountId: SAV,
    kind: "cash_withdrawal",
    amountMinor: 50000,
    balanceMinor: 933500,
    occurredAt: "2025-03-10T09:00:00.000Z",
    templateId: "atm-withdrawal",
    accountResolution: "label",
  }),
  d: makeTransaction("g-d", {
    accountId: SAV,
    kind: "transfer_out",
    amountMinor: 20000,
    counterparty: "FALCON TRADING",
    occurredAt: "2025-03-11T10:00:00.000Z",
    templateId: "fawran-out",
    accountResolution: "default",
  }),
  e: makeTransaction("g-e", {
    accountId: SAV,
    kind: "salary",
    direction: "credit",
    amountMinor: 300000,
    counterparty: "DUNE HOLDINGS",
    balanceMinor: 1213500,
    occurredAt: "2025-03-12T05:00:00.000Z",
    templateId: "salary",
    accountResolution: "label",
  }),
  f: makeTransaction("g-f", {
    accountId: VISA,
    cardId: VISA,
    status: "pending",
    amountMinor: 7700,
    approximate: true,
    merchant: "100% JUICE_BAR",
    occurredAt: "2025-03-12T12:00:00.000Z",
    templateId: "credit-card-purchase",
    accountResolution: "label",
  }),
  g: makeTransaction("g-g", {
    accountId: VISA,
    cardId: VISA,
    status: "declined",
    amountMinor: 99900,
    merchant: "SAND DUNE CAFE",
    occurredAt: "2025-03-13T08:00:00.000Z",
    templateId: "credit-card-declined",
    accountResolution: "label",
  }),
  h: makeTransaction("g-h", {
    id: GAP_ID,
    messageGuid: null,
    accountId: SAV,
    kind: "gap",
    status: "inferred",
    amountMinor: 1500,
    occurredAt: "2025-03-14T08:00:00.000Z",
    windowStart: "2025-03-12T05:00:00.000Z",
    templateId: null,
    accountResolution: "label",
  }),
  // A card payment: both sides are the user's own, so neither is spending or income.
  i: makeTransaction("g-i", {
    accountId: SAV,
    kind: "transfer_out",
    amountMinor: 100000,
    balanceMinor: 1112000,
    occurredAt: "2025-03-15T08:00:00.000Z",
    templateId: "transfer-out",
    accountResolution: "label",
    internal: true,
  }),
  j: makeTransaction("g-j", {
    accountId: VISA,
    cardId: VISA,
    kind: "card_payment",
    direction: "credit",
    amountMinor: 100000,
    balanceMinor: 1500000,
    occurredAt: "2025-03-15T08:01:00.000Z",
    templateId: "card-payment",
    accountResolution: "label",
    internal: true,
  }),
  k: makeTransaction("g-k", {
    accountId: VISA,
    cardId: VISA,
    amountMinor: 2500,
    currency: "USD",
    merchant: "ORBIT BOOKS",
    occurredAt: "2025-03-16T08:00:00.000Z",
    templateId: "credit-card-purchase",
    accountResolution: "label",
  }),
  // 31 March in UTC and 1 April in Qatar. The card is linked to no account.
  l: makeTransaction("g-l", {
    cardId: "qnb:MDEBIT5",
    amountMinor: 4500,
    merchant: "Noor Bakery",
    occurredAt: "2025-03-31T21:30:00.000Z",
  }),
  m: makeTransaction("g-m", {
    bank: "cbq",
    accountId: "cbq:CURRENT9",
    kind: "fee",
    amountMinor: 500,
    occurredAt: "2025-04-01T06:00:00.000Z",
    templateId: "fee",
    accountResolution: "label",
  }),
  n: makeTransaction("g-n", {
    accountId: SAV,
    kind: "refund",
    direction: "credit",
    amountMinor: 4500,
    merchant: "NOOR MINI MART",
    balanceMinor: 1116500,
    occurredAt: "2025-04-02T06:00:00.000Z",
    templateId: "refund",
    accountResolution: "card_link",
  }),
  // The bank printed no amount on this decline.
  o: makeTransaction("g-o", {
    accountId: VISA,
    cardId: VISA,
    status: "declined",
    amountMinor: null,
    merchant: "SAND DUNE CAFE",
    occurredAt: "2025-04-03T06:00:00.000Z",
    templateId: "credit-card-declined",
    accountResolution: "label",
  }),
  p: makeTransaction("g-p", {
    accountId: SAV,
    kind: "debit",
    amountMinor: 3000,
    counterparty: "MUNICIPAL SERVICES",
    balanceMinor: 1113500,
    occurredAt: "2025-04-04T06:00:00.000Z",
    templateId: "debit",
    accountResolution: "label",
  }),
};

const NAME_OF = new Map(Object.entries(SEED).map(([name, t]) => [t.id, name]));
const ALL_STATUSES = ["posted", "pending", "declined", "inferred"] as const;

const DERIVED: DeriveOutput = {
  accounts: [
    makeAccount({
      id: SAV,
      nickname: "Savings",
      balanceMinor: 1113500,
      balanceAt: "2025-04-04T06:00:00.000Z",
      firstSeenAt: "2025-03-09T20:59:59.000Z",
      lastSeenAt: "2025-04-04T06:00:00.000Z",
    }),
    makeAccount({
      id: VISA,
      kind: "credit_card",
      nickname: "Visa",
      creditLimitMinor: 2000000,
      balanceMinor: 1500000,
      balanceAt: "2025-03-15T08:01:00.000Z",
    }),
    makeAccount({ id: "qnb:VISA3", kind: "credit_card", balanceMinor: 300000 }),
    makeAccount({ id: "cbq:CURRENT9" }),
  ],
  cards: [
    makeCard({ id: "qnb:MDEBIT2", accountId: SAV, linkSource: "config" }),
    makeCard({ id: "qnb:MDEBIT5" }),
    makeCard({ id: VISA, kind: "credit_card", accountId: VISA, linkSource: "self" }),
    makeCard({ id: "qnb:VISA3", kind: "credit_card", accountId: "qnb:VISA3", linkSource: "self" }),
  ],
  transactions: Object.values(SEED),
};

let ledger: TempLedger;

beforeAll(() => {
  ledger = tempLedger();
  upsertMessages(
    ledger.db,
    Object.values(SEED)
      .filter((t) => t.messageGuid !== null)
      .map((t, i) =>
        makeMessage(t.messageGuid as string, {
          rowId: i + 1,
          receivedAt: t.occurredAt,
          rawText: `made-up text of ${t.messageGuid}`,
        }),
      ),
  );
  replaceDerived(ledger.db, DERIVED);
});

afterAll(() => {
  ledger.cleanup();
});

const list = (params: Omit<ListTransactionsParams, "timezone"> = {}): TransactionPage =>
  listTransactions(ledger.db, { timezone: TZ, ...params });

/** The seed names of a page, in the order returned. */
const names = (params: Omit<ListTransactionsParams, "timezone"> = {}): string =>
  list(params)
    .transactions.map((t) => NAME_OF.get(t.id))
    .join("");

describe("listTransactions", () => {
  test("returns posted, pending and inferred rows by default, newest first", () => {
    const page = list();
    expect(page.transactions.map((t) => NAME_OF.get(t.id)).join("")).toBe("pnmlkjihfedcba");
    expect(page.count).toBe(14);
    expect(page.nextCursor).toBeNull();
    expect(page.transactions[0]).toEqual(SEED.p as Transaction);
    expect(page.transactions.some((t) => t.status === "declined")).toBe(false);
  });

  test("shows declined rows only when statuses asks for them", () => {
    expect(names({ statuses: ["declined"] })).toBe("og");
    expect(names({ statuses: ["pending"] })).toBe("f");
    expect(names({ statuses: ["inferred"] })).toBe("h");
    expect(names({ statuses: ["posted", "declined"] })).toBe("ponmlkjigedcba");
    expect(names({ statuses: [...ALL_STATUSES] })).toBe("ponmlkjihgfedcba");
    expect(names({ statuses: [] })).toBe("pnmlkjihfedcba");
  });

  test("filters by direction", () => {
    expect(names({ type: "credit" })).toBe("nje");
    expect(names({ type: "debit" })).toBe("pmlkihfdcba");
  });

  test("reads dates in the given timezone, start inclusive and end exclusive", () => {
    expect(names({ startDate: "2025-03-10" })).toBe("pnmlkjihfedcb");
    expect(names({ endDate: "2025-03-10" })).toBe("a");
    expect(names({ startDate: "2025-03-10", endDate: "2025-03-11" })).toBe("cb");
    expect(names({ startDate: "2025-03-09", endDate: "2025-03-10" })).toBe("a");
    // 21:30 UTC on 31 March is already 1 April in Qatar.
    expect(names({ startDate: "2025-04-01" })).toBe("pnml");
    expect(names({ endDate: "2025-04-01" })).toBe("kjihfedcba");
    expect(listTransactions(ledger.db, { timezone: "UTC", startDate: "2025-04-01" }).count).toBe(3);
    expect(listTransactions(ledger.db, { timezone: "UTC", endDate: "2025-03-10" }).count).toBe(2);
  });

  test("filters by account, bank and kind", () => {
    expect(names({ accountIds: [VISA] })).toBe("kjf");
    expect(names({ accountIds: [VISA, "cbq:CURRENT9"] })).toBe("mkjf");
    expect(names({ accountIds: ["qnb:NOSUCH"] })).toBe("");
    expect(names({ banks: ["cbq"] })).toBe("m");
    expect(names({ banks: ["cbq", "qnb"] })).toBe("pnmlkjihfedcba");
    expect(names({ kinds: ["purchase"] })).toBe("lkfba");
    expect(names({ kinds: ["gap"] })).toBe("h");
    expect(names({ kinds: ["salary", "refund"] })).toBe("ne");
  });

  test("filters by amount", () => {
    expect(names({ minAmount: 500 })).toBe("jiec");
    expect(names({ maxAmount: 30 })).toBe("pmkh");
    expect(names({ minAmount: 45, maxAmount: 77 })).toBe("nlfa");
    expect(names({ amount: 45 })).toBe("nla");
    expect(names({ amount: 0.01 })).toBe("");
    // A row with no amount has nothing to compare, so no amount filter keeps it.
    expect(names({ statuses: ["declined"], minAmount: 0 })).toBe("g");
  });

  test("compares an amount in the decimal places of each row's own currency", () => {
    const own = tempLedger();
    try {
      const amounts: [string, number, string][] = [
        ["riyals", 1250, "QAR"],
        ["dinars", 12500, "KWD"],
        ["more dinars", 12345, "KWD"],
        ["yen", 1250, "JPY"],
        ["few yen", 12, "JPY"],
      ];
      const transactions = amounts.map(([name, amountMinor, currency], index) =>
        makeTransaction(name, {
          amountMinor,
          currency,
          occurredAt: `2025-03-0${index + 1}T00:00:00.000Z`,
        }),
      );
      replaceDerived(own.db, { accounts: [], cards: [], transactions });
      const found = (params: Omit<ListTransactionsParams, "timezone">) =>
        listTransactions(own.db, { timezone: TZ, sortOrder: "asc", ...params }).transactions.map(
          (t) => t.messageGuid,
        );
      expect(found({ amount: 12.5 })).toEqual(["riyals", "dinars"]);
      expect(found({ amount: 12.345 })).toEqual(["more dinars"]);
      expect(found({ minAmount: 1000 })).toEqual(["yen"]);
      expect(found({ maxAmount: 12.4 })).toEqual(["more dinars", "few yen"]);
      expect(found({ sortBy: "amount" })).toEqual([
        "few yen",
        "more dinars",
        "riyals",
        "dinars",
        "yen",
      ]);
    } finally {
      own.cleanup();
    }
  });

  test("an amount is read digit by digit, and one that is not plain is refused by name", () => {
    // Multiplying by 100 gives 1989.9999999999998 for the first.
    expect(names({ amount: 19.9 })).toBe("");
    for (const bad of [-1, 1.23456, 0.1 + 0.2, 1e21, 1e-7, Number.NaN, 9007199254740991]) {
      expect(() => list({ minAmount: bad })).toThrow(QueryError);
      expect(() => list({ minAmount: bad })).toThrow(/^min_amount must be an amount/);
    }
  });

  test("refuses amount together with a bound", () => {
    const message = "amount cannot be combined with min_amount or max_amount";
    expect(() => list({ amount: 45, minAmount: 1 })).toThrow(message);
    expect(() => list({ amount: 45, maxAmount: 90 })).toThrow(message);
    expect(() => list({ amount: 45, minAmount: 0 })).toThrow(QueryError);
  });

  test("finds text in the merchant or the counterparty", () => {
    expect(names({ query: "noor" })).toBe("nlba");
    expect(names({ query: "NOOR MINI" })).toBe("nba");
    expect(names({ query: "falcon" })).toBe("d");
    expect(names({ query: "dune" })).toBe("e");
    expect(names({ query: "dune", statuses: [...ALL_STATUSES] })).toBe("oge");
    expect(names({ query: "no such place" })).toBe("");
    expect(names({ query: "   " })).toBe("pnmlkjihfedcba");
    // Characters that mean something to LIKE are matched as themselves.
    expect(names({ query: "100%" })).toBe("f");
    expect(names({ query: "%" })).toBe("f");
    expect(names({ query: "_" })).toBe("f");
    expect(names({ query: "N__R" })).toBe("");
  });

  test("spending_only keeps what SPEC 10.4 counts", () => {
    expect(names({ spendingOnly: true })).toBe("pmlkfdcba");
    expect(names({ spendingOnly: true, statuses: ["declined"] })).toBe("");
    expect(names({ spendingOnly: true, statuses: [...ALL_STATUSES] })).toBe("pmlkfdcba");
    expect(names({ spendingOnly: true, type: "credit" })).toBe("");
    expect(names({ spendingOnly: false })).toBe("pnmlkjihfedcba");
  });

  test("combines filters", () => {
    expect(names({ accountIds: [SAV], kinds: ["purchase"], startDate: "2025-03-10" })).toBe("b");
    expect(names({ banks: ["qnb"], type: "debit", minAmount: 100, endDate: "2025-03-15" })).toBe(
      "dcb",
    );
    expect(names({ query: "noor", type: "credit" })).toBe("n");
  });

  test("validates limit and applies the default of 25", () => {
    for (const limit of [0, -1, 101, 2.5, Number.NaN]) {
      expect(() => list({ limit })).toThrow("limit must be a whole number from 1 to 100");
    }
    expect(list({ limit: 1 }).count).toBe(1);
    expect(list({ limit: 100 }).count).toBe(14);

    const big = tempLedger();
    try {
      replaceDerived(big.db, {
        accounts: [],
        cards: [],
        transactions: Array.from({ length: 30 }, (_, i) =>
          makeTransaction(`g-${i}`, {
            occurredAt: `2025-03-10T09:00:${String(i).padStart(2, "0")}.000Z`,
          }),
        ),
      });
      const page = listTransactions(big.db, { timezone: TZ });
      expect(page.count).toBe(25);
      expect(page.transactions).toHaveLength(25);
      expect(page.nextCursor).not.toBeNull();
      const rest = listTransactions(big.db, { timezone: TZ, cursor: page.nextCursor as string });
      expect(rest.count).toBe(5);
      expect(rest.nextCursor).toBeNull();
    } finally {
      big.cleanup();
    }
  });

  test("refuses malformed dates, an empty range and an unknown timezone", () => {
    expect(() => list({ startDate: "2025-3-1" })).toThrow("start_date must be a date");
    expect(() => list({ startDate: "2025-02-30" })).toThrow("start_date must be a date");
    expect(() => list({ endDate: "01/04/2025" })).toThrow("end_date must be a date");
    expect(() => list({ startDate: "2025-03-10", endDate: "2025-03-10" })).toThrow(
      "end_date is exclusive and must be after start_date",
    );
    expect(() => list({ startDate: "2025-03-11", endDate: "2025-03-10" })).toThrow(QueryError);
    expect(() =>
      listTransactions(ledger.db, { timezone: "Mars/Olympus", startDate: "2025-03-10" }),
    ).toThrow('unknown timezone "Mars/Olympus"');
  });

  test("refuses a sort or direction it does not know", () => {
    expect(() => list({ sortBy: "merchant" as "date" })).toThrow("sort_by must be one of");
    expect(() => list({ sortOrder: "DESC; DROP TABLE transactions" as "desc" })).toThrow(
      "sort_order must be one of",
    );
    expect(() => list({ type: "both" as "debit" })).toThrow("type must be one of");
    expect(list().count).toBe(14);
  });
});

describe("listTransactions paging", () => {
  const everything = { statuses: [...ALL_STATUSES] };

  /** Follows cursors to the end and returns the pages. */
  function pages(params: Omit<ListTransactionsParams, "timezone" | "cursor">): TransactionPage[] {
    const out: TransactionPage[] = [];
    let cursor: string | undefined;
    do {
      const page = list({ ...params, cursor });
      out.push(page);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && out.length < 50);
    return out;
  }

  /** The order the query should produce, worked out here without SQL. */
  function expected(by: "date" | "amount", order: "asc" | "desc"): string[] {
    const key = (t: Transaction): string | number =>
      by === "date" ? t.occurredAt : (t.amountMinor ?? -1);
    // Rows with equal keys keep the order they were derived in, which a stable sort keeps.
    const sorted = Object.values(SEED).sort((x, y) => {
      const [kx, ky] = [key(x), key(y)];
      return kx === ky ? 0 : kx < ky ? -1 : 1;
    });
    return (order === "asc" ? sorted : sorted.reverse()).map((t) => t.id);
  }

  for (const sortBy of ["date", "amount"] as const) {
    for (const sortOrder of ["asc", "desc"] as const) {
      test(`walks every row once, sorted by ${sortBy} ${sortOrder}`, () => {
        const want = expected(sortBy, sortOrder);
        expect(want).toHaveLength(16);

        const whole = list({ ...everything, sortBy, sortOrder, limit: 100 });
        expect(whole.transactions.map((t) => t.id)).toEqual(want);
        expect(whole.nextCursor).toBeNull();

        // 16 rows in pages of 3 leaves a short last page. Pages of 4 and 16 end exactly
        // on a page boundary, where no further cursor may be offered.
        for (const limit of [1, 3, 4, 16]) {
          const walked = pages({ ...everything, sortBy, sortOrder, limit });
          expect(walked.flatMap((p) => p.transactions.map((t) => t.id))).toEqual(want);
          expect(walked).toHaveLength(Math.ceil(16 / limit));
          expect(walked.map((p) => p.count)).toEqual(walked.map((p) => p.transactions.length));
          expect(walked.at(-1)?.nextCursor).toBeNull();
          expect(walked.slice(0, -1).every((p) => p.nextCursor !== null)).toBe(true);
        }
      });
    }
  }

  test("sorts by amount with the largest first by default", () => {
    const amounts = list({ sortBy: "amount" }).transactions.map((t) => t.amountMinor);
    expect(amounts).toEqual([
      300000, 100000, 100000, 50000, 20000, 12000, 7700, 4500, 4500, 4500, 3000, 2500, 1500, 500,
    ]);
    expect(list({ sortOrder: "asc" }).transactions.map((t) => NAME_OF.get(t.id))[0]).toBe("a");
  });

  test("rows of one minute keep the order they were derived in, in both directions", () => {
    const own = tempLedger();
    try {
      const at = { occurredAt: "2025-03-10T09:00:00.000Z", accountId: SAV };
      const guids = ["t3", "t1", "t5", "t2", "t4"];
      const transactions = guids.map((guid, index) =>
        makeTransaction(guid, { ...at, balanceMinor: 1000 * (index + 1) }),
      );
      replaceDerived(own.db, { accounts: [makeAccount({ id: SAV })], cards: [], transactions });
      const walked = (sortBy: "date" | "amount", sortOrder: "asc" | "desc", rebuild: boolean) => {
        const seen: (string | null)[] = [];
        let cursor: string | undefined;
        do {
          const page = listTransactions(own.db, {
            timezone: TZ,
            limit: 2,
            sortBy,
            sortOrder,
            cursor,
          });
          seen.push(...page.transactions.map((t) => t.messageGuid));
          cursor = page.nextCursor ?? undefined;
          // An older text turns up between two pages and moves every position along.
          const older = makeTransaction("older", { occurredAt: "2025-03-01T00:00:00.000Z" });
          if (rebuild) {
            replaceDerived(own.db, {
              accounts: [makeAccount({ id: SAV })],
              cards: [],
              transactions: [older, ...transactions],
            });
          }
        } while (cursor !== undefined);
        return seen;
      };
      for (const by of ["date", "amount"] as const) {
        expect(walked(by, "asc", false)).toEqual(guids);
        expect(walked(by, "desc", false)).toEqual([...guids].reverse());
      }
      const history = balanceHistory(own.db, { accountId: SAV, timezone: TZ });
      expect(history?.points.map((p) => p.balanceMinor)).toEqual([1000, 2000, 3000, 4000, 5000]);
      expect(walked("date", "asc", true)).toEqual(guids);
    } finally {
      own.cleanup();
    }
  });

  test("pages through a filtered list", () => {
    const walked = pages({ spendingOnly: true, limit: 4 });
    expect(walked.map((p) => p.count)).toEqual([4, 4, 1]);
    expect(walked.flatMap((p) => p.transactions.map((t) => NAME_OF.get(t.id))).join("")).toBe(
      "pmlkfdcba",
    );
  });

  test("the cursor carries the sort to the next page", () => {
    const first = list({ sortBy: "amount", sortOrder: "asc", limit: 5 });
    const cursor = first.nextCursor as string;
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);

    // No sort given with the cursor: the page continues the sort it came from.
    const second = list({ cursor, limit: 5 });
    expect([...first.transactions, ...second.transactions].map((t) => t.id)).toEqual(
      list({ sortBy: "amount", sortOrder: "asc", limit: 10 }).transactions.map((t) => t.id),
    );
    // The same sort given again is fine.
    expect(list({ cursor, limit: 5, sortBy: "amount", sortOrder: "asc" })).toEqual(second);
    // A different one is refused, so a caller cannot change the sort between pages.
    expect(() => list({ cursor, sortBy: "date" })).toThrow(
      "cursor was issued for a different sort",
    );
    expect(() => list({ cursor, sortOrder: "desc" })).toThrow(QueryError);
  });

  test("refuses a cursor it did not issue", () => {
    const forged = (value: unknown): string =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const cursor of [
      "",
      "not a cursor",
      forged({ by: "date" }),
      forged([2, "date", "desc", "2025-03-10T09:00:00.000Z", 1]),
      forged([1, "date", "desc", "2025-03-10T09:00:00.000Z", 1, "tx_0"]),
      forged([2, "merchant", "desc", "x", 1, "tx_0"]),
      forged([2, "date", "sideways", "2025-03-10T09:00:00.000Z", 1, "tx_0"]),
      forged([2, "amount", "desc", "100", 1, "tx_0"]),
      forged([2, "date", "desc", 100, 1, "tx_0"]),
      forged([2, "date", "desc", "2025-03-10T09:00:00.000Z", "1", "tx_0"]),
    ]) {
      expect(() => list({ cursor })).toThrow("cursor is not one this server issued");
    }
  });

  test("a cursor stays good across a rebuild", () => {
    const own = tempLedger();
    try {
      replaceDerived(own.db, DERIVED);
      const params = { timezone: TZ, limit: 5 };
      const first = listTransactions(own.db, params);

      // The collector runs between the two pages: same rows again, and one new one that
      // sorts ahead of everything already read.
      const fresh = makeTransaction("g-new", { occurredAt: "2025-04-05T06:00:00.000Z" });
      replaceDerived(own.db, { ...DERIVED, transactions: [...DERIVED.transactions, fresh] });

      const rest: Transaction[] = [];
      let cursor = first.nextCursor;
      while (cursor !== null) {
        const page = listTransactions(own.db, { ...params, cursor });
        rest.push(...page.transactions);
        cursor = page.nextCursor;
      }
      expect([...first.transactions, ...rest].map((t) => NAME_OF.get(t.id)).join("")).toBe(
        "pnmlkjihfedcba",
      );
    } finally {
      own.cleanup();
    }
  });
});

describe("getTransaction", () => {
  test("returns the full row, with the message text when asked", () => {
    const withText = getTransaction(ledger.db, txId("g-b"), { includeText: true });
    expect(withText).toEqual({ ...(SEED.b as Transaction), rawText: "made-up text of g-b" });
  });

  test("leaves the text out when not asked", () => {
    const plain = getTransaction(ledger.db, txId("g-b"), { includeText: false });
    expect(plain).toEqual(SEED.b as Transaction);
    expect(plain && "rawText" in plain).toBe(false);
  });

  test("a gap row has no message, so its text is null", () => {
    expect(getTransaction(ledger.db, GAP_ID, { includeText: true })).toEqual({
      ...(SEED.h as Transaction),
      rawText: null,
    });
  });

  test("finds declined rows too, and returns null for an unknown id", () => {
    expect(getTransaction(ledger.db, txId("g-g"), { includeText: false })?.status).toBe("declined");
    expect(getTransaction(ledger.db, "tx_ffffffffffffffff", { includeText: true })).toBeNull();
    expect(getTransaction(ledger.db, "", { includeText: false })).toBeNull();
  });
});

describe("cashFlow", () => {
  test("separates currencies and puts refunds on the incoming side in local months", () => {
    const result = cashFlow(ledger.db, { timezone: TZ });
    expect(result).toEqual([
      {
        currency: "QAR",
        months: [
          {
            month: "2025-03",
            incomingMinor: 300000,
            incomingCount: 1,
            outgoingMinor: 94200,
            outgoingCount: 5,
          },
          {
            month: "2025-04",
            incomingMinor: 4500,
            incomingCount: 1,
            outgoingMinor: 8000,
            outgoingCount: 3,
          },
        ],
      },
      {
        currency: "USD",
        months: [
          {
            month: "2025-03",
            incomingMinor: 0,
            incomingCount: 0,
            outgoingMinor: 2500,
            outgoingCount: 1,
          },
        ],
      },
    ]);
    expect(cashFlow(ledger.db, { timezone: TZ, accountIds: ["missing"] })).toEqual([]);
    const range = {
      timezone: TZ,
      startDate: "2025-03-12",
      endDate: "2025-03-13",
      accountIds: [SAV],
    };
    expect(cashFlow(ledger.db, range)[0]?.months[0]).toMatchObject({
      incomingMinor: 300000,
      outgoingMinor: 0,
    });
    expect(() => cashFlow(ledger.db, { ...range, endDate: range.startDate })).toThrow(QueryError);
  });

  test("the transaction filters produce exactly the rows behind a total", () => {
    const filter = { timezone: TZ, cashFlowOnly: true, currency: "QAR" };
    const rows = listTransactions(ledger.db, filter).transactions;
    expect(
      rows
        .map((t) => NAME_OF.get(t.id))
        .sort()
        .join(""),
    ).toBe("abcdeflmnp");
    const dollars = listTransactions(ledger.db, { ...filter, currency: "USD" }).transactions;
    expect(dollars.map((t) => NAME_OF.get(t.id))).toEqual(["k"]);
    expect(
      listTransactions(ledger.db, { ...filter, type: "credit" }).transactions.map((t) =>
        NAME_OF.get(t.id),
      ),
    ).toEqual(["n", "e"]);
  });

  test("ignores unconfirmed, missing, own and duplicate credits", () => {
    const own = tempLedger();
    try {
      const credit = { kind: "credit", direction: "credit", amountMinor: 1600 } as const;
      replaceDerived(own.db, {
        accounts: [],
        cards: [],
        transactions: [
          makeTransaction("pending", { ...credit, status: "pending" }),
          makeTransaction("missing", { ...credit, amountMinor: null }),
          makeTransaction("declined", { ...credit, status: "declined" }),
          makeTransaction("ignored", { ...credit, status: "not_on_statement" }),
          makeTransaction("own", { ...credit, internal: true }),
          makeTransaction("card", { ...credit, kind: "card_payment" }),
          makeTransaction("duplicate", { ...credit, possibleDuplicate: true }),
          makeTransaction("original", { ...credit, possibleDuplicate: true, source: "statement" }),
        ],
      });
      expect(cashFlow(own.db, { timezone: TZ })[0]?.months).toEqual([
        {
          month: "2025-01",
          incomingMinor: 3200,
          incomingCount: 2,
          outgoingMinor: 0,
          outgoingCount: 0,
        },
      ]);
    } finally {
      own.cleanup();
    }
  });
});

test("exclusions affect spending and both sides of cash flow, leaving history and balances intact", () => {
  const own = tempLedger();
  try {
    const credit = { direction: "credit", kind: "salary", accountId: SAV } as const;
    const purchase = makeTransaction("purchase", { accountId: SAV, balanceMinor: 400 });
    const salary = makeTransaction("salary", { ...credit, balanceMinor: 1400 });
    const other = makeTransaction("other", { accountId: SAV, amountMinor: 100 });
    const refund = makeTransaction("refund", { ...credit, kind: "refund", amountMinor: 250 });
    const save = (excluded: boolean) =>
      replaceDerived(own.db, {
        accounts: [makeAccount({ id: SAV, balanceMinor: 1400 })],
        cards: [],
        transactions: [{ ...purchase, excluded }, { ...salary, excluded }, other, refund],
      });
    const params = { timezone: TZ };
    const history = () => balanceHistory(own.db, { ...params, accountId: SAV });
    const report = () => ({
      spending: spendingSummary(own.db, params).currencies,
      flow: cashFlow(own.db, params),
    });
    save(false);
    const before = report();
    const balances = history();
    const worth = netWorth(own.db, TZ);
    save(true);
    expect(isSpending({ ...purchase, excluded: true })).toBe(false);
    expect(listTransactions(own.db, params).transactions).toEqual([
      refund,
      other,
      { ...salary, excluded: true },
      { ...purchase, excluded: true },
    ]);
    expect(history()).toEqual(balances);
    expect(netWorth(own.db, TZ)).toEqual(worth);
    expect(listTransactions(own.db, { ...params, spendingOnly: true }).transactions).toEqual([
      other,
    ]);
    expect(listTransactions(own.db, { ...params, cashFlowOnly: true }).transactions).toEqual([
      refund,
      other,
    ]);
    expect(report()).toMatchObject({
      spending: [{ currency: "QAR", totalMinor: 100, count: 1 }],
      flow: [
        {
          currency: "QAR",
          months: [{ incomingMinor: 250, incomingCount: 1, outgoingMinor: 100, outgoingCount: 1 }],
        },
      ],
    });
    save(false);
    expect(report()).toEqual(before);
  } finally {
    own.cleanup();
  }
});

describe("spendingSummary", () => {
  const summary = (params: Omit<Parameters<typeof spendingSummary>[1], "timezone"> = {}) =>
    spendingSummary(ledger.db, { timezone: TZ, ...params });

  test("totals each currency apart and leaves out what is not spending", () => {
    const result = summary();
    expect(result.groupBy).toBe("merchant");
    // Left out: the salary and the refund (credits), both declines, the gap row, and
    // both sides of the internal card payment.
    expect(result.currencies.map(({ groups, ...c }) => c)).toEqual([
      { currency: "QAR", totalMinor: 102200, count: 8 },
      { currency: "USD", totalMinor: 2500, count: 1 },
    ]);
  });

  test("agrees with the rule applied row by row", () => {
    const spending = Object.values(SEED).filter(isSpending);
    expect(spending.map((t) => NAME_OF.get(t.id)).join("")).toBe("abcdfklmp");
    const totals = new Map<string, number>();
    for (const t of spending) {
      totals.set(t.currency, (totals.get(t.currency) ?? 0) + (t.amountMinor ?? 0));
    }
    for (const c of summary().currencies) expect(c.totalMinor).toBe(totals.get(c.currency) ?? -1);
    expect(isSpending(SEED.g as Transaction)).toBe(false);
    expect(isSpending(SEED.h as Transaction)).toBe(false);
    expect(isSpending(SEED.i as Transaction)).toBe(false);
    expect(isSpending(SEED.n as Transaction)).toBe(false);
  });

  test("groups by category and by shop, and filters on them", () => {
    const own = tempLedger();
    try {
      const shop = { merchant: "SAMPLE SHOP 1", shop: "Sample Shop", categoryId: "groceries" };
      replaceDerived(own.db, {
        accounts: [],
        cards: [],
        transactions: [
          makeTransaction("1", { ...shop, amountMinor: 100 }),
          makeTransaction("2", { ...shop, merchant: "SAMPLE SHOP 2", amountMinor: 200 }),
          makeTransaction("3", { merchant: "OTHER", amountMinor: 50, note: "a gift" }),
        ],
      });
      const groups = (groupBy: "category" | "shop") =>
        spendingSummary(own.db, { timezone: TZ, groupBy }).currencies[0]?.groups.map(
          ({ key, amountMinor }) => [key, amountMinor],
        );
      expect(groups("category")).toEqual([
        ["groceries", 300],
        [null, 50],
      ]);
      expect(groups("shop")).toEqual([
        ["Sample Shop", 300],
        ["OTHER", 50],
      ]);
      const count = (params: Partial<ListTransactionsParams>) =>
        listTransactions(own.db, { timezone: TZ, ...params }).count;
      expect(count({ categories: ["groceries"] })).toBe(2);
      expect(count({ categories: ["none"] })).toBe(1);
      expect(count({ categories: ["none", "groceries"] })).toBe(3);
      expect(count({ query: "gift" })).toBe(1);
    } finally {
      own.cleanup();
    }
  });

  test("groups by merchant, using the counterparty where there is no merchant", () => {
    expect(summary({ groupBy: "merchant" }).currencies).toEqual([
      {
        currency: "QAR",
        totalMinor: 102200,
        count: 8,
        groups: [
          // The cash withdrawal and the fee name nobody.
          { key: null, amountMinor: 50500, count: 2 },
          { key: "FALCON TRADING", amountMinor: 20000, count: 1 },
          { key: "NOOR MINI MART", amountMinor: 16500, count: 2 },
          { key: "100% JUICE_BAR", amountMinor: 7700, count: 1 },
          { key: "Noor Bakery", amountMinor: 4500, count: 1 },
          { key: "MUNICIPAL SERVICES", amountMinor: 3000, count: 1 },
        ],
      },
      {
        currency: "USD",
        totalMinor: 2500,
        count: 1,
        groups: [{ key: "ORBIT BOOKS", amountMinor: 2500, count: 1 }],
      },
    ]);
  });

  test("groups by account", () => {
    const [qar, usd] = summary({ groupBy: "account" }).currencies;
    expect(qar?.groups).toEqual([
      { key: SAV, amountMinor: 89500, count: 5 },
      { key: VISA, amountMinor: 7700, count: 1 },
      { key: null, amountMinor: 4500, count: 1 },
      { key: "cbq:CURRENT9", amountMinor: 500, count: 1 },
    ]);
    expect(usd?.groups).toEqual([{ key: VISA, amountMinor: 2500, count: 1 }]);
  });

  test("groups by kind", () => {
    expect(summary({ groupBy: "kind" }).currencies[0]?.groups).toEqual([
      { key: "cash_withdrawal", amountMinor: 50000, count: 1 },
      { key: "purchase", amountMinor: 28700, count: 4 },
      { key: "transfer_out", amountMinor: 20000, count: 1 },
      { key: "debit", amountMinor: 3000, count: 1 },
      { key: "fee", amountMinor: 500, count: 1 },
    ]);
  });

  test("groups by day in the given timezone, in date order", () => {
    const [qar, usd] = summary({ groupBy: "day" }).currencies;
    expect(qar?.groups).toEqual([
      { key: "2025-03-09", amountMinor: 4500, count: 1 },
      { key: "2025-03-10", amountMinor: 62000, count: 2 },
      { key: "2025-03-11", amountMinor: 20000, count: 1 },
      { key: "2025-03-12", amountMinor: 7700, count: 1 },
      { key: "2025-04-01", amountMinor: 5000, count: 2 },
      { key: "2025-04-04", amountMinor: 3000, count: 1 },
    ]);
    expect(usd?.groups).toEqual([{ key: "2025-03-16", amountMinor: 2500, count: 1 }]);
  });

  test("groups by month in the given timezone", () => {
    expect(summary({ groupBy: "month" }).currencies[0]?.groups).toEqual([
      { key: "2025-03", amountMinor: 94200, count: 5 },
      { key: "2025-04", amountMinor: 8000, count: 3 },
    ]);
    // In UTC the late purchase of 31 March stays in March.
    const utc = spendingSummary(ledger.db, { timezone: "UTC", groupBy: "month" });
    expect(utc.currencies[0]?.groups).toEqual([
      { key: "2025-03", amountMinor: 98700, count: 6 },
      { key: "2025-04", amountMinor: 3500, count: 2 },
    ]);
  });

  test("filters by date and account", () => {
    expect(summary({ startDate: "2025-03-10", endDate: "2025-03-12" }).currencies).toEqual([
      {
        currency: "QAR",
        totalMinor: 82000,
        count: 3,
        groups: [
          { key: null, amountMinor: 50000, count: 1 },
          { key: "FALCON TRADING", amountMinor: 20000, count: 1 },
          { key: "NOOR MINI MART", amountMinor: 12000, count: 1 },
        ],
      },
    ]);
    expect(summary({ accountIds: [VISA] }).currencies.map(({ groups, ...c }) => c)).toEqual([
      { currency: "QAR", totalMinor: 7700, count: 1 },
      { currency: "USD", totalMinor: 2500, count: 1 },
    ]);
    expect(summary({ startDate: "2026-01-01" }).currencies).toEqual([]);
  });

  test("refuses bad input", () => {
    expect(() => summary({ groupBy: "bank" as "kind" })).toThrow("group_by must be one of");
    expect(() => summary({ startDate: "March" })).toThrow(QueryError);
    expect(() => spendingSummary(ledger.db, { timezone: "Mars/Olympus", groupBy: "day" })).toThrow(
      'unknown timezone "Mars/Olympus"',
    );
  });
});

describe("balanceHistory", () => {
  test("lists the balance after each transaction that carried one, oldest first", () => {
    expect(balanceHistory(ledger.db, { accountId: SAV, timezone: TZ })).toEqual({
      accountId: SAV,
      currency: "QAR",
      // The transfer with no balance and the gap row add no point.
      points: [
        { at: "2025-03-09T20:59:59.000Z", balanceMinor: 995500, transactionId: txId("g-a") },
        { at: "2025-03-09T21:00:00.000Z", balanceMinor: 983500, transactionId: txId("g-b") },
        { at: "2025-03-10T09:00:00.000Z", balanceMinor: 933500, transactionId: txId("g-c") },
        { at: "2025-03-12T05:00:00.000Z", balanceMinor: 1213500, transactionId: txId("g-e") },
        { at: "2025-03-15T08:00:00.000Z", balanceMinor: 1112000, transactionId: txId("g-i") },
        { at: "2025-04-02T06:00:00.000Z", balanceMinor: 1116500, transactionId: txId("g-n") },
        { at: "2025-04-04T06:00:00.000Z", balanceMinor: 1113500, transactionId: txId("g-p") },
      ],
    });
  });

  test("filters by date in the given timezone", () => {
    const history = balanceHistory(ledger.db, {
      accountId: SAV,
      timezone: TZ,
      startDate: "2025-03-10",
      endDate: "2025-03-13",
    });
    expect(history?.points.map((p) => p.balanceMinor)).toEqual([983500, 933500, 1213500]);
    expect(() =>
      balanceHistory(ledger.db, { accountId: SAV, timezone: TZ, startDate: "10 March" }),
    ).toThrow(QueryError);
  });

  test("leaves out a balance the bank printed in another currency", () => {
    const own = tempLedger();
    try {
      replaceDerived(own.db, {
        accounts: [makeAccount({ id: SAV })],
        cards: [],
        transactions: [
          makeTransaction("riyals", { accountId: SAV, balanceMinor: 5000 }),
          makeTransaction("dollars", {
            accountId: SAV,
            balanceMinor: 700,
            balanceCurrency: "USD",
          }),
        ],
      });
      const history = balanceHistory(own.db, { accountId: SAV, timezone: TZ });
      expect(history?.points.map((p) => p.balanceMinor)).toEqual([5000]);
    } finally {
      own.cleanup();
    }
  });

  test("tells an account with no balances from one that does not exist", () => {
    expect(balanceHistory(ledger.db, { accountId: "cbq:CURRENT9", timezone: TZ })).toEqual({
      accountId: "cbq:CURRENT9",
      currency: "QAR",
      points: [],
    });
    expect(balanceHistory(ledger.db, { accountId: "qnb:NOSUCH", timezone: TZ })).toBeNull();
  });
});

describe("listAccounts", () => {
  test("lists accounts with their cards, deposit accounts first within a bank", () => {
    const accounts = listAccounts(ledger.db);
    expect(accounts.map((a) => a.id)).toEqual(["cbq:CURRENT9", SAV, VISA, "qnb:VISA3"]);

    const [current, savings, visa, visa3] = accounts;
    expect(savings).toEqual({
      ...(DERIVED.accounts[0] as (typeof DERIVED.accounts)[0]),
      cards: [makeCard({ id: "qnb:MDEBIT2", accountId: SAV, linkSource: "config" })],
      availableCreditMinor: null,
      outstandingMinor: null,
      sharesLimitWith: [],
    });
    expect(current?.cards).toEqual([]);
    expect(current?.balanceMinor).toBeNull();

    // A credit card's balance is its available credit. With a limit, the rest is owed.
    expect(visa).toMatchObject({
      nickname: "Visa",
      creditLimitMinor: 2000000,
      balanceMinor: 1500000,
      availableCreditMinor: 1500000,
      outstandingMinor: 500000,
    });
    expect(visa?.cards.map((c) => [c.id, c.linkSource])).toEqual([[VISA, "self"]]);
    expect(visa3).toMatchObject({ availableCreditMinor: 300000, outstandingMinor: null });
  });

  test("names the other accounts on a shared limit", () => {
    const own = tempLedger();
    try {
      const onLimit = { kind: "credit_card", limitId: "qnb:VISA2" } as const;
      const accounts = [
        makeAccount({ id: "qnb:VISA1", ...onLimit }),
        makeAccount({ id: "qnb:VISA2", ...onLimit }),
        makeAccount({ id: "qnb:VISA3", kind: "credit_card" }),
      ];
      replaceDerived(own.db, { accounts, cards: [], transactions: [] });
      expect(listAccounts(own.db).map((a) => a.sharesLimitWith)).toEqual([
        ["qnb:VISA2"],
        ["qnb:VISA1"],
        [],
      ]);
    } finally {
      own.cleanup();
    }
  });

  test("an empty ledger has no accounts", () => {
    const empty = tempLedger();
    try {
      expect(listAccounts(empty.db)).toEqual([]);
    } finally {
      empty.cleanup();
    }
  });
});

describe("netWorth", () => {
  function report(accounts: DeriveOutput["accounts"], transactions: Transaction[] = []) {
    const own = tempLedger();
    try {
      replaceDerived(own.db, { accounts, transactions, cards: [] });
      return netWorth(own.db, TZ);
    } finally {
      own.cleanup();
    }
  }

  test("keeps bank history before the first card report and adds each limit only from its first balance", () => {
    const first = "2025-02-01T08:00:00.000Z";
    const bank = "2025-02-02T09:00:00.000Z";
    const shared = "2025-02-03T10:00:00.000Z";
    const nextBank = "2025-02-04T11:00:00.000Z";
    const other = "2025-02-05T12:00:00.000Z";
    const last = "2025-02-06T13:00:00.000Z";
    const joint = {
      kind: "credit_card",
      limitId: VISA,
      creditLimitMinor: 8000,
      balanceMinor: 6800,
      balanceAt: last,
    } as const;
    const accounts = [
      makeAccount({ id: SAV, balanceAt: nextBank, balanceMinor: 10000 }),
      makeAccount({ id: "qnb:SAV2", balanceAt: bank, balanceMinor: 2000 }),
      makeAccount({ id: VISA, ...joint }),
      makeAccount({ id: "qnb:VISA3", ...joint }),
      makeAccount({
        id: "qnb:VISA4",
        kind: "credit_card",
        creditLimitMinor: 4000,
        balanceAt: other,
        balanceMinor: 3600,
      }),
    ];
    const transactions = [
      makeTransaction("opening", { accountId: SAV, occurredAt: first, balanceMinor: 9000 }),
      makeTransaction("available", {
        accountId: "qnb:VISA3",
        occurredAt: shared,
        balanceMinor: 7500,
      }),
    ];
    expect(report(accounts, transactions)).toEqual([
      {
        currency: "QAR",
        balancesMinor: 12000,
        cardDebtMinor: 1600,
        netWorthMinor: 10400,
        asOf: last,
        history: [
          { at: bank, netWorthMinor: 11000 },
          { at: shared, netWorthMinor: 10500 },
          { at: nextBank, netWorthMinor: 11500 },
          { at: other, netWorthMinor: 11100 },
          { at: last, netWorthMinor: 10400 },
        ],
      },
    ]);
  });

  test("carries each balance forward and counts a shared limit once across both cards", () => {
    const second = "qnb:VISA3";
    const beforeMidnight = "2025-03-09T20:59:59.000Z";
    const midnight = "2025-03-09T21:00:00.000Z";
    const last = "2025-03-11T09:00:00.000Z";
    const card = {
      kind: "credit_card",
      limitId: VISA,
      creditLimitMinor: 5000,
      balanceMinor: 4000,
      balanceAt: last,
    } as const;
    const accounts = [
      makeAccount({ id: SAV, balanceMinor: 11000, balanceAt: midnight }),
      makeAccount({ id: "qnb:SAV2", balanceMinor: -500, balanceAt: "2025-03-09T08:00:00.000Z" }),
      makeAccount({ id: VISA, ...card }),
      makeAccount({ id: second, ...card }),
    ];
    const transactions = [
      makeTransaction("savings", { accountId: SAV, balanceMinor: 12000 }),
      makeTransaction("first", { accountId: VISA, balanceMinor: 1000 }),
      makeTransaction("a", { accountId: VISA, balanceMinor: 2500, occurredAt: beforeMidnight }),
      makeTransaction("b", {
        accountId: second,
        balanceMinor: 3000,
        occurredAt: beforeMidnight,
        status: "pending",
      }),
      makeTransaction("declined", {
        accountId: VISA,
        balanceMinor: 1,
        occurredAt: midnight,
        status: "declined",
      }),
      makeTransaction("foreign", {
        accountId: second,
        balanceMinor: 2,
        occurredAt: midnight,
        balanceCurrency: "USD",
      }),
    ];
    expect(report(accounts, transactions)).toEqual([
      {
        currency: "QAR",
        balancesMinor: 10500,
        cardDebtMinor: 1000,
        netWorthMinor: 9500,
        asOf: last,
        history: [
          { at: beforeMidnight, netWorthMinor: 9500 },
          { at: midnight, netWorthMinor: 8500 },
          { at: last, netWorthMinor: 9500 },
        ],
      },
    ]);
  });

  test("keeps currencies separate, includes overpayments and sorts by latest report", () => {
    const early = "2025-01-01T00:00:00.000Z";
    const late = "2025-01-02T00:00:00.000Z";
    const card = { kind: "credit_card", creditLimitMinor: 1000 } as const;
    const accounts = [
      makeAccount({ id: VISA, ...card, balanceAt: early, balanceMinor: 500 }),
      makeAccount({ id: "qnb:VISA3", ...card, balanceAt: early, balanceMinor: 1100 }),
      makeAccount({ id: SAV, currency: "USD", balanceAt: late, balanceMinor: 0 }),
    ];
    expect(report(accounts)).toEqual([
      {
        currency: "USD",
        balancesMinor: 0,
        cardDebtMinor: 0,
        netWorthMinor: 0,
        asOf: late,
        history: [{ at: late, netWorthMinor: 0 }],
      },
      {
        currency: "QAR",
        balancesMinor: 0,
        cardDebtMinor: 400,
        netWorthMinor: -400,
        asOf: early,
        history: [{ at: early, netWorthMinor: -400 }],
      },
    ]);
  });

  test("a missing limit or balance leaves the affected component and total unknown", () => {
    expect(report([])).toEqual([]);
    const deposit = makeAccount({
      id: SAV,
      balanceMinor: 2000,
      balanceAt: "2025-01-02T00:00:00.000Z",
    });
    for (const card of [{ balanceMinor: 200 }, { creditLimitMinor: 500 }]) {
      expect(
        report([deposit, makeAccount({ id: VISA, kind: "credit_card", ...card })])[0],
      ).toMatchObject({
        balancesMinor: 2000,
        cardDebtMinor: null,
        netWorthMinor: null,
        history: [],
      });
    }
    expect(report([makeAccount({ id: "qnb:SAV2" }), deposit])[0]).toMatchObject({
      balancesMinor: null,
      cardDebtMinor: 0,
      netWorthMinor: null,
      history: [],
    });
  });
});

describe("ledgerStatus", () => {
  test("an empty ledger reports nothing", () => {
    const empty = tempLedger();
    try {
      expect(ledgerStatus(empty.db)).toEqual({
        lastMessageAt: null,
        lastRun: null,
        messages: { matched: 0, ignored: 0, unmatched: 0, rejected: 0 },
        unknownShapes: 0,
        accounts: 0,
        transactions: 0,
        transactionsWithoutAccount: 0,
        gaps: 0,
        statements: [],
      });
    } finally {
      empty.cleanup();
    }
  });

  test("counts messages, shapes, runs and derived rows", () => {
    const own = tempLedger();
    try {
      replaceDerived(own.db, DERIVED);
      const other = (guid: string, rowId: number, over: Parameters<typeof makeMessage>[1]) =>
        makeMessage(guid, { rowId, receivedAt: "2025-04-04T07:00:00.000Z", ...over });
      upsertMessages(own.db, [
        makeMessage("g-a", { receivedAt: "2025-03-09T20:59:59.000Z" }),
        makeMessage("g-b", { rowId: 2, receivedAt: "2025-03-09T21:00:00.000Z" }),
        other("i1", 3, {
          outcome: "ignored",
          templateId: "login-notice",
          shapeHash: "1".repeat(16),
        }),
        other("i2", 4, {
          outcome: "ignored",
          templateId: "login-notice",
          shapeHash: "1".repeat(16),
        }),
        // Three unknown messages in two wordings, and one with no readable text.
        other("u1", 5, { outcome: "unmatched", shapeHash: "2".repeat(16) }),
        other("u2", 6, { outcome: "unmatched", shapeHash: "2".repeat(16) }),
        other("u3", 7, { outcome: "unmatched", shapeHash: "3".repeat(16) }),
        other("u4", 8, {
          outcome: "unmatched",
          shapeHash: null,
          receivedAt: "2025-04-05T10:00:00.000Z",
        }),
        other("r1", 9, { outcome: "rejected", shapeHash: "4".repeat(16) }),
      ]);

      const counts = { seen: 9, matched: 2, ignored: 2, unmatched: 4, rejected: 1 };
      const first = startRun(own.db, "2025-04-05T10:00:01.000Z");
      finishRun(own.db, first, {
        ...counts,
        ok: true,
        error: null,
        startedAt: "2025-04-05T10:00:01.000Z",
        finishedAt: "2025-04-05T10:00:02.000Z",
      });

      const status = ledgerStatus(own.db);
      expect(status).toEqual({
        lastMessageAt: "2025-04-05T10:00:00.000Z",
        lastRun: {
          id: first,
          startedAt: "2025-04-05T10:00:01.000Z",
          finishedAt: "2025-04-05T10:00:02.000Z",
          ok: true,
          error: null,
          ...counts,
        },
        messages: { matched: 2, ignored: 2, unmatched: 4, rejected: 1 },
        unknownShapes: 2,
        accounts: 4,
        transactions: 16,
        transactionsWithoutAccount: 1,
        gaps: 1,
        statements: [],
      });

      // A run that is still going, or died, shows as the last run with no result yet.
      const second = startRun(own.db, "2025-04-05T10:15:00.000Z");
      expect(ledgerStatus(own.db).lastRun).toEqual({
        id: second,
        startedAt: "2025-04-05T10:15:00.000Z",
        finishedAt: null,
        ok: null,
        error: null,
        seen: 0,
        matched: 0,
        ignored: 0,
        unmatched: 0,
        rejected: 0,
      });
      finishRun(own.db, second, {
        seen: 0,
        matched: 0,
        ignored: 0,
        unmatched: 0,
        rejected: 0,
        ok: false,
        error: "MessagesPermissionError",
        startedAt: "2025-04-05T10:15:00.000Z",
        finishedAt: "2025-04-05T10:15:01.000Z",
      });
      expect(ledgerStatus(own.db).lastRun).toMatchObject({
        id: second,
        ok: false,
        error: "MessagesPermissionError",
      });
    } finally {
      own.cleanup();
    }
  });
});

test("every query runs on a read-only connection, as the MCP server opens it", () => {
  const reader = openLedger(ledger.path, { readonly: true });
  try {
    expect(listAccounts(reader)).toEqual(listAccounts(ledger.db));
    expect(netWorth(reader, TZ)).toEqual(netWorth(ledger.db, TZ));
    expect(listTransactions(reader, { timezone: TZ, limit: 3 })).toEqual(list({ limit: 3 }));
    expect(getTransaction(reader, txId("g-a"), { includeText: true })?.rawText).toBe(
      "made-up text of g-a",
    );
    expect(spendingSummary(reader, { timezone: TZ }).currencies).toHaveLength(2);
    expect(balanceHistory(reader, { accountId: VISA, timezone: TZ })?.points).toHaveLength(1);
    expect(ledgerStatus(reader).transactions).toBe(16);
  } finally {
    reader.close();
  }
});
