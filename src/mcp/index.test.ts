import type { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import packageJson from "../../package.json" with { type: "json" };
import { openLedger, recordPacks, replaceDerived } from "../ledger/index.ts";
import { makeTransaction, type TempLedger, tempLedger } from "../ledger/testing.ts";
import { createServer } from "./index.ts";
import { GAP_ID, id, SAV, seedLedger, TEXT_MARK, testConfig, VISA } from "./testing.ts";
import type { ServerDeps } from "./tools.ts";

// What a tool sends back, read loosely: the tests name the fields they check.
// biome-ignore lint/suspicious/noExplicitAny: tool output is JSON of many shapes
type Json = any;

interface Reply {
  isError: boolean;
  /** The structured result. Undefined for an error. */
  data: Json;
  /** The text block: the same result as JSON, or the error message. */
  text: string;
}

interface Session {
  client: Client;
  call(name: string, args?: Record<string, unknown>): Promise<Reply>;
  close(): Promise<void>;
}

async function connect(deps: ServerDeps): Promise<Session> {
  const server = createServer(deps);
  const client = new Client({ name: "passbook-test", version: "0.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return {
    client,
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const blocks = result.content as { type: string; text?: string }[];
      return {
        isError: result.isError === true,
        data: result.structuredContent,
        text: blocks.map((block) => block.text ?? "").join("\n"),
      };
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}

let ledger: TempLedger;
/** The read-only connection the server is given, as `serveStdio` gives it. */
let reader: Database;
let session: Session;

beforeAll(async () => {
  ledger = tempLedger();
  seedLedger(ledger.db);
  reader = openLedger(ledger.path, { readonly: true });
  session = await connect({ db: reader, config: testConfig() });
});

afterAll(async () => {
  await session.close();
  reader.close();
  ledger.cleanup();
});

const ids = (reply: Reply): string[] => reply.data.transactions.map((t: Json) => t.id);

const ALL_BUT_DECLINED = ["k", "i", "h", "g", "f", "e", "d", "gap", "c", "b", "a"].map(id);

describe("the server", () => {
  test("offers the tools of the spec, all read-only", async () => {
    const { tools } = await session.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "get_balance_history",
      "get_spending_summary",
      "get_status",
      "get_transaction",
      "list_accounts",
      "list_categories",
      "list_transactions",
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.inputSchema.type).toBe("object");
    }
  });

  test("describes units, the timezone and what is left out", async () => {
    const { tools } = await session.client.listTools();
    const description = (name: string): string =>
      tools.find((t) => t.name === name)?.description ?? "";
    for (const { name } of tools.filter((tool) => tool.name !== "list_categories")) {
      expect(description(name)).toContain("Asia/Qatar");
    }
    for (const name of ["list_accounts", "list_transactions", "get_spending_summary"]) {
      expect(description(name)).toContain("major units");
      expect(description(name)).toContain("minor units");
    }
    expect(description("list_transactions")).toContain("money that moved without a text");
    expect(description("list_transactions")).toContain("Declined rows are left out");
    expect(description("get_spending_summary")).toContain("Declined rows, gap rows, rows");
    expect(description("get_spending_summary")).toContain("between the user's own accounts");
    expect(description("get_balance_history")).toContain("gap rows never do");
    expect(description("get_transaction")).toContain("`message_text`");
    expect(session.client.getInstructions()).toContain("money that moved without a text");
    expect(session.client.getInstructions()).toContain("read-only ledger");
  });

  test("names every input of list_transactions and refuses any other", async () => {
    const { tools } = await session.client.listTools();
    const schema = tools.find((t) => t.name === "list_transactions")?.inputSchema;
    expect(Object.keys(schema?.properties ?? {}).sort()).toEqual([
      "account_ids",
      "amount",
      "banks",
      "cash_flow_only",
      "categories",
      "currency",
      "cursor",
      "end_date",
      "kinds",
      "limit",
      "max_amount",
      "min_amount",
      "query",
      "sort_by",
      "sort_order",
      "spending_only",
      "start_date",
      "statuses",
      "type",
    ]);
    expect(schema?.required ?? []).toEqual([]);
    expect(schema?.additionalProperties).toBe(false);
  });

  test("sends the result as JSON text and as structured content", async () => {
    const reply = await session.call("list_accounts");
    expect(reply.isError).toBe(false);
    expect(JSON.parse(reply.text)).toEqual(reply.data);
  });
});

describe("list_accounts", () => {
  test("gives each account with its balance in both units, in local time", async () => {
    const { data } = await session.call("list_accounts");
    expect(data.accounts.map((a: Json) => a.id)).toEqual(["cbq:CARD9", SAV, VISA]);
    const savings = data.accounts.find((a: Json) => a.id === SAV);
    expect(savings).toEqual({
      id: SAV,
      bank: "qnb",
      label: "SAVPLUS1",
      kind: "deposit",
      nickname: "Savings",
      currency: "QAR",
      balance: 11059,
      balance_minor: 1105900,
      balance_at: "2025-03-13T10:00:00+03:00",
      cards: [{ id: "qnb:MDEBIT2", label: "MDEBIT2", kind: "debit_card", link_source: "config" }],
      first_seen_at: "2025-03-09T23:59:59+03:00",
      last_activity_at: "2025-03-13T10:00:00+03:00",
    });
  });

  test("a credit card adds available credit, and its limit and what is owed", async () => {
    const { data } = await session.call("list_accounts");
    const visa = data.accounts.find((a: Json) => a.id === VISA);
    expect(visa).toMatchObject({
      kind: "credit_card",
      balance: 15955,
      balance_minor: 1595500,
      available_credit: 15955,
      available_credit_minor: 1595500,
      credit_limit: 20000,
      credit_limit_minor: 2000000,
      outstanding: 4045,
      outstanding_minor: 404500,
    });
    expect(visa.cards).toEqual([
      { id: VISA, label: "VISA2", kind: "credit_card", link_source: "self" },
    ]);
  });

  test("a credit card with no configured limit has no limit or outstanding fields", async () => {
    const { data } = await session.call("list_accounts");
    const card = data.accounts.find((a: Json) => a.id === "cbq:CARD9");
    expect(card).toMatchObject({
      balance: null,
      balance_minor: null,
      balance_at: null,
      available_credit: null,
      available_credit_minor: null,
    });
    expect(card).not.toHaveProperty("credit_limit");
    expect(card).not.toHaveProperty("outstanding");
  });
});

describe("list_transactions", () => {
  test("returns posted, pending and inferred rows, newest first, without declined ones", async () => {
    const reply = await session.call("list_transactions");
    expect(reply.isError).toBe(false);
    expect(ids(reply)).toEqual(ALL_BUT_DECLINED);
    expect(reply.data.count).toBe(11);
    expect(reply.data.next_cursor).toBeNull();
    expect(Object.keys(reply.data).sort()).toEqual(["count", "next_cursor", "transactions"]);
  });

  test("a row carries its amount in both units, its currency and its local time", async () => {
    const { data } = await session.call("list_transactions", { query: "noor", sort_order: "asc" });
    expect(data.transactions[0]).toEqual({
      id: id("a"),
      bank: "qnb",
      account_id: SAV,
      card_id: "qnb:MDEBIT2",
      kind: "purchase",
      direction: "debit",
      status: "posted",
      amount: 45,
      amount_minor: 4500,
      currency: "QAR",
      approximate: false,
      merchant: "NOOR MINI MART",
      counterparty: null,
      balance: 9955,
      balance_minor: 995500,
      balance_currency: "QAR",
      occurred_at: "2025-03-09T23:59:59+03:00",
      value_date: null,
      window_start: null,
      internal: false,
      spending: true,
      excluded: false,
      account_resolution: "card_link",
      template_id: "debit-card-purchase",
      reference: null,
      source: "text",
      posted_on: null,
      statement_name: null,
      possible_duplicate: false,
      category: null,
      category_source: null,
      shop: null,
      note: null,
    });
    expect(data.transactions[1]).toMatchObject({ amount: 120.5, amount_minor: 12050 });
  });

  test("a balance is in the account's currency, and an amount in its own", async () => {
    const { data } = await session.call("list_transactions", {
      banks: ["qnb"],
      kinds: ["purchase"],
    });
    const abroad = data.transactions.find((t: Json) => t.id === id("h"));
    expect(abroad).toMatchObject({
      amount: 12.34,
      amount_minor: 1234,
      currency: "USD",
      balance: 15955,
      balance_minor: 1595500,
      balance_currency: "QAR",
    });
    const dinars = data.transactions.find((t: Json) => t.id === id("i"));
    expect(dinars).toMatchObject({
      amount: 12.345,
      amount_minor: 12345,
      currency: "KWD",
      status: "pending",
      approximate: true,
      balance: null,
      balance_minor: null,
      balance_currency: null,
    });
  });

  test("gives the bank's reference and a balance's own currency with no account", async () => {
    const ledger = tempLedger();
    replaceDerived(ledger.db, {
      accounts: [],
      cards: [],
      transactions: [
        makeTransaction("g-ref", {
          currency: "USD",
          balanceMinor: 1595500,
          balanceCurrency: "QAR",
          reference: "FT0012345",
        }),
      ],
    });
    const own = await connect({ db: ledger.db, config: testConfig() });
    try {
      const { data } = await own.call("list_transactions", {});
      const row = { balance: 15955, balance_currency: "QAR", reference: "FT0012345" };
      expect(data.transactions[0]).toMatchObject(row);
      const one = await own.call("get_transaction", { id: data.transactions[0].id });
      expect(one.data).toMatchObject(row);
    } finally {
      await own.close();
      ledger.cleanup();
    }
  });

  test("a gap row says when the money moved and names no message", async () => {
    const { data } = await session.call("list_transactions", { kinds: ["gap"] });
    expect(data.transactions).toHaveLength(1);
    expect(data.transactions[0]).toMatchObject({
      id: GAP_ID,
      kind: "gap",
      status: "inferred",
      direction: "debit",
      amount: 75.5,
      amount_minor: 7550,
      merchant: null,
      balance: null,
      window_start: "2025-03-10T12:00:00+03:00",
      occurred_at: "2025-03-11T13:00:00+03:00",
      spending: false,
      template_id: null,
    });
  });

  test("declined rows appear only when statuses asks for them", async () => {
    const declined = await session.call("list_transactions", { statuses: ["declined"] });
    expect(ids(declined)).toEqual([id("j")]);
    expect(declined.data.transactions[0]).toMatchObject({ status: "declined", spending: false });
    const all = await session.call("list_transactions", {
      statuses: ["posted", "pending", "inferred", "declined"],
    });
    expect(all.data.count).toBe(12);
  });

  test("reads dates in the config timezone, start inclusive and end exclusive", async () => {
    // 10 March in Qatar starts at 21:00 UTC on the 9th: b is in, a is one second early.
    const day = await session.call("list_transactions", {
      start_date: "2025-03-10",
      end_date: "2025-03-11",
    });
    expect(ids(day)).toEqual([id("c"), id("b")]);
    const before = await session.call("list_transactions", { end_date: "2025-03-10" });
    expect(ids(before)).toEqual([id("a")]);
  });

  test("another timezone moves both the filter and the times shown", async () => {
    const utc = await connect({ db: reader, config: testConfig({ timezone: "UTC" }) });
    try {
      const day = await utc.call("list_transactions", { end_date: "2025-03-10" });
      expect(ids(day)).toEqual([id("b"), id("a")]);
      expect(day.data.transactions[0].occurred_at).toBe("2025-03-09T21:00:00+00:00");
      const { tools } = await utc.client.listTools();
      for (const tool of tools.filter(({ name }) => name !== "list_categories")) {
        expect(tool.description).toContain("UTC");
      }
    } finally {
      await utc.close();
    }
  });

  test("takes amount filters in major units", async () => {
    const exact = await session.call("list_transactions", { amount: 120.5 });
    expect(ids(exact)).toEqual([id("b")]);
    const range = await session.call("list_transactions", { min_amount: 200, max_amount: 500 });
    expect(ids(range)).toEqual([id("d"), id("c")]);
    const small = await session.call("list_transactions", { max_amount: 2.5 });
    expect(ids(small)).toEqual([id("k")]);
  });

  test("filters by direction, account, bank, kind and text", async () => {
    const credits = await session.call("list_transactions", { type: "credit" });
    expect(ids(credits)).toEqual([id("g"), id("e")]);
    const visa = await session.call("list_transactions", { account_ids: [VISA] });
    expect(ids(visa)).toEqual([id("i"), id("h"), id("g")]);
    const other = await session.call("list_transactions", { banks: ["cbq"] });
    expect(other.data).toEqual({ transactions: [], count: 0, next_cursor: null });
    const kinds = await session.call("list_transactions", { kinds: ["salary", "fee"] });
    expect(ids(kinds)).toEqual([id("k"), id("e")]);
    const text = await session.call("list_transactions", { query: "falcon" });
    expect(ids(text)).toEqual([id("d")]);
  });

  test("spending_only keeps what section 10.4 counts", async () => {
    const reply = await session.call("list_transactions", { spending_only: true });
    expect(ids(reply)).toEqual(["k", "i", "h", "d", "c", "b", "a"].map(id));
    for (const row of reply.data.transactions) expect(row.spending).toBe(true);
    const everything = await session.call("list_transactions", { limit: 100 });
    const marked = everything.data.transactions.filter((t: Json) => t.spending);
    expect(marked.map((t: Json) => t.id)).toEqual(ids(reply));
  });

  test("sorts by amount when asked", async () => {
    const reply = await session.call("list_transactions", {
      sort_by: "amount",
      sort_order: "asc",
      limit: 3,
    });
    expect(ids(reply)).toEqual([id("k"), id("h"), id("i")]);
  });

  test("pages with the cursor until every row has been seen once", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const reply = await session.call("list_transactions", { limit: 4, cursor });
      expect(reply.isError).toBe(false);
      expect(reply.data.count).toBe(reply.data.transactions.length);
      seen.push(...ids(reply));
      cursor = reply.data.next_cursor ?? undefined;
      pages += 1;
    } while (cursor !== undefined);
    expect(pages).toBe(3);
    expect(seen).toEqual(ALL_BUT_DECLINED);
  });

  test("refuses input the schema does not allow, as a tool error", async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ limit: 0 }, /limit/],
      [{ limit: 101 }, /limit/],
      [{ limit: 2.5 }, /limit/],
      [{ limit: "ten" }, /limit/],
      [{ type: "refund" }, /type/],
      [{ kinds: ["groceries"] }, /kinds/],
      [{ statuses: ["cancelled"] }, /statuses/],
      [{ sort_by: "merchant" }, /sort_by/],
      [{ sort_order: "up" }, /sort_order/],
      [{ min_amount: -1 }, /min_amount/],
      [{ account_ids: SAV }, /account_ids/],
      [{ spending_only: "yes" }, /spending_only/],
      [{ merchant: "NOOR MINI MART" }, /merchant/],
    ];
    for (const [args, names] of cases) {
      const reply = await session.call("list_transactions", args);
      expect(reply.isError).toBe(true);
      expect(reply.data).toBeUndefined();
      expect(reply.text).toMatch(names);
    }
  });

  test("returns what the query refuses as a tool error that names the input", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ start_date: "10/03/2025" }, "start_date must be a date written YYYY-MM-DD"],
      [{ end_date: "2025-02-30" }, "end_date must be a date written YYYY-MM-DD"],
      [
        { start_date: "2025-03-10", end_date: "2025-03-10" },
        "end_date is exclusive and must be after start_date",
      ],
      [{ amount: 50, min_amount: 10 }, "amount cannot be combined with min_amount or max_amount"],
      [{ cursor: "not-a-cursor" }, "cursor is not one this server issued"],
      [
        { max_amount: 1.23456 },
        "max_amount must be an amount of zero or more with at most four decimal places, like 250 or 12.5",
      ],
    ];
    for (const [args, message] of cases) {
      const reply = await session.call("list_transactions", args);
      expect(reply.isError).toBe(true);
      expect(reply.text).toBe(message);
    }
  });

  test("a cursor does not survive a change of sort", async () => {
    const first = await session.call("list_transactions", { limit: 2 });
    const reply = await session.call("list_transactions", {
      limit: 2,
      cursor: first.data.next_cursor,
      sort_by: "amount",
    });
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain("cursor was issued for a different sort");
  });

  test("the server keeps answering after an error", async () => {
    await session.call("list_transactions", { limit: 0 });
    const reply = await session.call("list_transactions", { limit: 1 });
    expect(reply.isError).toBe(false);
    expect(reply.data.count).toBe(1);
  });
});

describe("get_transaction", () => {
  test("returns the full row with the text of its message", async () => {
    const reply = await session.call("get_transaction", { id: id("h") });
    expect(reply.isError).toBe(false);
    expect(reply.data).toMatchObject({
      id: id("h"),
      account_id: VISA,
      amount: 12.34,
      amount_minor: 1234,
      currency: "USD",
      merchant: "CEDAR BOOKS",
      balance: 15955,
      balance_currency: "QAR",
      occurred_at: "2025-03-14T15:00:00+03:00",
      message_guid: "g-h",
      message_text: `${TEXT_MARK} g-h`,
    });
  });

  test("a gap row has no message", async () => {
    const { data } = await session.call("get_transaction", { id: GAP_ID });
    expect(data).toMatchObject({ id: GAP_ID, kind: "gap", message_guid: null, message_text: null });
  });

  test("a declined row can still be read by id", async () => {
    const { data } = await session.call("get_transaction", { id: id("j") });
    expect(data).toMatchObject({ status: "declined", amount: 999, spending: false });
  });

  test("an unknown id and a missing id are tool errors", async () => {
    const unknown = await session.call("get_transaction", { id: "tx_0000000000000000" });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toBe(
      'no transaction has the id "tx_0000000000000000". Ids come from list_transactions',
    );
    for (const args of [{}, { id: "" }, { id: 7 }, { id: id("a"), extra: true }]) {
      const reply = await session.call("get_transaction", args);
      expect(reply.isError).toBe(true);
    }
  });

  test("with include_message_text off the text never leaves, and the description says so", async () => {
    const quiet = await connect({ db: reader, config: testConfig({ includeMessageText: false }) });
    try {
      const reply = await quiet.call("get_transaction", { id: id("h") });
      expect(reply.isError).toBe(false);
      expect(reply.data).toMatchObject({ id: id("h"), message_guid: "g-h" });
      expect(reply.data).not.toHaveProperty("message_text");
      expect(reply.text).not.toContain(TEXT_MARK);
      const { tools } = await quiet.client.listTools();
      const description = tools.find((t) => t.name === "get_transaction")?.description ?? "";
      expect(description).toContain("does not return the text of the bank message");
      expect(description).not.toContain("message_text");
    } finally {
      await quiet.close();
    }
  });
});

describe("get_spending_summary", () => {
  test("totals spending per currency and groups it by merchant by default", async () => {
    const reply = await session.call("get_spending_summary");
    expect(reply.isError).toBe(false);
    expect(reply.data).toEqual({
      group_by: "merchant",
      start_date: null,
      end_date: null,
      currencies: [
        {
          currency: "QAR",
          total: 868,
          total_minor: 86800,
          count: 5,
          groups: [
            { key: null, amount: 502.5, amount_minor: 50250, count: 2 },
            { key: "FALCON TRADING", amount: 200, amount_minor: 20000, count: 1 },
            { key: "NOOR MINI MART", amount: 165.5, amount_minor: 16550, count: 2 },
          ],
        },
        {
          currency: "KWD",
          total: 12.345,
          total_minor: 12345,
          count: 1,
          groups: [{ key: "PEARL CAFE", amount: 12.345, amount_minor: 12345, count: 1 }],
        },
        {
          currency: "USD",
          total: 12.34,
          total_minor: 1234,
          count: 1,
          groups: [{ key: "CEDAR BOOKS", amount: 12.34, amount_minor: 1234, count: 1 }],
        },
      ],
    });
  });

  test("groups by calendar day in the config timezone", async () => {
    const { data } = await session.call("get_spending_summary", {
      group_by: "day",
      account_ids: [SAV],
    });
    expect(data.currencies).toHaveLength(1);
    expect(data.currencies[0].groups).toEqual([
      { key: "2025-03-09", amount: 45, amount_minor: 4500, count: 1 },
      { key: "2025-03-10", amount: 620.5, amount_minor: 62050, count: 2 },
      { key: "2025-03-11", amount: 200, amount_minor: 20000, count: 1 },
    ]);
  });

  test("groups by month, account and kind, within a date range", async () => {
    const month = await session.call("get_spending_summary", {
      group_by: "month",
      start_date: "2025-03-10",
      end_date: "2025-03-12",
    });
    expect(month.data).toMatchObject({ start_date: "2025-03-10", end_date: "2025-03-12" });
    expect(month.data.currencies).toEqual([
      {
        currency: "QAR",
        total: 820.5,
        total_minor: 82050,
        count: 3,
        groups: [{ key: "2025-03", amount: 820.5, amount_minor: 82050, count: 3 }],
      },
    ]);
    const account = await session.call("get_spending_summary", { group_by: "account" });
    expect(account.data.currencies[0].groups).toEqual([
      { key: SAV, amount: 865.5, amount_minor: 86550, count: 4 },
      { key: null, amount: 2.5, amount_minor: 250, count: 1 },
    ]);
    const kind = await session.call("get_spending_summary", { group_by: "kind" });
    expect(kind.data.currencies[0].groups.map((g: Json) => g.key)).toEqual([
      "cash_withdrawal",
      "transfer_out",
      "purchase",
      "fee",
    ]);
  });

  test("bad input is a tool error", async () => {
    const group = await session.call("get_spending_summary", { group_by: "week" });
    expect(group.isError).toBe(true);
    expect(group.text).toMatch(/group_by/);
    const date = await session.call("get_spending_summary", { start_date: "March" });
    expect(date.isError).toBe(true);
    expect(date.text).toBe("start_date must be a date written YYYY-MM-DD");
    const extra = await session.call("get_spending_summary", { banks: ["qnb"] });
    expect(extra.isError).toBe(true);
  });
});

describe("get_balance_history", () => {
  test("gives the balance after each transaction that carried one, oldest first", async () => {
    const reply = await session.call("get_balance_history", { account_id: SAV });
    expect(reply.isError).toBe(false);
    expect(reply.data.account_id).toBe(SAV);
    expect(reply.data.currency).toBe("QAR");
    expect(reply.data.points).toEqual([
      {
        at: "2025-03-09T23:59:59+03:00",
        balance: 9955,
        balance_minor: 995500,
        transaction_id: id("a"),
      },
      {
        at: "2025-03-10T00:00:00+03:00",
        balance: 9834.5,
        balance_minor: 983450,
        transaction_id: id("b"),
      },
      {
        at: "2025-03-10T12:00:00+03:00",
        balance: 9334.5,
        balance_minor: 933450,
        transaction_id: id("c"),
      },
      {
        at: "2025-03-11T13:00:00+03:00",
        balance: 9059,
        balance_minor: 905900,
        transaction_id: id("d"),
      },
      {
        at: "2025-03-12T09:00:00+03:00",
        balance: 12059,
        balance_minor: 1205900,
        transaction_id: id("e"),
      },
      {
        at: "2025-03-13T10:00:00+03:00",
        balance: 11059,
        balance_minor: 1105900,
        transaction_id: id("f"),
      },
    ]);
  });

  test("reads its dates in the config timezone", async () => {
    const { data } = await session.call("get_balance_history", {
      account_id: SAV,
      start_date: "2025-03-10",
      end_date: "2025-03-11",
    });
    expect(data.points.map((p: Json) => p.transaction_id)).toEqual([id("b"), id("c")]);
  });

  test("a credit card's balance is in the card's currency whatever was spent", async () => {
    const { data } = await session.call("get_balance_history", { account_id: VISA });
    expect(data.currency).toBe("QAR");
    expect(data.points.map((p: Json) => p.balance)).toEqual([16000, 15955]);
  });

  test("an unknown account, a missing one and a bad date are tool errors", async () => {
    const unknown = await session.call("get_balance_history", { account_id: "qnb:NOPE1" });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toBe('no account has the id "qnb:NOPE1". Ids come from list_accounts');
    const missing = await session.call("get_balance_history", {});
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/account_id/);
    const date = await session.call("get_balance_history", { account_id: SAV, end_date: "soon" });
    expect(date.isError).toBe(true);
    expect(date.text).toBe("end_date must be a date written YYYY-MM-DD");
  });
});

describe("get_status", () => {
  test("reports the ledger's state, with no packs before a run recorded any", async () => {
    const reply = await session.call("get_status");
    expect(reply.isError).toBe(false);
    expect(reply.data).toEqual({
      version: packageJson.version,
      may_change: false,
      timezone: "Asia/Qatar",
      last_message_at: "2025-03-17T20:30:00+03:00",
      last_run: {
        id: 2,
        started_at: "2025-03-17T21:00:00+03:00",
        finished_at: "2025-03-17T21:00:02+03:00",
        ok: true,
        error: null,
        seen: 16,
        matched: 11,
        ignored: 1,
        unmatched: 3,
        rejected: 1,
      },
      messages: { matched: 11, ignored: 1, unmatched: 3, rejected: 1 },
      unknown_shapes: 2,
      accounts: 3,
      transactions: 12,
      transactions_without_account: 1,
      gaps: 1,
      packs: [],
      statements: [],
      skipped_packs: [],
    });
  });

  test("reports the packs of the newest run, not those of when the server started", async () => {
    const packs = [
      { id: "qnb", name: "Qatar National Bank", templates: 14 },
      { id: "cbq", name: "Commercial Bank", templates: 9 },
    ];
    const skipped = [{ dir: "dunebank", error: "pack dunebank: name is missing" }];
    recordPacks(ledger.db, { loaded: packs, skipped, known: [] });
    try {
      const { data } = await session.call("get_status");
      expect(data).toMatchObject({ packs, skipped_packs: skipped });
    } finally {
      recordPacks(ledger.db, { loaded: [], skipped: [], known: [] });
    }
  });

  test("an empty ledger has no last run and no last message", async () => {
    const empty = tempLedger();
    const emptyReader = openLedger(empty.path, { readonly: true });
    const fresh = await connect({ db: emptyReader, config: testConfig() });
    try {
      const { data } = await fresh.call("get_status");
      expect(data).toMatchObject({
        last_message_at: null,
        last_run: null,
        messages: { matched: 0, ignored: 0, unmatched: 0, rejected: 0 },
        transactions: 0,
      });
      expect((await fresh.call("list_accounts")).data).toEqual({ accounts: [] });
      expect((await fresh.call("get_spending_summary")).data.currencies).toEqual([]);
    } finally {
      await fresh.close();
      emptyReader.close();
      empty.cleanup();
    }
  });
});

describe("privacy", () => {
  test("no tool but get_transaction returns message text", async () => {
    const replies = [
      await session.call("list_accounts"),
      await session.call("list_transactions", {
        limit: 100,
        statuses: ["posted", "pending", "inferred", "declined"],
      }),
      await session.call("get_spending_summary"),
      await session.call("get_spending_summary", { group_by: "kind" }),
      await session.call("get_balance_history", { account_id: SAV }),
      await session.call("get_status"),
    ];
    for (const reply of replies) {
      expect(reply.isError).toBe(false);
      expect(reply.text).not.toContain(TEXT_MARK);
      expect(JSON.stringify(reply.data)).not.toContain(TEXT_MARK);
      expect(reply.text).not.toContain("message_text");
    }
  });

  test("an unexpected failure is reported by name only", async () => {
    const doomed = tempLedger();
    const doomedReader = openLedger(doomed.path, { readonly: true });
    const broken = await connect({ db: doomedReader, config: testConfig() });
    doomedReader.close();
    try {
      for (const [name, args] of [
        ["list_accounts", {}],
        ["list_transactions", {}],
        ["get_transaction", { id: "tx_0000000000000000" }],
        ["get_status", {}],
      ] as const) {
        const reply = await broken.call(name, args);
        expect(reply.isError).toBe(true);
        expect(reply.text).toMatch(/^passbook could not read the ledger \(\w+\)$/);
      }
    } finally {
      await broken.close();
      doomed.cleanup();
    }
  });
});
