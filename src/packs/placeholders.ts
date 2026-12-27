// Placeholder types (SPEC 6.2) and the field vocabulary (SPEC 6.3).

import { MONEY_PATTERN, toMinorUnits } from "../money.ts";
import type { PackLabel, TemplateFields } from "../types.ts";
import { parseDateFormat } from "./dates.ts";
import { exactPattern, literalPattern } from "./regex.ts";

/** `date(FORMAT)` is `date` when the format has no time of day and `datetime` when it has. */
export type TypeName =
  | "money"
  | "currency"
  | "label"
  | "last4"
  | "digits"
  | "word"
  | "text"
  | "date"
  | "datetime"
  | "lit";

export type FieldValue = TemplateFields[string];

export interface PlaceholderType {
  name: TypeName;
  /** Pattern source with no capturing groups. */
  pattern: string;
  /**
   * The value of the captured text, or undefined when the text is not a value of this
   * type, which means the template does not match. `currency` matters only to money.
   */
  parse(raw: string, currency: string): FieldValue | undefined;
}

/** What a pack supplies to its placeholder types. */
export interface TypeContext {
  labels: PackLabel[];
  timezone: string;
}

/** Keeps a captured string only when the whole of it fits the pattern. */
function whole(pattern: string): (raw: string) => string | undefined {
  const anchored = new RegExp(`^(?:${pattern})$`, "u");
  return (raw) => (anchored.test(raw) ? raw : undefined);
}

function simple(name: TypeName, pattern: string): PlaceholderType {
  return { name, pattern, parse: whole(pattern) };
}

/** True when the group took part in the match. The default for a flag field in a regex. */
const PRESENT: PlaceholderType = { name: "lit", pattern: "", parse: () => true };

/**
 * Reads a type as written after the colon, without the `?` of an optional placeholder.
 * Throws an `Error` whose message says what is wrong.
 */
export function parseType(spec: string, context: TypeContext): PlaceholderType {
  const call = /^([A-Za-z0-9]+)(?:\((.*)\))?$/s.exec(spec);
  const name = call?.[1];
  const argument = call?.[2];
  if (name === "date" || name === "lit") {
    if (argument === undefined || argument.trim() === "") {
      throw new Error(
        `type "${spec}" needs ${name === "date" ? "a format, as date(DD-MM-YYYY)" : "its text, as lit(approx.)"}`,
      );
    }
    if (name === "lit")
      return { name: "lit", pattern: literalPattern(argument), parse: () => true };
    const format = parseDateFormat(argument);
    return {
      name: format.hasTime ? "datetime" : "date",
      pattern: format.pattern,
      parse: (raw) => format.parse(raw, context.timezone),
    };
  }
  if (name !== undefined && argument !== undefined) {
    throw new Error(`type "${name}" takes nothing in brackets`);
  }
  switch (name) {
    case "money":
      return { name, pattern: MONEY_PATTERN, parse: toMinorUnits };
    case "currency":
      return simple(name, "[A-Z]{3}");
    case "last4":
      return simple(name, "\\d{4}");
    case "digits":
      return simple(name, "\\d+");
    case "word":
      return simple(name, "\\S+");
    case "text":
      // Starts and ends on a character that is not whitespace, so the value is trimmed.
      return { name, pattern: "\\S(?:.*?\\S)?", parse: (raw) => raw.trim() || undefined };
    case "label": {
      if (context.labels.length === 0) throw new Error("type label needs the pack to list labels");
      const prefixes = context.labels
        .map((label) => label.prefix)
        .sort((a, b) => b.length - a.length)
        .map(exactPattern);
      return simple(name, `(?:${prefixes.join("|")})\\d+`);
    }
    default:
      throw new Error(
        `"${spec}" is not a placeholder type; the types are money, currency, label, last4, digits, word, text, date(FORMAT) and lit(TEXT)`,
      );
  }
}

const TEXTUAL: TypeName[] = ["text", "word", "digits", "last4", "label"];

interface FieldRule {
  /** The types that can fill the field. */
  takes: TypeName[];
  /** The type of a named group in a `regex` template that `types` does not mention. */
  regexDefault?: TypeName;
}

/** SPEC 6.3. `_` is not here: it takes any type and is discarded. */
const FIELDS: Record<string, FieldRule> = {
  account: { takes: ["label"], regexDefault: "label" },
  card: { takes: ["label", "last4"], regexDefault: "label" },
  amount: { takes: ["money"], regexDefault: "money" },
  currency: { takes: ["currency"], regexDefault: "currency" },
  balance: { takes: ["money"], regexDefault: "money" },
  balance_currency: { takes: ["currency"], regexDefault: "currency" },
  merchant: { takes: TEXTUAL, regexDefault: "text" },
  counterparty: { takes: TEXTUAL, regexDefault: "text" },
  reference: { takes: TEXTUAL, regexDefault: "text" },
  value_date: { takes: ["date"] },
  occurred_at: { takes: ["datetime"] },
  approximate: { takes: ["lit"], regexDefault: "lit" },
  pending: { takes: ["lit"], regexDefault: "lit" },
};

const TYPE_WORDS: Record<TypeName, string> = {
  money: "money",
  currency: "currency",
  label: "label",
  last4: "last4",
  digits: "digits",
  word: "word",
  text: "text",
  date: "date(FORMAT) without a time",
  datetime: "date(FORMAT) with a time",
  lit: "lit(TEXT)",
};

function ruleFor(field: string): FieldRule {
  const rule = Object.hasOwn(FIELDS, field) ? FIELDS[field] : undefined;
  if (!rule) {
    throw new Error(
      `"${field}" is not a field; the fields are ${Object.keys(FIELDS).join(", ")} and _`,
    );
  }
  return rule;
}

/** Throws when the field is not in the vocabulary or cannot hold a value of the type. */
export function checkField(field: string, type: PlaceholderType): void {
  if (field === "_") return;
  const { takes } = ruleFor(field);
  if (!takes.includes(type.name)) {
    throw new Error(
      `field ${field} takes ${takes.map((name) => TYPE_WORDS[name]).join(" or ")}, not ${TYPE_WORDS[type.name]}`,
    );
  }
}

/** The type of a named group in a `regex` template when `types` does not give one. */
export function defaultType(field: string, context: TypeContext): PlaceholderType {
  const { regexDefault } = ruleFor(field);
  if (!regexDefault) throw new Error(`field ${field} needs a date(FORMAT) entry in types`);
  return regexDefault === "lit" ? PRESENT : parseType(regexDefault, context);
}

/** Throws when a `set` constant names no field or has the wrong kind of value. */
export function checkConstant(field: string, value: unknown): asserts value is FieldValue {
  if (field === "_") throw new Error("set cannot give _ a value");
  const [type] = ruleFor(field).takes;
  const fail = (wanted: string) => new Error(`set.${field} must be ${wanted}`);
  switch (type) {
    case "money":
      if (typeof value !== "number" || !Number.isSafeInteger(value)) {
        throw fail("a whole number of minor units");
      }
      return;
    case "lit":
      if (typeof value !== "boolean") throw fail("true or false");
      return;
    case "currency":
      if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) {
        throw fail("three capital letters");
      }
      return;
    case "date":
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw fail("a quoted date, as YYYY-MM-DD");
      }
      return;
    case "datetime":
      if (
        typeof value !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)
      ) {
        throw fail("a quoted UTC time, as YYYY-MM-DDTHH:mm:ssZ");
      }
      return;
    default:
      if (typeof value !== "string" || value.trim() === "") throw fail("a quoted string");
  }
}
