// Reads the `statements` part of a pack file: where a bank's statement keeps things (SPEC 18.2).

import type {
  AccountKind,
  EventKind,
  StatementColumns,
  StatementLayout,
  StatementLineType,
  StatementSummary,
} from "../types.ts";
import { parseDateFormat } from "./dates.ts";
import { isMapping, type Mapping } from "./mapping.ts";

type Fail = (problem: string) => never;

const LAYOUT_KEYS = [
  "id",
  "account_kind",
  "date",
  "columns",
  "summary",
  "opening",
  "closing",
  "currencies",
  "lines",
];
const COLUMN_KEYS: (keyof StatementColumns)[] = [
  "date",
  "description",
  "debit",
  "credit",
  "balance",
];
const SUMMARY_KEYS: (keyof StatementSummary)[] = [
  "account",
  "currency",
  "debit",
  "credit",
  "opening",
  "closing",
];
const LINE_KEYS = ["type", "kind", "details"];
const ACCOUNT_KINDS: AccountKind[] = ["deposit", "credit_card"];

/** The values a `details` pattern can name. */
export const DETAIL_GROUPS = [
  "name",
  "reference",
  "day",
  "month",
  "year",
  "hour",
  "minute",
  "currency",
  "amount",
] as const;

function checkKeys(mapping: Mapping, known: readonly string[], fail: Fail): void {
  for (const key of Object.keys(mapping)) {
    if (!known.includes(key)) fail(`unknown key ${key}; the keys are ${known.join(", ")}`);
  }
}

function text(mapping: Mapping, key: string, fail: Fail): string {
  const value = mapping[key];
  if (typeof value !== "string" || value.trim() === "") return fail(`${key} must be text`);
  return value.trim();
}

/** A mapping with exactly these keys, each of them text. */
function texts<K extends string>(
  value: unknown,
  keys: readonly K[],
  fail: Fail,
): Record<K, string> {
  if (!isMapping(value)) return fail(`must be a mapping with ${keys.join(", ")}`);
  checkKeys(value, keys, fail);
  return Object.fromEntries(keys.map((key) => [key, text(value, key, fail)])) as Record<K, string>;
}

function parsePattern(source: unknown, fail: Fail): RegExp {
  if (typeof source !== "string") return fail("details must be a list of patterns, as text");
  let pattern: RegExp;
  try {
    pattern = new RegExp(source.trim(), "u");
  } catch (error) {
    return fail(`details: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const [, group = ""] of source.matchAll(/\(\?<([A-Za-z_]\w*)>/g)) {
    if (!(DETAIL_GROUPS as readonly string[]).includes(group)) {
      fail(`details: unknown group ${group}; the groups are ${DETAIL_GROUPS.join(", ")}`);
    }
  }
  return pattern;
}

function parseLine(entry: unknown, kinds: readonly EventKind[], fail: Fail): StatementLineType {
  if (!isMapping(entry)) return fail("each line must be a mapping with type and kind");
  const type = text(entry, "type", (problem) => fail(`line: ${problem}`));
  const failLine: Fail = (problem) => fail(`line ${type}: ${problem}`);
  checkKeys(entry, LINE_KEYS, failLine);
  const kind = kinds.find((candidate) => candidate === entry.kind);
  if (kind === undefined) return failLine(`kind must be one of ${kinds.join(", ")}`);
  const details = entry.details ?? [];
  if (!Array.isArray(details)) return failLine("details must be a list of patterns");
  return { type, kind, details: details.map((source) => parsePattern(source, failLine)) };
}

function parseLayout(entry: unknown, kinds: readonly EventKind[], fail: Fail): StatementLayout {
  if (!isMapping(entry)) return fail(`must be a mapping with ${LAYOUT_KEYS.join(", ")}`);
  checkKeys(entry, LAYOUT_KEYS, fail);
  const accountKind = ACCOUNT_KINDS.find((kind) => kind === entry.account_kind);
  if (accountKind === undefined) {
    return fail(`account_kind must be one of ${ACCOUNT_KINDS.join(", ")}`);
  }
  const date = text(entry, "date", fail);
  try {
    if (parseDateFormat(date).hasTime) fail("date must be a date with no time");
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const { currencies, lines } = entry;
  if (!isMapping(currencies) || Object.keys(currencies).length === 0) {
    return fail("currencies must map what the bank prints to a currency code");
  }
  const codes: Record<string, string> = {};
  for (const [name, code] of Object.entries(currencies)) {
    if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code)) {
      return fail(`currencies: ${name} must be three capital letters`);
    }
    codes[name] = code;
  }
  if (!Array.isArray(lines)) return fail("lines must be a list");
  const types = lines.map((line) => parseLine(line, kinds, fail));
  const twice = types.find(({ type }, i) => types.findIndex((t) => t.type === type) !== i);
  if (twice) return fail(`line type ${twice.type} is listed twice`);
  return {
    id: text(entry, "id", fail),
    accountKind,
    date,
    columns: texts(entry.columns, COLUMN_KEYS, (problem) => fail(`columns: ${problem}`)),
    summary: texts(entry.summary, SUMMARY_KEYS, (problem) => fail(`summary: ${problem}`)),
    opening: text(entry, "opening", fail),
    closing: text(entry, "closing", fail),
    currencies: codes,
    lines: types,
  };
}

export function parseStatements(
  value: unknown,
  kinds: readonly EventKind[],
  fail: Fail,
): StatementLayout[] {
  if (!Array.isArray(value)) return fail("statements must be a list");
  return value.map((entry, i) => {
    const named = isMapping(entry) && typeof entry.id === "string" ? entry.id : `#${i + 1}`;
    return parseLayout(entry, kinds, (problem) => fail(`statement ${named}: ${problem}`));
  });
}
