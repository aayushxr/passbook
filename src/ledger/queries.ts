// Every read the MCP tools need (SPEC 8.2, 12). Each function takes an open ledger and
// typed parameters and returns plain objects. Money comes back in minor units, and whoever
// presents a result converts it. Only the amount filters are in major units, since one
// filter is compared with rows in several currencies.

import type { Database } from "bun:sqlite";
import { z } from "zod";
import { MAX_MINOR_UNIT_DIGITS, MINOR_UNIT_DIGITS, minorUnitDigits } from "../money.ts";
import { isIsoDate, localDate, startOfDayUtc } from "../time.ts";
import type {
  Account,
  Card,
  Direction,
  Outcome,
  Transaction,
  TransactionKind,
  TransactionStatus,
} from "../types.ts";
import { getMeta } from "./index.ts";
import {
  type AccountRecord,
  accountFromRecord,
  type CardRecord,
  cardFromRecord,
  type RunRecord,
  TRANSACTION_COLUMNS,
  type TransactionRecord,
  transactionFromRecord,
} from "./rows.ts";

/**
 * A caller asked for something that cannot be answered: a malformed date, a cursor from
 * another sort, filters that exclude each other. The message names the tool input of
 * SPEC 12 and is safe to show to the caller.
 */
export class QueryError extends Error {
  override name = "QueryError";
}

/** A cursor for a ledger that is no longer there. The client starts over without one. */
export class CursorGoneError extends QueryError {
  override name = "CursorGoneError";
}

/** The caller named something that is not in the ledger. */
export class NotFoundError extends QueryError {
  override name = "NotFoundError";
}

type Binding = string | number;

// ---------------------------------------------------------------- shared rules

/** The kinds that can count as spending (SPEC 10.4). */
export const SPENDING_KINDS: readonly TransactionKind[] = [
  "purchase",
  "cash_withdrawal",
  "transfer_out",
  "debit",
  "fee",
];

const SPENDING_STATUSES: readonly TransactionStatus[] = ["posted", "pending"];

/** What `listTransactions` returns when `statuses` is not given. Declined rows are opt-in. */
export const DEFAULT_STATUSES: readonly TransactionStatus[] = [
  "posted",
  "pending",
  "inferred",
  "not_on_statement",
];

type SpendingRow = Pick<
  Transaction,
  "direction" | "status" | "kind" | "internal" | "possibleDuplicate" | "source" | "excluded"
>;

/** A gap can still belong to a purchase the user left out of reports. */
export function isExternalDebit(t: SpendingRow): boolean {
  return (
    t.direction === "debit" &&
    SPENDING_STATUSES.includes(t.status) &&
    SPENDING_KINDS.includes(t.kind) &&
    !t.internal &&
    (!t.possibleDuplicate || t.source === "statement")
  );
}

/** The spending rule of SPEC 10.4, for a row already in hand. */
export function isSpending(t: SpendingRow): boolean {
  return !t.excluded && isExternalDebit(t);
}

const quoted = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(", ");

/** Both sides of cash flow and their transaction lists respect the same exclusions. */
const REPORTED_SQL =
  `excluded = 0 AND status IN (${quoted(SPENDING_STATUSES)}) AND internal = 0 ` +
  "AND (possible_duplicate = 0 OR source = 'statement')";
const DEBIT_SQL = `direction = 'debit' AND kind IN (${quoted(SPENDING_KINDS)})`;
const SPENDING_SQL = `${REPORTED_SQL} AND ${DEBIT_SQL}`;

// Refunds are money in. A card payment is not income.
const CASH_FLOW_SQL =
  `${REPORTED_SQL} AND ((${DEBIT_SQL}) OR (direction = 'credit' AND amount_minor IS NOT NULL ` +
  "AND kind NOT IN ('card_payment', 'gap')))";

/** Names the rows without a category in a filter. No category has this id. */
export const NO_CATEGORY = "none";

/** Collects WHERE terms and their bindings. Column names are literals from this file. */
class Where {
  private readonly terms: string[] = [];
  readonly args: Binding[] = [];

  add(term: string, ...args: Binding[]): void {
    this.terms.push(term);
    this.args.push(...args);
  }

  /** `column IN (...)`. An empty or absent list adds nothing. */
  oneOf(column: string, values: readonly string[] | undefined): void {
    if (!values || values.length === 0) return;
    this.add(`${column} IN (${values.map(() => "?").join(", ")})`, ...values);
  }

  categories(values: readonly string[] | undefined): void {
    if (!values || values.length === 0) return;
    const ids = values.filter((value) => value !== NO_CATEGORY);
    const terms = ids.length > 0 ? [`category_id IN (${ids.map(() => "?").join(", ")})`] : [];
    if (ids.length < values.length) terms.push("category_id IS NULL");
    this.add(`(${terms.join(" OR ")})`, ...ids);
  }

  /** `occurred_at` within the calendar dates given, start inclusive and end exclusive. */
  dates(timezone: string, startDate: string | undefined, endDate: string | undefined): void {
    for (const [name, value] of [
      ["start_date", startDate],
      ["end_date", endDate],
    ] as const) {
      if (value !== undefined && !isIsoDate(value)) {
        throw new QueryError(`${name} must be a date written YYYY-MM-DD`);
      }
    }
    if (startDate !== undefined && endDate !== undefined && endDate <= startDate) {
      throw new QueryError("end_date is exclusive and must be after start_date");
    }
    if (startDate !== undefined) this.add("occurred_at >= ?", dayStart(startDate, timezone));
    if (endDate !== undefined) this.add("occurred_at < ?", dayStart(endDate, timezone));
  }

  sql(): string {
    return this.terms.length > 0 ? ` WHERE ${this.terms.join(" AND ")}` : "";
  }
}

function dayStart(date: string, timezone: string): string {
  try {
    return startOfDayUtc(date, timezone);
  } catch (error) {
    if (error instanceof RangeError) throw new QueryError(`unknown timezone "${timezone}"`);
    throw error;
  }
}

/** Runs several reads against one snapshot, so a rebuild cannot land between them. */
function snapshot<T>(db: Database, read: () => T): T {
  return db.transaction(read)();
}

// ---------------------------------------------------------------- list_accounts

export interface AccountSummary extends Account {
  /** Cards that draw on this account. A credit card account lists its own card. */
  cards: Card[];
  /** Credit card accounts only: the latest available credit. Null for a deposit account. */
  availableCreditMinor: number | null;
  /**
   * Credit card accounts with a configured limit and a known balance: the limit minus
   * the available credit. Null otherwise.
   */
  outstandingMinor: number | null;
  /** The other accounts on the same credit limit. Their figures are the same money. */
  sharesLimitWith: string[];
}

/** Every account with its linked cards, deposit accounts first within each bank. */
export function listAccounts(db: Database): AccountSummary[] {
  return snapshot(db, () => {
    const cards = db
      .query<CardRecord, []>(
        "SELECT id, bank, label, kind, account_id, link_source FROM cards ORDER BY id",
      )
      .all()
      .map(cardFromRecord);
    const accounts = db
      .query<AccountRecord, []>(
        `SELECT id, bank, label, kind, currency, nickname, credit_limit_minor, limit_id,
                balance_minor, balance_at, first_seen_at, last_seen_at
         FROM accounts ORDER BY bank, kind DESC, label`,
      )
      .all()
      .map(accountFromRecord);
    return accounts.map((account) => {
      const credit = account.kind === "credit_card";
      return {
        ...account,
        cards: cards.filter((c) => c.accountId === account.id),
        availableCreditMinor: credit ? account.balanceMinor : null,
        outstandingMinor:
          credit && account.creditLimitMinor !== null && account.balanceMinor !== null
            ? account.creditLimitMinor - account.balanceMinor
            : null,
        sharesLimitWith: accounts
          .filter((a) => a.limitId !== null && a.limitId === account.limitId && a !== account)
          .map((a) => a.id),
      };
    });
  });
}

// ---------------------------------------------------------------- list_transactions

export type TransactionSortBy = "date" | "amount";
export type SortOrder = "asc" | "desc";

export interface ListTransactionsParams {
  /** IANA zone that `startDate` and `endDate` are read in. */
  timezone: string;
  /** 1 to 100. Default 25. */
  limit?: number;
  /** `nextCursor` of the previous page. It carries the sort of the page it came from. */
  cursor?: string;
  /** Direction. */
  type?: Direction;
  /** `YYYY-MM-DD`, inclusive. */
  startDate?: string;
  /** `YYYY-MM-DD`, exclusive. */
  endDate?: string;
  accountIds?: string[];
  banks?: string[];
  kinds?: TransactionKind[];
  /** Default every status but `declined`. Declined rows appear only when named. */
  statuses?: TransactionStatus[];
  /** Inclusive bounds in major units, compared with each row's amount in its own currency. */
  minAmount?: number;
  maxAmount?: number;
  /** Exact amount in major units. Cannot be combined with a bound. */
  amount?: number;
  /** Category ids. `none` stands for rows without one. */
  categories?: string[];
  /** Text to find in the names of the shop or the person, or in the note. */
  query?: string;
  /** Keep only rows that count as spending (SPEC 10.4). */
  spendingOnly?: boolean;
  cashFlowOnly?: boolean;
  /** The currency of the amount, which can differ from the account currency. */
  currency?: string;
  /** Default `date`. */
  sortBy?: TransactionSortBy;
  /** Default `desc`. */
  sortOrder?: SortOrder;
}

export interface TransactionPage {
  transactions: Transaction[];
  /** How many transactions this page holds. */
  count: number;
  /** Pass as `cursor` for the next page. Null on the last page. */
  nextCursor: string | null;
}

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

/** A row's amount in ten-thousandths of a major unit, which compares across currencies. */
const SCALED_AMOUNT_SQL = `amount_minor * ${scaleSql()}`;

/** What turns minor units of a row's currency into ten-thousandths of a major unit. */
function scaleSql(): string {
  const cases = Object.entries(MINOR_UNIT_DIGITS).map(
    ([currency, digits]) => `WHEN '${currency}' THEN ${10 ** (MAX_MINOR_UNIT_DIGITS - digits)}`,
  );
  const usual = 10 ** (MAX_MINOR_UNIT_DIGITS - minorUnitDigits(""));
  return `CASE currency ${cases.join(" ")} ELSE ${usual} END`;
}

/** Rows with no amount sort below every real amount. */
const SORT_KEYS: Record<TransactionSortBy, string> = {
  date: "occurred_at",
  amount: `COALESCE(${SCALED_AMOUNT_SQL}, -1)`,
};

/** Where a page ended: the sort key, position and id of its last row. */
interface Cursor {
  by: TransactionSortBy;
  order: SortOrder;
  key: Binding;
  position: number;
  id: string;
}

const CURSOR_VERSION = 2;

function encodeCursor({ by, order, key, position, id }: Cursor): string {
  return Buffer.from(JSON.stringify([CURSOR_VERSION, by, order, key, position, id])).toString(
    "base64url",
  );
}

function decodeCursor(text: string): Cursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    parsed = null;
  }
  if (Array.isArray(parsed) && parsed.length === 6) {
    const [version, by, order, key, position, id] = parsed as unknown[];
    if (
      version === CURSOR_VERSION &&
      (by === "date" || by === "amount") &&
      (order === "asc" || order === "desc") &&
      (by === "date" ? typeof key === "string" : typeof key === "number") &&
      typeof position === "number" &&
      Number.isSafeInteger(position) &&
      typeof id === "string"
    ) {
      return { by, order, key: key as Binding, position, id };
    }
  }
  throw new QueryError("cursor is not one this server issued");
}

/** An amount filter in ten-thousandths of a major unit. Digits are moved, not multiplied. */
function scaledAmount(name: string, major: number | undefined): number | undefined {
  if (major === undefined) return undefined;
  // The shortest text that reads back as the same number, so 12.5 is "12.5".
  const [whole = "", fraction = ""] = String(major).split(".");
  const scaled = Number(whole + fraction.padEnd(MAX_MINOR_UNIT_DIGITS, "0"));
  if (
    !/^\d+(?:\.\d+)?$/.test(String(major)) ||
    fraction.length > MAX_MINOR_UNIT_DIGITS ||
    !Number.isSafeInteger(scaled)
  ) {
    throw new QueryError(
      `${name} must be an amount of zero or more with at most four decimal places, like 250 or 12.5`,
    );
  }
  return scaled;
}

/**
 * One page of transactions. Sorted by time, newest first, unless asked otherwise. Rows
 * with equal keys keep the order they were derived in. A rebuild can move a row's position
 * but not its id, so a cursor looks the position up again and stays good across collector
 * runs.
 */
export function listTransactions(db: Database, params: ListTransactionsParams): TransactionPage {
  const limit = params.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new QueryError(`limit must be a whole number from 1 to ${MAX_LIMIT}`);
  }
  for (const [name, value, allowed] of [
    ["sort_by", params.sortBy, ["date", "amount"]],
    ["sort_order", params.sortOrder, ["asc", "desc"]],
    ["type", params.type, ["debit", "credit"]],
  ] as const) {
    if (value !== undefined && !(allowed as readonly string[]).includes(value)) {
      throw new QueryError(`${name} must be one of: ${allowed.join(", ")}`);
    }
  }

  const cursor = params.cursor === undefined ? null : decodeCursor(params.cursor);
  if (
    cursor &&
    ((params.sortBy !== undefined && params.sortBy !== cursor.by) ||
      (params.sortOrder !== undefined && params.sortOrder !== cursor.order))
  ) {
    throw new QueryError(
      "cursor was issued for a different sort. Keep sort_by and sort_order the same on every page",
    );
  }
  const by = cursor?.by ?? params.sortBy ?? "date";
  const order = cursor?.order ?? params.sortOrder ?? "desc";

  const amount = scaledAmount("amount", params.amount);
  const min = scaledAmount("min_amount", params.minAmount);
  const max = scaledAmount("max_amount", params.maxAmount);
  if (amount !== undefined && (min !== undefined || max !== undefined)) {
    throw new QueryError("amount cannot be combined with min_amount or max_amount");
  }

  const where = new Where();
  where.dates(params.timezone, params.startDate, params.endDate);
  if (params.type !== undefined) where.add("direction = ?", params.type);
  where.oneOf("account_id", params.accountIds);
  where.oneOf("bank", params.banks);
  where.oneOf("kind", params.kinds);
  where.oneOf(
    "status",
    params.statuses && params.statuses.length > 0 ? params.statuses : DEFAULT_STATUSES,
  );
  if (amount !== undefined) where.add(`${SCALED_AMOUNT_SQL} = ?`, amount);
  if (min !== undefined) where.add(`${SCALED_AMOUNT_SQL} >= ?`, min);
  if (max !== undefined) where.add(`${SCALED_AMOUNT_SQL} <= ?`, max);
  const text = params.query?.trim();
  if (text) {
    const pattern = `%${text.replace(/[\\%_]/g, "\\$&")}%`;
    const columns = ["merchant", "counterparty", "statement_name", "shop", "note"];
    where.add(
      `(${columns.map((column) => `${column} LIKE ? ESCAPE '\\'`).join(" OR ")})`,
      ...columns.map(() => pattern),
    );
  }
  if (params.spendingOnly) where.add(SPENDING_SQL);
  if (params.cashFlowOnly) where.add(CASH_FLOW_SQL);
  if (params.currency !== undefined) where.add("currency = ?", params.currency);
  where.categories(params.categories);

  const key = SORT_KEYS[by];
  const descending = order === "desc";
  if (cursor) {
    where.add(
      `(${key}, position) ${descending ? "<" : ">"}
       (?, COALESCE((SELECT position FROM transactions WHERE id = ?), ?))`,
      cursor.key,
      cursor.id,
      cursor.position,
    );
  }
  const direction = descending ? "DESC" : "ASC";

  // One row more than asked for shows whether another page exists.
  const records = db
    .prepare<TransactionRecord & { sort_key: Binding }, Binding[]>(
      `SELECT ${TRANSACTION_COLUMNS}, ${key} AS sort_key FROM transactions${where.sql()}
       ORDER BY sort_key ${direction}, position ${direction} LIMIT ?`,
    )
    .all(...where.args, limit + 1);

  const page = records.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    records.length > limit && last
      ? encodeCursor({ by, order, key: last.sort_key, position: last.position, id: last.id })
      : null;
  return { transactions: page.map(transactionFromRecord), count: page.length, nextCursor };
}

// ---------------------------------------------------------------- get_transaction

export interface TransactionDetail extends Transaction {
  /**
   * The message the transaction was read from. Present only when asked for. Null for a
   * gap row, which has no message.
   */
  rawText?: string | null;
}

/**
 * One transaction by id, or null when there is none. The message text leaves the ledger
 * only when `includeText` is true.
 */
export function getTransaction(
  db: Database,
  id: string,
  opts: { includeText: boolean },
): TransactionDetail | null {
  return snapshot(db, () => {
    const record = db
      .query<TransactionRecord, [string]>(
        `SELECT ${TRANSACTION_COLUMNS} FROM transactions WHERE id = ?`,
      )
      .get(id);
    if (!record) return null;
    const transaction = transactionFromRecord(record);
    if (!opts.includeText) return transaction;
    const message =
      record.message_guid === null
        ? null
        : db
            .query<{ raw_text: string | null }, [string]>(
              "SELECT raw_text FROM messages WHERE guid = ?",
            )
            .get(record.message_guid);
    return { ...transaction, rawText: message?.raw_text ?? null };
  });
}

type NamedRow = Pick<
  Transaction,
  "id" | "merchant" | "counterparty" | "statementName" | "categoryId" | "categorySource"
>;

/** The names on every transaction and its category, for counting what a rule reaches. */
export function transactionNames(db: Database): NamedRow[] {
  return db
    .query<NamedRow, []>(
      `SELECT id, merchant, counterparty, statement_name AS statementName,
         category_id AS categoryId, category_source AS categorySource
       FROM transactions
       WHERE internal = 0 AND status NOT IN ('inferred', 'declined')`,
    )
    .all();
}

// ---------------------------------------------------------------- changes

export interface ListChangesParams {
  /** IANA zone the answer is written in. Another one makes a client start over. */
  timezone: string;
  /** `cursor` of the answer before. Without one, every transaction there is. */
  since?: string;
  /** 1 to 1000. Default 500. */
  limit?: number;
}

export interface ChangesPage {
  /** New or different, with every status. */
  transactions: Transaction[];
  /** Ids of transactions that are no longer there. */
  gone: string[];
  /** Pass as `since` next time, whether or not there is more now. */
  cursor: string;
  more: boolean;
}

const DEFAULT_CHANGES = 500;
export const MAX_CHANGES = 1000;
const CHANGES_CURSOR_VERSION = 1;

/** Where a client is, and what has to be the same for that to mean anything. */
const changesCursor = z.tuple([
  z.literal(CHANGES_CURSOR_VERSION),
  /** `ledger_id` */
  z.string(),
  /** The time zone the client's times are written in. */
  z.string(),
  /** The newest row of `change_marks`: its id and its mark. */
  z.number().int(),
  z.string(),
  /** The last `seq` the client has seen. */
  z.number().int().min(0),
]);
type ChangesCursor = z.infer<typeof changesCursor>;

const encodeChangesCursor = (cursor: ChangesCursor): string =>
  Buffer.from(JSON.stringify(cursor)).toString("base64url");

function decodeChangesCursor(text: string): ChangesCursor {
  try {
    return changesCursor.parse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
  } catch {
    throw new QueryError("since is not a cursor this server issued");
  }
}

/**
 * What changed after a cursor, oldest change first (SPEC 21.7). A transaction that changes
 * while a client is between pages moves to the end, so the client still gets to it.
 */
export function listChanges(db: Database, params: ListChangesParams): ChangesPage {
  const limit = params.limit ?? DEFAULT_CHANGES;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CHANGES) {
    throw new QueryError(`limit must be a whole number from 1 to ${MAX_CHANGES}`);
  }
  const since = params.since === undefined ? null : decodeChangesCursor(params.since);
  return snapshot(db, () => {
    const ledgerId = getMeta(db, "ledger_id");
    if (ledgerId === null) throw new Error("the ledger has no ledger_id");
    const newest =
      db.query<{ seq: number | null }, []>("SELECT MAX(seq) AS seq FROM changes").get()?.seq ?? 0;
    const head = db
      .query<{ id: number; mark: string }, []>(
        "SELECT * FROM change_marks ORDER BY id DESC LIMIT 1",
      )
      .get();
    if (head === null) throw new Error("the ledger has no change mark");
    const cursorAt = (seq: number) =>
      encodeChangesCursor([
        CHANGES_CURSOR_VERSION,
        ledgerId,
        params.timezone,
        head.id,
        head.mark,
        seq,
      ]);
    if (since) {
      const [, ledger, timezone, markId, mark] = since;
      const known = db
        .query("SELECT 1 FROM change_marks WHERE id = ? AND mark = ?")
        .get(markId, mark);
      if (ledger !== ledgerId || timezone !== params.timezone || known === null) {
        throw new CursorGoneError(
          "since is from another ledger, an older copy of it or another time zone. Start over " +
            "without it",
        );
      }
    }
    // One row more than asked for shows whether there is more.
    const records = db
      .query<TransactionRecord & { seq: number; transaction_id: string; gone: number }, number[]>(
        `SELECT seq, transaction_id, gone, ${TRANSACTION_COLUMNS}
         FROM changes LEFT JOIN transactions ON id = transaction_id
         WHERE seq > ?${since ? "" : " AND gone = 0"} ORDER BY seq LIMIT ?`,
      )
      .all(since?.[5] ?? 0, limit + 1);
    const page = records.slice(0, limit);
    const more = records.length > limit;
    return {
      transactions: page.filter((r) => r.gone === 0).map(transactionFromRecord),
      gone: page.filter((r) => r.gone !== 0).map((r) => r.transaction_id),
      cursor: cursorAt(more ? (page.at(-1)?.seq ?? newest) : newest),
      more,
    };
  });
}

// ---------------------------------------------------------------- get_spending_summary

export type SpendingGroupBy =
  "merchant" | "shop" | "category" | "account" | "day" | "month" | "kind";

export interface SpendingSummaryParams {
  /** IANA zone for the date filters and for `day` and `month` groups. */
  timezone: string;
  /** `YYYY-MM-DD`, inclusive. */
  startDate?: string;
  /** `YYYY-MM-DD`, exclusive. */
  endDate?: string;
  /** Default `merchant`. */
  groupBy?: SpendingGroupBy;
  accountIds?: string[];
}

export interface SpendingGroup {
  /**
   * `merchant`: the merchant, or the counterparty where there is no merchant.
   * `shop`: the same with every branch of a shop on the shared list under one name.
   * `category`: the category id. `account`: the account id. `day`: `YYYY-MM-DD`. `month`: `YYYY-MM`. `kind`: the kind.
   * Null gathers the rows that have no such value.
   */
  key: string | null;
  amountMinor: number;
  count: number;
}

export interface CurrencySpending {
  currency: string;
  totalMinor: number;
  count: number;
  /** `day` and `month` groups in date order. Other groups largest first. */
  groups: SpendingGroup[];
}

export interface SpendingSummary {
  groupBy: SpendingGroupBy;
  /** One entry per currency spent in, busiest first. Amounts are never added across them. */
  currencies: CurrencySpending[];
}

const GROUP_BYS: readonly SpendingGroupBy[] = [
  "merchant",
  "shop",
  "category",
  "account",
  "day",
  "month",
  "kind",
];

/** Spending by the rule of SPEC 10.4, totalled and grouped within each currency. */
export function spendingSummary(db: Database, params: SpendingSummaryParams): SpendingSummary {
  const groupBy = params.groupBy ?? "merchant";
  if (!GROUP_BYS.includes(groupBy)) {
    throw new QueryError(`group_by must be one of: ${GROUP_BYS.join(", ")}`);
  }
  const where = new Where();
  where.add(SPENDING_SQL);
  where.dates(params.timezone, params.startDate, params.endDate);
  where.oneOf("account_id", params.accountIds);

  interface Row {
    currency: string;
    amount_minor: number | null;
    merchant: string | null;
    counterparty: string | null;
    account_id: string | null;
    kind: string;
    occurred_at: string;
    category_id: string | null;
    shop: string | null;
  }
  const rows = db
    .prepare<Row, Binding[]>(
      `SELECT currency, amount_minor, merchant, counterparty, account_id, kind, occurred_at,
              category_id, shop
       FROM transactions${where.sql()}`,
    )
    .all(...where.args);

  // Grouped here and not in SQL, because SQLite cannot turn an instant into a calendar
  // day in a named zone.
  const keyOf = (row: Row): string | null => {
    switch (groupBy) {
      case "merchant":
        return row.merchant ?? row.counterparty;
      case "shop":
        return row.shop ?? row.merchant ?? row.counterparty;
      case "category":
        return row.category_id;
      case "account":
        return row.account_id;
      case "kind":
        return row.kind;
      case "day":
        return localDay(row.occurred_at, params.timezone);
      case "month":
        return localDay(row.occurred_at, params.timezone).slice(0, 7);
    }
  };

  const byCurrency = new Map<
    string,
    { total: number; count: number; groups: Map<string | null, SpendingGroup> }
  >();
  for (const row of rows) {
    let entry = byCurrency.get(row.currency);
    if (!entry) {
      entry = { total: 0, count: 0, groups: new Map() };
      byCurrency.set(row.currency, entry);
    }
    const key = keyOf(row);
    let group = entry.groups.get(key);
    if (!group) {
      group = { key, amountMinor: 0, count: 0 };
      entry.groups.set(key, group);
    }
    const amount = row.amount_minor ?? 0;
    entry.total += amount;
    entry.count += 1;
    group.amountMinor += amount;
    group.count += 1;
  }

  const byDate = groupBy === "day" || groupBy === "month";
  const compareKeys = (a: SpendingGroup, b: SpendingGroup): number =>
    (a.key ?? "") < (b.key ?? "") ? -1 : (a.key ?? "") > (b.key ?? "") ? 1 : 0;
  const currencies = [...byCurrency.entries()]
    .map(([currency, entry]) => ({
      currency,
      totalMinor: entry.total,
      count: entry.count,
      groups: [...entry.groups.values()].sort((a, b) =>
        byDate ? compareKeys(a, b) : b.amountMinor - a.amountMinor || compareKeys(a, b),
      ),
    }))
    .sort((a, b) => b.count - a.count || (a.currency < b.currency ? -1 : 1));
  return { groupBy, currencies };
}

export interface CashFlowMonth {
  month: string;
  incomingMinor: number;
  incomingCount: number;
  outgoingMinor: number;
  outgoingCount: number;
}

/** Group in the configured time zone. Never add amounts in different currencies. */
export function cashFlow(db: Database, params: Omit<SpendingSummaryParams, "groupBy">) {
  const where = new Where();
  where.add(CASH_FLOW_SQL);
  where.dates(params.timezone, params.startDate, params.endDate);
  where.oneOf("account_id", params.accountIds);

  interface Row {
    occurred_at: string;
    currency: string;
    direction: Direction;
    amount_minor: number | null;
  }
  const rows = db.prepare<Row, Binding[]>(
    `SELECT occurred_at, currency, direction, amount_minor FROM transactions${where.sql()}`,
  );
  const totals = new Map<string, { count: number; months: Map<string, CashFlowMonth> }>();
  for (const row of rows.iterate(...where.args)) {
    let entry = totals.get(row.currency);
    if (!entry) {
      entry = { count: 0, months: new Map() };
      totals.set(row.currency, entry);
    }
    entry.count++;
    const month = localDay(row.occurred_at, params.timezone).slice(0, 7);
    let bucket = entry.months.get(month);
    if (!bucket) {
      bucket = { month, incomingMinor: 0, incomingCount: 0, outgoingMinor: 0, outgoingCount: 0 };
      entry.months.set(month, bucket);
    }
    if (row.direction === "credit") {
      bucket.incomingMinor += row.amount_minor ?? 0;
      bucket.incomingCount++;
    } else {
      bucket.outgoingMinor += row.amount_minor ?? 0;
      bucket.outgoingCount++;
    }
  }
  return [...totals.entries()]
    .sort(([a, x], [b, y]) => y.count - x.count || a.localeCompare(b))
    .map(([currency, { months }]) => ({
      currency,
      months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
    }));
}

function localDay(utcIso: string, timezone: string): string {
  try {
    return localDate(utcIso, timezone);
  } catch (error) {
    if (error instanceof RangeError) throw new QueryError(`unknown timezone "${timezone}"`);
    throw error;
  }
}

// ---------------------------------------------------------------- get_balance_history

export interface BalanceHistoryParams {
  accountId: string;
  /** IANA zone that `startDate` and `endDate` are read in. */
  timezone: string;
  /** `YYYY-MM-DD`, inclusive. */
  startDate?: string;
  /** `YYYY-MM-DD`, exclusive. */
  endDate?: string;
}

export interface BalancePoint {
  /** UTC ISO time of the transaction. */
  at: string;
  /** Balance after it. Available credit for a credit card account. */
  balanceMinor: number;
  transactionId: string;
}

export interface BalanceHistory {
  accountId: string;
  currency: string;
  /** Oldest first. */
  points: BalancePoint[];
}

/**
 * The balance after each transaction on the account that carried one, oldest first. A
 * balance in another currency than the account's is left out, since it cannot be compared.
 * Null when the ledger has no such account.
 */
export function balanceHistory(db: Database, params: BalanceHistoryParams): BalanceHistory | null {
  const where = new Where();
  where.add("account_id = ?", params.accountId);
  where.dates(params.timezone, params.startDate, params.endDate);
  return snapshot(db, () => {
    const account = db
      .query<{ currency: string }, [string]>("SELECT currency FROM accounts WHERE id = ?")
      .get(params.accountId);
    if (!account) return null;
    where.add("balance_currency = ?", account.currency);
    const points = db
      .prepare<{ id: string; occurred_at: string; balance_minor: number }, Binding[]>(
        `SELECT id, occurred_at, balance_minor FROM transactions${where.sql()}
         ORDER BY occurred_at, position`,
      )
      .all(...where.args)
      .map((r) => ({ at: r.occurred_at, balanceMinor: r.balance_minor, transactionId: r.id }));
    return { accountId: params.accountId, currency: account.currency, points };
  });
}

// ---------------------------------------------------------------- net worth

export interface NetWorth {
  currency: string;
  balancesMinor: number | null;
  cardDebtMinor: number | null;
  netWorthMinor: number | null;
  /** The newest balance in the report, in UTC. */
  asOf: string | null;
  /** The last report on each local day, oldest first. */
  history: { at: string; netWorthMinor: number }[];
}

/** Count each credit limit once, including when its holder has been removed. */
export function netWorth(db: Database, timezone: string): NetWorth[] {
  return snapshot(db, () => {
    const reports: NetWorth[] = [];
    for (const [currency, accounts] of Map.groupBy(listAccounts(db), (a) => a.currency)) {
      const sources = new Map(accounts.map((a) => [a.limitId ?? a.id, a]));
      let balancesMinor: number | null = 0;
      let cardDebtMinor: number | null = 0;
      let asOf: string | null = null;
      for (const a of sources.values()) {
        if (a.balanceAt && (!asOf || a.balanceAt > asOf)) asOf = a.balanceAt;
        if (a.kind === "deposit") {
          if (a.balanceMinor === null) balancesMinor = null;
          else if (balancesMinor !== null) balancesMinor += a.balanceMinor;
        } else {
          if (a.outstandingMinor === null) cardDebtMinor = null;
          else if (cardDebtMinor !== null) cardDebtMinor += a.outstandingMinor;
        }
      }
      const netWorthMinor =
        balancesMinor === null || cardDebtMinor === null ? null : balancesMinor - cardDebtMinor;
      reports.push({
        currency,
        balancesMinor,
        cardDebtMinor,
        netWorthMinor,
        asOf,
        history: netWorthMinor === null ? [] : worthHistory(db, timezone, currency, accounts),
      });
    }
    return reports.sort(
      (a, b) => (b.asOf ?? "").localeCompare(a.asOf ?? "") || a.currency.localeCompare(b.currency),
    );
  });
}

function worthHistory(
  db: Database,
  timezone: string,
  currency: string,
  accounts: readonly Account[],
) {
  // Use the account itself for the final report. The card that supplied that
  // balance might no longer have its transactions in the ledger (SPEC 22).
  // Only the current credit limit is known, so apply it throughout.
  const rows = db.query<{ source: string; at: string; value: number }, [string]>(
    `WITH sources AS (
       SELECT id, COALESCE(limit_id, id) AS source, currency, balance_at, balance_minor,
              CASE WHEN kind = 'credit_card' THEN credit_limit_minor ELSE 0 END AS ceiling
       FROM accounts WHERE currency = ?
     )
     SELECT a.source, t.occurred_at AS at, t.balance_minor - a.ceiling AS value, t.position
     FROM transactions t JOIN sources a ON t.account_id = a.id
     WHERE t.balance_currency = a.currency AND t.balance_minor IS NOT NULL
       AND t.status != 'declined' AND t.occurred_at < a.balance_at
     UNION ALL
     SELECT DISTINCT source, balance_at, balance_minor - ceiling, 0
     FROM sources WHERE balance_at IS NOT NULL
     ORDER BY at, position`,
  );
  // Each credit limit joins on its first report. Only deposits gate the start of history.
  const pendingDeposits = new Set(accounts.filter((a) => a.kind === "deposit").map((a) => a.id));
  const latest = new Map<string, number>();
  const days = new Map<string, { at: string; netWorthMinor: number }>();
  let netWorthMinor = 0;
  for (const { source, at, value } of rows.iterate(currency)) {
    netWorthMinor += value - (latest.get(source) ?? 0);
    latest.set(source, value);
    pendingDeposits.delete(source);
    if (pendingDeposits.size === 0) days.set(localDay(at, timezone), { at, netWorthMinor });
  }
  return [...days.values()];
}

// ---------------------------------------------------------------- get_status

export interface RunRow {
  id: number;
  startedAt: string;
  /** Null while the run is going, or when it died before it could finish its row. */
  finishedAt: string | null;
  /** Null until the run finishes. */
  ok: boolean | null;
  /** Error name when `ok` is false. */
  error: string | null;
  seen: number;
  matched: number;
  ignored: number;
  unmatched: number;
  rejected: number;
}

export interface LedgerStatus {
  /** When the newest message of any outcome arrived. Null for an empty ledger. */
  lastMessageAt: string | null;
  /** The most recent collector run. Null when none has run. */
  lastRun: RunRow | null;
  /** Messages in the ingest log, by outcome. */
  messages: Record<Outcome, number>;
  /** Distinct wordings among unmatched messages. */
  unknownShapes: number;
  accounts: number;
  /** Every derived row, gap rows included. */
  transactions: number;
  transactionsWithoutAccount: number;
  gaps: number;
  /** What each imported statement covers, by account and then by date. */
  statements: { accountId: string; startsOn: string; endsOn: string }[];
}

/**
 * What the ledger's tables say about its own state. The packs the collector loaded are
 * under the `packs` key of `meta`, and the caller adds them.
 */
export function ledgerStatus(db: Database): LedgerStatus {
  return snapshot(db, () => {
    const messages: Record<Outcome, number> = { matched: 0, ignored: 0, unmatched: 0, rejected: 0 };
    for (const row of db
      .query<{ outcome: Outcome; n: number }, []>(
        "SELECT outcome, COUNT(*) AS n FROM messages GROUP BY outcome",
      )
      .all()) {
      messages[row.outcome] = row.n;
    }
    const log = db
      .query<{ last_at: string | null; shapes: number }, []>(
        `SELECT MAX(received_at) AS last_at,
                COUNT(DISTINCT CASE WHEN outcome = 'unmatched' THEN shape_hash END) AS shapes
         FROM messages`,
      )
      .get();
    const derived = db
      .query<{ total: number; orphans: number | null; gaps: number | null }, []>(
        `SELECT COUNT(*) AS total, SUM(account_id IS NULL) AS orphans, SUM(kind = 'gap') AS gaps
         FROM transactions`,
      )
      .get();
    const accounts = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM accounts").get();
    const statements = db
      .query<{ accountId: string; startsOn: string; endsOn: string }, []>(
        `SELECT account_id AS accountId, starts_on AS startsOn, ends_on AS endsOn
         FROM statements WHERE account_id NOT IN (SELECT id FROM removed)
         ORDER BY account_id, starts_on, imported_at`,
      )
      .all();
    const run = db
      .query<RunRecord, []>(
        `SELECT id, started_at, finished_at, ok, error, seen, matched, ignored, unmatched, rejected
         FROM runs ORDER BY id DESC LIMIT 1`,
      )
      .get();
    return {
      lastMessageAt: log?.last_at ?? null,
      lastRun: run
        ? {
            id: run.id,
            startedAt: run.started_at,
            finishedAt: run.finished_at,
            ok: run.ok === null ? null : run.ok !== 0,
            error: run.error,
            seen: run.seen,
            matched: run.matched,
            ignored: run.ignored,
            unmatched: run.unmatched,
            rejected: run.rejected,
          }
        : null,
      messages,
      unknownShapes: log?.shapes ?? 0,
      accounts: accounts?.n ?? 0,
      transactions: derived?.total ?? 0,
      transactionsWithoutAccount: derived?.orphans ?? 0,
      gaps: derived?.gaps ?? 0,
      statements,
    };
  });
}
