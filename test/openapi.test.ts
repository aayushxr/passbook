// The server's real answers against openapi.yaml (SPEC 21.8). Every value is made up.

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { collect } from "../src/collect/index.ts";
import { takeLock } from "../src/collect/lock.ts";
import { migrate, openLedger, setMeta } from "../src/ledger/index.ts";
import { insertStatement } from "../src/ledger/statements.ts";
import { GAP_ID, id, SAV, seedLedger, VISA } from "../src/mcp/testing.ts";
import {
  createCategoryInput,
  explainGapInput,
  getBalanceHistoryInput,
  getCashFlowInput,
  getSpendingSummaryInput,
  listChangesInput,
  listTransactionsInput,
  setCategoryRuleInput,
  updateCategoryInput,
  updateTransactionInput,
} from "../src/mcp/tools.ts";
import type { Paths } from "../src/paths.ts";
import type { Policy } from "../src/serve/access.ts";
import { ROUTES } from "../src/serve/api.ts";
import { setMayChange, startPairing } from "../src/serve/devices.ts";
import { createHandler } from "../src/serve/index.ts";
import { PAIR_ROUTE } from "../src/serve/pair.ts";
import { type Exposure, writeExposure } from "../src/serve/state.ts";
import { setupHome } from "../src/setup/testing.ts";
import { createMessagesDb } from "./helpers/messages-db.ts";
import { Contract, type Operation, type Schema } from "./helpers/openapi.ts";

// biome-ignore lint/suspicious/noExplicitAny: the answers are JSON, and the contract checks them
type Json = any;

const FILE = readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8");
const parsed = (): Json => Bun.YAML.parse(FILE);
const contract = new Contract(parsed());
const nameOf = ({ method, route }: Pick<Operation, "method" | "route">) => `${method} ${route}`;

const EXPOSURE: Exposure = {
  mode: "funnel",
  host: "mac.example.ts.net",
  httpsPort: 443,
  targetPort: 7278,
};
const REMOTE: Policy = { kind: "remote", exposure: EXPOSURE, token: null };
const LOCAL: Policy = { kind: "local", port: 7277 };

/** Answers that were as the file says, as `GET /api/v1/status 200`. */
const answered = new Set<string>();

/** Sends a request, and fails unless the file describes the answer. */
async function ask(
  paths: Paths,
  method: string,
  path: string,
  { token, body, policy = REMOTE }: { token?: string; body?: unknown; policy?: Policy } = {},
): Promise<{ status: number; body: Json }> {
  const handler = createHandler(policy, { paths, exposure: EXPOSURE, log: () => {} });
  const response = await handler(
    new Request(`http://ignored/api/v1${path}`, {
      method,
      headers: {
        host: policy.kind === "local" ? "127.0.0.1:7277" : EXPOSURE.host,
        ...(token !== undefined && { authorization: `Bearer ${token}` }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
  const answer = (await response.json()) as Json;
  const [bare = ""] = `/api/v1${path}`.split("?");
  expect(contract.checkAnswer(method, bare, response.status, answer)).toEqual([]);
  if (response.status === 200 && body !== undefined) {
    expect(contract.checkBody(method, bare, body)).toEqual([]);
  }
  const operation = contract.find(method, bare);
  if (operation) answered.add(`${nameOf(operation)} ${response.status}`);
  return { status: response.status, body: answer };
}

/** Pairs a device the way a phone does, and returns its token and id. */
async function pair(paths: Paths, mayChange: boolean): Promise<{ token: string; id: string }> {
  writeExposure(paths.exposeFile, EXPOSURE);
  const wanted = { name: "Sample phone", mayChange };
  const { address } = await startPairing(wanted, paths, new Date());
  // As the file tells a client to read it.
  expect(address).toStartWith("passbook://pair?address=https%3A%2F%2Fmac.example.ts.net&code=");
  const code = new URL(address).searchParams.get("code");
  const { status, body } = await ask(paths, "POST", "/pair", { body: { code } });
  expect(status).toBe(200);
  expect((await ask(paths, "POST", "/pair", { body: { code } })).status).toBe(401);
  return { token: body.token, id: body.device.id };
}

/** A ledger that has every optional field somewhere. It is only read. */
const rich = setupHome();
/** One made from texts, because a change works every row out again. */
const plain = setupHome();

const text = (amount: string, shop: string, balance: string, day: number) => ({
  sender: "QNB",
  receivedAt: new Date(`2026-03-${String(day).padStart(2, "0")}T09:00:00Z`),
  text:
    "Your QNB debit card has been used, below are the details:\n" +
    `Debit card: MDEBIT1\nAmount: QAR ${amount}\nLocation: ${shop}\n` +
    `Available balance: QAR ${balance}.\nIn case the transaction is suspicious Please Call 4440`,
});

beforeAll(async () => {
  const db = openLedger(rich.paths.ledgerDb);
  migrate(db);
  seedLedger(db);
  db.query(
    `UPDATE transactions SET source = 'both', posted_on = '2025-03-10', statement_name = 'Noor',
       text_amount_minor = 4400, text_currency = 'QAR', foreign_amount_minor = 1200,
       foreign_currency = 'USD', added_minor = -100, fee_id = 'tx_fee',
       fee_minor = 50, fee_of = 'tx_transfer', value_date = '2025-03-09',
       category_id = 'groceries', category_source = 'user', shop = 'Noor', note = 'Lunch'
     WHERE id = ?`,
  ).run(id("a"));
  // Both cards on the shared line have the same available credit and limit.
  db.query(`UPDATE accounts SET limit_id = ?1,
    (balance_minor, balance_at, credit_limit_minor) =
      (SELECT balance_minor, balance_at, credit_limit_minor FROM accounts WHERE id = ?1)
    WHERE kind = 'credit_card'`).run(VISA);
  setMeta(db, "packs", JSON.stringify([{ id: "qnb", name: "Sample bank", templates: 3 }]));
  setMeta(db, "skipped_packs", JSON.stringify([{ dir: "sample", error: "made-up error" }]));
  insertStatement(db, {
    id: "aaaaaaaa",
    bank: "qnb",
    accountId: SAV,
    numberHash: "0",
    last4: "0000",
    fileName: "sample.pdf",
    fileHash: "0",
    currency: "QAR",
    openingMinor: 0,
    closingMinor: 0,
    startsOn: "2025-03-01",
    endsOn: "2025-03-31",
    importedAt: "2025-04-01T00:00:00.000Z",
    lines: [],
    picks: new Map(),
  });
  db.close();

  plain.home.writeConfig('[cards."qnb:MDEBIT1"]\naccount = "qnb:SAVPLUS1"\n');
  createMessagesDb(plain.paths.messagesDb, [
    {
      sender: "QNB",
      receivedAt: new Date("2026-03-02T09:00:00Z"),
      text:
        "Your salary is credited to your account: \n\nAccount number: SAVPLUS1\n" +
        "Salary amount: QAR 130\nValue Date: 02-03-2026\nAvailable Balance: 1000.00\n\nThank you,",
    },
    text("10.00", "Zebra Cafe", "990.00", 5),
    // 40.00 left between these two without a text.
    text("7.00", "Ghost Shop", "943.00", 9),
    text("20.00", "Zebra Cafe 12", "923.00", 28),
  ]);
  await collect({ paths: plain.paths });
});
afterAll(() => {
  rich.home.cleanup();
  plain.home.cleanup();
});

describe("the file", () => {
  test("has the routes and methods of the code, and no others", () => {
    const code = ROUTES.flatMap(({ route, get, changes }) => [
      ...(get ? [`GET ${route}`] : []),
      ...Object.keys(changes ?? {}).map((method) => `${method} ${route}`),
    ]);
    expect(contract.operations.map(nameOf).sort()).toEqual([...code, `POST ${PAIR_ROUTE}`].sort());
  });

  test("has the inputs of the code, with the same limits", () => {
    const inputs: Record<string, z.ZodObject> = {
      "GET /api/v1/accounts/{id}/balances": getBalanceHistoryInput.omit({ account_id: true }),
      "GET /api/v1/transactions": listTransactionsInput,
      "GET /api/v1/changes": listChangesInput,
      "GET /api/v1/cash-flow": getCashFlowInput,
      "GET /api/v1/spending": getSpendingSummaryInput,
      "PATCH /api/v1/transactions/{id}": updateTransactionInput.omit({ id: true }),
      "PUT /api/v1/transactions/{id}/gap": explainGapInput.omit({ id: true, forget: true }),
      "POST /api/v1/categories": createCategoryInput,
      "PATCH /api/v1/categories/{id}": updateCategoryInput.omit({ id: true }),
      "PUT /api/v1/rules/{match}": setCategoryRuleInput.pick({ category: true }),
      "POST /api/v1/pair": z.strictObject({ code: z.string() }),
    };
    const { schemas } = parsed().components;
    for (const operation of contract.operations) {
      const body = operation.requestBody?.content?.["application/json"].schema.properties;
      const query = operation.parameters
        .filter((parameter) => parameter.in === "query")
        .map(({ name, schema }) => [name, schema] as const);
      const code = inputs[nameOf(operation)];
      const wanted = code ? (z.toJSONSchema(code).properties as Record<string, Schema>) : {};
      expect({ [nameOf(operation)]: limits(body ?? Object.fromEntries(query), schemas) }).toEqual({
        [nameOf(operation)]: limits(wanted, schemas),
      });
    }
  });

  test("says which operations need permission", async () => {
    const { token } = await pair(rich.paths, false);
    for (const operation of contract.operations) {
      if (operation.route === PAIR_ROUTE) {
        expect(operation.needs).toEqual({ token: false, permission: false });
        continue;
      }
      const path = operation.route.replace("/api/v1", "").replace(/\{\w+\}/, "x");
      const sent = { token, ...(operation.requestBody && { body: {} }) };
      const { status } = await ask(rich.paths, operation.method, path, sent);
      expect([nameOf(operation), status === 403]).toEqual([
        nameOf(operation),
        operation.needs.permission,
      ]);
      expect((await ask(rich.paths, operation.method, path)).status).toBe(401);
    }
  });
});

/** Each field with its type and limits, whichever way they are written. */
function limits(properties: Record<string, Schema>, named: Record<string, Schema>): Json {
  const plainly = (schema: Schema): Json => {
    if (schema.$ref) return plainly(named[schema.$ref.split("/").at(-1) ?? ""] ?? {});
    const [first, second] = schema.anyOf ?? [];
    if (first && second?.type === "null") {
      return { ...plainly(first), type: [first.type, "null"] };
    }
    const { type, minimum, minLength, maxLength } = schema;
    // zod writes the largest safe number where there is no limit.
    const maximum = schema.maximum === Number.MAX_SAFE_INTEGER ? undefined : schema.maximum;
    return {
      type,
      ...{ minimum, maximum, minLength, maxLength },
      ...(schema.enum && { enum: [...(schema.enum as string[])].sort() }),
      ...(schema.items && { items: plainly(schema.items) }),
    };
  };
  return Object.fromEntries(
    Object.entries(properties).map(([name, schema]) => [name, plainly(schema)]),
  );
}

test("every operation answers as the file says, with every field it names", async () => {
  const { token } = await pair(rich.paths, false);
  const read = async (path: string, policy?: Policy) => {
    const answer = await ask(rich.paths, "GET", path, { token, policy });
    expect([path, answer.status]).toEqual([path, 200]);
    return answer.body;
  };
  const account = encodeURIComponent(SAV);
  await read("/status");
  await read("/accounts");
  const worth = await read("/net-worth");
  expect(worth.currencies).toHaveLength(1);
  expect(worth.currencies[0]).toMatchObject({
    currency: "QAR",
    balances: 11059,
    balances_minor: 1105900,
    card_debt: 4045,
    card_debt_minor: 404500,
    net_worth: 7014,
    net_worth_minor: 701400,
    as_of: "2025-03-14T15:00:00+03:00",
  });
  expect(worth.currencies[0].history.at(-1)).toEqual({
    at: "2025-03-14T15:00:00+03:00",
    net_worth: 7014,
    net_worth_minor: 701400,
  });
  await read(`/accounts/${account}/balances?start_date=2025-03-10&end_date=2025-04-01`);
  const page = await read("/transactions?limit=2&sort_by=amount&spending_only=true");
  await read(`/transactions?limit=2&cursor=${encodeURIComponent(page.next_cursor)}`);
  await read(`/transactions?statuses=declined,pending&kinds=purchase&banks=qnb&type=debit`);
  await read(`/transactions?account_ids=${account}&min_amount=1&max_amount=100.5&query=noor`);
  await read("/transactions?amount=45&categories=groceries,none&sort_order=asc");
  for (const row of (await read("/transactions?limit=100")).transactions) {
    await read(`/transactions/${row.id}`);
  }
  expect((await read(`/transactions/${id("a")}`, LOCAL)).message_text).toBeString();
  expect((await read(`/transactions/${GAP_ID}`, LOCAL)).message_text).toBeNull();
  expect((await read(`/transactions/${GAP_ID}/gap`)).purchases).not.toEqual([]);
  for (const by of ["merchant", "shop", "category", "account", "day", "month", "kind"]) {
    const spent = await read(`/spending?group_by=${by}&account_ids=${account}`);
    expect(spent.currencies).not.toEqual([]);
  }
  await read("/spending?start_date=2025-03-01&end_date=2025-04-01");
  const flow = await read("/cash-flow?start_date=2025-03-01&end_date=2025-04-01");
  const qar = flow.currencies.find((c: Json) => c.currency === "QAR");
  expect(qar.months[0].net_minor).toBe(qar.months[0].incoming_minor - qar.months[0].outgoing_minor);
  const income = await read(
    `/transactions?cash_flow_only=true&type=credit&currency=QAR&account_ids=${account}`,
  );
  expect(income.transactions.map((row: Json) => row.id)).toEqual([id("e")]);
  await read("/changes?limit=1000");

  const phone = await pair(plain.paths, true);
  const send = async (method: string, path: string, body?: unknown) => {
    const answer = await ask(plain.paths, method, path, { token: phone.token, body });
    expect([method, path, answer.status]).toEqual([method, path, 200]);
    return answer.body;
  };
  expect((await send("GET", "/status")).may_change).toBe(true);

  // Follows the changes in the way the file describes.
  const copy = new Map<string, Json>();
  let cursor: string | null = null;
  const follow = async () => {
    for (let more = true; more; ) {
      const since: string = cursor === null ? "" : `&since=${encodeURIComponent(cursor)}`;
      const answer = await send("GET", `/changes?limit=2${since}`);
      for (const row of answer.transactions) copy.set(row.id, row);
      for (const gone of answer.gone) copy.delete(gone);
      ({ cursor, more } = answer);
    }
    const { transactions } = await send("GET", "/transactions?limit=100");
    const sorted = (rows: Json[]) => rows.sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(sorted([...copy.values()])).toEqual(sorted(transactions));
  };
  await follow();

  const [row] = (await send("GET", "/transactions?query=ghost")).transactions;
  const [salary] = (await send("GET", "/transactions?type=credit")).transactions;
  const beforeSpending = await send("GET", "/spending");
  const beforeFlow = await send("GET", "/cash-flow");
  const beforeWorth = await send("GET", "/net-worth");
  expect(beforeSpending.currencies[0].total_minor).toBe(3700);
  expect(beforeFlow.currencies[0].months[0]).toMatchObject({
    incoming_minor: 13000,
    outgoing_minor: 3700,
  });

  const edit = { category: "gifts", note: "Lunch", excluded: true };
  const changed = await send("PATCH", `/transactions/${row.id}`, edit);
  expect(changed.transaction).toMatchObject({ ...edit, spending: false });
  await send("PATCH", `/transactions/${row.id}`, { category: null, note: null });
  await send("PATCH", `/transactions/${salary.id}`, { excluded: true });
  await follow();
  expect(copy.get(row.id)).toMatchObject({ excluded: true, spending: false, note: null });
  expect(copy.get(salary.id)).toMatchObject({ excluded: true });
  expect((await send("GET", `/transactions/${row.id}`)).excluded).toBe(true);
  expect(await send("GET", "/net-worth")).toEqual(beforeWorth);
  expect((await send("GET", "/spending")).currencies[0].total_minor).toBe(3000);
  expect((await send("GET", "/cash-flow")).currencies[0].months[0]).toMatchObject({
    incoming_minor: 0,
    outgoing_minor: 3000,
    net_minor: -3000,
  });
  for (const filter of ["spending_only", "cash_flow_only"]) {
    const page = await send("GET", `/transactions?${filter}=true`);
    expect(page.transactions.map((t: Json) => t.amount_minor)).toEqual([2000, 1000]);
  }

  await send("PATCH", `/transactions/${row.id}`, { reset_category: true, excluded: false });
  await send("PATCH", `/transactions/${salary.id}`, { excluded: false });
  await follow();
  expect(copy.get(row.id)).toEqual(row);
  expect(copy.get(salary.id)).toEqual(salary);
  expect(await send("GET", "/spending")).toEqual(beforeSpending);
  expect(await send("GET", "/cash-flow")).toEqual(beforeFlow);

  await send("PUT", "/rules/zebra%20cafe", { category: "home" });
  expect((await send("GET", "/categories")).rules).toHaveLength(1);
  await follow();
  await send("DELETE", "/rules/zebra%20cafe");
  const { category } = await send("POST", "/categories", { name: "Pets" });
  await send("PATCH", `/categories/${category.id}`, { name: "Animals", hidden: true });
  await send("DELETE", `/categories/${category.id}`);

  const [gap] = (await send("GET", "/transactions?kinds=gap")).transactions;
  const said = { kind: "purchase", name: "Corner Shop", date: "2026-03-07" };
  await send("PUT", `/transactions/${gap.id}/gap`, said);
  await send("DELETE", `/transactions/${gap.id}/gap`);
  await follow();
  const { purchases } = await send("GET", `/transactions/${gap.id}/gap`);
  await send("PUT", `/transactions/${gap.id}/gap`, { purchase_id: purchases[0].id });
  expect(copy.has(gap.id)).toBe(true);
  await follow();
  expect(copy.has(gap.id)).toBe(false);
  await send("DELETE", `/transactions/${purchases[0].id}/gap`);
  await follow();

  for (const operation of contract.operations) {
    expect(answered).toContain(`${nameOf(operation)} 200`);
  }
  expect(contract.neverSeen()).toEqual([]);
});

describe("errors", () => {
  test("are as the file says", async () => {
    const { paths } = plain;
    const { token, id: device } = await pair(paths, true);
    const [row] = (await ask(paths, "GET", "/transactions", { token })).body.transactions;
    const elsewhere = Buffer.from(JSON.stringify([1, "another", "Asia/Qatar", 1, "m", 1])).toString(
      "base64url",
    );
    for (const [status, method, path, body] of [
      [400, "GET", "/status?x=1"],
      [400, "GET", "/transactions?limit=0"],
      [400, "GET", "/changes?since=nonsense"],
      [400, "POST", "/pair", { code: 5 }],
      [400, "PATCH", `/transactions/${row.id}`, {}],
      [400, "PATCH", `/transactions/${row.id}`, { excluded: null }],
      [400, "PATCH", `/transactions/${row.id}`, { excluded: "true" }],
      [400, "PUT", `/transactions/${row.id}/gap`, { kind: "purchase" }],
      [400, "PUT", "/rules/nothing", { category: "home" }],
      [400, "POST", "/categories", { name: "Groceries" }],
      [400, "DELETE", "/categories/home"],
      [404, "GET", "/transactions/tx_none"],
      [404, "GET", "/transactions/tx_none/gap"],
      [404, "GET", "/accounts/none/balances"],
      [404, "PATCH", "/transactions/tx_none", { note: "x" }],
      [404, "PUT", "/transactions/tx_none/gap", { kind: "purchase" }],
      [404, "DELETE", `/transactions/${row.id}/gap`],
      [404, "PATCH", "/categories/none", { hidden: true }],
      [404, "DELETE", "/categories/none"],
      [404, "DELETE", "/rules/nothing"],
      [410, "GET", `/changes?since=${elsewhere}`],
    ] as const) {
      const answer = await ask(paths, method, path, { token, body });
      expect([method, path, answer.status]).toEqual([method, path, status]);
    }

    const release = takeLock(join(paths.dataDir, "collect.lock"));
    try {
      const busy = await ask(paths, "DELETE", "/rules/zebra", { token });
      expect(busy.status).toBe(503);
    } finally {
      release?.();
    }

    await setMayChange(device, false, paths, new Date());
    const denied = await ask(paths, "PATCH", `/transactions/${row.id}`, {
      token,
      body: { excluded: true },
    });
    expect(denied.status).toBe(403);
    expect((await ask(paths, "GET", `/transactions/${row.id}`, { token })).body.excluded).toBe(
      false,
    );
    expect((await ask(paths, "DELETE", "/rules/zebra", { token })).status).toBe(403);
    const db = new Database(paths.ledgerDb);
    db.query("DELETE FROM devices WHERE id = ?").run(device);
    db.close();
    expect((await ask(paths, "GET", "/status", { token })).status).toBe(401);
  }, 15_000);

  test("name the methods an address takes, and an address that is not there", async () => {
    const handler = createHandler(LOCAL, { paths: rich.paths, exposure: null, log: () => {} });
    const { Error: shape } = parsed().components.schemas;
    for (const [method, path, status, allow] of [
      ["POST", "/api/v1/status", 405, "GET"],
      ["GET", "/api/v1/rules/noor", 405, "PUT, DELETE"],
      ["POST", PAIR_ROUTE, 404, null],
      ["GET", "/api/v1/nothing", 404, null],
    ] as const) {
      const headers = { host: "127.0.0.1:7277" };
      const answer = await handler(new Request(`http://ignored${path}`, { method, headers }));
      expect([path, answer.status]).toEqual([path, status]);
      expect(answer.headers.get("allow")).toBe(allow);
      expect(contract.check(shape, await answer.json(), path)).toEqual([]);
    }
  });

  test("a ledger that is not there is a 503", async () => {
    const empty = setupHome();
    const { status } = await ask(empty.paths, "GET", "/status", { policy: LOCAL });
    expect(status).toBe(503);
    expect((await ask(empty.paths, "POST", "/pair", { body: { code: "x" } })).status).toBe(503);
    empty.home.cleanup();
  });
});

describe("the checker", () => {
  const [sample] = parsed().components.schemas.Transaction.examples;
  const page = (row: Json) => ({ transactions: [row], count: 1, next_cursor: null });
  const { note: _, ...withoutNote } = sample;

  test.each([
    ["a field the file does not name", page({ ...sample, extra: 1 }), /extra is not in the file/],
    ["a field named like one of every object", page({ ...sample, toString: 1 }), /toString/],
    ["a required field that is missing", page(withoutNote), /note is missing/],
    ["a text for a number", page({ ...sample, amount: "45.5" }), /amount is "45.5"/],
    ["a fraction of a minor unit", page({ ...sample, amount_minor: 45.5 }), /amount_minor/],
    ["null where there is always a value", page({ ...sample, id: null }), /id is null/],
    ["a value that is not in the list", page({ ...sample, kind: "gift" }), /kind is "gift"/],
    ["a time in UTC", page({ ...sample, occurred_at: "2026-03-05T09:00:00.000Z" }), /date-time/],
    ["a list that is not one", { ...page(sample), transactions: {} }, /transactions/],
    ["nothing", null, /not object/],
  ])("catches %s", (_what, body, problem) => {
    const problems = contract.checkAnswer("GET", "/api/v1/transactions", 200, body);
    expect(problems.join("\n")).toMatch(problem);
  });

  test("passes the example, and catches a field too many beside what it extends", () => {
    const path = "/api/v1/transactions/tx_0";
    expect(contract.checkAnswer("GET", "/api/v1/transactions", 200, page(sample))).toEqual([]);
    const detail = { ...sample, message_guid: "x" };
    expect(contract.checkAnswer("GET", path, 200, detail)).toEqual([]);
    expect(contract.checkAnswer("GET", path, 200, { ...detail, extra: 1 })).toHaveLength(1);
    expect(contract.checkAnswer("GET", path, 200, sample)).toHaveLength(1);
  });

  test("catches a wrong row where null is allowed too", () => {
    const check = (transaction: Json) =>
      contract.checkAnswer("PATCH", "/api/v1/transactions/tx_0", 200, { transaction });
    expect(check(null)).toEqual([]);
    expect(check(sample)).toEqual([]);
    expect(check({ ...sample, extra: 1 })).not.toEqual([]);
  });

  test("catches a status and an address the file does not have", () => {
    expect(contract.checkAnswer("GET", "/api/v1/status", 418, {})).toHaveLength(1);
    expect(contract.checkAnswer("GET", "/api/v1/nothing", 200, {})).toHaveLength(1);
    expect(contract.checkAnswer("PUT", "/api/v1/status", 200, {})).toHaveLength(1);
  });

  test("refuses a file it would not check in full", () => {
    const broken = (change: (file: Json) => void) => () => {
      const file = parsed();
      change(file);
      return new Contract(file);
    };
    const { schemas } = parsed().components;
    expect(Object.keys(schemas)).toContain("Transaction");
    const at = (file: Json) => file.components.schemas.Transaction;
    expect(broken(() => {})).not.toThrow();
    expect(broken((file) => Object.assign(at(file), { not: {} }))).toThrow("not checked");
    expect(broken((file) => at(file).required.push("gone"))).toThrow("required, not named");
    expect(broken((file) => delete file.components.schemas.Time)).toThrow("leads nowhere");
    expect(broken((file) => delete at(file).examples[0].note)).toThrow("note is missing");
  });
});
