// Compiles a pack's templates to regular expressions and runs them (SPEC 6.2).

import { normalise } from "../text.ts";
import type {
  CardKind,
  Direction,
  EventStatus,
  Pack,
  PackTemplate,
  TemplateFields,
  TemplateKind,
} from "../types.ts";
import { PackError } from "./errors.ts";
import {
  checkConstant,
  checkField,
  defaultType,
  type PlaceholderType,
  parseType,
  type TypeContext,
} from "./placeholders.ts";
import { literalPattern } from "./regex.ts";

/** A named field the template captures. Discarded placeholders have no slot. */
interface Slot {
  field: string;
  type: PlaceholderType;
}

export interface CompiledTemplate {
  id: string;
  kind: TemplateKind;
  status: EventStatus;
  direction?: Direction;
  cardKind?: CardKind;
  /** Anchored at both ends. Each slot is a named group. */
  pattern: RegExp;
  slots: Slot[];
  /** The template's `set`. */
  constants: TemplateFields;
}

interface Matcher {
  pattern: RegExp;
  slots: Slot[];
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads the inside of `{name:type}`. */
function parsePlaceholder(body: string, context: TypeContext) {
  const colon = body.indexOf(":");
  if (colon === -1) throw new Error(`placeholder {${body}} must be written {name:type}`);
  const field = body.slice(0, colon).trim();
  let spec = body.slice(colon + 1).trim();
  const optional = spec.endsWith("?");
  if (optional) spec = spec.slice(0, -1).trim();
  const type = parseType(spec, context);
  checkField(field, type);
  return { field, type, optional };
}

function compileText(text: string, context: TypeContext): Matcher {
  const template = normalise(text);
  const slots: Slot[] = [];
  let source = "";
  let literal = "";
  let hasWords = false;
  const flushLiteral = () => {
    if (literal.trim() !== "") hasWords = true;
    source += literalPattern(literal);
    literal = "";
  };

  let at = 0;
  while (at < template.length) {
    const char = template.charAt(at);
    // A doubled brace is one literal brace. A closing brace on its own is literal too.
    if (char !== "{" || template.charAt(at + 1) === "{") {
      literal += char;
      at += (char === "{" || char === "}") && template.charAt(at + 1) === char ? 2 : 1;
      continue;
    }
    const close = template.indexOf("}", at);
    if (close === -1) {
      throw new Error(
        `the placeholder opened at "${template.slice(at, at + 24)}" is never closed; write {{ for a literal brace`,
      );
    }
    flushLiteral();
    const { field, type, optional } = parsePlaceholder(template.slice(at + 1, close), context);
    let group = `(?:${type.pattern})`;
    if (field !== "_") {
      if (slots.some((slot) => slot.field === field)) {
        throw new Error(`field ${field} is captured twice`);
      }
      slots.push({ field, type });
      group = `(?<${field}>${type.pattern})`;
    }
    source += optional ? `(?:${group})?` : group;
    at = close + 1;
  }
  flushLiteral();

  if (!hasWords) throw new Error("text needs some literal words, or it would match any message");
  return { pattern: new RegExp(`^${source}$`, "u"), slots };
}

function compileRegex(regex: string, types: Record<string, string>, context: TypeContext): Matcher {
  let pattern: RegExp;
  let groups: string[];
  try {
    new RegExp(regex, "i");
    pattern = new RegExp(`^(?:${regex})$`, "i");
    // An empty alternative always matches, and the match lists every named group.
    groups = Object.keys(new RegExp(`(?:${regex})|`, "i").exec("")?.groups ?? {});
  } catch (error) {
    throw new Error(`regex does not compile: ${describe(error)}`);
  }
  for (const name of Object.keys(types)) {
    if (!groups.includes(name)) {
      throw new Error(`types names ${name}, which is not a named group in the regex`);
    }
  }
  const slots: Slot[] = [];
  for (const field of groups) {
    if (field === "_") continue;
    const spec = types[field];
    const type = spec === undefined ? defaultType(field, context) : parseType(spec, context);
    checkField(field, type);
    slots.push({ field, type });
  }
  return { pattern, slots };
}

/** Throws an `Error` whose message says what is wrong with the template. */
export function compileTemplate(template: PackTemplate, context: TypeContext): CompiledTemplate {
  const { text, regex } = template;
  let matcher: Matcher;
  if (text !== undefined && regex === undefined) {
    if (template.types) throw new Error("types belongs to a regex template, not a text one");
    matcher = compileText(text, context);
  } else if (regex !== undefined && text === undefined) {
    matcher = compileRegex(regex, template.types ?? {}, context);
  } else {
    throw new Error("a template needs exactly one of text and regex");
  }

  if (template.cardKind && !matcher.slots.some((slot) => slot.field === "card")) {
    throw new Error("card_kind says what the card is, and the template captures no card");
  }

  const constants: TemplateFields = {};
  for (const [field, value] of Object.entries(template.set ?? {})) {
    checkConstant(field, value);
    if (matcher.slots.some((slot) => slot.field === field)) {
      throw new Error(`set gives ${field} a value, and the template also captures it`);
    }
    constants[field] = value;
  }

  return {
    id: template.id,
    kind: template.kind,
    status: template.status,
    ...(template.direction && { direction: template.direction }),
    ...(template.cardKind && { cardKind: template.cardKind }),
    pattern: matcher.pattern,
    slots: matcher.slots,
    constants,
  };
}

/**
 * The fields a template yields for a normalised message, or null when it does not match.
 * A captured value that does not fit its type is no match, not an error.
 */
export function runTemplate(
  template: CompiledTemplate,
  text: string,
  packCurrency: string,
): TemplateFields | null {
  const match = template.pattern.exec(text);
  if (!match) return null;
  const groups = match.groups ?? {};
  const fields: TemplateFields = { ...template.constants };

  // Money waits until the currency printed beside it is known, because the currency
  // decides how many decimal places are allowed.
  const money: Array<[Slot, string]> = [];
  for (const slot of template.slots) {
    const raw = groups[slot.field];
    if (raw === undefined || raw.trim() === "") continue;
    if (slot.type.name === "money") {
      money.push([slot, raw]);
      continue;
    }
    const value = slot.type.parse(raw, packCurrency);
    if (value === undefined) return null;
    fields[slot.field] = value;
  }
  for (const [slot, raw] of money) {
    const printed = slot.field === "balance" ? fields.balance_currency : fields.currency;
    const value = slot.type.parse(raw, typeof printed === "string" ? printed : packCurrency);
    if (value === undefined) return null;
    fields[slot.field] = value;
  }
  return fields;
}

const compiled = new WeakMap<Pack, CompiledTemplate[]>();

/** Compiles every template of a pack. Throws `PackError` naming the pack and the template. */
export function compilePack(pack: Pack, sourceName: string): CompiledTemplate[] {
  const templates = pack.templates.map((template) => {
    try {
      return compileTemplate(template, pack);
    } catch (error) {
      throw new PackError(`pack ${sourceName}, template ${template.id}: ${describe(error)}`);
    }
  });
  compiled.set(pack, templates);
  return templates;
}

/** The compiled templates of a pack, compiled on first use when `parsePack` did not make it. */
export function compiledTemplates(pack: Pack): CompiledTemplate[] {
  return compiled.get(pack) ?? compilePack(pack, pack.id);
}
