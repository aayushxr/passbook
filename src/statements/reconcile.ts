// Lays imported statements over the transactions the texts gave (SPEC 18.3, 18.4). A pure
// function that runs on every rebuild, so undoing an import is only deleting its rows.

import { markInternal } from "../derive/internal.ts";
import { splitId } from "../derive/rows.ts";
import { sha256 } from "../text.ts";
import { localDate, startOfDayUtc } from "../time.ts";
import type {
  Account,
  DeriveOutput,
  EventKind,
  ExplainedGaps,
  Statement,
  StatementLine,
  Transaction,
} from "../types.ts";

const DAY_MS = 86_400_000;
/** A line is posted from one day before its text to seven days after. */
const EARLIEST = -1;
const LATEST = 7;
const SAME_TIME_MS = 2 * 60_000;
const ESTIMATE_PERCENT = 5;
/** Two statements with equal balances at their ends join up when they are this close. */
const JOIN_DAYS = 31;

/** Kinds where the other side is a shop. For the rest it is a person or an employer. */
export const AT_A_SHOP: ReadonlySet<EventKind> = new Set(["purchase", "cash_withdrawal", "refund"]);

/** What became of one line of a statement. */
export interface LineResult {
  line: StatementLine;
  /** The transaction that now holds it: a text's, or a row of its own. */
  transaction: Transaction;
  matched: boolean;
  /** Ids of the texts it could be, when that is unclear and nobody has said. */
  options: string[];
}

export interface Reconciled {
  output: DeriveOutput;
  /** For each statement id, its lines in order. */
  results: Map<string, LineResult[]>;
}

/** One line, however many statements have it. */
interface Entry {
  key: string;
  line: StatementLine;
  /** `postedOn` as a count of days. */
  dayNumber: number;
  signed: number;
  currency: string;
  /** Undefined when the user has not said anything. */
  pick: string | null | undefined;
  text: Text | null;
  options: Text[];
}

interface Text {
  tx: Transaction;
  day: string;
  dayNumber: number;
  ms: number;
  signed: number;
  entry: Entry | null;
}

const dayNumber = (date: string): number => Date.parse(date) / DAY_MS;

export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * A key for each line of one statement. Two lines can agree on the day, amount and balance
 * when money came back in between, so each repeat is counted.
 */
export function lineKeys(lines: StatementLine[]): string[] {
  const seen = new Map<string, number>();
  return lines.map(({ postedOn, amountMinor, balanceMinor }) => {
    const key = `${postedOn}|${amountMinor}|${balanceMinor}`;
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    return `${key}|${nth}`;
  });
}

// ---------------------------------------------------------------- names

const words = (name: string): string[] =>
  name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3);

/**
 * Whether two names look like one shop or person. A bank cuts names short and adds the town,
 * so it compares how they begin, never a later word they share, such as "Doha".
 */
export function similarNames(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  const squash = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const [x, y] = [squash(a), squash(b)];
  const shorter = Math.min(x.length, y.length);
  if (shorter < 3) return x !== "" && x === y;
  const start = Math.min(6, shorter);
  if (x.slice(0, start) === y.slice(0, start)) return true;
  const [first, second] = [words(a), words(b)];
  return (
    (first[0] !== undefined && first[0].length >= 4 && second.includes(first[0])) ||
    (second[0] !== undefined && second[0].length >= 4 && first.includes(second[0]))
  );
}

const nameOf = (tx: Transaction): string | null => tx.merchant ?? tx.counterparty;

// ---------------------------------------------------------------- matching

const inWindow = (entry: Entry, text: Text): boolean => {
  const days = entry.dayNumber - text.dayNumber;
  return days >= EARLIEST && days <= LATEST;
};

/** The same money, in the account's currency or in the one of the purchase. */
function sameAmount(entry: Entry, { tx, signed }: Text): boolean {
  if (Math.sign(entry.signed) !== Math.sign(signed)) return false;
  if (tx.currency === entry.currency) return signed === entry.signed;
  const { foreignCurrency, foreignAmountMinor } = entry.line;
  return tx.currency === foreignCurrency && tx.amountMinor === foreignAmountMinor;
}

const sameTime = ({ line }: Entry, { ms }: Text): boolean =>
  line.occurredAt !== null && Math.abs(Date.parse(line.occurredAt) - ms) <= SAME_TIME_MS;

const sameDay = ({ line }: Entry, { day }: Text): boolean => line.purchasedOn === day;
const sameName = ({ line }: Entry, { tx }: Text): boolean => similarNames(line.name, nameOf(tx));

/** A bank marks an amount that is not final as approximate, or the purchase as pending. */
const closeEstimate = (entry: Entry, { tx, signed }: Text): boolean =>
  (tx.approximate || tx.status === "pending") &&
  tx.currency === entry.currency &&
  Math.sign(entry.signed) === Math.sign(signed) &&
  Math.abs(entry.signed - signed) * 100 <= ESTIMATE_PERCENT * Math.abs(signed);

interface Rule {
  fits(entry: Entry, text: Text): boolean;
  /** Pairs in order even when several lines fit several texts. */
  certain: boolean;
  /** The last word on these lines: what is still unclear goes to the user. */
  ask: boolean;
}

/** Strongest first. A line or a text that one rule pairs is out of reach of the next. */
const RULES: Rule[] = [
  { fits: (e, t) => sameAmount(e, t) && sameTime(e, t), certain: true, ask: false },
  {
    fits: (e, t) => sameAmount(e, t) && sameName(e, t) && sameDay(e, t),
    certain: true,
    ask: false,
  },
  { fits: (e, t) => sameAmount(e, t) && sameName(e, t), certain: true, ask: false },
  { fits: (e, t) => sameAmount(e, t) && sameDay(e, t), certain: false, ask: false },
  { fits: sameAmount, certain: false, ask: true },
  { fits: (e, t) => closeEstimate(e, t) && sameName(e, t), certain: false, ask: true },
];

const allAlike = <T>(items: T[], keyOf: (item: T) => string): boolean =>
  new Set(items.map(keyOf)).size <= 1;

/** Whether swapping any of these for another would change nothing the user could see. */
function interchangeable(entries: Entry[], texts: Text[]): boolean {
  return (
    allAlike(entries, ({ signed, line }) => `${signed}|${line.kind}|${line.name}`) &&
    allAlike(texts, ({ signed, tx }) => `${signed}|${tx.currency}|${tx.kind}|${nameOf(tx)}`)
  );
}

/** Splits the lines and texts into groups with no fit between one group and another. */
function groups(entries: Entry[], texts: Text[], fits: (e: Entry, t: Text) => boolean) {
  const left = new Set(entries);
  const found: { entries: Entry[]; texts: Text[] }[] = [];
  for (const start of entries) {
    if (!left.delete(start)) continue;
    const group = { entries: [start], texts: new Set<Text>() };
    for (const entry of group.entries) {
      for (const text of texts) {
        if (group.texts.has(text) || !fits(entry, text)) continue;
        group.texts.add(text);
        for (const other of left) {
          if (!fits(other, text)) continue;
          left.delete(other);
          group.entries.push(other);
        }
      }
    }
    if (group.texts.size > 0) found.push({ entries: group.entries, texts: [...group.texts] });
  }
  return found;
}

const pair = (entry: Entry, text: Text): void => {
  entry.text = text;
  text.entry = entry;
};

function match(entries: Entry[], texts: Text[]): void {
  // What the user said comes before any rule.
  const byId = new Map(texts.map((text) => [text.tx.id, text]));
  for (const entry of entries) {
    const text = typeof entry.pick === "string" ? byId.get(entry.pick) : undefined;
    if (text && text.entry === null) pair(entry, text);
  }
  const asked = new Set<Entry>();
  for (const rule of RULES) {
    const free = entries.filter((e) => e.text === null && e.pick !== null && !asked.has(e));
    const freeTexts = texts.filter((t) => t.entry === null);
    const fits = (e: Entry, t: Text) => inWindow(e, t) && rule.fits(e, t);
    for (const group of groups(free, freeTexts, fits)) {
      const single = group.entries.length === 1 && group.texts.length === 1;
      if (single || rule.certain || interchangeable(group.entries, group.texts)) {
        group.entries.sort((a, b) => entries.indexOf(a) - entries.indexOf(b));
        group.texts.sort((a, b) => a.ms - b.ms);
        for (const entry of group.entries) {
          const text = group.texts.find((t) => t.entry === null && fits(entry, t));
          if (text) pair(entry, text);
        }
      } else if (rule.ask) {
        for (const entry of group.entries) {
          asked.add(entry);
          entry.options = group.texts.filter((text) => fits(entry, text));
        }
      }
    }
  }
  // A later rule may have settled a text that was an option before.
  for (const entry of entries) entry.options = entry.options.filter((t) => t.entry === null);
}

// ---------------------------------------------------------------- coverage

export interface Span {
  from: string;
  to: string;
}

/**
 * The stretches the statements cover without a hole. Two that do not touch still join when
 * one ends on the balance the next begins with: nothing can have happened in between.
 */
export function coverage(statements: Statement[]): Span[] {
  const spans: (Span & { closing: number })[] = [];
  for (const s of [...statements].sort((a, b) => (a.startsOn < b.startsOn ? -1 : 1))) {
    const last = spans.at(-1);
    const joins =
      last !== undefined &&
      (s.startsOn <= last.to ||
        (s.openingMinor === last.closing &&
          dayNumber(s.startsOn) - dayNumber(last.to) <= JOIN_DAYS));
    if (!last || !joins) {
      spans.push({ from: s.startsOn, to: s.endsOn, closing: s.closingMinor });
    } else if (s.endsOn >= last.to) {
      last.to = s.endsOn;
      last.closing = s.closingMinor;
    }
  }
  return spans.map(({ from, to }) => ({ from, to }));
}

const covers = (spans: Span[], from: string, to: string): boolean =>
  spans.some((span) => from >= span.from && to <= span.to);

// ---------------------------------------------------------------- rows

function statementRow(
  entry: Entry,
  accountId: string,
  bank: string,
  timezone: string,
): Transaction {
  const { line } = entry;
  const shop = AT_A_SHOP.has(line.kind);
  return {
    id: `st_${sha256(`${accountId}|${entry.key}`).slice(0, 16)}`,
    messageGuid: null,
    bank,
    accountId,
    cardId: null,
    kind: line.kind,
    direction: line.amountMinor < 0 ? "debit" : "credit",
    status: "posted",
    amountMinor: Math.abs(line.amountMinor),
    currency: entry.currency,
    approximate: false,
    merchant: shop ? line.name : null,
    counterparty: shop ? null : line.name,
    // A text gives what is available and a statement what is posted. The two do not mix.
    balanceMinor: null,
    balanceCurrency: null,
    reference: line.reference,
    occurredAt: line.occurredAt ?? startOfDayUtc(line.purchasedOn ?? line.postedOn, timezone),
    valueDate: null,
    templateId: null,
    accountResolution: "statement",
    internal: false,
    windowStart: null,
    source: "statement",
    postedOn: line.postedOn,
    textAmountMinor: null,
    textCurrency: null,
    foreignAmountMinor: line.foreignAmountMinor,
    foreignCurrency: line.foreignCurrency,
    statementName: line.name,
    possibleDuplicate: entry.options.length > 0,
    addedMinor: null,
    feeId: null,
    feeMinor: null,
    feeOf: null,
    categoryId: null,
    categorySource: null,
    shop: null,
    note: null,
    excluded: false,
  };
}

/** The statement has the last word on the amount and the status, the text on the time. */
function settle(tx: Transaction, entry: Entry): void {
  const { line } = entry;
  const amount = Math.abs(line.amountMinor);
  if (tx.amountMinor !== amount || tx.currency !== entry.currency) {
    tx.textAmountMinor = tx.amountMinor;
    tx.textCurrency = tx.currency;
  }
  tx.amountMinor = amount;
  tx.currency = entry.currency;
  tx.approximate = false;
  tx.status = "posted";
  tx.source = "both";
  tx.postedOn = line.postedOn;
  tx.foreignAmountMinor = line.foreignAmountMinor;
  tx.foreignCurrency = line.foreignCurrency;
  tx.statementName = line.name;
  tx.reference ??= line.reference;
  // Some texts say only that money moved. The statement knows what for.
  if (tx.kind === "debit" || tx.kind === "credit") tx.kind = line.kind;
  if (nameOf(tx) === null) {
    if (AT_A_SHOP.has(tx.kind as EventKind)) tx.merchant = line.name;
    else tx.counterparty = line.name;
  }
}

/** The lines of all the statements of one account, each once, in the order they were posted. */
function mergeLines(statements: Statement[]): Map<string, Entry> {
  const merged = new Map<string, Entry>();
  for (const { lines, currency, picks } of statements) {
    const keys = lineKeys(lines);
    for (const [i, line] of lines.entries()) {
      const key = keys[i] ?? "";
      let entry = merged.get(key);
      if (!entry) {
        entry = {
          key,
          line,
          dayNumber: dayNumber(line.postedOn),
          signed: line.amountMinor,
          currency,
          pick: undefined,
          text: null,
          options: [],
        };
        merged.set(key, entry);
      }
      if (picks.has(i)) entry.pick = picks.get(i);
    }
  }
  const inOrder = [...merged].sort(([, a], [, b]) =>
    a.line.postedOn < b.line.postedOn ? -1 : a.line.postedOn > b.line.postedOn ? 1 : 0,
  );
  return new Map(inOrder);
}

/** An account only its statements know, as when its bank's messages are left out by config. */
function bareAccount(id: string, statement: Statement, at: string): Account {
  return {
    id,
    ...splitId(id, statement.bank),
    kind: "deposit",
    currency: statement.currency,
    nickname: null,
    creditLimitMinor: null,
    limitId: null,
    balanceMinor: null,
    balanceAt: null,
    firstSeenAt: at,
    lastSeenAt: at,
  };
}

/**
 * The derived rows with the statements applied. `derived` is not changed. With no statements
 * the output is the same as the input.
 */
export function reconcile(
  derived: DeriveOutput,
  statements: Statement[],
  timezone: string,
  explained?: ExplainedGaps,
): Reconciled {
  const results: Reconciled["results"] = new Map();
  if (statements.length === 0) return { output: derived, results };

  let transactions = derived.transactions.map((tx) => ({ ...tx, internal: false }));
  const accounts = new Map(derived.accounts.map((account) => [account.id, { ...account }]));
  const added: Transaction[] = [];
  /** Rows whose time is no better than a day, and the days they can have happened in. */
  const spans = new Map<Transaction, { start: number; end: number }>();

  const byAccount = Map.groupBy(statements, (statement) => statement.accountId);
  for (const [accountId, own] of byAccount) {
    own.sort((a, b) => (a.startsOn < b.startsOn ? -1 : a.startsOn > b.startsOn ? 1 : 0));
    const entries = mergeLines(own);
    const covered = coverage(own);
    const texts: Text[] = [];
    for (const tx of transactions) {
      if (tx.accountId !== accountId || tx.status === "inferred" || tx.status === "declined")
        continue;
      if (tx.amountMinor === null) continue;
      const day = localDate(tx.occurredAt, timezone);
      texts.push({
        tx,
        day,
        dayNumber: dayNumber(day),
        ms: Date.parse(tx.occurredAt),
        signed: tx.direction === "debit" ? -tx.amountMinor : tx.amountMinor,
        entry: null,
      });
    }
    match([...entries.values()], texts);

    const rows = new Map<string, LineResult>();
    const unclear = new Set<Text>();
    for (const [key, entry] of entries) {
      const { line, text } = entry;
      let transaction: Transaction;
      if (text) {
        transaction = text.tx;
        settle(transaction, entry);
      } else {
        transaction = statementRow(entry, accountId, own[0]?.bank ?? "", timezone);
        for (const option of entry.options) unclear.add(option);
        added.push(transaction);
        if (line.occurredAt === null) {
          spans.set(transaction, {
            start: Date.parse(startOfDayUtc(addDays(line.postedOn, -1), timezone)),
            end: Date.parse(startOfDayUtc(addDays(line.postedOn, 1), timezone)) - 1,
          });
        }
      }
      const options = text ? [] : entry.options.map(({ tx }) => tx.id);
      rows.set(key, { line, transaction, matched: text !== null, options });
    }
    for (const text of texts) {
      if (text.entry) continue;
      if (unclear.has(text)) text.tx.possibleDuplicate = true;
      // Every day its line could have been posted on is covered, and it is on none of them.
      else if (covers(covered, addDays(text.day, EARLIEST), addDays(text.day, LATEST))) {
        text.tx.status = "not_on_statement";
      }
    }
    transactions = transactions.filter(
      (tx) =>
        tx.status !== "inferred" ||
        tx.accountId !== accountId ||
        !covers(
          covered,
          localDate(tx.windowStart ?? tx.occurredAt, timezone),
          localDate(tx.occurredAt, timezone),
        ),
    );
    for (const statement of own) {
      const lines = lineKeys(statement.lines).flatMap((key) => rows.get(key) ?? []);
      results.set(statement.id, lines);
      for (const { transaction } of lines) {
        const at = transaction.occurredAt;
        const account = accounts.get(accountId) ?? bareAccount(accountId, statement, at);
        accounts.set(accountId, account);
        if (at < account.firstSeenAt) account.firstSeenAt = at;
        if (at > account.lastSeenAt) account.lastSeenAt = at;
      }
    }
  }

  // The texts keep the order the balances put them in. Each new row goes in by its time.
  added.sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : 0));
  const merged: Transaction[] = [];
  let next = 0;
  for (const tx of transactions) {
    for (let row = added[next]; row && row.occurredAt < tx.occurredAt; row = added[++next]) {
      merged.push(row);
    }
    merged.push(tx);
  }
  merged.push(...added.slice(next));
  markInternal(merged, (id) => accounts.get(id)?.kind === "credit_card", explained, spans);

  return {
    output: {
      accounts: [...accounts.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      cards: derived.cards,
      transactions: merged,
    },
    results,
  };
}
