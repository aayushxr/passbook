// Changes through the API and MCP by a caller that has permission (SPEC 21.5). The ledger is
// made from made-up texts, because a change works every row out again.

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ledgerContents, type TestHome } from "../../test/helpers/home.ts";
import { createMessagesDb } from "../../test/helpers/messages-db.ts";
import { collect } from "../collect/index.ts";
import { takeLock } from "../collect/lock.ts";
import { loadConfig } from "../config.ts";
import { createServer, openForServing } from "../mcp/index.ts";
import { createTools, type ServerDeps } from "../mcp/tools.ts";
import type { Paths } from "../paths.ts";
import { setupHome } from "../setup/testing.ts";
import { apiCall, callerError } from "./api.ts";
import { setMayChange, startPairing } from "./devices.ts";
import { createHandler } from "./index.ts";
import { type Exposure, writeExposure } from "./state.ts";

// biome-ignore lint/suspicious/noExplicitAny: the answers are JSON, checked field by field
type Json = any;

const text = (amount: string, shop: string, balance: string, day: number) => ({
  sender: "QNB",
  receivedAt: new Date(`2026-03-${String(day).padStart(2, "0")}T09:00:00Z`),
  text:
    "Your QNB debit card has been used, below are the details:\n" +
    `Debit card: MDEBIT1\nAmount: QAR ${amount}\nLocation: ${shop}\n` +
    `Available balance: QAR ${balance}.\nIn case the transaction is suspicious Please Call 4440`,
});

let home: TestHome;
let paths: Paths;
/** The read-only handle of a request, open from before each change to after it. */
let db: Database;
let deps: ServerDeps;
beforeEach(async () => {
  ({ home, paths } = setupHome());
  home.writeConfig('[cards."qnb:MDEBIT1"]\naccount = "qnb:SAVPLUS1"\n');
  createMessagesDb(paths.messagesDb, [
    text("10.00", "Zebra Cafe", "990.00", 5),
    // 40.00 left between these two without a text.
    text("7.00", "Ghost Shop", "943.00", 9),
    text("20.00", "Zebra Cafe 12", "923.00", 28),
  ]);
  await collect({ paths });
  db = openForServing(paths.ledgerDb);
  deps = { db, config: loadConfig(paths.configDir), mayChange: true, paths };
});
afterEach(() => {
  db.close();
  home.cleanup();
});

async function api(method: string, path: string, body?: unknown): Promise<Json> {
  const call = apiCall(new URL(`http://x/api/v1${path}`));
  const tools = createTools(deps);
  try {
    if (method === "GET") return await call?.run?.(tools);
    const sent = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    return await call?.changes?.[method]?.(tools, sent);
  } catch (error) {
    const refusal = callerError(error);
    if (!refusal) throw error;
    return refusal;
  }
}

const contents = () => ledgerContents(paths.ledgerDb);
const rows = async (query = ""): Promise<Json[]> =>
  (await api("GET", `/transactions?sort_order=asc${query}`)).transactions;
const gapId = async (): Promise<string> => (await rows("&kinds=gap"))[0].id;

describe("a transaction", () => {
  test("gets a category and a note, and what is left out stays", async () => {
    const before = contents();
    const [{ id }] = await rows();
    const { transaction } = await api("PATCH", `/transactions/${id}`, {
      category: "gifts",
      note: " Lunch ",
    });
    expect(transaction).toMatchObject({
      id,
      category: "gifts",
      category_source: "user",
      note: "Lunch",
    });
    expect(transaction).not.toHaveProperty("message_text");
    const none = await api("PATCH", `/transactions/${id}`, { category: null });
    expect(none.transaction).toMatchObject({
      category: null,
      category_source: "user",
      note: "Lunch",
    });
    const reset = await api("PATCH", `/transactions/${id}`, { reset_category: true });
    expect(reset.transaction).toMatchObject({ category: "eating_out", note: "Lunch" });
    await api("PATCH", `/transactions/${id}`, { note: null });
    expect(contents()).toEqual(before);
  });

  test("refuses what does not fit, and changes nothing", async () => {
    const before = contents();
    const [{ id }] = await rows();
    for (const [body, message] of [
      [{}, /nothing to change/],
      [{ reset_category: false }, /nothing to change/],
      [{ category: "home", reset_category: true }, /combined/],
      [{ category: "nowhere" }, /category/],
      [{ note: "" }, /note/],
      [{ note: "Lunch", category: "nowhere" }, /category/],
      [{ amount: 1 }, /amount/],
      [{ id: "tx_0" }, /id/],
      ["", /JSON/],
      ["[]", /./],
    ] as const) {
      const refusal = await api("PATCH", `/transactions/${id}`, body);
      expect(refusal.status).toBe(400);
      expect(refusal.error).toMatch(message);
    }
    expect((await api("PATCH", "/transactions/tx_0", { note: "x" })).status).toBe(404);
    expect((await api("PATCH", `/transactions/${id}?note=x`, { note: "x" })).status).toBe(400);
    const gap = await gapId();
    expect((await api("PATCH", `/transactions/${gap}`, { category: "home" })).status).toBe(400);
    expect(contents()).toEqual(before);
  });
});

describe("a rule", () => {
  test("reaches every row of the shop until it is removed", async () => {
    const before = contents();
    const rule = { match: "zebra cafe", changed: 2 };
    expect(await api("PUT", "/rules/ZEBRA%20Cafe%209", { category: "home" })).toEqual(rule);
    expect((await rows("&categories=home")).length).toBe(2);
    expect((await api("GET", "/categories")).rules).toEqual([
      { match: "zebra cafe", category: "home" },
    ]);
    expect(await api("PUT", "/rules/zebra%20cafe", { category: "home" })).toEqual({
      ...rule,
      changed: 0,
    });
    expect(await api("DELETE", "/rules/Zebra%20Cafe")).toEqual(rule);
    expect(contents()).toEqual(before);
  });

  test("counts only the rows it changed", async () => {
    const [{ id }] = await rows();
    await api("PATCH", `/transactions/${id}`, { category: "gifts" });
    expect(await api("PUT", "/rules/zebra", { category: null })).toMatchObject({ changed: 1 });
  });

  test("is refused when it fits nothing or is not there", async () => {
    const before = contents();
    for (const [method, match, body, status] of [
      ["PUT", "zebar", { category: "home" }, 400],
      ["PUT", "*", { category: "home" }, 400],
      ["PUT", "zebra", {}, 400],
      ["PUT", "zebra", { category: "nowhere" }, 400],
      ["PUT", "zebra", { category: "home", remove: true }, 400],
      ["DELETE", "zebra", undefined, 404],
      ["DELETE", "zebra", { category: "home" }, 400],
    ] as const) {
      expect((await api(method, `/rules/${match}`, body)).status).toBe(status);
    }
    expect(contents()).toEqual(before);
  });
});

test("a category is added, renamed, hidden and deleted", async () => {
  const { category } = await api("POST", "/categories", { name: "Pets" });
  expect(category).toEqual({ id: category.id, name: "Pets", hidden: false, builtin: false });
  const path = `/categories/${category.id}`;
  expect((await api("PATCH", path, { hidden: true })).category).toEqual({
    ...category,
    hidden: true,
  });
  expect((await api("PATCH", path, { name: "Animals" })).category).toEqual({
    ...category,
    name: "Animals",
    hidden: true,
  });
  expect((await api("PATCH", path, {})).status).toBe(400);
  expect((await api("PATCH", path, { name: "groceries" })).status).toBe(400);
  expect((await api("POST", "/categories", { name: "animals" })).status).toBe(400);
  expect((await api("DELETE", path)).category.id).toBe(category.id);
  expect((await api("DELETE", path)).status).toBe(404);
  expect((await api("DELETE", "/categories/home")).status).toBe(400);
});

describe("a gap", () => {
  test("is named, and is a gap again when that is forgotten", async () => {
    const before = contents();
    const id = await gapId();
    const path = `/transactions/${id}/gap`;
    const said = { kind: "purchase", name: "Corner Shop", date: "2026-03-07" };
    expect((await api("PUT", path, said)).transaction).toMatchObject({
      id,
      kind: "purchase",
      merchant: "Corner Shop",
      source: "manual",
    });
    expect((await api("PUT", path, said)).error).toContain("forget that first");
    expect((await api("DELETE", path)).transaction).toMatchObject({ id, kind: "gap" });
    expect(contents()).toEqual(before);
    expect((await api("DELETE", path)).status).toBe(404);
  });

  test("goes into a purchase, which is the row that changed", async () => {
    const before = contents();
    const path = `/transactions/${await gapId()}/gap`;
    const { purchases } = await api("GET", path);
    expect(purchases.map((tx: Json) => tx.merchant)).toEqual(["Ghost Shop", "Zebra Cafe"]);
    const { id } = purchases[1];
    expect((await api("PUT", path, { purchase_id: id })).transaction).toMatchObject({
      id,
      amount: 50,
      added_amount: 40,
    });
    // By the id of the gap, though its row is gone.
    expect((await api("DELETE", path)).transaction.kind).toBe("gap");
    expect(contents()).toEqual(before);
  });

  test("refuses what does not fit, and changes nothing", async () => {
    const before = contents();
    const path = `/transactions/${await gapId()}/gap`;
    for (const body of [
      {},
      { name: "Corner Shop" },
      { kind: "salary" },
      { kind: "gap" },
      { kind: "purchase", date: "7 March" },
      { kind: "purchase", date: "2026-03-20" },
      { kind: "purchase", purchase_id: "tx_0" },
      { purchase_id: "tx_0" },
      { kind: "purchase", forget: true },
    ]) {
      expect((await api("PUT", path, body)).status).toBe(400);
    }
    const [{ id }] = await rows();
    expect((await api("PUT", `/transactions/${id}/gap`, { kind: "purchase" })).status).toBe(400);
    expect((await api("PUT", "/transactions/tx_0/gap", { kind: "purchase" })).status).toBe(404);
    expect(contents()).toEqual(before);
  });
});

test("a collector run that holds the ledger is a 503, and nothing changed", async () => {
  const before = contents();
  const [{ id }] = await rows();
  const release = takeLock(join(paths.dataDir, "collect.lock"));
  try {
    const refusal = await api("PATCH", `/transactions/${id}`, { note: "Lunch" });
    expect(refusal.status).toBe(503);
  } finally {
    release?.();
  }
  expect(contents()).toEqual(before);
}, 15_000);

test("a change that had to wait uses the settings of now, not those of when it came", async () => {
  const [{ id, account_id }] = await rows();
  const release = takeLock(join(paths.dataDir, "collect.lock"));
  const change = api("PATCH", `/transactions/${id}`, { note: "Lunch" });
  await Bun.sleep(50);
  home.writeConfig(
    '[cards."qnb:MDEBIT1"]\naccount = "qnb:SAVPLUS1"\n[accounts."qnb:SAVPLUS1"]\nnickname = "New name"\n',
  );
  release?.();
  expect((await change).transaction.note).toBe("Lunch");
  const { accounts } = await api("GET", "/accounts");
  expect(accounts.find((account: Json) => account.id === account_id).nickname).toBe("New name");
}, 15_000);

test("a caller without permission is refused by the tools too", async () => {
  const [{ id }] = await rows();
  deps.mayChange = false;
  expect((await api("PATCH", `/transactions/${id}`, { note: "x" })).status).toBe(403);
  expect((await api("DELETE", "/rules/zebra")).status).toBe(403);
  expect((await api("POST", "/categories", { name: "Pets" })).status).toBe(403);
  expect((await api("GET", "/status")).may_change).toBe(false);
  delete deps.mayChange;
  expect((await api("GET", "/status")).may_change).toBe(false);
});

describe("over MCP", () => {
  async function connect(): Promise<Client> {
    const client = new Client({ name: "test", version: "1" });
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    await Promise.all([createServer(deps).connect(theirs), client.connect(ours)]);
    return client;
  }
  const NEW = ["explain_gap", "set_category_rule", "update_transaction"];

  test("the tools are there only with permission, and say to wait to be asked", async () => {
    const { tools } = await (await connect()).listTools();
    const changing = tools.filter((tool) => tool.annotations?.readOnlyHint === false);
    expect(changing.map(({ name }) => name).sort()).toEqual(NEW);
    for (const { description } of changing) {
      expect(description).toContain("only when the user asked");
    }
    deps.mayChange = false;
    const names = (await (await connect()).listTools()).tools.map(({ name }) => name);
    expect(names).toHaveLength(7);
    expect(names.filter((name) => NEW.includes(name))).toEqual([]);
  });

  test("each tool changes the ledger and answers with what changed", async () => {
    const before = contents();
    const client = await connect();
    const call = async (name: string, args: Record<string, unknown>): Promise<Json> => {
      const result = await client.callTool({ name, arguments: args });
      return result.isError ? result.content : result.structuredContent;
    };
    const [{ id }] = await rows();
    const gap = await gapId();
    expect((await call("get_status", {})).may_change).toBe(true);

    const noted = await call("update_transaction", { id, note: "Lunch", category: "gifts" });
    expect(noted.transaction).toMatchObject({ note: "Lunch", category: "gifts" });
    const excluded = await call("update_transaction", { id, excluded: true });
    expect(excluded.transaction).toMatchObject({ note: "Lunch", excluded: true, spending: false });
    const restored = await call("update_transaction", { id, excluded: false });
    expect(restored.transaction).toMatchObject({
      category: "gifts",
      excluded: false,
      spending: true,
    });
    await call("update_transaction", { id, note: null, reset_category: true });

    const rule = { match: "zebra", changed: 2 };
    expect(await call("set_category_rule", { match: "Zebra", category: "home" })).toEqual(rule);
    expect(await call("set_category_rule", { match: "zebra", remove: true })).toEqual(rule);
    const both = { match: "zebra", remove: true, category: "home" };
    expect(JSON.stringify(await call("set_category_rule", both))).toContain("combined");

    const fee = await call("explain_gap", { id: gap, kind: "fee" });
    expect(fee.transaction).toMatchObject({ id: gap, kind: "fee", category: "fees" });
    const mixed = await call("explain_gap", { id: gap, kind: "fee", forget: true });
    expect(JSON.stringify(mixed)).toContain("combined");
    await call("explain_gap", { id: gap, forget: true });
    expect(contents()).toEqual(before);
  });
});

describe("a phone over HTTP", () => {
  const exposure: Exposure = {
    mode: "funnel",
    host: "mac.example.ts.net",
    httpsPort: 443,
    targetPort: 7278,
  };
  const logged: string[] = [];

  async function send(method: string, path: string, token: string | null, body?: unknown) {
    const handler = createHandler(
      { kind: "remote", exposure, token: null },
      { paths, exposure, log: (line) => logged.push(line) },
    );
    const response = await handler(
      new Request(`http://ignored${path}`, {
        method,
        headers: {
          host: "mac.example.ts.net",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token !== null && { authorization: `Bearer ${token}` }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }),
    );
    return { status: response.status, body: (await response.json()) as Json };
  }
  const toolNames = async (token: string) => {
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const { body } = await send("POST", "/mcp", token, list);
    return body.result.tools.map(({ name }: Json) => name);
  };

  test("pairs, reads everything, changes a category and sees only that change", async () => {
    writeExposure(paths.exposeFile, exposure);
    const now = new Date();
    const { address } = await startPairing({ name: "Sample phone", mayChange: true }, paths, now);
    const code = new URL(address).searchParams.get("code");
    const paired = await send("POST", "/api/v1/pair", null, { code });
    const { token, device } = paired.body;
    expect(paired.status).toBe(200);
    expect((await send("GET", "/api/v1/status", token)).body.may_change).toBe(true);
    expect(await toolNames(token)).toContain("update_transaction");

    const first = (await send("GET", "/api/v1/changes", token)).body;
    const cafe = first.transactions.find(({ merchant }: Json) => merchant === "Zebra Cafe");
    const changed = await send("PATCH", `/api/v1/transactions/${cafe.id}`, token, {
      category: "groceries",
      note: "Sample note",
    });
    expect(changed.status).toBe(200);
    const since = `/api/v1/changes?since=${encodeURIComponent(first.cursor)}`;
    const next = (await send("GET", since, token)).body;
    expect(next).toMatchObject({ gone: [], more: false });
    expect(next.transactions).toEqual([changed.body.transaction]);
    expect(changed.body.transaction).toMatchObject({ category: "groceries", note: "Sample note" });

    await setMayChange(device.id, false, paths, now);
    const before = contents();
    const patch = () => send("PATCH", `/api/v1/transactions/${cafe.id}`, token, { note: null });
    expect((await patch()).status).toBe(403);
    expect(await toolNames(token)).not.toContain("update_transaction");
    expect(contents()).toEqual(before);

    const db = new Database(paths.ledgerDb);
    db.query("DELETE FROM devices WHERE id = ?").run(device.id);
    db.close();
    expect((await patch()).status).toBe(401);
    for (const secret of [token, code, "Sample", cafe.id]) {
      expect(logged.join("\n")).not.toContain(secret);
    }
  });
});
