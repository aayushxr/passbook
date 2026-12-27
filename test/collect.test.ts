// The end-to-end test of SPEC 16: the QNB fixtures as a Messages database, through the
// collector and out of the MCP server.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fixtures from "../packs/qnb/fixtures.json";
import { type CollectResult, collect } from "../src/collect/index.ts";
import { builtinPacks } from "../src/packs/builtin.ts";
import { ledgerContents, type TestHome, testHome } from "./helpers/home.ts";
import { createMessagesDb } from "./helpers/messages-db.ts";

const expected = (outcome: string) => fixtures.filter((f) => f.expect.outcome === outcome).length;

let home: TestHome;
let first: CollectResult;

beforeAll(async () => {
  home = testHome();
  createMessagesDb(
    home.paths.messagesDb,
    fixtures.map(({ id, sender, text }) => ({ guid: id, sender, text })),
  );
  first = await collect({ paths: home.paths });
});
afterAll(() => home.cleanup());

test("the first run gives every fixture the outcome it expects", () => {
  expect(first).toMatchObject({
    ok: true,
    seen: fixtures.length,
    matched: expected("matched"),
    ignored: expected("ignored"),
    unmatched: expected("unmatched"),
    rejected: expected("rejected"),
  });
});

test("only matched rows have text, and each is one transaction", () => {
  const { messages = [], transactions = [] } = ledgerContents(home.paths.ledgerDb) as Record<
    string,
    Record<string, unknown>[]
  >;
  for (const row of messages) {
    expect(row.raw_text !== null).toBe(row.outcome === "matched");
    expect(row.parsed !== null).toBe(row.outcome === "matched");
  }
  expect(transactions.filter((row) => row.kind !== "gap")).toHaveLength(expected("matched"));
});

test("a second run changes nothing", async () => {
  const before = ledgerContents(home.paths.ledgerDb);
  expect(await collect({ paths: home.paths })).toMatchObject({ ok: true, seen: 0, reparsed: 0 });
  expect(ledgerContents(home.paths.ledgerDb)).toEqual(before);
});

test("the MCP server reports the packs the collector loaded", async () => {
  const client = new Client({ name: "passbook-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dir, "..", "src", "cli.ts"), "mcp"],
      env: home.env,
    }),
  );
  try {
    const status = await client.callTool({ name: "get_status", arguments: {} });
    expect(status.structuredContent).toMatchObject({
      messages: { matched: expected("matched") },
      packs: Object.keys(builtinPacks)
        .sort()
        .map((id) => ({ id, name: expect.any(String), templates: expect.any(Number) })),
    });
  } finally {
    await client.close();
  }
});
