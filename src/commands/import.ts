// `passbook import <file>`, `import list` and `import undo <id>` (SPEC 13, 18.5).

import { createInterface } from "node:readline/promises";
import { visibleStatements } from "../ledger/statements.ts";
import { resolvePaths } from "../paths.ts";
import { readLedger } from "../setup/read-ledger.ts";
import { importStatement, type Terminal, undoImport } from "../statements/import.ts";
import { formatDate } from "../statements/preview.ts";
import { count } from "../text.ts";

const USAGE = "usage: passbook import <file> | list | undo <id>";

export async function run(args: string[]): Promise<number> {
  const [first, second, ...rest] = args;
  const paths = resolvePaths();
  if (first === "list" && second === undefined) {
    const statements = readLedger(paths.ledgerDb, visibleStatements);
    if (statements.length === 0) process.stdout.write("No statements imported yet.\n");
    for (const s of statements.sort((a, b) => (a.startsOn < b.startsOn ? -1 : 1))) {
      process.stdout.write(
        `${s.id}  ${s.accountId}  ${formatDate(s.startsOn)} to ${formatDate(s.endsOn)}  ` +
          `${count(s.lines.length, "line")}  ${s.fileName}\n`,
      );
    }
    return 0;
  }
  if (first === "undo" && second !== undefined && rest.length === 0) {
    const { fileName } = await undoImport(second, paths);
    process.stdout.write(`Took out ${fileName}. The ledger is as it was without it.\n`);
    return 0;
  }
  if (!first || second !== undefined || first === "undo" || first.startsWith("-")) {
    throw new Error(USAGE);
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("import asks questions, so run it yourself in a terminal");
  }
  return (await importStatement(first, { paths, terminal })) ? 0 : 1;
}

const terminal: Terminal = {
  write: (text) => void process.stdout.write(text),
  async ask(question) {
    const lines = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await lines.question(question);
    } finally {
      lines.close();
    }
  },
  askHidden,
};

/** Reads one line in raw mode, so the terminal echoes nothing. */
function askHidden(question: string): Promise<string> {
  const { stdin, stdout } = process;
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve, reject) => {
    let typed = "";
    const finish = (settle: () => void) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      settle();
    };
    const onData = (chunk: string) => {
      // A paste can arrive wrapped in the terminal's own marks.
      // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what a terminal sends.
      for (const char of chunk.replace(/\u001b\[20[01]~/g, "")) {
        if (char === "\r" || char === "\n") return finish(() => resolve(typed));
        if (char === "\u0003") return finish(() => reject(new Error("stopped")));
        if (char === "\u007f" || char === "\b") typed = typed.slice(0, -1);
        else if (char >= " ") typed += char;
      }
    };
    stdin.on("data", onData);
  });
}
