// Reads a bank's statement out of the rows of its file, by the layout in the bank's pack, and
// checks that it adds up (SPEC 18.2). A pure module: no file and no ledger.

import { minorUnitDigits, NUMERIC_CURRENCIES, toMinorUnits } from "../money.ts";
import { parseDateFormat } from "../packs/dates.ts";
import { normalise, sha256 } from "../text.ts";
import { isIsoDate, zonedToUtc } from "../time.ts";
import type {
  Pack,
  ParsedStatement,
  StatementColumns,
  StatementLayout,
  StatementLine,
  StatementLineType,
  StatementSummary,
} from "../types.ts";
import { StatementError } from "./errors.ts";
import type { Cell, TextRow } from "./pdf.ts";

/** How far a cell's left edge can be from its heading's, in points. */
const ALIGNED = 4;
const DAY_MS = 86_400_000;

export interface ReadStatement {
  pack: Pack;
  layout: StatementLayout;
  statement: ParsedStatement;
  /** Fingerprint of the account number, and its last four digits. */
  numberHash: string;
  last4: string;
}

type Places<K extends string> = Record<K, number>;

/** Where each heading stands, when the row has them all. */
function headings<K extends string>(row: TextRow, names: Record<K, string>): Places<K> | null {
  const places: Partial<Places<K>> = {};
  for (const key of Object.keys(names) as K[]) {
    const cell = row.find(({ text }) => text === names[key]);
    if (cell === undefined) return null;
    places[key] = cell.x;
  }
  return places as Places<K>;
}

const cellAt = (row: TextRow, x: number): Cell | undefined =>
  row.find((cell) => Math.abs(cell.x - x) <= ALIGNED);

interface Totals {
  number: string;
  currency: string;
  debit: number;
  credit: number;
  opening: number;
  closing: number;
}

/** The values under the summary's headings: the first row below that has money in each place. */
function readSummary(
  rows: TextRow[],
  places: Places<keyof StatementSummary>,
  layout: StatementLayout,
): Totals {
  for (const row of rows) {
    const value = (key: keyof StatementSummary) => cellAt(row, places[key])?.text ?? "";
    const number = value("account").replace(/\D/g, "");
    // The bank prints its headings twice, in English and in Arabic.
    if (number.length < 4 || !/\d/.test(value("closing"))) continue;
    const name = value("currency");
    const currency = layout.currencies[name];
    if (currency === undefined) {
      throw new StatementError(
        `the statement is in "${name}", which the pack's currencies do not list`,
      );
    }
    const money = (key: "debit" | "credit" | "opening" | "closing"): number => {
      const minor = toMinorUnits(value(key), currency);
      if (minor === undefined) {
        throw new StatementError(`the statement's "${layout.summary[key]}" is not an amount`);
      }
      return minor;
    };
    return {
      number,
      currency,
      debit: Math.abs(money("debit")),
      credit: money("credit"),
      opening: money("opening"),
      closing: money("closing"),
    };
  }
  throw new StatementError("the statement's summary has no account number and balances");
}

interface RawLine {
  postedOn: string;
  type: string;
  amountMinor: number;
  balanceMinor: number;
  details: string[];
}

interface Table {
  opening: number;
  closing: number;
  lines: RawLine[];
}

/** The lines of the table, from the opening balance to the closing one, across all pages. */
function readTable(
  rows: TextRow[],
  places: Places<keyof StatementColumns>,
  layout: StatementLayout,
  currency: string,
): Table {
  const format = parseDateFormat(layout.date);
  const lines: RawLine[] = [];
  let opening: number | null = null;
  const money = (cell: Cell | undefined) =>
    cell === undefined ? undefined : toMinorUnits(cell.text, currency);
  for (const row of rows) {
    const description = cellAt(row, places.description)?.text;
    // Page headings and footers stand elsewhere. A line has nothing left of its description
    // but the date.
    if (description === undefined) continue;
    const balance = money(cellAt(row, places.balance));
    if (opening === null) {
      if (description === layout.opening && balance !== undefined) opening = balance;
      continue;
    }
    if (description === layout.closing && balance !== undefined) {
      return { opening, closing: balance, lines };
    }
    const date = cellAt(row, places.date);
    if (date === undefined) {
      lines.at(-1)?.details.push(row.map(({ text }) => text).join(" "));
      continue;
    }
    const where = `line ${lines.length + 1}`;
    const postedOn = format.parse(date.text, "UTC");
    if (postedOn === undefined) throw new StatementError(`${where} has no date passbook can read`);
    const debit = cellAt(row, places.debit);
    const credit = cellAt(row, places.credit);
    const amount = money(debit ?? credit);
    if (balance === undefined || amount === undefined || (debit && credit)) {
      throw new StatementError(`${where}, of ${postedOn}, needs one amount and a balance`);
    }
    // Some banks print a debit with a minus and some without.
    const amountMinor = debit ? -Math.abs(amount) : amount;
    lines.push({ postedOn, type: description, amountMinor, balanceMinor: balance, details: [] });
  }
  throw new StatementError(
    opening === null
      ? `the statement has no "${layout.opening}" row`
      : `the statement has no "${layout.closing}" row, so part of the file may be missing`,
  );
}

/** Refuses a statement whose numbers do not agree with each other (SPEC 18.2). */
function checkSums(table: Table, totals: Totals): void {
  const refuse = (problem: string): never => {
    throw new StatementError(`the statement does not add up: ${problem}. Nothing was imported`);
  };
  if (table.opening !== totals.opening) refuse("it gives two different opening balances");
  let balance = table.opening;
  let before = "";
  for (const [i, line] of table.lines.entries()) {
    const where = `line ${i + 1}, of ${line.postedOn}`;
    balance += line.amountMinor;
    if (balance !== line.balanceMinor) {
      refuse(`the balance on ${where}, is not the one before it plus its amount`);
    }
    if (line.postedOn < before) refuse(`${where}, is dated before the line above it`);
    before = line.postedOn;
  }
  if (balance !== table.closing || table.closing !== totals.closing) {
    refuse("its lines do not lead to its closing balance");
  }
  const sum = (sign: number) =>
    table.lines.reduce((total, { amountMinor: a }) => (a * sign > 0 ? total + a * sign : total), 0);
  if (sum(-1) !== totals.debit || sum(1) !== totals.credit) {
    refuse("its lines do not lead to its total debit and credit");
  }
}

/** Account and card numbers never go in the ledger, wherever a pattern found them. */
function withoutNumbers(text: string | undefined): string | null {
  const clean = normalise(text ?? "");
  const isNumber = /[A-Z]{2}\d{2}[A-Z0-9]{10,}/.test(clean) || /\d{4,}[X*x]{3,}\d{4}/.test(clean);
  return clean === "" || isNumber ? null : clean;
}

/** `YYYY-MM-DD` of a printed day. Without a year it is the last such day up to the posting. */
function purchaseDay(groups: Record<string, string>, postedOn: string): string | null {
  const { day, month, year } = groups;
  if (!day || !month) return null;
  if (year) {
    const date = `${year}-${month}-${day}`;
    return isIsoDate(date) ? date : null;
  }
  // A purchase just after midnight can be posted under the day before.
  const latest = new Date(Date.parse(postedOn) + DAY_MS).toISOString().slice(0, 10);
  const postedYear = Number(latest.slice(0, 4));
  const candidates = [`${postedYear}-${month}-${day}`, `${postedYear - 1}-${month}-${day}`];
  return candidates.find((date) => isIsoDate(date) && date <= latest) ?? null;
}

function readLine(
  raw: RawLine,
  types: Map<string, StatementLineType>,
  timezone: string,
  currency: string,
): StatementLine {
  const type = types.get(raw.type);
  const details = raw.details.join("\n");
  let groups: Record<string, string> = {};
  for (const pattern of type?.details ?? []) {
    const match = pattern.exec(details);
    if (!match) continue;
    groups = match.groups ?? {};
    break;
  }
  const purchasedOn = purchaseDay(groups, raw.postedOn);
  const { hour, minute } = groups;
  const hasTime = purchasedOn && hour && minute && Number(hour) < 24 && Number(minute) < 60;
  const code = groups.currency ?? "";
  const foreign = NUMERIC_CURRENCIES[code] ?? (/^[A-Z]{3}$/.test(code) ? code : null);
  const amount = foreign === null ? undefined : foreignAmount(groups.amount ?? "", foreign);
  const isForeign = foreign !== null && foreign !== currency && amount !== undefined;
  return {
    postedOn: raw.postedOn,
    occurredAt: hasTime
      ? new Date(
          zonedToUtc(Date.parse(`${purchasedOn}T${hour}:${minute}:00Z`), timezone),
        ).toISOString()
      : null,
    purchasedOn,
    amountMinor: raw.amountMinor,
    balanceMinor: raw.balanceMinor,
    kind: type?.kind ?? (raw.amountMinor < 0 ? "debit" : "credit"),
    name: withoutNumbers(groups.name),
    reference: withoutNumbers(groups.reference),
    foreignAmountMinor: isForeign ? Math.abs(amount) : null,
    foreignCurrency: isForeign ? foreign : null,
  };
}

/** Banks print two decimals for every currency, so extra zeros are dropped. */
function foreignAmount(raw: string, currency: string): number | undefined {
  const digits = minorUnitDigits(currency);
  const [whole = "", fraction = ""] = raw.split(".");
  const spare = fraction.slice(digits);
  if (/[1-9]/.test(spare)) return undefined;
  const kept = fraction.slice(0, digits);
  return toMinorUnits(kept === "" ? whole : `${whole}.${kept}`, currency);
}

/**
 * Finds the layout the file is in and reads the statement. Throws a `StatementError` when no
 * pack knows the layout, or when anything in the statement does not add up.
 */
export function readStatement(rows: TextRow[], packs: Pack[]): ReadStatement {
  for (const pack of packs) {
    for (const layout of pack.statements ?? []) {
      let summary: { at: number; places: Places<keyof StatementSummary> } | null = null;
      let table: { at: number; places: Places<keyof StatementColumns> } | null = null;
      for (const [at, row] of rows.entries()) {
        if (!summary) {
          const places = headings(row, layout.summary);
          if (places) summary = { at, places };
        }
        if (!table) {
          const places = headings(row, layout.columns);
          if (places) table = { at, places };
        }
      }
      if (!summary || !table) continue;
      const totals = readSummary(rows.slice(summary.at + 1), summary.places, layout);
      const read = readTable(rows.slice(table.at + 1), table.places, layout, totals.currency);
      checkSums(read, totals);
      const first = read.lines[0];
      const last = read.lines.at(-1);
      if (!first || !last) throw new StatementError("the statement has no transactions");
      const types = new Map(layout.lines.map((type) => [type.type, type]));
      return {
        pack,
        layout,
        numberHash: sha256(`${pack.id}|${totals.number}`),
        last4: totals.number.slice(-4),
        statement: {
          currency: totals.currency,
          openingMinor: totals.opening,
          closingMinor: totals.closing,
          startsOn: first.postedOn,
          endsOn: last.postedOn,
          lines: read.lines.map((line) => readLine(line, types, pack.timezone, totals.currency)),
        },
      };
    }
  }
  const known = packs.filter((pack) => pack.statements?.length).map((pack) => pack.name);
  throw new StatementError(
    `this is not a statement passbook knows how to read. It reads the ones of: ${known.join(", ") || "no bank yet"}`,
  );
}
