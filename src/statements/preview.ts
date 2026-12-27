// What `passbook import` prints before it saves. It goes to the terminal and nowhere else.

import { isSpending } from "../ledger/queries.ts";
import { minorUnitDigits } from "../money.ts";
import { count } from "../text.ts";
import { localDate, localTime } from "../time.ts";
import type { Statement, StatementLine, Transaction } from "../types.ts";
import type { Reconciled } from "./reconcile.ts";

/** Rows of a list before the rest is only counted. */
const LISTED = 15;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-11-05` as `5 Nov 2026`. */
export function formatDate(date: string): string {
  const [year, month, day] = date.split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

export function formatMoney(minor: number, currency: string): string {
  const digits = minorUnitDigits(currency);
  const text = String(Math.abs(minor)).padStart(digits + 1, "0");
  const whole = text.slice(0, text.length - digits).replace(/\B(?=(?:\d{3})+$)/g, ",");
  const fraction = digits === 0 ? "" : `.${text.slice(-digits)}`;
  return `${currency} ${minor < 0 ? "-" : ""}${whole}${fraction}`;
}

const signedAmount = (tx: Transaction): string =>
  tx.amountMinor === null
    ? "no amount"
    : formatMoney(tx.direction === "debit" ? -tx.amountMinor : tx.amountMinor, tx.currency);

const describe = (tx: Transaction, day: string): string =>
  `${formatDate(day)}, ${signedAmount(tx)}, ${tx.merchant ?? tx.counterparty ?? tx.kind.replaceAll("_", " ")}`;

function list(rows: string[]): string[] {
  const shown = rows.slice(0, LISTED).map((row) => `    ${row}`);
  const rest = rows.length - shown.length;
  return rest > 0 ? [...shown, `    and ${rest} more`] : shown;
}

// ---------------------------------------------------------------- unclear lines

export interface Choice {
  /** Of the line in the statement. */
  position: number;
  line: StatementLine;
  options: string[];
  text: string;
  /** The same text with only some of the options. */
  textFor(options: string[]): string;
}

function lineText(line: StatementLine, currency: string): string {
  const what = line.name ?? line.kind.replaceAll("_", " ");
  return `${formatDate(line.postedOn)}, ${formatMoney(line.amountMinor, currency)}, ${what}`;
}

/** The lines the user has to decide on, each with the texts it could be. */
export function choicesFor(statement: Statement, after: Reconciled, timezone: string): Choice[] {
  const byId = new Map(after.output.transactions.map((tx) => [tx.id, tx]));
  return (after.results.get(statement.id) ?? []).flatMap((result, position) => {
    if (result.options.length === 0) return [];
    const textFor = (options: string[]) =>
      [
        `\nOn the statement: ${lineText(result.line, statement.currency)}`,
        ...options.map((id, i) => {
          const tx = byId.get(id);
          const at = tx ? localTime(tx.occurredAt, timezone).slice(11, 16) : "";
          return tx
            ? `  ${i + 1}. ${describe(tx, localDate(tx.occurredAt, timezone))}, at ${at}`
            : `  ${i + 1}. ${id}`;
        }),
        "",
      ].join("\n");
    return [
      {
        position,
        line: result.line,
        options: result.options,
        text: textFor(result.options),
        textFor,
      },
    ];
  });
}

// ---------------------------------------------------------------- preview

function spendingIn(rows: Transaction[], statement: Statement, timezone: string) {
  const totals = new Map<string, number>();
  for (const tx of rows) {
    if (tx.accountId !== statement.accountId || !isSpending(tx)) continue;
    const day = localDate(tx.occurredAt, timezone);
    if (day < statement.startsOn || day > statement.endsOn) continue;
    totals.set(tx.currency, (totals.get(tx.currency) ?? 0) + (tx.amountMinor ?? 0));
  }
  return [...totals].sort(([a], [b]) => (a < b ? -1 : 1));
}

const totalText = (totals: [string, number][]): string =>
  totals.map(([currency, minor]) => formatMoney(minor, currency)).join(" + ") || "nothing";

export interface Preview {
  /** Lines another statement brought in before. */
  alreadyImported: number;
  /** Lines matched to a text. */
  matched: number;
  /** Those of them whose amount changes, with the row as it was. */
  settled: { tx: Transaction; was: Transaction }[];
  /** Rows for lines no text told of. */
  added: Transaction[];
  /** Texts that stop counting, because the statement never shows them. */
  missing: Transaction[];
  gapsClosed: number;
  /** Lines nobody decided on, kept as a possible duplicate. */
  undecided: number;
  /** Spending on the account in the statement's period, per currency. */
  spending: { before: [string, number][]; after: [string, number][] };
}

/** What saving the statement would change. */
export function previewOf(
  statement: Statement,
  before: Reconciled,
  after: Reconciled,
  timezone: string,
): Preview {
  const old = new Map(before.output.transactions.map((tx) => [tx.id, tx]));
  const results = after.results.get(statement.id) ?? [];
  // Another statement can have brought a line in already.
  const isNew = ({ transaction }: (typeof results)[number]) =>
    transaction.source === "statement"
      ? !old.has(transaction.id)
      : old.get(transaction.id)?.source === "text";
  const fresh = results.filter(isNew);
  const matched = fresh.filter((result) => result.matched);
  const gaps = (rows: Transaction[]) =>
    rows.filter((tx) => tx.kind === "gap" && tx.accountId === statement.accountId).length;
  return {
    alreadyImported: results.length - fresh.length,
    matched: matched.length,
    settled: matched.flatMap(({ transaction: tx }) => {
      const was = old.get(tx.id);
      return was && tx.textAmountMinor !== null ? [{ tx, was }] : [];
    }),
    added: fresh.filter((result) => !result.matched).map(({ transaction }) => transaction),
    missing: after.output.transactions.filter(
      (tx) => tx.status === "not_on_statement" && old.get(tx.id)?.status !== "not_on_statement",
    ),
    gapsClosed: gaps(before.output.transactions) - gaps(after.output.transactions),
    undecided: results.filter(({ options }) => options.length > 0).length,
    spending: {
      before: spendingIn(before.output.transactions, statement, timezone),
      after: spendingIn(after.output.transactions, statement, timezone),
    },
  };
}

/** The preview as `passbook import` prints it. */
export function previewText(
  statement: Statement,
  before: Reconciled,
  after: Reconciled,
  timezone: string,
): string {
  const { currency, accountId } = statement;
  const preview = previewOf(statement, before, after, timezone);
  const { settled, added, missing } = preview;
  const out = [
    `${statement.fileName}: ${accountId}, ${formatDate(statement.startsOn)} to ${formatDate(statement.endsOn)}`,
    `${count(statement.lines.length, "line")}, from ${formatMoney(statement.openingMinor, currency)} ` +
      `to ${formatMoney(statement.closingMinor, currency)}. Every balance adds up.`,
    "",
  ];
  if (preview.alreadyImported > 0) {
    out.push(`  ${count(preview.alreadyImported, "line")} already imported from another statement`);
  }
  out.push(`  ${count(preview.matched, "line")} matched to a text`);
  if (settled.length > 0) {
    const row = ({ tx, was }: (typeof settled)[number]) =>
      `${describe(tx, localDate(tx.occurredAt, timezone))} (the text said ${signedAmount(was)})`;
    out.push(`  ${settled.length} of those get the final amount:`, ...list(settled.map(row)));
  }
  if (added.length > 0) {
    out.push(
      `  ${count(added.length, "new transaction")} no text told of:`,
      ...list(added.map((tx) => describe(tx, tx.postedOn ?? ""))),
    );
  }
  if (missing.length > 0) {
    out.push(
      `  ${count(missing.length, "text")} not on the statement, which will stop counting as spending:`,
      ...list(missing.map((tx) => describe(tx, localDate(tx.occurredAt, timezone)))),
    );
  }
  if (preview.gapsClosed > 0) out.push(`  ${count(preview.gapsClosed, "gap")} closed`);
  if (preview.undecided > 0) {
    out.push(`  ${count(preview.undecided, "line")} kept as a possible duplicate`);
  }
  out.push(
    "",
    "Spending on this account in that time:",
    `  before  ${totalText(preview.spending.before)}`,
    `  after   ${totalText(preview.spending.after)}`,
    "",
  );
  return out.join("\n");
}
