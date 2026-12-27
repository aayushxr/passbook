// Puts a statement in the ledger, or takes one out (SPEC 18.5). It writes only at the end and
// in one transaction, so stopping at any question leaves the ledger as it was.

import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { takeLock } from "../collect/lock.ts";
import { rebuild } from "../collect/rebuild.ts";
import { loadConfig } from "../config.ts";
import {
  ledgerProblem,
  migrate,
  openLedger,
  recordedPacks,
  replaceDerived,
} from "../ledger/index.ts";
import { deleteStatement, insertStatement, listStatements } from "../ledger/statements.ts";
import { loadPacks } from "../packs/index.ts";
import type { Paths } from "../paths.ts";
import { count, sha256 } from "../text.ts";
import { localDate } from "../time.ts";
import type { Account, Config, KnownPack, Statement } from "../types.ts";
import { StatementError } from "./errors.ts";
import { PdfPasswordError, readPdf, type TextRow } from "./pdf.ts";
import { type Choice, choicesFor, formatDate, previewText } from "./preview.ts";
import { type ReadStatement, readStatement } from "./read.ts";
import { lineKeys, type Reconciled } from "./reconcile.ts";

/** How the importer talks to the person at the terminal. */
export interface Terminal {
  write(text: string): void;
  ask(question: string): Promise<string>;
  /** Shows nothing of what is typed. */
  askHidden(question: string): Promise<string>;
}

export interface ImportOptions {
  paths: Paths;
  terminal: Terminal;
  now?: () => Date;
}

const PASSWORD_TRIES = 3;
const LOCK_TRIES = 60;
const LOCK_WAIT_MS = 500;

/** Runs `use` on the writable, migrated ledger while no collector run can start. */
async function withLedger<T>(paths: Paths, use: (db: Database) => T): Promise<T> {
  if (!existsSync(paths.ledgerDb)) {
    throw new StatementError("there is no ledger yet. Run `passbook setup` first");
  }
  let release = takeLock(join(paths.dataDir, "collect.lock"));
  for (let tries = 1; release === null; tries++) {
    if (tries >= LOCK_TRIES) {
      throw new StatementError("a collector run is still in progress. Try again in a minute");
    }
    await Bun.sleep(LOCK_WAIT_MS);
    release = takeLock(join(paths.dataDir, "collect.lock"));
  }
  try {
    const db = openLedger(paths.ledgerDb);
    try {
      migrate(db);
      return use(db);
    } catch (error) {
      const problem = ledgerProblem(error, "try again");
      throw problem === null ? error : new StatementError(problem);
    } finally {
      db.close();
    }
  } finally {
    release();
  }
}

async function readRows(bytes: Uint8Array, terminal: Terminal): Promise<TextRow[]> {
  try {
    return await readPdf(bytes);
  } catch (error) {
    if (!(error instanceof PdfPasswordError)) throw error;
  }
  for (let left = PASSWORD_TRIES; left > 0; left--) {
    const password = await terminal.askHidden("Password for this file (it is not saved): ");
    if (password === "") break;
    try {
      return await readPdf(bytes, password);
    } catch (error) {
      if (!(error instanceof PdfPasswordError)) throw error;
      terminal.write("That password does not open the file.\n");
    }
  }
  throw new StatementError("the file is locked and was not opened. Nothing was imported");
}

/** Refuses a statement that has other lines than an earlier one for the days they share. */
export function checkOverlap(next: Statement, others: Statement[]): void {
  for (const other of others) {
    const [, from = ""] = [next.startsOn, other.startsOn].sort();
    const [to = ""] = [next.endsOn, other.endsOn].sort();
    if (from > to) continue;
    const shared = ({ lines }: Statement) => {
      const keys = lineKeys(lines);
      return keys.filter((_, i) => {
        const day = lines[i]?.postedOn ?? "";
        return day >= from && day <= to;
      });
    };
    const [a, b] = [shared(next), shared(other)];
    const [short, long] = a.length <= b.length ? [a, b] : [b, a];
    // A statement made during its last day can lack the lines that came later that day.
    const agree =
      short.every((key, i) => key === long[i]) &&
      long.slice(short.length).every((key) => key.startsWith(`${to}|`));
    if (!agree) {
      throw new StatementError(
        `this statement and "${other.fileName}" list different transactions between ` +
          `${formatDate(from)} and ${formatDate(to)}. Nothing was imported`,
      );
    }
  }
}

interface Ledger {
  config: Config;
  known: KnownPack[];
  statements: Statement[];
}

function readLedger(db: Database, config: Config): Ledger {
  return { config, known: recordedPacks(db).known, statements: listStatements(db) };
}

/** The accounts the statement could be of, the one that shares the most lines first. */
function candidates(
  db: Database,
  { config, known, statements }: Ledger,
  read: ReadStatement,
  draft: Statement,
): { account: Account; matched: number }[] {
  const { accounts } = rebuild(db, config, known, statements).output;
  return accounts
    .filter(
      ({ bank, kind, currency }) =>
        bank === read.pack.id &&
        kind === read.layout.accountKind &&
        currency === read.statement.currency,
    )
    .map((account) => {
      const tried = rebuild(db, config, known, [{ ...draft, accountId: account.id }]);
      const lines = tried.results.get(draft.id) ?? [];
      return { account, matched: lines.filter(({ matched }) => matched).length };
    })
    .sort((a, b) => b.matched - a.matched);
}

async function chooseAccount(
  found: { account: Account; matched: number }[],
  draft: Statement,
  terminal: Terminal,
): Promise<string> {
  const best = found[0];
  if (!best) {
    throw new StatementError(
      `no ${draft.bank} account in ${draft.currency} has sent a text yet, so passbook cannot ` +
        "tell which account this statement is for",
    );
  }
  const describe = ({ account, matched }: typeof best) =>
    `${account.nickname ?? account.label} (${account.id}): ` +
    `${matched} of ${count(draft.lines.length, "line")} match its texts`;
  terminal.write(`The statement is for the account ending ${draft.last4}.\n`);
  if (best.matched > 0 && best.matched > (found[1]?.matched ?? 0)) {
    terminal.write(`It looks like ${describe(best)}.\n`);
    if (isYes(await terminal.ask("Is that right? [Y/n] "), true)) return best.account.id;
  }
  terminal.write("Which account is it?\n");
  for (const [i, option] of found.entries()) terminal.write(`  ${i + 1}. ${describe(option)}\n`);
  const chosen = found[Number(await terminal.ask("Number, or Enter to stop: ")) - 1];
  if (!chosen) throw new StatementError("no account was chosen. Nothing was imported");
  return chosen.account.id;
}

const isYes = (answer: string, otherwise: boolean): boolean => {
  const said = answer.trim().toLowerCase();
  return said === "" ? otherwise : said === "y" || said === "yes";
};

async function askChoice(choice: Choice, terminal: Terminal): Promise<string | null | undefined> {
  terminal.write(choice.text);
  for (;;) {
    const answer = (await terminal.ask("Number, 0 for none of them, or Enter to skip: ")).trim();
    if (answer === "") return undefined;
    if (answer === "0") return null;
    const id = choice.options[Number(answer) - 1];
    if (id !== undefined) return id;
  }
}

/** Imports one file. False when the user decided not to save it. */
export async function importStatement(file: string, opts: ImportOptions): Promise<boolean> {
  const { paths, terminal } = opts;
  const now = opts.now ?? (() => new Date());
  const config = loadConfig(paths.configDir);
  const source = Bun.file(file);
  if (!(await source.exists())) throw new StatementError(`there is no file at ${file}`);
  const bytes = await source.bytes();
  const fileHash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

  const refuseTwice = (statements: Statement[]) => {
    const same = statements.find((statement) => statement.fileHash === fileHash);
    if (same) {
      throw new StatementError(
        `this file was already imported on ${formatDate(localDate(same.importedAt, config.timezone))}, as ${same.id}`,
      );
    }
  };
  await withLedger(paths, (db) => refuseTwice(listStatements(db)));

  const { packs } = await loadPacks({ localDir: config.packsDir });
  const read = readStatement(await readRows(bytes, terminal), packs);
  const draft: Statement = {
    ...read.statement,
    id: sha256(fileHash).slice(0, 8),
    bank: read.pack.id,
    accountId: "",
    numberHash: read.numberHash,
    last4: read.last4,
    fileName: basename(file),
    fileHash,
    importedAt: now().toISOString(),
    picks: new Map(),
  };

  // What was said about this account number before holds, and nobody is asked again.
  const { remembered, found } = await withLedger(paths, (db) => {
    const ledger = readLedger(db, config);
    const before = ledger.statements.find(({ numberHash }) => numberHash === draft.numberHash);
    return {
      remembered: before?.accountId,
      found: before ? [] : candidates(db, ledger, read, draft),
    };
  });
  draft.accountId = remembered ?? (await chooseAccount(found, draft, terminal));

  const check = (statements: Statement[]) => {
    refuseTwice(statements);
    const own = statements.filter(({ accountId }) => accountId === draft.accountId);
    const other = own.find(({ numberHash }) => numberHash !== draft.numberHash);
    if (other) {
      throw new StatementError(
        `${draft.accountId} already has a statement of the account ending ${other.last4}, and ` +
          `this one is for the account ending ${draft.last4}. Nothing was imported`,
      );
    }
    checkOverlap(draft, own);
  };
  const plan = (): Promise<{ before: Reconciled; after: Reconciled }> =>
    withLedger(paths, (db) => {
      const { known, statements } = readLedger(db, config);
      check(statements);
      return {
        before: rebuild(db, config, known, statements),
        after: rebuild(db, config, known, [...statements, draft]),
      };
    });

  let { before, after } = await plan();
  const choices = choicesFor(draft, after, config.timezone);
  if (choices.length > 0) {
    terminal.write(`\n${count(choices.length, "line")} could be more than one of your texts.\n`);
    const taken = new Set<string>();
    for (const choice of choices) {
      const left = { ...choice, options: choice.options.filter((id) => !taken.has(id)) };
      if (left.options.length === 0) continue;
      const picked = await askChoice(
        left.options.length === choice.options.length
          ? choice
          : { ...left, text: choice.textFor(left.options) },
        terminal,
      );
      if (picked === undefined) continue;
      if (picked !== null) taken.add(picked);
      draft.picks.set(choice.position, picked);
    }
    ({ before, after } = await plan());
  }

  terminal.write(`\n${previewText(draft, before, after, config.timezone)}\n`);
  if (!isYes(await terminal.ask("Save this? [y/N] "), false)) {
    terminal.write("Nothing was imported.\n");
    return false;
  }
  await withLedger(paths, (db) =>
    db
      .transaction(() => {
        const { known, statements } = readLedger(db, config);
        check(statements);
        insertStatement(db, draft);
        // Read back, so what is derived now is what every later run derives.
        replaceDerived(db, rebuild(db, config, known, listStatements(db)).output);
      })
      .immediate(),
  );
  terminal.write(`Imported. \`passbook import undo ${draft.id}\` takes it out again.\n`);
  return true;
}

/** Takes a statement out and gives the ledger back the rows it had without it. */
export async function undoImport(id: string, paths: Paths): Promise<Statement> {
  const config = loadConfig(paths.configDir);
  return withLedger(paths, (db) =>
    db
      .transaction(() => {
        const { known, statements } = readLedger(db, config);
        const statement = statements.find((s) => s.id === id);
        if (!statement) {
          throw new StatementError(
            `no import has the id "${id}". \`passbook import list\` shows them`,
          );
        }
        deleteStatement(db, id);
        replaceDerived(db, rebuild(db, config, known, listStatements(db)).output);
        return statement;
      })
      .immediate(),
  );
}
