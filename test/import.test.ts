import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collect } from "../src/collect/index.ts";
import { openLedger } from "../src/ledger/index.ts";
import { listStatements } from "../src/ledger/statements.ts";
import { importStatement, type Terminal, undoImport } from "../src/statements/import.ts";
import { ledgerContents, type TestHome, testHome } from "./helpers/home.ts";
import { addMessages, createMessagesDb } from "./helpers/messages-db.ts";
import { type FakeLine, statementPages, toPdf } from "./helpers/statement-pdf.ts";

const PASSWORD = "made-up-9";
const text = (amount: string, shop: string, balance: string, day: number, card = "MDEBIT1") => ({
  sender: "QNB",
  receivedAt: new Date(`2026-03-${String(day).padStart(2, "0")}T09:00:00Z`),
  text:
    "Your QNB debit card has been used, below are the details:\n" +
    `Debit card: ${card}\nAmount: QAR ${amount}\nLocation: ${shop}\n` +
    `Available balance: QAR ${balance}.\nIn case the transaction is suspicious Please Call 4440`,
});
const lines: FakeLine[] = [
  { date: "01/03/2026", type: "INT/PFT", amount: 100 },
  { date: "05/03/2026", type: "NAPS-PURCHASE", amount: -1000 },
  { date: "08/03/2026", type: "FAWRAN DR", amount: -4000, details: ["1", "SAMPLE PERSON", "22"] },
  { date: "28/03/2026", type: "NAPS-PURCHASE", amount: -2000 },
];

let home: TestHome;
beforeEach(async () => {
  home = testHome();
  home.writeConfig('[cards."qnb:MDEBIT1"]\naccount = "qnb:SAVPLUS1"\n');
  createMessagesDb(home.paths.messagesDb, [
    text("10.00", "Zebra Cafe", "990.00", 5),
    text("7.00", "Ghost Shop", "943.00", 9),
    text("20.00", "Kiosk", "923.00", 28),
  ]);
  await collect({ paths: home.paths });
});
afterEach(() => home.cleanup());

function file(
  name = "march.pdf",
  over: Partial<Parameters<typeof statementPages>[0]> = {},
): string {
  const path = join(home.dir, name);
  writeFileSync(path, toPdf(statementPages({ lines, ...over }), PASSWORD));
  return path;
}

/** Answers by the first word that fits the question, and keeps all that was printed. */
function person(answers: Record<string, string> = {}, passwords = [PASSWORD]) {
  const seen = { printed: "", asked: [] as string[] };
  const terminal: Terminal = {
    write: (out) => {
      seen.printed += out;
    },
    ask: async (question) => {
      seen.asked.push(question);
      return Object.entries(answers).find(([key]) => question.includes(key))?.[1] ?? "";
    },
    askHidden: async () => passwords.shift() ?? "",
  };
  return { terminal, seen };
}

const contents = () => ledgerContents(home.paths.ledgerDb);
const transactions = () => contents().transactions as Record<string, unknown>[];
const add = (path = file(), who = person({ Save: "y" })) =>
  importStatement(path, { paths: home.paths, terminal: who.terminal }).then(() => who.seen);

describe("passbook import", () => {
  test("shows what changes, saves it, and undo gives back every row", async () => {
    const before = contents();
    const { printed, asked } = await add();
    expect(asked).toEqual(["Is that right? [Y/n] ", "Save this? [y/N] "]);
    expect(printed).toContain("2 of 4 lines match its texts");
    expect(printed).toContain("2 lines matched to a text");
    expect(printed).toContain("2 new transactions no text told of");
    expect(printed).toContain("8 Mar 2026, QAR -40.00, SAMPLE PERSON");
    expect(printed).toContain("1 text not on the statement");
    expect(printed).toContain("1 gap closed");
    expect(printed).toContain("before  QAR 37.00");
    expect(printed).toContain("after   QAR 70.00");
    expect(
      transactions()
        .map((tx) => tx.source)
        .sort(),
    ).toEqual(["both", "both", "statement", "statement", "text"]);

    const [id = ""] = printed.match(/(?<=undo )[0-9a-f]{8}/) ?? [];
    expect((await undoImport(id, home.paths)).fileName).toBe("march.pdf");
    expect(contents()).toEqual(before);
    await expect(undoImport(id, home.paths)).rejects.toThrow("no import has the id");
  });

  test("a collector run and a rebuild keep what was imported", async () => {
    await add();
    const after = transactions();
    await collect({ paths: home.paths, rebuild: true });
    expect(transactions()).toEqual(after);
    // A text that arrives late takes its line.
    addMessages(home.paths.messagesDb, [text("40.00", "Late Shop", "950.00", 8)]);
    await collect({ paths: home.paths });
    expect(transactions().filter((tx) => tx.source === "both")).toHaveLength(3);
  });

  test("saves nothing without a yes", async () => {
    const before = contents();
    expect((await add(file(), person())).printed).toContain("Nothing was imported.");
    expect(contents()).toEqual(before);
  });

  test("refuses the same file twice, before it asks for the password", async () => {
    await add();
    await expect(add(file(), person({}, []))).rejects.toThrow("already imported");
  });

  test("asks which account once for each account number", async () => {
    await add();
    const more = [...lines, { date: "30/03/2026", type: "INT/PFT", amount: 5 }];
    const { asked, printed } = await add(file("more.pdf", { lines: more }));
    expect(asked).toEqual(["Save this? [y/N] "]);
    expect(printed).toContain("4 lines already imported from another statement");
    expect(transactions()).toHaveLength(6);
    const other = file("other.pdf", { number: "9999-888888-777" });
    await expect(add(other, person({ right: "y", Save: "y" }))).rejects.toThrow(
      "already has a statement",
    );
  });

  test("gives three tries at the password and keeps it nowhere", async () => {
    await add(file(), person({ Save: "y" }, ["a", "b", PASSWORD]));
    const path = file("second.pdf", { number: "1" });
    await expect(add(path, person({}, ["a", "b", "c", PASSWORD]))).rejects.toThrow(
      "was not opened",
    );
    // Some builds of SQLite delete the -wal file on close, so read whatever is there.
    for (const name of readdirSync(home.paths.dataDir)) {
      const stored = readFileSync(join(home.paths.dataDir, name)).toString("latin1");
      expect(stored).not.toContain(PASSWORD);
      expect(stored).not.toContain("222222");
    }
  });

  test("asks about a line that could be two texts", async () => {
    addMessages(home.paths.messagesDb, [
      text("40.00", "Zebra", "950.00", 7),
      text("40.00", "Kiosk", "910.00", 8),
    ]);
    await collect({ paths: home.paths });
    const { printed } = await add(file(), person({ Number: "2", Save: "y" }));
    expect(printed).toContain("1. 7 Mar 2026, QAR -40.00, Zebra, at 12:00");
    const db = openLedger(home.paths.ledgerDb);
    expect([...(listStatements(db)[0]?.picks ?? [])]).toHaveLength(1);
    db.close();
    const kiosk = transactions().find((tx) => tx.merchant === "Kiosk" && tx.amount_minor === 4000);
    expect(kiosk?.source).toBe("both");
  });
});

test("the command only imports in a terminal", async () => {
  const ran = Bun.spawn(["bun", "src/cli.ts", "import", file()], {
    env: { ...process.env, ...home.env },
    stdin: "ignore",
    stderr: "pipe",
  });
  expect(await ran.exited).toBe(1);
  expect(await new Response(ran.stderr).text()).toContain("run it yourself in a terminal");
});
