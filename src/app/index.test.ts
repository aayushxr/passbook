import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { ledgerContents, type TestHome } from "../../test/helpers/home.ts";
import { addMessages, createMessagesDb } from "../../test/helpers/messages-db.ts";
import { type FakeLine, statementPages, toPdf } from "../../test/helpers/statement-pdf.ts";
import { collect } from "../collect/index.ts";
import type { Paths } from "../paths.ts";
import { writeExposure } from "../serve/state.ts";
import { agentPlist, writePlist } from "../setup/agent.ts";
import { type FakeOptions, fakeSystem, setupHome } from "../setup/testing.ts";
import { createApp, periods } from "./index.ts";

const PASSWORD = "made-up-9";
const text = (amount: string, shop: string, balance: string, day: number) => ({
  sender: "QNB",
  receivedAt: new Date(`2026-03-${String(day).padStart(2, "0")}T09:00:00Z`),
  text:
    "Your QNB debit card has been used, below are the details:\n" +
    `Debit card: MDEBIT1\nAmount: QAR ${amount}\nLocation: ${shop}\n` +
    `Available balance: QAR ${balance}.\nIn case the transaction is suspicious Please Call 4440`,
});
const lines: FakeLine[] = [
  { date: "01/03/2026", type: "INT/PFT", amount: 100 },
  { date: "05/03/2026", type: "NAPS-PURCHASE", amount: -1000 },
  { date: "08/03/2026", type: "FAWRAN DR", amount: -4000, details: ["1", "SAMPLE PERSON", "22"] },
  { date: "28/03/2026", type: "NAPS-PURCHASE", amount: -2000 },
];

let home: TestHome;
let paths: Paths;
let binary: string;
beforeEach(async () => {
  ({ home, paths } = setupHome());
  binary = join(realpathSync(home.dir), "passbook.app", "Contents", "Helpers", "passbook");
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, "");
  home.writeConfig('# keep me\n[cards."qnb:MDEBIT1"]\naccount = "qnb:SAVPLUS1"\n');
  createMessagesDb(paths.messagesDb, [
    text("10.00", "Zebra Cafe", "990.00", 5),
    text("7.00", "Ghost Shop", "943.00", 9),
    text("20.00", "Kiosk", "923.00", 28),
    { sender: "QNB", text: "A wording nobody knows", receivedAt: new Date("2026-03-29T09:00:00Z") },
  ]);
  await collect({ paths });
});
afterEach(() => home.cleanup());

// biome-ignore lint/suspicious/noExplicitAny: the answers are JSON, checked field by field.
type Json = any;

function app(options: FakeOptions = {}) {
  const system = fakeSystem(options);
  const handle = createApp({
    paths,
    binary,
    system,
    home: home.dir,
    now: () => new Date("2026-03-31T10:00:00Z"),
  });
  return {
    system,
    call: (method: string, params?: unknown) => handle(method, params ?? {}) as Json,
  };
}

function file(name = "march.pdf", over: Partial<Parameters<typeof statementPages>[0]> = {}) {
  const path = join(home.dir, name);
  writeFileSync(path, toPdf(statementPages({ lines, ...over }), PASSWORD));
  return path;
}

const contents = () => ledgerContents(paths.ledgerDb);

describe("reading", () => {
  test("overview has the month, the months with gaps and the newest rows", async () => {
    const overview = await app().call("overview");
    expect(overview.today).toBe("2026-03-31");
    expect(overview.accounts).toMatchObject([{ id: "qnb:SAVPLUS1", balance: 923 }]);
    expect(overview.spending).toMatchObject([{ currency: "QAR", total: 37, count: 3 }]);
    expect(overview.previous).toEqual([]);
    expect(overview.recent[0]).toMatchObject({ merchant: "Kiosk", amount: 20 });
    expect(overview.missing).toEqual([{ month: "2026-03", account_id: "qnb:SAVPLUS1", gaps: 1 }]);
  });

  test("shows the text of a message whatever the assistant may see", async () => {
    const { call } = app();
    await call("settings.set", { name: "include_message_text", value: false });
    const { transactions } = await call("transactions", { query: "zebra" });
    const detail = await call("transaction", { id: transactions[0].id });
    expect(detail.message_text).toContain("Zebra Cafe");
  });

  test("shows unmatched messages, and says so when it may not read them", async () => {
    const { call } = app();
    expect(await call("unmatched")).toMatchObject({
      senders: [{ sender: "QNB", count: 1, messages: [{ text: "A wording nobody knows" }] }],
    });
    chmodSync(paths.messagesDb, 0);
    await expect(call("unmatched")).rejects.toThrow("cannot read Messages");
    expect((await call("state")).messages).toBe("denied");
  });

  test("refuses what it does not know without repeating it", async () => {
    const { call } = app();
    await expect(call("drop")).rejects.toThrow('does not know "drop"');
    await expect(call("toString")).rejects.toThrow("does not know");
    const secret = { file: 5, password: "hunter2" };
    await expect(call("import.open", secret)).rejects.toThrow(/^import.open: file is not valid$/);
  });
});

test("periods compares with the same days of the month before", () => {
  expect(periods("2026-03-31")).toEqual({
    month: { start_date: "2026-03-01", end_date: "2026-04-01" },
    previous: { start_date: "2026-02-01", end_date: "2026-03-01" },
  });
  expect(periods("2027-01-05").previous).toEqual({
    start_date: "2026-12-01",
    end_date: "2026-12-06",
  });
});

describe("importing", () => {
  test("opens, previews, saves and undoes, and keeps the password nowhere", async () => {
    const before = contents();
    const { call } = app();
    const path = file();
    expect(await call("import.open", { file: path })).toEqual({
      locked: true,
      wrong_password: false,
    });
    expect(await call("import.open", { file: path, password: "no" })).toEqual({
      locked: true,
      wrong_password: true,
    });
    const opened = await call("import.open", { file: path, password: PASSWORD });
    expect(opened).toMatchObject({
      locked: false,
      file_name: "march.pdf",
      lines: 4,
      account_id: null,
      accounts: [{ id: "qnb:SAVPLUS1", matched: 2 }],
    });
    const what = { id: opened.id, account_id: "qnb:SAVPLUS1" };
    const preview = await call("import.preview", what);
    expect(preview).toMatchObject({
      matched: 2,
      settled: [],
      gaps_closed: 1,
      undecided: 0,
      choices: [],
      spending_before: [{ currency: "QAR", amount: 37 }],
      spending_after: [{ currency: "QAR", amount: 70 }],
    });
    expect(preview.added).toHaveLength(2);
    expect(preview.missing).toMatchObject([{ merchant: "Ghost Shop" }]);
    expect(contents()).toEqual(before);

    await call("import.save", what);
    const { statements, missing } = await call("statements");
    expect(statements).toMatchObject([{ id: opened.id, lines: 4, account_id: "qnb:SAVPLUS1" }]);
    expect(missing).toEqual([]);
    for (const name of readdirSync(paths.dataDir)) {
      expect(readFileSync(join(paths.dataDir, name)).toString("latin1")).not.toContain(PASSWORD);
    }
    await call("import.undo", { id: opened.id });
    expect(contents()).toEqual(before);
  });

  test("takes a choice for an unclear line, and only one it offered", async () => {
    addMessages(paths.messagesDb, [
      text("40.00", "Zebra", "950.00", 7),
      text("40.00", "Kiosk", "910.00", 8),
    ]);
    await collect({ paths });
    const { call } = app();
    const opened = await call("import.open", { file: file(), password: PASSWORD });
    const what = { id: opened.id, account_id: "qnb:SAVPLUS1" };
    const first = await call("import.preview", what);
    expect(first).toMatchObject({
      undecided: 1,
      choices: [{ amount: -40, name: "SAMPLE PERSON" }],
    });
    const [choice] = first.choices;
    const kiosk = choice.options.find((tx: Json) => tx.merchant === "Kiosk");
    const picks = { [choice.position]: kiosk.id };
    const second = await call("import.preview", { ...what, picks });
    expect(second.undecided).toBe(0);
    // Still offered, so that the user can change their mind.
    expect(second.choices).toHaveLength(1);
    await expect(
      call("import.preview", { ...what, picks: { [choice.position]: "tx_other" } }),
    ).rejects.toThrow("for one line only");
    await call("import.save", { ...what, picks });
    const { transactions } = await call("transactions", { query: "kiosk", amount: 40 });
    expect(transactions).toMatchObject([{ source: "both" }]);
  });

  test("saves only the statement that is open, on an account it could be for", async () => {
    const { call } = app();
    const opened = await call("import.open", { file: file(), password: PASSWORD });
    const save = (id: string, account_id: string) => call("import.save", { id, account_id });
    await expect(save("00000000", "qnb:SAVPLUS1")).rejects.toThrow("no longer open");
    await expect(save(opened.id, "qnb:OTHER1")).rejects.toThrow("cannot be for that account");
    await call("import.close");
    await expect(save(opened.id, "qnb:SAVPLUS1")).rejects.toThrow("no longer open");
  });
});

describe("settings", () => {
  test("changes the config, keeps its comments and applies at once", async () => {
    const { call } = app();
    const set = { name: "nickname", account_id: "qnb:SAVPLUS1", value: "Everyday" };
    expect(await call("settings.set", set)).toMatchObject({ ok: true });
    expect((await call("overview")).accounts[0].nickname).toBe("Everyday");
    expect(readFileSync(paths.configFile, "utf8")).toStartWith("# keep me\n");
    await call("settings.set", { name: "default_account", bank: "qnb", value: "SAVPLUS1" });
    expect(await call("settings")).toMatchObject({
      default_accounts: { qnb: "SAVPLUS1" },
      accounts: { "qnb:SAVPLUS1": { nickname: "Everyday", credit_limit: null } },
    });
    await call("settings.set", { ...set, value: null });
    expect((await call("overview")).accounts[0].nickname).toBeNull();
    await expect(call("settings.set", { name: "timezone", value: "UTC" })).rejects.toThrow();
  });
});

describe("what is installed", () => {
  test("tells the app's own collector from another one", async () => {
    const { call } = app();
    expect(await call("state")).toMatchObject({
      ledger: true,
      messages: "ok",
      collector: { program: null, ours: false },
      server: { program: null, running: false, port: 7277 },
      sharing: null,
      command: { exists: false, ours: false },
    });
    const other = join(home.dir, "old & new", "passbook");
    writePlist(paths.launchAgentPlist, agentPlist(other, paths));
    expect((await call("state")).collector).toEqual({ program: other, ours: false });
    expect(readFileSync(paths.launchAgentPlist, "utf8")).not.toContain("AssociatedBundle");
    writePlist(paths.launchAgentPlist, agentPlist(binary, paths));
    expect((await call("state")).collector).toEqual({ program: binary, ours: true });
    expect(readFileSync(paths.launchAgentPlist, "utf8")).toContain("AssociatedBundleIdentifiers");
  });

  test("setup reports a missing permission and leaves System Settings closed", async () => {
    chmodSync(paths.messagesDb, 0);
    const { call, system } = app({ onStart: () => collect({ paths }) });
    expect(await call("setup")).toEqual({ ok: false, reason: "MessagesPermissionError" });
    expect(system.calls.some((made) => made.startsWith("open"))).toBe(false);
    chmodSync(paths.messagesDb, 0o600);
    expect(await call("setup")).toEqual({ ok: true, reason: null });
  });

  test("links the command, over an older passbook but nothing else", async () => {
    const link = join(home.dir, ".local", "bin", "passbook");
    let help = "some other tool";
    const { call } = app({ run: async () => ({ code: 0, problem: "", stdout: help }) });
    await call("command.link");
    expect(realpathSync(link)).toBe(binary);
    await call("command.link");

    const old = app({ run: async () => ({ code: 0, problem: "", stdout: help }) });
    await Bun.write(`${link}-real`, "old");
    renameSync(`${link}-real`, link);
    await expect(old.call("command.link")).rejects.toThrow("take over");
    writePlist(paths.launchAgentPlist, agentPlist(binary, paths));
    await expect(old.call("command.link")).rejects.toThrow("some other program");
    expect(readFileSync(link, "utf8")).toBe("old");
    help = "passbook <command>\n";
    await old.call("command.link");
    expect((await old.call("state")).command).toEqual({ path: link, exists: true, ours: true });
  });

  test("connects Claude Code", async () => {
    const ran: string[][] = [];
    const { call } = app({
      which: (name) => (name === "claude" ? "/bin/claude" : null),
      run: async (command) => {
        ran.push(command);
        return { code: command.includes("remove") ? 1 : 0, problem: "", stdout: "" };
      },
    });
    expect((await call("state")).claude_code).toEqual({
      installed: true,
      connected: false,
      ours: false,
    });
    await call("claude.connect");
    expect(ran.at(-1)).toEqual([
      "/bin/claude",
      ...["mcp", "add", "--scope", "user", "passbook", "--", binary, "mcp"],
    ]);
    writeFileSync(
      join(home.dir, ".claude.json"),
      JSON.stringify({ mcpServers: { passbook: { command: binary } } }),
    );
    expect((await call("state")).claude_code).toMatchObject({ connected: true, ours: true });
  });
});

test("devices are added, changed and removed, and pairing needs sharing", async () => {
  const { call } = app({ run: async () => ({ code: 44, problem: "not found", stdout: "" }) });
  expect(await call("devices")).toEqual({ devices: [] });
  const { token, device } = await call("device.add", { name: " Laptop ", may_change: false });
  expect(token).toMatch(/^pb_[\w-]{43}$/);
  expect(device).toEqual({
    id: device.id,
    name: "Laptop",
    may_change: false,
    created_at: "2026-03-31T13:00:00+03:00",
    last_seen_at: null,
  });
  expect(await call("device.allow", { id: device.id, may_change: true })).toEqual({
    device: { ...device, may_change: true },
  });

  const phone = { name: "Phone", may_change: true };
  await expect(call("device.pair", phone)).rejects.toThrow("Turn on sharing");
  writeExposure(paths.exposeFile, {
    ...{ mode: "funnel", host: "mac.example.ts.net" },
    ...{ httpsPort: 8443, targetPort: 7278 },
  });
  const { address, expires_at } = await call("device.pair", phone);
  const query = new URL(address).searchParams;
  expect(address).toStartWith("passbook://pair?");
  expect(query.get("address")).toBe("https://mac.example.ts.net:8443");
  expect(query.get("code")).toMatch(/^[\w-]{43}$/);
  expect(expires_at).toBe("2026-03-31T13:05:00+03:00");

  expect(await call("device.remove", { id: device.id })).toBeUndefined();
  await expect(call("device.remove", { id: device.id })).rejects.toThrow("no device");
  await expect(call("device.allow", { id: "first", may_change: true })).rejects.toThrow(
    "only read",
  );
  await expect(call("device.add", { name: "a\nb", may_change: true })).rejects.toThrow("name");
  await expect(call("device.add", { name: "Tablet" })).rejects.toThrow("may_change");
});

test("the command answers over its standard input and output", async () => {
  const ran = Bun.spawn(["bun", "src/cli.ts", "app"], {
    env: { ...process.env, ...home.env },
    stdin: new Blob(['{"id":7,"method":"transactions","params":{"limit":1}}\n']),
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(JSON.parse(await new Response(ran.stdout).text())).toMatchObject({
    id: 7,
    result: { count: 1 },
  });
  expect(await ran.exited).toBe(0);
});

describe("saying what a gap was", () => {
  // 40.00 left between the texts of 5 and 9 March.
  const gapOf = async (call: (method: string, params?: unknown) => Json) =>
    (await call("transactions", { kinds: ["gap"] })).transactions[0];
  const rows = async (call: (method: string, params?: unknown) => Json) =>
    (await call("transactions", { sort_order: "asc" })).transactions as Json[];
  const spent = async (call: (method: string, params?: unknown) => Json) =>
    (await call("overview")).spending[0].total;

  test("a named gap is a purchase that counts, until it is forgotten", async () => {
    const { call } = app();
    const before = contents();
    const { id } = await gapOf(call);
    await call("gap.name", { id, kind: "purchase", name: " Corner Shop ", date: "2026-03-07" });
    expect((await rows(call))[1]).toMatchObject({
      id,
      kind: "purchase",
      status: "posted",
      source: "manual",
      merchant: "Corner Shop",
      amount: 40,
      spending: true,
      occurred_at: "2026-03-07T00:00:00+03:00",
    });
    expect(await spent(call)).toBe(77);
    expect((await call("overview")).missing).toEqual([]);

    // Every collector run works the rows out again.
    const named = contents();
    await collect({ paths, rebuild: true });
    expect(contents().transactions).toEqual(named.transactions);

    await call("gap.forget", { id });
    expect(contents()).toEqual(before);
  });

  test("the day stays inside the gap", async () => {
    const { call } = app();
    const { id } = await gapOf(call);
    const name = (date: string) => call("gap.name", { id, kind: "purchase", name: null, date });
    await expect(name("2026-03-04")).rejects.toThrow("between the two texts");
    await expect(name("2026-03-10")).rejects.toThrow("between the two texts");
    // The gap opens at noon on the 5th.
    await name("2026-03-05");
    expect((await call("transaction", { id })).occurred_at).toBe("2026-03-05T12:00:00+03:00");
  });

  test("a gap added to a purchase raises it and goes, until it is forgotten", async () => {
    const { call } = app();
    const before = contents();
    const { id } = await gapOf(call);
    const { purchases } = await call("gap.purchases", { id });
    expect(purchases.map((tx: Json) => tx.merchant)).toEqual(["Ghost Shop", "Zebra Cafe"]);
    const purchase = purchases[1].id;
    await call("gap.add", { id, purchase_id: purchase });
    expect(await rows(call)).toHaveLength(3);
    expect(await call("transaction", { id: purchase })).toMatchObject({
      amount: 50,
      added_amount: 40,
      source: "text",
    });
    expect(await spent(call)).toBe(77);
    await call("gap.forget", { id: purchase });
    expect(contents()).toEqual(before);
  });

  test("refuses what does not fit and changes nothing", async () => {
    const { call } = app();
    const before = contents();
    const { id } = await gapOf(call);
    const [zebra] = await rows(call);
    const name = { kind: "purchase", name: "X", date: null };
    await expect(call("gap.name", { id, ...name, kind: "salary" })).rejects.toThrow("cannot be");
    await expect(call("gap.name", { ...name, id: zebra.id })).rejects.toThrow("no longer there");
    await expect(call("gap.add", { id, purchase_id: "tx_0" })).rejects.toThrow("cannot be added");
    await expect(call("gap.add", { id, purchase_id: id })).rejects.toThrow("cannot be added");
    await expect(call("gap.forget", { id })).rejects.toThrow("nothing was said");
    expect(contents()).toEqual(before);
  });

  test("a statement that covers the gap takes its place", async () => {
    const { call } = app();
    const { id } = await gapOf(call);
    await call("gap.name", { id, kind: "purchase", name: "Corner Shop", date: null });
    const { id: draft } = await call("import.open", { file: file(), password: PASSWORD });
    await call("import.save", { id: draft, account_id: "qnb:SAVPLUS1" });
    const names = (await rows(call)).map((tx) => tx.merchant ?? tx.counterparty);
    expect(names).toContain("SAMPLE PERSON");
    expect(names).not.toContain("Corner Shop");
    await call("import.undo", { id: draft });
    expect((await rows(call)).map((tx) => tx.merchant)).toContain("Corner Shop");
  });
});

describe("removing from the ledger", () => {
  test("a bank goes, takes no statement, and comes back from Messages", async () => {
    const { call } = app();
    const { accounts } = await call("overview");
    await call("ledger.remove", { id: "qnb" });
    expect((await call("overview")).accounts).toEqual([]);
    expect((await call("settings")).removed).toEqual(["qnb"]);
    const opening = call("import.open", { file: file(), password: PASSWORD });
    await expect(opening).rejects.toThrow("you removed qnb");
    expect(await call("ledger.restore", { id: "qnb" })).toMatchObject({ ok: true });
    expect((await call("overview")).accounts).toEqual(accounts);
  });

  test("another statement of a removed account is refused", async () => {
    const { call } = app();
    const { id } = await call("import.open", { file: file(), password: PASSWORD });
    await call("ledger.remove", { id: "qnb:SAVPLUS1" });
    const saving = call("import.save", { id, account_id: "qnb:SAVPLUS1" });
    await expect(saving).rejects.toThrow("you removed qnb:SAVPLUS1");
    expect((await call("statements")).statements).toEqual([]);
  });
});

describe("categories and notes", () => {
  type Call = (method: string, params?: unknown) => Json;
  const row = async (call: Call, query: string) =>
    (await call("transactions", { query })).transactions[0];

  test("a shop gets a category, everywhere it was and will be", async () => {
    const { call } = app();
    const before = contents();
    const { id } = await row(call, "zebra");
    expect(await call("rule.preview", { id, match: null })).toEqual({
      match: "zebra cafe",
      fits: true,
      count: 1,
    });
    await call("transaction.categorise", { id, category: "home", match: "Zebra" });
    expect(await row(call, "zebra")).toMatchObject({
      category: "home",
      category_source: "rule",
    });
    expect((await call("categories")).rules).toEqual([{ match: "zebra", category: "home" }]);

    // A run that parses everything again comes to the same.
    const said = contents().transactions;
    await collect({ paths, rebuild: true });
    expect(contents().transactions).toEqual(said);

    await call("rule.delete", { match: "zebra" });
    expect(contents()).toEqual(before);
  });

  test("this one alone, and back", async () => {
    const { call } = app();
    const { id } = await row(call, "zebra");
    await call("transaction.categorise", { id, category: "gifts", match: null });
    await call("transaction.note", { id, note: " Birthday " });
    expect(await row(call, "birthday")).toMatchObject({
      id,
      category: "gifts",
      category_source: "user",
      note: "Birthday",
    });
    await call("transaction.uncategorise", { id });
    expect(await row(call, "birthday")).toMatchObject({
      category: "eating_out",
      category_source: "list",
      note: "Birthday",
    });
  });

  test("refuses a name that is not the transaction's, and a category that is not there", async () => {
    const { call } = app();
    const before = contents();
    const { id } = await row(call, "zebra");
    const put = (category: string, match: string | null) =>
      call("transaction.categorise", { id, category, match });
    await expect(put("home", "Ghost")).rejects.toThrow("does not fit");
    await expect(put("nothing", null)).rejects.toThrow("no longer there");
    await expect(call("category.delete", { id: "home" })).rejects.toThrow("only be hidden");
    const twice = { id: null, name: "groceries", hidden: false };
    await expect(call("category.save", twice)).rejects.toThrow("already");
    expect((await call("rule.preview", { id, match: "Ghost" })).fits).toBe(false);
    expect(contents()).toEqual(before);
  });

  test("the user's own category is one like any other until it is deleted", async () => {
    const { call } = app();
    const { id: pets } = await call("category.save", { id: null, name: "Pets", hidden: false });
    const { id } = await row(call, "zebra");
    await call("transaction.categorise", { id, category: pets, match: "zebra" });
    expect((await call("transactions", { categories: [pets] })).count).toBe(1);
    await call("category.delete", { id: pets });
    expect((await call("transactions", { categories: [pets] })).count).toBe(0);
    expect((await call("categories")).rules).toEqual([]);
  });
});
