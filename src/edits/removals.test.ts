import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { ledgerContents, type TestHome, testHome } from "../../test/helpers/home.ts";
import { addMessages, createMessagesDb } from "../../test/helpers/messages-db.ts";
import { collect } from "../collect/index.ts";
import { run as command } from "../commands/remove.ts";
import { listMessages, openLedger } from "../ledger/index.ts";
import { insertStatement, listStatements, visibleStatements } from "../ledger/statements.ts";
import { withLedger } from "../statements/import.ts";
import { updateTransaction } from "./categories.ts";
import { putBack, removeFromLedger } from "./removals.ts";

// Two made-up banks. CC1 and CC2 share one limit, so each other's purchases move both balances.
const pack = (id: string) => `
id: ${id}
name: Bank ${id}
country: QA
currency: QAR
timezone: Asia/Qatar
senders: [${id}]
labels:
  - { prefix: SAV, kind: deposit }
  - { prefix: CC, kind: credit_card }
templates:
  - { id: paid, kind: purchase, text: "Card {card:label} paid {amount:money} at {merchant:text}. Left {balance:money}" }
  - { id: sent, kind: transfer_out, text: "{account:label} sent {amount:money}. Left {balance:money}" }
  - { id: got, kind: card_payment, text: "Card {card:label} got {amount:money}. Left {balance:money}" }
`;
const sms = (sender: string, day: number, text: string) => ({
  sender,
  text,
  receivedAt: new Date(Date.UTC(2026, 2, day, 9)),
});

let home: TestHome;
beforeEach(async () => {
  home = testHome();
  home.writePack("one", pack("one"));
  home.writePack("two", pack("two"));
  home.writeConfig('[accounts."one:CC2"]\nshares_limit_with = "one:CC1"\n');
  createMessagesDb(home.paths.messagesDb, [
    sms("one", 1, "Card CC1 paid 10.00 at Zebra Cafe. Left 990.00"),
    sms("one", 2, "Card CC2 paid 20.00 at Secret Kiosk. Left 970.00"),
    sms("one", 3, "Card CC1 paid 30.00 at Zebra Cafe. Left 940.00"),
    sms("one", 4, "SAV1 sent 50.00. Left 450.00"),
    sms("one", 4, "Card CC2 got 50.00. Left 990.00"),
    sms("two", 5, "SAV7 sent 5.00. Left 95.00"),
  ]);
  await collect({ paths: home.paths });
});
afterEach(() => home.cleanup());

const context = () => ({ paths: home.paths, now: new Date("2026-03-31T10:00:00Z") });
function read<T>(query: (db: Database) => T): T {
  const db = openLedger(home.paths.ledgerDb, { readonly: true });
  try {
    return query(db);
  } finally {
    db.close();
  }
}
const contents = () => ledgerContents(home.paths.ledgerDb);
const column = (sql: string) => read((db) => db.query(sql).values().flat());
const accounts = () => column("SELECT id FROM accounts ORDER BY id");
const kinds = () => column("SELECT kind FROM transactions ORDER BY position");
const statement = (accountId: string, id = "aaaaaaaa") => ({
  id,
  bank: "one",
  accountId,
  numberHash: id,
  last4: "0000",
  fileName: `${id}.pdf`,
  fileHash: id,
  currency: "QAR",
  openingMinor: 0,
  closingMinor: 0,
  startsOn: "2020-01-01",
  endsOn: "2020-01-31",
  importedAt: "2026-03-01T00:00:00.000Z",
  lines: [],
  picks: new Map(),
});

describe("removing an account", () => {
  test("leaves the others exactly as they were, with no gap in its place", async () => {
    const [id] = column("SELECT id FROM transactions WHERE merchant = 'Secret Kiosk'") as [string];
    await updateTransaction(id, { excluded: true }, context());
    expect(column("SELECT excluded FROM transactions WHERE merchant = 'Secret Kiosk'")).toEqual([
      1,
    ]);
    const before = contents();
    await removeFromLedger("one:CC2", context());
    expect(accounts()).toEqual(["one:CC1", "one:SAV1", "two:SAV7"]);
    expect(kinds()).toEqual(["purchase", "purchase", "transfer_out", "transfer_out"]);
    // The payment of the removed card is still a move, not spending.
    expect(column("SELECT internal FROM transactions WHERE account_id = 'one:SAV1'")).toEqual([1]);
    expect(column("SELECT COUNT(*) FROM cards WHERE account_id = 'one:CC2'")).toEqual([0]);

    await putBack("one:CC2", context());
    expect(contents()).toEqual(before);
  });

  test("lasts through a new text and a run that parses everything again", async () => {
    await removeFromLedger("one:CC2", context());
    addMessages(home.paths.messagesDb, [
      sms("one", 6, "Card CC2 paid 40.00 at Kiosk. Left 950.00"),
      sms("one", 7, "Card CC1 paid 50.00 at Kiosk. Left 900.00"),
    ]);
    await collect({ paths: home.paths });
    await collect({ paths: home.paths, rebuild: true });
    expect(accounts()).not.toContain("one:CC2");
    expect(kinds()).not.toContain("gap");
    expect(column("SELECT balance_minor FROM accounts WHERE id = 'one:CC1'")).toEqual([900_00]);
  });

  test("hides its statements and keeps them", async () => {
    await withLedger(home.paths, (db) => insertStatement(db, statement("one:SAV1")));
    await removeFromLedger("one:SAV1", context());
    expect(read(visibleStatements)).toEqual([]);
    expect(read(listStatements)).toHaveLength(1);
  });
});

describe("removing a bank", () => {
  test("deletes everything of it, and nothing of another", async () => {
    const [id] = column("SELECT id FROM transactions WHERE merchant = 'Secret Kiosk'") as [string];
    await updateTransaction(id, { note: "hush hush", excluded: true }, context());
    await withLedger(home.paths, (db) => insertStatement(db, statement("one:SAV1")));
    // A card that went first has a note no row shows.
    await removeFromLedger("one:CC2", context());
    await removeFromLedger("one", context());

    expect(accounts()).toEqual(["two:SAV7"]);
    expect(read((db) => listMessages(db)).map((row) => row.packId)).toEqual(["two"]);
    expect(column("SELECT note FROM transaction_notes")).toEqual([]);
    expect(read(listStatements)).toEqual([]);
    for (const file of [home.paths.ledgerDb, `${home.paths.ledgerDb}-wal`]) {
      const bytes = await Bun.file(file)
        .exists()
        .then((there) => (there ? readFileSync(file, "latin1") : ""));
      expect(bytes).not.toContain("Secret Kiosk");
      expect(bytes).not.toContain("hush hush");
    }
  });

  test("keeps it out until it is put back, and then reads its texts again", async () => {
    const [before] = column("SELECT COUNT(*) FROM transactions") as [number];
    await removeFromLedger("one", context());
    addMessages(home.paths.messagesDb, [sms("one", 8, "SAV1 sent 1.00. Left 449.00")]);
    await collect({ paths: home.paths });
    await collect({ paths: home.paths, rebuild: true });
    expect(accounts()).toEqual(["two:SAV7"]);
    expect(column("SELECT COUNT(*) FROM messages WHERE pack_id = 'one'")).toEqual([0]);

    await putBack("one", context());
    await collect({ paths: home.paths });
    expect(column("SELECT COUNT(*) FROM transactions")).toEqual([before + 1]);
  });

  test("tells a synced app that the rows are gone", async () => {
    await removeFromLedger("two", context());
    expect(column("SELECT COUNT(*) FROM changes WHERE gone = 1")).toEqual([1]);
  });
});

test("an id that is not there changes nothing", async () => {
  const before = contents();
  for (const id of ["three", "one:CC9"]) {
    await expect(removeFromLedger(id, context())).rejects.toThrow(`no bank or account "${id}"`);
    await expect(putBack(id, context())).rejects.toThrow("was not removed");
  }
  expect(contents()).toEqual(before);
});

describe("the command", () => {
  const run = async (args: string[], answer: string | null = null) => {
    const lines: string[] = [];
    const ask = answer === null ? null : async () => answer;
    const code = await command(args, { paths: home.paths, print: (l) => lines.push(l), ask });
    return { code, text: lines.join("\n") };
  };

  test("asks, removes, lists and undoes", async () => {
    expect((await run(["one:CC2"], "")).code).toBe(1);
    expect(accounts()).toContain("one:CC2");
    expect((await run(["one:CC2"], "y")).code).toBe(0);
    expect((await run(["list"])).text).toBe(
      "one\n  one:SAV1\n  one:CC1\ntwo\n  two:SAV7\nRemoved:\n  one:CC2",
    );
    expect((await run(["undo", "one:CC2"])).text).toContain("is back");
    expect(accounts()).toContain("one:CC2");
  });

  test("refuses without someone to ask, and what it does not know", async () => {
    await expect(run(["one"])).rejects.toThrow("in a terminal");
    for (const args of [[], ["--all"], ["undo"], ["one", "two"]]) {
      await expect(run(args, "y")).rejects.toThrow("usage");
    }
    expect(accounts()).toHaveLength(4);
  });
});
