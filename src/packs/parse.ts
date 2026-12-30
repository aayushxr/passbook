// Reads a pack file into a `Pack`, checking everything a pack author can get wrong (SPEC 6.1).

import { toMinorUnits } from "../money.ts";
import { senderKey, sha256 } from "../text.ts";
import { isTimezone } from "../time.ts";
import type {
  CardKind,
  Direction,
  EventKind,
  EventStatus,
  LabelKind,
  Pack,
  PackFee,
  PackLabel,
  PackTemplate,
  TemplateFields,
  TemplateKind,
} from "../types.ts";
import { PackError } from "./errors.ts";
import { isMapping, type Mapping } from "./mapping.ts";
import { parseStatements } from "./statement.ts";
import { compilePack } from "./template.ts";

const PACK_KEYS = [
  "id",
  "name",
  "country",
  "currency",
  "timezone",
  "senders",
  "labels",
  "templates",
  "fees",
  "statements",
];
const FEE_KEYS = ["transfer", "fee", "up_to"];
const LABEL_KEYS = ["prefix", "kind"];
const TEMPLATE_KEYS = [
  "id",
  "kind",
  "status",
  "direction",
  "card_kind",
  "text",
  "regex",
  "types",
  "set",
];

const LABEL_KINDS: LabelKind[] = ["deposit", "debit_card", "credit_card"];
const CARD_KINDS: CardKind[] = ["debit_card", "credit_card"];
const EVENT_KINDS: EventKind[] = [
  "purchase",
  "cash_withdrawal",
  "transfer_out",
  "transfer_in",
  "salary",
  "debit",
  "credit",
  "refund",
  "fee",
  "card_payment",
];
const TEMPLATE_KINDS: TemplateKind[] = [...EVENT_KINDS, "ignore"];
const STATUSES: EventStatus[] = ["posted", "pending", "declined"];
const DIRECTIONS: Direction[] = ["debit", "credit"];

type Fail = (problem: string) => never;
function rejectUnknownKeys(mapping: Mapping, known: string[], fail: Fail): void {
  for (const key of Object.keys(mapping)) {
    if (!known.includes(key)) fail(`unknown key ${key}; the keys are ${known.join(", ")}`);
  }
}

/** A string the pack must give, checked against the shape it has to have. */
function requireString(mapping: Mapping, key: string, shape: RegExp, wanted: string, fail: Fail) {
  const value = mapping[key];
  if (value === undefined) return fail(`${key} is missing`);
  if (typeof value !== "string" || !shape.test(value)) return fail(`${key} must be ${wanted}`);
  return value;
}

function oneOf<T extends string>(value: unknown, key: string, allowed: T[], fail: Fail): T {
  const found = allowed.find((candidate) => candidate === value);
  return found ?? fail(`${key} must be one of ${allowed.join(", ")}`);
}

function parseLabels(value: unknown, fail: Fail): PackLabel[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return fail("labels must be a list");
  const labels: PackLabel[] = [];
  for (const entry of value) {
    if (!isMapping(entry)) return fail("each label must be a mapping with prefix and kind");
    rejectUnknownKeys(entry, LABEL_KEYS, (problem) => fail(`label: ${problem}`));
    const { prefix } = entry;
    // Digits follow the prefix, so a prefix that ends in one could not be told apart.
    if (typeof prefix !== "string" || !/^\S*[^\s\d]$/.test(prefix)) {
      return fail("a label prefix must be text with no spaces that does not end in a digit");
    }
    if (labels.some((label) => label.prefix === prefix)) {
      return fail(`label prefix ${prefix} is listed twice`);
    }
    const kind = oneOf(entry.kind, `label ${prefix}: kind`, LABEL_KINDS, fail);
    labels.push({ prefix, kind });
  }
  return labels;
}

function parseSenders(value: unknown, fail: Fail): string[] {
  if (value === undefined) return fail("senders is missing");
  const senders = Array.isArray(value) ? value : [];
  if (senders.length === 0) return fail("senders must be a list with at least one sender");
  const keys = new Set<string>();
  for (const sender of senders) {
    if (typeof sender !== "string" || senderKey(sender) === "") {
      return fail("each sender must be text; put a numeric sender in quotes");
    }
    keys.add(senderKey(sender));
  }
  return [...keys];
}

function parseTemplate(entry: unknown, fail: Fail): PackTemplate {
  if (!isMapping(entry)) return fail("must be a mapping with id, kind, and text or regex");
  rejectUnknownKeys(entry, TEMPLATE_KEYS, fail);
  const id = requireString(entry, "id", /^\S+$/, "text with no spaces", fail);
  if (entry.kind === undefined) return fail("kind is missing");
  const template: PackTemplate = {
    id,
    kind: oneOf(entry.kind, "kind", TEMPLATE_KINDS, fail),
    status: entry.status === undefined ? "posted" : oneOf(entry.status, "status", STATUSES, fail),
  };
  if (entry.direction !== undefined) {
    template.direction = oneOf(entry.direction, "direction", DIRECTIONS, fail);
  }
  if (entry.card_kind !== undefined) {
    template.cardKind = oneOf(entry.card_kind, "card_kind", CARD_KINDS, fail);
  }
  for (const key of ["text", "regex"] as const) {
    const value = entry[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || value.trim() === "") {
      return fail(`${key} must be text; put it in quotes or under a | block`);
    }
    template[key] = value;
  }
  if (entry.types !== undefined) {
    const { types } = entry;
    if (!isMapping(types)) return fail("types must map a field to a type");
    template.types = {};
    for (const [field, type] of Object.entries(types)) {
      if (typeof type !== "string") return fail(`types.${field} must be a type, as text`);
      template.types[field] = type;
    }
  }
  if (entry.set !== undefined) {
    if (!isMapping(entry.set)) return fail("set must map a field to a value");
    // The compiler checks each value against its field.
    template.set = entry.set as TemplateFields;
  }
  return template;
}

function parseFees(
  value: unknown,
  templates: PackTemplate[],
  currency: string,
  fail: Fail,
): PackFee[] {
  if (!Array.isArray(value)) return fail("fees must be a list");
  return value.map((entry) => {
    if (!isMapping(entry)) return fail("each fee must be a mapping with transfer, fee and up_to");
    rejectUnknownKeys(entry, FEE_KEYS, (problem) => fail(`fee: ${problem}`));
    const named = (key: "transfer" | "fee", kinds: TemplateKind[]) => {
      const template = templates.find(({ id }) => id === entry[key]);
      if (!template || !kinds.includes(template.kind)) {
        return fail(`fee: ${key} must be the id of a template of kind ${kinds.join(" or ")}`);
      }
      return template.id;
    };
    const limit = entry.up_to;
    const upToMinor = typeof limit === "number" ? toMinorUnits(String(limit), currency) : undefined;
    if (upToMinor === undefined || upToMinor <= 0) {
      return fail(`fee: up_to must be an amount of ${currency} above zero`);
    }
    return {
      transfer: named("transfer", ["transfer_out"]),
      fee: named("fee", ["debit", "fee"]),
      upToMinor,
      currency,
    };
  });
}

/**
 * Reads a pack file. `sourceName` is how errors name the pack, its path or its directory.
 * Throws `PackError` with a message that names the pack, the template and the problem.
 */
export function parsePack(yamlText: string, sourceName: string): Pack {
  const fail: Fail = (problem) => {
    throw new PackError(`pack ${sourceName}: ${problem}`);
  };

  let document: unknown;
  try {
    document = Bun.YAML.parse(yamlText);
  } catch (error) {
    return fail(`not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isMapping(document)) return fail(`must be a mapping with the keys ${PACK_KEYS.join(", ")}`);
  rejectUnknownKeys(document, PACK_KEYS, fail);

  const id = requireString(
    document,
    "id",
    /^[a-z0-9][a-z0-9_-]*$/,
    "lowercase letters, digits, - and _",
    fail,
  );
  const name = requireString(document, "name", /\S/, "text", fail);
  const country = requireString(document, "country", /^[A-Z]{2}$/, "two capital letters", fail);
  const currency = requireString(document, "currency", /^[A-Z]{3}$/, "three capital letters", fail);
  const timezone = requireString(document, "timezone", /\S/, "an IANA zone", fail);
  if (!isTimezone(timezone)) {
    return fail(`timezone ${timezone} is not an IANA zone such as Asia/Qatar`);
  }
  const senders = parseSenders(document.senders, fail);
  const labels = parseLabels(document.labels, fail);

  if (document.templates === undefined) return fail("templates is missing");
  const entries = Array.isArray(document.templates) ? document.templates : [];
  if (entries.length === 0) return fail("templates must be a list with at least one template");
  const templates: PackTemplate[] = [];
  for (const [index, entry] of entries.entries()) {
    const named = isMapping(entry) && typeof entry.id === "string" ? entry.id : `#${index + 1}`;
    const template = parseTemplate(entry, (problem) => {
      throw new PackError(`pack ${sourceName}, template ${named}: ${problem}`);
    });
    if (templates.some((other) => other.id === template.id)) {
      return fail(`template id ${template.id} is used twice`);
    }
    templates.push(template);
  }

  const pack: Pack = {
    id,
    name,
    country,
    currency,
    timezone,
    senders,
    labels,
    templates,
    ...(document.fees !== undefined && {
      fees: parseFees(document.fees, templates, currency, fail),
    }),
    ...(document.statements !== undefined && {
      statements: parseStatements(document.statements, EVENT_KINDS, fail),
    }),
    hash: sha256(yamlText),
  };
  compilePack(pack, sourceName);
  return pack;
}
