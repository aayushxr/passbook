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
import { removedIds } from "../ledger/removed.ts";
import { deleteStatement, insertStatement, listStatements } from "../ledger/statements.ts";
import { loadPacks } from "../packs/index.ts";
import type { Paths } from "../paths.ts";
import { count, sha256 } from "../text.ts";
import { localDate } from "../time.ts";
import type { Account, Config, KnownPack, Statement } from "../types.ts";
import { LedgerBusyError, StatementError } from "./errors.ts";
import { PdfPasswordError, readPdf } from "./pdf.ts";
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
const LOCK_WAIT_MS = 30_000;
const LOCK_RETRY_MS = 500;

/** Runs `use` on the writable, migrated ledger while no collector run can start. */
export async function withLedger<T>(
  paths: Paths,
  use: (db: Database) => T,
  lockWaitMs = LOCK_WAIT_MS,
): Promise<T> {
  if (!existsSync(paths.ledgerDb)) {
    throw new StatementError("there is no ledger yet. Run `passbook setup` first");
  }
  let release = takeLock(join(paths.dataDir, "collect.lock"));
  for (let waited = 0; release === null; waited += LOCK_RETRY_MS) {
    if (waited >= lockWaitMs) {
      throw new LedgerBusyError("a collector run is still in progress. Try again in a minute");
    }
    await Bun.sleep(LOCK_RETRY_MS);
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
): AccountMatch[] {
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
  found: AccountMatch[],
  draft: Statement,
  terminal: Terminal,
): Promise<string> {
  const best = found[0];
  if (!best) throw new StatementError("no account was found. Nothing was imported");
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

export interface AccountMatch {
  account: Account;
  /** How many of the statement's lines match the account's texts. */
  matched: number;
}

export interface OpenedStatement {
  /** `accountId` is empty while nobody has said which account it is. */
  draft: Statement;
  /** The accounts it could be of, the likeliest first. Empty when that is known. */
  found: AccountMatch[];
}

interface ImportContext {
  paths: Paths;
  now?: () => Date;
}

/**
 * Reads and checks one file, and saves nothing. Throws a `PdfPasswordError` when the file is
 * locked and `password` is missing or wrong.
 */
export async function openStatement(
  file: string,
  password: string | undefined,
  { paths, now = () => new Date() }: ImportContext,
): Promise<OpenedStatement> {
  const config = loadConfig(paths.configDir);
  const source = Bun.file(file);
  if (!(await source.exists())) throw new StatementError(`there is no file at ${file}`);
  const bytes = await source.bytes();
  const fileHash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  await withLedger(paths, (db) => refuseTwice(fileHash, listStatements(db), config));

  const rows = await readPdf(bytes, password);
  const { packs } = await loadPacks({ localDir: config.packsDir });
  const read = readStatement(rows, packs);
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
  const found = await withLedger(paths, (db) => {
    const ledger = readLedger(db, config);
    const before = ledger.statements.find(({ numberHash }) => numberHash === draft.numberHash);
    if (before) draft.accountId = before.accountId;
    refuseRemoved(db, draft);
    return before ? [] : candidates(db, ledger, read, draft);
  });
  if (draft.accountId === "" && found.length === 0) {
    throw new StatementError(
      `no ${draft.bank} account in ${draft.currency} has sent a text yet, so passbook cannot ` +
        "tell which account this statement is for",
    );
  }
  return { draft, found };
}

function refuseTwice(fileHash: string, statements: Statement[], { timezone }: Config): void {
  const same = statements.find((statement) => statement.fileHash === fileHash);
  if (same) {
    throw new StatementError(
      `this file was already imported on ${formatDate(localDate(same.importedAt, timezone))}, as ${same.id}`,
    );
  }
}

/** Refuses a statement of a bank or an account that the user took out. */
function refuseRemoved(db: Database, { bank, accountId }: Statement): void {
  const removed = removedIds(db);
  const id = [bank, accountId].find((each) => removed.has(each));
  if (id !== undefined) {
    throw new StatementError(
      `you removed ${id} from the ledger. Add it back first, in the app's settings or with ` +
        `\`passbook remove undo ${id}\``,
    );
  }
}

/** Refuses a draft that cannot join the statements that are there. */
function checkDraft(draft: Statement, statements: Statement[], config: Config): void {
  refuseTwice(draft.fileHash, statements, config);
  const own = statements.filter(({ accountId }) => accountId === draft.accountId);
  const other = own.find(({ numberHash }) => numberHash !== draft.numberHash);
  if (other) {
    throw new StatementError(
      `${draft.accountId} already has a statement of the account ending ${other.last4}, and ` +
        `this one is for the account ending ${draft.last4}. Nothing was imported`,
    );
  }
  checkOverlap(draft, own);
}

export interface ImportPlan {
  before: Reconciled;
  after: Reconciled;
  timezone: string;
}

/** The ledger's rows without the draft and with it. Saves nothing. */
export async function planStatement(draft: Statement, paths: Paths): Promise<ImportPlan> {
  const config = loadConfig(paths.configDir);
  return withLedger(paths, (db) => {
    const { known, statements } = readLedger(db, config);
    checkDraft(draft, statements, config);
    return {
      before: rebuild(db, config, known, statements),
      after: rebuild(db, config, known, [...statements, draft]),
      timezone: config.timezone,
    };
  });
}

/** Saves the draft and everything that follows from it, in one transaction. */
export async function saveStatement(draft: Statement, paths: Paths): Promise<void> {
  const config = loadConfig(paths.configDir);
  await withLedger(paths, (db) =>
    db
      .transaction(() => {
        const { known, statements } = readLedger(db, config);
        refuseRemoved(db, draft);
        checkDraft(draft, statements, config);
        insertStatement(db, draft);
        // Read back, so what is derived now is what every later run derives.
        replaceDerived(db, rebuild(db, config, known, listStatements(db)).output);
      })
      .immediate(),
  );
}

/** Opens the file, and asks for its password when it has one. */
async function openAsking(file: string, opts: ImportOptions): Promise<OpenedStatement> {
  const { terminal } = opts;
  try {
    return await openStatement(file, undefined, opts);
  } catch (error) {
    if (!(error instanceof PdfPasswordError)) throw error;
  }
  for (let left = PASSWORD_TRIES; left > 0; left--) {
    const password = await terminal.askHidden("Password for this file (it is not saved): ");
    if (password === "") break;
    try {
      return await openStatement(file, password, opts);
    } catch (error) {
      if (!(error instanceof PdfPasswordError)) throw error;
      terminal.write("That password does not open the file.\n");
    }
  }
  throw new StatementError("the file is locked and was not opened. Nothing was imported");
}

/** Imports one file. False when the user decided not to save it. */
export async function importStatement(file: string, opts: ImportOptions): Promise<boolean> {
  const { paths, terminal } = opts;
  const { draft, found } = await openAsking(file, opts);
  if (draft.accountId === "") draft.accountId = await chooseAccount(found, draft, terminal);

  let plan = await planStatement(draft, paths);
  const choices = choicesFor(draft, plan.after, plan.timezone);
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
    plan = await planStatement(draft, paths);
  }

  terminal.write(`\n${previewText(draft, plan.before, plan.after, plan.timezone)}\n`);
  if (!isYes(await terminal.ask("Save this? [y/N] "), false)) {
    terminal.write("Nothing was imported.\n");
    return false;
  }
  await saveStatement(draft, paths);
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
