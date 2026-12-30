// The HTTP server against a seeded ledger. Every value is made up.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { migrate, openLedger } from "../ledger/index.ts";
import { GAP_ID, id, SAV, seedLedger, TEXT_MARK } from "../mcp/testing.ts";
import { setupHome } from "../setup/testing.ts";
import type { Policy } from "./access.ts";
import { createHandler, startServer } from "./index.ts";
import type { Exposure } from "./state.ts";

const TOKEN = "pb_made-up-token";
const TAILSCALE: Exposure = {
  mode: "tailscale",
  host: "mac.example.ts.net",
  httpsPort: 443,
  targetPort: 7278,
  login: "Owner@example.com",
};
const FUNNEL: Exposure = {
  mode: "funnel",
  host: "mac.example.ts.net",
  httpsPort: 8443,
  targetPort: 7278,
};
const CLOUDFLARE: Exposure = {
  mode: "cloudflare",
  host: "passbook.example.com",
  httpsPort: 443,
  targetPort: 7278,
};
const POLICIES = {
  local: { kind: "local", port: 7277 },
  tailscale: { kind: "remote", exposure: TAILSCALE, token: null },
  funnel: { kind: "remote", exposure: FUNNEL, token: TOKEN },
  cloudflare: { kind: "remote", exposure: CLOUDFLARE, token: TOKEN },
} satisfies Record<string, Policy>;

const GOOD: Record<keyof typeof POLICIES, Record<string, string>> = {
  local: { host: "127.0.0.1:7277" },
  tailscale: { host: "mac.example.ts.net", "tailscale-user-login": "owner@example.com" },
  funnel: { host: "mac.example.ts.net:8443", authorization: `Bearer ${TOKEN}` },
  cloudflare: { host: "passbook.example.com", authorization: `Bearer ${TOKEN}` },
};

const { home, paths } = setupHome();
const logged: string[] = [];

beforeAll(() => {
  const db = openLedger(paths.ledgerDb);
  migrate(db);
  seedLedger(db);
  db.close();
});
afterAll(() => home.cleanup());

async function call(
  as: keyof typeof POLICIES,
  path: string,
  headers: Record<string, string> = GOOD[as],
  init: RequestInit = {},
) {
  const policy: Policy = POLICIES[as];
  const handler = createHandler(policy, {
    paths,
    exposure: policy.kind === "remote" ? policy.exposure : null,
    log: (line) => logged.push(line),
  });
  const response = await handler(new Request(`http://ignored${path}`, { ...init, headers }));
  return {
    status: response.status,
    headers: response.headers,
    // biome-ignore lint/suspicious/noExplicitAny: each test knows the shape it asks for
    body: (await response.json()) as any,
  };
}

const ACCOUNTS = "/api/v1/accounts";

describe("who may connect", () => {
  test.each(["local", "tailscale", "funnel", "cloudflare"] as const)(
    "%s lets its own callers in",
    async (as) => {
      expect((await call(as, ACCOUNTS)).status).toBe(200);
    },
  );

  test.each([
    ["local", "another host name", { host: "evil.example" }, 403],
    ["local", "the remote port", { host: "127.0.0.1:7278" }, 403],
    ["local", "a web page", { ...GOOD.local, origin: "https://evil.example" }, 403],
    ["local", "a page with no origin of its own", { ...GOOD.local, origin: "null" }, 403],
    ["tailscale", "no login, as over Funnel", { host: "mac.example.ts.net" }, 403],
    [
      "tailscale",
      "another person on the tailnet",
      { ...GOOD.tailscale, "tailscale-user-login": "guest@example.com" },
      403,
    ],
    ["tailscale", "a web page", { ...GOOD.tailscale, origin: "https://evil.example" }, 403],
    // What a page gets by pointing its own name at 127.0.0.1. It can set the login itself.
    ["tailscale", "a rebound host name", { ...GOOD.tailscale, host: "evil.example:7278" }, 403],
    ["funnel", "no token", { host: "mac.example.ts.net:8443" }, 401],
    ["funnel", "a wrong token", { ...GOOD.funnel, authorization: `Bearer ${TOKEN}x` }, 401],
    ["funnel", "an empty token", { ...GOOD.funnel, authorization: "Bearer " }, 401],
    ["funnel", "a login but no token", { ...GOOD.tailscale, host: "mac.example.ts.net:8443" }, 401],
    ["cloudflare", "no token", { host: "passbook.example.com" }, 401],
    [
      "cloudflare",
      "a made-up Tailscale login",
      { host: "passbook.example.com", "tailscale-user-login": "owner@example.com" },
      401,
    ],
    ["cloudflare", "another host name", { ...GOOD.cloudflare, host: "evil.example" }, 403],
    ["funnel", "another host name", { ...GOOD.funnel, host: "evil.example" }, 403],
  ] as const)("%s refuses %s", async (as, _what, headers, status) => {
    for (const [path, method] of [
      [ACCOUNTS, "GET"],
      ["/mcp", "POST"],
      ["/nothing", "GET"],
    ] as const) {
      const answer = await call(as, path, headers, { method });
      expect(answer.status).toBe(status);
      expect(Object.keys(answer.body)).toEqual(["error"]);
    }
  });

  test("a public server with no token lets nobody in", async () => {
    const handler = createHandler(
      { kind: "remote", exposure: FUNNEL, token: null },
      { paths, exposure: FUNNEL, log: () => {} },
    );
    for (const authorization of ["Bearer null", "Bearer ", ""]) {
      const headers = { host: "mac.example.ts.net:8443", authorization };
      expect((await handler(new Request(`http://x${ACCOUNTS}`, { headers }))).status).toBe(401);
    }
  });

  test("the health check says nothing about the ledger to the outside", async () => {
    expect((await call("funnel", "/healthz", { host: GOOD.funnel.host ?? "" })).body).toEqual({
      ok: true,
    });
    expect((await call("local", "/healthz")).body).toMatchObject({
      name: "passbook",
      exposed: null,
    });
  });
});

test("the icon needs no token, and still only answers to its own name", async () => {
  const get = (host: string, method = "GET") =>
    createHandler(
      { kind: "remote", exposure: FUNNEL, token: TOKEN },
      { paths, exposure: FUNNEL, log: () => {} },
    )(new Request("http://x/favicon.ico", { method, headers: { host } }));
  const icon = await get("mac.example.ts.net:8443");
  expect(icon.status).toBe(200);
  expect(icon.headers.get("content-type")).toBe("image/png");
  expect(
    Buffer.from(await icon.arrayBuffer())
      .subarray(1, 4)
      .toString(),
  ).toBe("PNG");
  expect((await get("evil.example")).status).toBe(403);
  expect((await get("mac.example.ts.net:8443", "POST")).status).toBe(401);
});

describe("the JSON API", () => {
  test("answers each address, and is never cached", async () => {
    const accounts = await call("local", ACCOUNTS);
    expect(accounts.body.accounts.map((a: { id: string }) => a.id)).toContain(SAV);
    expect(accounts.headers.get("cache-control")).toBe("no-store");
    expect((await call("local", "/api/v1/status")).body).toHaveProperty("messages");
    expect((await call("local", "/api/v1/spending?group_by=day")).body).toHaveProperty(
      "currencies",
    );
    const balances = await call(
      "local",
      `${ACCOUNTS}/${encodeURIComponent(SAV)}/balances?start_date=2025-03-10`,
    );
    expect(balances.status).toBe(200);
    expect((await call("local", `/api/v1/transactions/${GAP_ID}`)).body).toMatchObject({
      id: GAP_ID,
    });
  });

  test("reads numbers, flags and lists from the query", async () => {
    const kinds = async (query: string) =>
      (await call("local", `/api/v1/transactions?${query}`)).body.transactions.map(
        (t: { kind: string }) => t.kind,
      );
    expect(new Set(await kinds("kinds=gap,cash_withdrawal"))).toEqual(
      new Set(["gap", "cash_withdrawal"]),
    );
    expect(await kinds("kinds=gap&kinds=cash_withdrawal")).toHaveLength(2);
    expect(await kinds("limit=1")).toHaveLength(1);
    expect(await kinds("spending_only=true&kinds=gap")).toEqual([]);
  });

  test.each([
    ["/api/v1/transactions?limit=lots", 400, /limit/],
    ["/api/v1/transactions?limit=1&limit=2", 400, /only once/],
    ["/api/v1/transactions?spending_only=yes", 400, /spending_only/],
    ["/api/v1/transactions?acount_ids=x", 400, /acount_ids/],
    ["/api/v1/transactions?__proto__=x", 400, /./],
    ["/api/v1/accounts?bank=qnb", 400, /bank/],
    ["/api/v1/transactions/%E0%A4%A", 400, /percent/],
    ["/api/v1/transactions/tx_none", 404, /no transaction/],
    ["/api/v1/accounts/qnb%3ANONE/balances", 404, /no account/],
    ["/api/v2/accounts", 404, /nothing/],
  ])("%s is refused with %i", async (path, status, message) => {
    const answer = await call("local", path);
    expect(answer.status).toBe(status);
    expect(answer.body.error).toMatch(message);
  });

  test("cannot be written to", async () => {
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await call("local", ACCOUNTS, GOOD.local, { method })).status).toBe(405);
    }
    expect((await call("local", "/mcp")).status).toBe(405);
  });

  test.each(["local", "tailscale", "funnel", "cloudflare"] as const)(
    "%s changes nothing without permission",
    async (as) => {
      logged.length = 0;
      const init = (method: string) => ({
        method,
        body: method === "DELETE" ? undefined : '{"note":"PRIVATE"}',
      });
      for (const [method, path, route] of [
        ["PATCH", `/api/v1/transactions/${id("a")}`, "/api/v1/transactions/{id}"],
        ["PUT", `/api/v1/transactions/${GAP_ID}/gap`, "/api/v1/transactions/{id}/gap"],
        ["DELETE", `/api/v1/transactions/${GAP_ID}/gap`, "/api/v1/transactions/{id}/gap"],
        ["PUT", "/api/v1/rules/noor", "/api/v1/rules/{match}"],
        ["DELETE", "/api/v1/rules/noor", "/api/v1/rules/{match}"],
        ["POST", "/api/v1/categories", "/api/v1/categories"],
        ["PATCH", "/api/v1/categories/home", "/api/v1/categories/{id}"],
        ["DELETE", "/api/v1/categories/home", "/api/v1/categories/{id}"],
      ] as const) {
        const answer = await call(as, path, GOOD[as], init(method));
        expect(answer.status).toBe(403);
        expect(Object.keys(answer.body)).toEqual(["error"]);
        expect(logged.pop()).toBe(as === "local" ? undefined : `remote ${method} ${route} 403`);
      }
      expect((await call(as, "/api/v1/status")).body.may_change).toBe(false);
    },
  );

  test("names the methods an address takes", async () => {
    const answer = await call("local", "/api/v1/rules/noor");
    expect(answer.status).toBe(405);
    expect(answer.headers.get("allow")).toBe("PUT, DELETE");
  });

  test("lists the purchases a gap could be part of", async () => {
    const gap = await call("local", `/api/v1/transactions/${GAP_ID}/gap`);
    expect(gap.status).toBe(200);
    expect(gap.body.purchases.map((tx: { id: string }) => tx.id)).toEqual([id("b"), id("a")]);
    expect((await call("local", "/api/v1/transactions/tx_none/gap")).status).toBe(404);
  });
});

describe("/api/v1/changes", () => {
  const CHANGES = "/api/v1/changes";

  test("gives pages that a cursor joins, and each row as list_transactions does", async () => {
    const all = (await call("local", CHANGES)).body;
    expect(Object.keys(all)).toEqual(["transactions", "gone", "cursor", "more"]);
    expect(all).toMatchObject({ gone: [], more: false });
    const listed = (await call("local", "/api/v1/transactions?kinds=gap")).body.transactions;
    expect(all.transactions).toContainEqual(listed[0]);
    expect(all.transactions.map((t: { status: string }) => t.status)).toContain("declined");

    const first = (await call("local", `${CHANGES}?limit=2`)).body;
    expect(first.more).toBe(true);
    const rest = (await call("funnel", `${CHANGES}?since=${first.cursor}&limit=1000`)).body;
    expect([...first.transactions, ...rest.transactions]).toEqual(all.transactions);
    expect(rest.cursor).toBe(all.cursor);
  });

  test("never holds message text, even on this Mac", async () => {
    home.writeConfig("include_message_text = true\n");
    expect(JSON.stringify((await call("local", CHANGES)).body)).not.toContain(TEXT_MARK);
  });

  test("answers 410 for another ledger's cursor and 400 for one it cannot read", async () => {
    const other = Buffer.from(JSON.stringify([1, "another", "Asia/Qatar", 1, "m", 1])).toString(
      "base64url",
    );
    for (const [query, status] of [
      [`since=${other}`, 410],
      ["since=nonsense", 400],
      ["since=", 400],
      ["limit=0", 400],
      ["limit=1001", 400],
      ["cursor=x", 400],
    ] as const) {
      const answer = await call("local", `${CHANGES}?${query}`);
      expect(answer.status).toBe(status);
      expect(Object.keys(answer.body)).toEqual(["error"]);
    }
  });
});

describe("message text", () => {
  test("stays on this Mac, whatever the config says", async () => {
    home.writeConfig("include_message_text = true\n");
    const path = `/api/v1/transactions/${id("a")}`;
    expect(JSON.stringify((await call("local", path)).body)).toContain(TEXT_MARK);
    for (const as of ["tailscale", "funnel", "cloudflare"] as const) {
      const answer = await call(as, path);
      expect(answer.status).toBe(200);
      expect(JSON.stringify(answer.body)).not.toContain(TEXT_MARK);
    }
  });
});

test("the log names the route and never what was asked for", async () => {
  logged.length = 0;
  await call("funnel", `/api/v1/transactions?query=NOOR&account_ids=${SAV}`);
  await call("funnel", `/api/v1/transactions/${id("a")}`);
  await call("funnel", "/secret-path", {});
  await call("local", ACCOUNTS);
  expect(logged).toEqual([
    "remote GET /api/v1/transactions 200",
    "remote GET /api/v1/transactions/{id} 200",
    "remote GET (unknown) 403",
  ]);
});

test("a missing ledger is a 503 that keeps the path to itself", async () => {
  const empty = setupHome();
  const lines: string[] = [];
  const handler = createHandler(POLICIES.local, {
    paths: empty.paths,
    exposure: null,
    log: (line) => lines.push(line),
  });
  const response = await handler(new Request(`http://x${ACCOUNTS}`, { headers: GOOD.local }));
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain(empty.home.dir);
  expect(lines[0]).toContain("no ledger");
  empty.home.cleanup();
});

describe("over real sockets", () => {
  /** Two free ports in a row, as good as certain. */
  function freePorts(): number {
    for (;;) {
      const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
      const { port } = probe;
      probe.stop(true);
      if (port !== undefined && port < 65535) return port;
    }
  }

  test("an MCP client lists the tools and calls one, with no session", async () => {
    const port = freePorts();
    const server = startServer({ paths, port, exposure: null, token: null, log: () => {} });
    const client = new Client({ name: "test", version: "1" });
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`));
    try {
      await client.connect(transport);
      expect((await client.listTools()).tools).toHaveLength(7);
      const result = await client.callTool({ name: "list_accounts", arguments: {} });
      expect(JSON.stringify(result.structuredContent)).toContain(SAV);
      expect(transport.sessionId).toBeUndefined();
    } finally {
      await client.close();
      await server.stop();
    }
  });

  test("an MCP client with the token never sees message text", async () => {
    const port = freePorts();
    const exposure: Exposure = {
      ...FUNNEL,
      host: "127.0.0.1",
      httpsPort: port + 1,
      targetPort: port + 1,
    };
    const server = startServer({ paths, port, exposure, token: TOKEN, log: () => {} });
    const client = new Client({ name: "test", version: "1" });
    const url = new URL(`http://127.0.0.1:${port + 1}/mcp`);
    try {
      const without = new Client({ name: "test", version: "1" });
      expect(without.connect(new StreamableHTTPClientTransport(url))).rejects.toThrow();
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
        }),
      );
      const result = await client.callTool({ name: "get_transaction", arguments: { id: id("a") } });
      expect(result.isError).toBeFalsy();
      expect(JSON.stringify(result)).not.toContain(TEXT_MARK);
    } finally {
      await client.close();
      await server.stop();
    }
  });

  test("a public exposure without any token answers only the health check", async () => {
    const port = freePorts();
    const lines: string[] = [];
    const exposure = {
      ...FUNNEL,
      host: "127.0.0.1",
      httpsPort: port + 1,
      targetPort: port + 1,
    };
    const server = startServer({
      paths,
      port,
      exposure,
      token: null,
      log: (line) => lines.push(line),
    });
    try {
      const get = async (path: string) =>
        (await fetch(`http://127.0.0.1:${port + 1}${path}`)).status;
      expect(await get("/healthz")).toBe(200);
      expect(await get("/favicon.ico")).toBe(200);
      expect(await get(ACCOUNTS)).toBe(401);
      expect(lines[0]).toContain("exposed: funnel");
    } finally {
      await server.stop();
    }
  });

  test("a port that something else holds is named", () => {
    const socket = { data() {} };
    const other = Bun.listen({ hostname: "127.0.0.1", port: 0, socket });
    const { port } = other;
    try {
      expect(() =>
        startServer({ paths, port, exposure: null, token: null, log: () => {} }),
      ).toThrow(`port ${port} is in use`);
    } finally {
      other.stop(true);
    }
  });
});
