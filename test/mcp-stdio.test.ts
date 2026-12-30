// `passbook mcp` as a client starts it: a child process that speaks MCP on its stdin and
// stdout. Every path the child can reach is inside a temporary directory.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { migrate, openLedger, SCHEMA_VERSION, setMeta } from "../src/ledger/index.ts";
import { id, seedLedger, TEXT_MARK } from "../src/mcp/testing.ts";
import { ledgerContents } from "./helpers/home.ts";

const CLI = join(import.meta.dir, "..", "src", "cli.ts");

let root: string;
let cases = 0;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "passbook-mcp-stdio-"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

interface Home {
  dataDir: string;
  configDir: string;
  ledgerDb: string;
  env: Record<string, string>;
}

/** A fresh home for one test: empty data and config directories, and no Messages database. */
function home(): Home {
  cases += 1;
  const dir = join(root, `case-${cases}`);
  const dataDir = join(dir, "data");
  const configDir = join(dir, "config");
  mkdirSync(configDir, { recursive: true });
  return {
    dataDir,
    configDir,
    ledgerDb: join(dataDir, "ledger.db"),
    env: {
      HOME: dir,
      PASSBOOK_DATA_DIR: dataDir,
      PASSBOOK_CONFIG_DIR: configDir,
      PASSBOOK_MESSAGES_DB: join(dir, "no-messages", "chat.db"),
    },
  };
}

/** A migrated ledger at the home's path, seeded or changed by `fill`, with no writer left. */
function writeLedger(h: Home, fill: (db: ReturnType<typeof openLedger>) => void): void {
  const db = openLedger(h.ledgerDb);
  migrate(db);
  fill(db);
  db.close();
}

interface Exit {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs `passbook mcp`, writes `input` to its stdin, closes it and waits for the exit. */
async function runMcp(h: Home, input = "", args: string[] = []): Promise<Exit> {
  const child = Bun.spawn([process.execPath, CLI, "mcp", ...args], {
    env: h.env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (input) child.stdin.write(input);
  await child.stdin.end();
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

/** A refusal is one line on stderr, nothing on stdout and a non-zero exit. */
function expectRefusal(exit: Exit, line: RegExp): void {
  expect(exit.stdout).toBe("");
  expect(exit.stderr).toMatch(/^passbook: [^\n]+\n$/);
  expect(exit.stderr).toMatch(line);
  expect(exit.code).toBe(1);
}

describe("passbook mcp refuses to start", () => {
  test("when there is no ledger yet", async () => {
    const h = home();
    const exit = await runMcp(h);
    expectRefusal(
      exit,
      /there is no ledger at .*ledger\.db yet\. Run `passbook setup`, or `passbook collect` once/,
    );
    expect(exit.stderr).toContain(h.ledgerDb);
  });

  test("when the ledger was created and never migrated", async () => {
    const h = home();
    openLedger(h.ledgerDb).close();
    // macOS cannot open this file read-only at all. Elsewhere it opens and has schema 0.
    expectRefusal(await runMcp(h), /Run `passbook collect` once/);
  });

  test("when the ledger is newer than this build understands", async () => {
    const h = home();
    writeLedger(h, (db) => setMeta(db, "schema_version", String(SCHEMA_VERSION + 1)));
    expectRefusal(
      await runMcp(h),
      new RegExp(
        `written by a newer passbook \\(schema ${SCHEMA_VERSION + 1}, and this one reads up to ` +
          `${SCHEMA_VERSION}\\)\\. Upgrade passbook`,
      ),
    );
  });

  test("when the ledger is older than this build needs", async () => {
    const h = home();
    writeLedger(h, (db) => setMeta(db, "schema_version", String(SCHEMA_VERSION - 1)));
    expectRefusal(await runMcp(h), /from an older passbook .*Run `passbook collect` once/);
  });

  test("when the config does not validate", async () => {
    const h = home();
    writeLedger(h, seedLedger);
    writeFileSync(join(h.configDir, "config.toml"), 'timezone = "Mars/Olympus"\n');
    expectRefusal(await runMcp(h), /timezone/);
  });

  test("when given arguments", async () => {
    const h = home();
    writeLedger(h, seedLedger);
    expectRefusal(await runMcp(h, "", ["--http"]), /`mcp` takes no arguments/);
  });
});

describe("passbook mcp serves", () => {
  test("a client over stdio, with the message text and the config timezone", async () => {
    const h = home();
    writeLedger(h, seedLedger);
    writeFileSync(join(h.configDir, "config.toml"), 'timezone = "Asia/Kolkata"\n');
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp"],
      env: h.env,
      stderr: "pipe",
    });
    const client = new Client({ name: "passbook-test", version: "0.0.0" });
    await client.connect(transport);
    try {
      expect(client.getServerVersion()?.name).toBe("passbook");
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(7);

      const detail = await client.callTool({ name: "get_transaction", arguments: { id: id("a") } });
      expect(detail.isError).not.toBe(true);
      expect(detail.structuredContent).toMatchObject({
        id: id("a"),
        amount: 45,
        amount_minor: 4500,
        currency: "QAR",
        occurred_at: "2025-03-10T02:29:59+05:30",
        message_text: `${TEXT_MARK} g-a`,
      });

      const status = await client.callTool({ name: "get_status", arguments: {} });
      expect(status.structuredContent).toMatchObject({
        timezone: "Asia/Kolkata",
        transactions: 12,
        packs: [],
      });

      const bad = await client.callTool({ name: "list_transactions", arguments: { limit: 0 } });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  test("the tools that change things only when the config allows them", async () => {
    const h = home();
    writeLedger(h, seedLedger);
    writeFileSync(join(h.configDir, "config.toml"), "allow_changes = true\n");
    const client = new Client({ name: "passbook-test", version: "0.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [CLI, "mcp"],
        env: h.env,
        stderr: "pipe",
      }),
    );
    try {
      expect((await client.listTools()).tools).toHaveLength(10);
      const args = { id: "tx_none", note: "Lunch" };
      const refused = await client.callTool({ name: "update_transaction", arguments: args });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain("no longer there");
    } finally {
      await client.close();
    }
  });

  test("no message text when the config turns it off", async () => {
    const h = home();
    writeLedger(h, seedLedger);
    writeFileSync(join(h.configDir, "config.toml"), "include_message_text = false\n");
    const call = { name: "get_transaction", arguments: { id: id("a") } };
    const requests = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "passbook-test", version: "0.0.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: call },
    ];
    const exit = await runMcp(h, requests.map((r) => `${JSON.stringify(r)}\n`).join(""));
    expect(exit.code).toBe(0);
    expect(exit.stdout).toContain(id("a"));
    expect(exit.stdout).not.toContain(TEXT_MARK);
  });

  test("only protocol messages on stdout, and exits cleanly when stdin ends", async () => {
    const h = home();
    writeLedger(h, seedLedger);
    const requests = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "passbook-test", version: "0.0.0" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_accounts", arguments: {} },
      },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_transactions", arguments: { start_date: "yesterday" } },
      },
    ];
    // Everything is written and stdin closed at once, as `passbook mcp < requests` does.
    const exit = await runMcp(h, requests.map((r) => `${JSON.stringify(r)}\n`).join(""));
    expect(exit.code).toBe(0);
    expect(exit.stderr).toBe("");
    const lines = exit.stdout.split("\n").filter((line) => line !== "");
    const messages = lines.map((line) => JSON.parse(line));
    for (const message of messages) expect(message.jsonrpc).toBe("2.0");
    expect(messages.map((m) => m.id).sort()).toEqual([1, 2, 3]);
    const byId = (n: number) => messages.find((m) => m.id === n).result;
    expect(byId(1).serverInfo.name).toBe("passbook");
    expect(byId(2).structuredContent.accounts).toHaveLength(3);
    expect(byId(3).isError).toBe(true);
    expect(byId(3).content[0].text).toBe("start_date must be a date written YYYY-MM-DD");
  });

  test("and leaves the ledger and its permissions as they were", async () => {
    const h = home();
    writeLedger(h, seedLedger);
    const state = () => ({
      contents: ledgerContents(h.ledgerDb),
      ledgerMode: statSync(h.ledgerDb).mode,
      directoryMode: statSync(h.dataDir).mode,
    });
    const before = state();
    const exit = await runMcp(h);
    expect(exit.code).toBe(0);
    expect(exit.stdout).toBe("");
    // A reader may leave SQLite's `-wal` and `-shm` files behind. What they hold is the same.
    expect(state()).toEqual(before);
  });
});
