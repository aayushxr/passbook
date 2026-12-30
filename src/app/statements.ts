// Importing a statement from the Mac app (SPEC 19.4). It takes the same steps as `passbook
// import`, one call to a step, and keeps the opened statement in memory between them.

import type { Database } from "bun:sqlite";
import { listAccounts, listTransactions } from "../ledger/queries.ts";
import { visibleStatements } from "../ledger/statements.ts";
import { toMajor } from "../mcp/money.ts";
import { presentTransaction } from "../mcp/present.ts";
import { loadPacks } from "../packs/index.ts";
import type { Paths } from "../paths.ts";
import { StatementError } from "../statements/errors.ts";
import {
  type OpenedStatement,
  openStatement,
  planStatement,
  saveStatement,
} from "../statements/import.ts";
import { PdfPasswordError } from "../statements/pdf.ts";
import { choicesFor, previewOf } from "../statements/preview.ts";
import { localDate } from "../time.ts";
import type { Config, Statement, Transaction } from "../types.ts";

/** What the user picked for the unclear lines, by position. Null is "none of them". */
export type Picks = Record<string, string | null>;

export class StatementImporter {
  private opened: OpenedStatement | null = null;
  private readonly paths: Paths;
  private readonly now: () => Date;

  constructor(paths: Paths, now: () => Date) {
    this.paths = paths;
    this.now = now;
  }

  /** Reads a file. The password is used for this and then dropped. */
  async open(file: string, password: string | undefined) {
    this.opened = null;
    try {
      this.opened = await openStatement(file, password, { paths: this.paths, now: this.now });
    } catch (error) {
      if (!(error instanceof PdfPasswordError)) throw error;
      return { locked: true as const, wrong_password: password !== undefined };
    }
    const { draft, found } = this.opened;
    return {
      locked: false as const,
      id: draft.id,
      file_name: draft.fileName,
      last4: draft.last4,
      currency: draft.currency,
      starts_on: draft.startsOn,
      ends_on: draft.endsOn,
      lines: draft.lines.length,
      /** Set when an earlier statement of the same account settled it. */
      account_id: draft.accountId || null,
      accounts: found.map(({ account, matched }) => ({
        id: account.id,
        name: account.nickname ?? account.label,
        matched,
      })),
    };
  }

  /** The opened statement for this account, with these picks. */
  private draft(id: string, accountId: string, picks: Picks): Statement {
    const opened = this.opened;
    if (opened?.draft.id !== id) {
      throw new StatementError("this statement is no longer open. Choose the file again");
    }
    const { draft, found } = opened;
    if (
      draft.accountId
        ? draft.accountId !== accountId
        : !found.some((f) => f.account.id === accountId)
    ) {
      throw new StatementError("this statement cannot be for that account");
    }
    return {
      ...draft,
      accountId,
      picks: new Map(Object.entries(picks).map(([position, tx]) => [Number(position), tx])),
    };
  }

  async preview(id: string, accountId: string, picks: Picks) {
    const open = this.draft(id, accountId, {});
    const first = await planStatement(open, this.paths);
    const { timezone } = first;
    const rows = new Map(first.after.output.transactions.map((tx) => [tx.id, tx]));
    const choices = choicesFor(open, first.after, timezone);
    const chosen = Object.entries(picks);
    const taken = chosen.flatMap(([, tx]) => tx ?? []);
    const allowed = chosen.every(([position, tx]) =>
      choices.some(
        (c) => c.position === Number(position) && (tx === null || c.options.includes(tx)),
      ),
    );
    if (!allowed || new Set(taken).size < taken.length) {
      throw new StatementError("a text can be chosen for one line only");
    }

    const draft = this.draft(id, accountId, picks);
    const { before, after } = chosen.length > 0 ? await planStatement(draft, this.paths) : first;
    const preview = previewOf(draft, before, after, timezone);
    const present = (tx: Transaction) => presentTransaction(tx, timezone);
    const totals = (list: [string, number][]) =>
      list.map(([currency, minor]) => ({ currency, amount: toMajor(minor, currency) }));
    return {
      already_imported: preview.alreadyImported,
      matched: preview.matched,
      settled: preview.settled.map(({ tx }) => present(tx)),
      added: preview.added.map(present),
      missing: preview.missing.map(present),
      gaps_closed: preview.gapsClosed,
      undecided: preview.undecided,
      spending_before: totals(preview.spending.before),
      spending_after: totals(preview.spending.after),
      choices: choices.map(({ position, line, options }) => ({
        position,
        posted_on: line.postedOn,
        amount: toMajor(line.amountMinor, draft.currency),
        currency: draft.currency,
        name: line.name,
        kind: line.kind,
        options: options.flatMap((option) => {
          const tx = rows.get(option);
          return tx ? [present(tx)] : [];
        }),
      })),
    };
  }

  async save(id: string, accountId: string, picks: Picks): Promise<void> {
    // The same checks as the preview's.
    await this.preview(id, accountId, picks);
    await saveStatement(this.draft(id, accountId, picks), this.paths);
    this.opened = null;
  }

  close(): void {
    this.opened = null;
  }
}

/** The statements so far, and the months whose gaps another one would close. */
export async function statementList(db: Database, config: Config) {
  return {
    statements: visibleStatements(db)
      .sort((a, b) => (a.startsOn < b.startsOn ? 1 : -1))
      .map((s) => ({
        id: s.id,
        account_id: s.accountId,
        starts_on: s.startsOn,
        ends_on: s.endsOn,
        lines: s.lines.length,
        file_name: s.fileName,
      })),
    missing: await missingMonths(db, config),
  };
}

/** Months with a gap on an account whose bank's statements passbook can read. */
export async function missingMonths(db: Database, config: Config) {
  const { packs } = await loadPacks({ localDir: config.packsDir });
  const readable = new Set(
    packs.flatMap(({ id, statements = [] }) => statements.map((s) => `${id} ${s.accountKind}`)),
  );
  const accountIds = listAccounts(db)
    .filter(({ bank, kind }) => readable.has(`${bank} ${kind}`))
    .map(({ id }) => id);
  if (accountIds.length === 0) return [];
  const gaps = new Map<string, number>();
  let cursor: string | undefined;
  do {
    const page = listTransactions(db, {
      timezone: config.timezone,
      kinds: ["gap"],
      accountIds,
      limit: 100,
      cursor,
    });
    for (const { accountId, occurredAt } of page.transactions) {
      const key = `${localDate(occurredAt, config.timezone).slice(0, 7)} ${accountId}`;
      gaps.set(key, (gaps.get(key) ?? 0) + 1);
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return [...gaps]
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([key, count]) => {
      const [month = "", accountId = ""] = key.split(" ");
      return { month, account_id: accountId, gaps: count };
    });
}
