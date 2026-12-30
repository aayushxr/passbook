import { describe, expect, test } from "bun:test";
import { sha256 } from "../text.ts";
import { PackError, parsePack } from "./index.ts";

type Json = Record<string, unknown>;

/** A pack with nothing wrong. JSON is YAML, so a test changes one key and serialises. */
const base = (): Json => ({
  id: "sbx",
  name: "Sandbox Bank",
  country: "QA",
  currency: "QAR",
  timezone: "Asia/Qatar",
  senders: ["SBX"],
  labels: [{ prefix: "SAVE", kind: "deposit" }],
  templates: [{ id: "otp", kind: "ignore", text: "Your code is {_:digits}" }],
});

const withTemplate = (template: Json, pack: Json = {}): Json => ({
  ...base(),
  ...pack,
  templates: [{ id: "t", kind: "purchase", ...template }],
});

const without = (key: string): Json => {
  const pack = base();
  delete pack[key];
  return pack;
};

function errorOf(pack: Json | string): string {
  const text = typeof pack === "string" ? pack : JSON.stringify(pack);
  try {
    parsePack(text, "sbx.yaml");
  } catch (error) {
    expect(error).toBeInstanceOf(PackError);
    return (error as PackError).message;
  }
  throw new Error("the pack was accepted");
}

describe("a pack that is right", () => {
  const yaml = `
id: sbx
name: Sandbox Bank
country: QA
currency: QAR
timezone: Asia/Qatar
senders: ["Sb SMS", "sbsms", "SBX"]
labels:
  - { prefix: SAVE, kind: deposit }
  - { prefix: DEBIT, kind: debit_card }
  - { prefix: CREDIT, kind: credit_card }
templates:
  - id: purchase
    kind: purchase
    status: pending
    direction: credit
    set: { approximate: true }
    text: |
      Card {card:label} used
      for {amount:money}
  - id: fee
    kind: fee
    regex: 'Fee (?<amount>\\S+) on (?<value_date>\\S+)'
    types: { value_date: date(DD-MM-YY) }
`;
  const pack = parsePack(yaml, "sbx.yaml");

  test("carries the file's values", () => {
    expect(pack).toMatchObject({
      id: "sbx",
      name: "Sandbox Bank",
      country: "QA",
      currency: "QAR",
      timezone: "Asia/Qatar",
    });
    expect(pack.labels).toEqual([
      { prefix: "SAVE", kind: "deposit" },
      { prefix: "DEBIT", kind: "debit_card" },
      { prefix: "CREDIT", kind: "credit_card" },
    ]);
  });

  test("keys its senders and drops repeats", () => {
    expect(pack.senders).toEqual(["sbsms", "sbx"]);
  });

  test("hashes the file text", () => {
    expect(pack.hash).toBe(sha256(yaml));
    expect(parsePack(`${yaml}\n# a comment`, "sbx.yaml").hash).not.toBe(pack.hash);
  });

  test("keeps each template as written, with posted as the default status", () => {
    expect(pack.templates).toEqual([
      {
        id: "purchase",
        kind: "purchase",
        status: "pending",
        direction: "credit",
        set: { approximate: true },
        text: "Card {card:label} used\nfor {amount:money}\n",
      },
      {
        id: "fee",
        kind: "fee",
        status: "posted",
        regex: "Fee (?<amount>\\S+) on (?<value_date>\\S+)",
        types: { value_date: "date(DD-MM-YY)" },
      },
    ]);
  });

  test("labels may be left out when no template uses one", () => {
    expect(parsePack(JSON.stringify(without("labels")), "sbx.yaml").labels).toEqual([]);
  });
});

describe("pack errors", () => {
  const cases: Array<[string, Json | string, RegExp]> = [
    ["broken YAML", "id: [sbx", /^pack sbx\.yaml: not valid YAML/],
    ["a file that is not a mapping", "- sbx", /^pack sbx\.yaml: must be a mapping/],
    ["an unknown key", { ...base(), sender: ["SBX"] }, /^pack sbx\.yaml: unknown key sender/],
    ["no id", without("id"), /: id is missing$/],
    ["an id with capitals", { ...base(), id: "SBX" }, /: id must be lowercase letters/],
    ["no name", without("name"), /: name is missing$/],
    ["an empty name", { ...base(), name: " " }, /: name must be text$/],
    ["a country that is not a code", { ...base(), country: "Qatar" }, /: country must be two/],
    ["a currency that is not a code", { ...base(), currency: "qar" }, /: currency must be three/],
    ["no timezone", without("timezone"), /: timezone is missing$/],
    ["an unknown timezone", { ...base(), timezone: "Asia/Nowhere" }, /timezone Asia\/Nowhere is/],
    ["no senders", without("senders"), /: senders is missing$/],
    ["an empty sender list", { ...base(), senders: [] }, /: senders must be a list with at least/],
    ["a sender that is a number", { ...base(), senders: [92756] }, /: each sender must be text/],
    ["labels that are not a list", { ...base(), labels: { SAVE: "deposit" } }, /: labels must be/],
    ["a label that is not a mapping", { ...base(), labels: ["SAVE"] }, /: each label must be/],
    [
      "a label with an unknown key",
      { ...base(), labels: [{ prefix: "SAVE", kind: "deposit", type: "x" }] },
      /: label: unknown key type/,
    ],
    [
      "a label prefix that ends in a digit",
      { ...base(), labels: [{ prefix: "SAVE1", kind: "deposit" }] },
      /: a label prefix must be text/,
    ],
    [
      "a label prefix listed twice",
      {
        ...base(),
        labels: [
          { prefix: "SAVE", kind: "deposit" },
          { prefix: "SAVE", kind: "debit_card" },
        ],
      },
      /: label prefix SAVE is listed twice$/,
    ],
    [
      "a label kind that does not exist",
      { ...base(), labels: [{ prefix: "SAVE", kind: "savings" }] },
      /: label SAVE: kind must be one of deposit, debit_card, credit_card$/,
    ],
    ["no templates", without("templates"), /: templates is missing$/],
    ["an empty template list", { ...base(), templates: [] }, /: templates must be a list with/],
    [
      "a template that is not a mapping",
      { ...base(), templates: ["Hello"] },
      /^pack sbx\.yaml, template #1: must be a mapping/,
    ],
    [
      "a template with no id",
      { ...base(), templates: [{ kind: "ignore", text: "Hello" }] },
      /^pack sbx\.yaml, template #1: id is missing$/,
    ],
    ["a template id with a space", withTemplate({ id: "a b", text: "Hello" }), /: id must be text/],
    [
      "a template id used twice",
      {
        ...base(),
        templates: [
          { id: "t", kind: "ignore", text: "Hello" },
          { id: "t", kind: "ignore", text: "Goodbye" },
        ],
      },
      /^pack sbx\.yaml: template id t is used twice$/,
    ],
    [
      "a template with an unknown key",
      withTemplate({ text: "Hello", stauts: "pending" }),
      /^pack sbx\.yaml, template t: unknown key stauts/,
    ],
    [
      "no kind",
      { ...base(), templates: [{ id: "t", text: "Hello" }] },
      /template t: kind is missing/,
    ],
    ["an unknown kind", withTemplate({ kind: "payment", text: "Hello" }), /: kind must be one of/],
    [
      "an unknown status",
      withTemplate({ status: "failed", text: "Hello" }),
      /: status must be one/,
    ],
    ["an unknown direction", withTemplate({ direction: "out", text: "Hello" }), /: direction must/],
    [
      "neither text nor regex",
      withTemplate({}),
      /template t: a template needs exactly one of text/,
    ],
    [
      "both text and regex",
      withTemplate({ text: "Hello", regex: "Hello" }),
      /template t: a template needs exactly one of text and regex$/,
    ],
    ["text that is not text", withTemplate({ text: { card: "label" } }), /: text must be text/],
    ["empty text", withTemplate({ text: "  " }), /: text must be text/],
    ["a regex that is not text", withTemplate({ regex: 12 }), /: regex must be text/],
    [
      "types on a text template",
      withTemplate({ text: "Hello", types: { card: "last4" } }),
      /: types belongs to a regex template/,
    ],
    [
      "types that is not a mapping",
      withTemplate({ regex: "Hello", types: "last4" }),
      /: types must/,
    ],
    [
      "a type that is not text",
      withTemplate({ regex: "Card (?<card>\\d+)", types: { card: 4 } }),
      /: types\.card must be a type/,
    ],
    [
      "types for a group the regex does not have",
      withTemplate({ regex: "Card (?<card>\\d+)", types: { merchant: "word" } }),
      /: types names merchant, which is not a named group/,
    ],
    ["set that is not a mapping", withTemplate({ text: "Hello", set: true }), /: set must map/],
    [
      "set with a name that is not a field",
      withTemplate({ text: "Hello", set: { category: "food" } }),
      /: "category" is not a field/,
    ],
    [
      "set giving _ a value",
      withTemplate({ text: "Hello", set: { _: "x" } }),
      /: set cannot give _/,
    ],
    [
      "set with a flag that is not true or false",
      withTemplate({ text: "Hello", set: { approximate: "yes" } }),
      /: set\.approximate must be true or false$/,
    ],
    [
      "set with money that is not whole minor units",
      withTemplate({ text: "Hello", set: { amount: 12.5 } }),
      /: set\.amount must be a whole number of minor units$/,
    ],
    [
      "set with a currency that is not a code",
      withTemplate({ text: "Hello", set: { currency: "riyal" } }),
      /: set\.currency must be three capital letters$/,
    ],
    [
      "set with a date in the wrong shape",
      withTemplate({ text: "Hello", set: { value_date: "04-06-2026" } }),
      /: set\.value_date must be a quoted date/,
    ],
    [
      "set with a time in the wrong shape",
      withTemplate({ text: "Hello", set: { occurred_at: "2026-06-04" } }),
      /: set\.occurred_at must be a quoted UTC time/,
    ],
    [
      "set with a number where text belongs",
      withTemplate({ text: "Hello", set: { card: 1234 } }),
      /: set\.card must be a quoted string$/,
    ],
    [
      "set for a field the template captures",
      withTemplate({ text: "Paid {amount:money}", set: { amount: 100 } }),
      /: set gives amount a value, and the template also captures it$/,
    ],
    ["a placeholder never closed", withTemplate({ text: "Paid {amount:money" }), /is never closed/],
    [
      "a placeholder with no type",
      withTemplate({ text: "Paid {amount}" }),
      /must be written \{name/,
    ],
    [
      "a placeholder name that is not a field",
      withTemplate({ text: "Paid {total:money}" }),
      /template t: "total" is not a field; the fields are account, card, amount/,
    ],
    [
      "a placeholder type that does not exist",
      withTemplate({ text: "Paid {amount:mony}" }),
      /template t: "mony" is not a placeholder type/,
    ],
    [
      "a field captured twice",
      withTemplate({ text: "Paid {amount:money} of {amount:money}" }),
      /: field amount is captured twice$/,
    ],
    [
      "a field given a type it cannot hold",
      withTemplate({ text: "Paid {amount:text}" }),
      /: field amount takes money, not text$/,
    ],
    [
      "a card given a type it cannot hold",
      withTemplate({ text: "Card {card:word}" }),
      /: field card takes label or last4, not word$/,
    ],
    [
      "a label type in a pack with no labels",
      withTemplate({ text: "Card {card:label}" }, { labels: [] }),
      /: type label needs the pack to list labels$/,
    ],
    [
      "a simple type given brackets",
      withTemplate({ text: "Paid {amount:money(2)}" }),
      /takes nothing/,
    ],
    ["a date with no format", withTemplate({ text: "On {value_date:date}" }), /needs a format/],
    ["a lit with no text", withTemplate({ text: "Paid {approximate:lit()}" }), /needs its text/],
    [
      "a date format with a stray token letter",
      withTemplate({ text: "On {value_date:date(DD-MM-YYY)}" }),
      /: date format "DD-MM-YYY" has "Y" outside a token/,
    ],
    [
      "a date format with a token twice",
      withTemplate({ text: "On {value_date:date(DD-DD-YYYY)}" }),
      /uses DD twice/,
    ],
    [
      "a date format with no year",
      withTemplate({ text: "On {value_date:date(DD-MM)}" }),
      /needs DD, one of MM and MMM, and one of YYYY and YY$/,
    ],
    [
      "a date format with an hour and no minutes",
      withTemplate({ text: "On {occurred_at:date(DD-MM-YYYY HH)}" }),
      /needs HH or hh, and mm, to read a time$/,
    ],
    [
      "a 12 hour clock with no AM or PM",
      withTemplate({ text: "On {occurred_at:date(DD-MM-YYYY hh:mm)}" }),
      /needs hh and A together/,
    ],
    [
      "a value date that reads a time",
      withTemplate({ text: "On {value_date:date(DD-MM-YYYY HH:mm)}" }),
      /: field value_date takes date\(FORMAT\) without a time, not date\(FORMAT\) with a time$/,
    ],
    [
      "an occurred time that reads only a date",
      withTemplate({ text: "On {occurred_at:date(DD-MM-YYYY)}" }),
      /: field occurred_at takes date\(FORMAT\) with a time/,
    ],
    [
      "text with no literal words",
      withTemplate({ text: "{_:text} {amount:money}" }),
      /: text needs some literal words/,
    ],
    [
      "a regex that does not compile",
      withTemplate({ regex: "Paid (" }),
      /: regex does not compile/,
    ],
    [
      "a regex group that is not a field",
      withTemplate({ regex: "Paid (?<total>\\d+)" }),
      /template t: "total" is not a field/,
    ],
    [
      "a regex date group with no format",
      withTemplate({ regex: "On (?<value_date>\\S+)" }),
      /: field value_date needs a date\(FORMAT\) entry in types$/,
    ],
    [
      "a regex group given a type it cannot hold",
      withTemplate({ regex: "Paid (?<amount>\\S+)", types: { amount: "word" } }),
      /: field amount takes money, not word$/,
    ],
    [
      "a card kind that is not one",
      withTemplate({ card_kind: "deposit", text: "Card {card:label}" }),
      /: card_kind must be/,
    ],
    [
      "a card kind on a template with no card",
      withTemplate({ card_kind: "credit_card", text: "Paid {amount:money}" }),
      /: card_kind says what the card is, and the template captures no card$/,
    ],
    [
      "an optional mark in types",
      withTemplate({ regex: "Paid (?<amount>\\S+)", types: { amount: "money?" } }),
      /: "money\?" is not a placeholder type/,
    ],
  ];

  test.each(cases)("%s", (_name, pack, message) => {
    expect(errorOf(pack)).toMatch(message);
  });

  test("an error in a template names the pack and the template", () => {
    expect(errorOf(withTemplate({ id: "card-purchase", text: "Paid {amount:mony}" }))).toStartWith(
      "pack sbx.yaml, template card-purchase: ",
    );
  });
});

describe("the statements of a pack", () => {
  const layout = {
    id: "savings",
    account_kind: "deposit",
    date: "DD/MM/YYYY",
    columns: { date: "Day", description: "What", debit: "Out", credit: "In", balance: "Left" },
    summary: {
      account: "No",
      currency: "Money",
      debit: "Outs",
      credit: "Ins",
      opening: "First",
      closing: "Last",
    },
    opening: "START",
    closing: "END",
    currencies: { RIYAL: "QAR" },
    lines: [{ type: "SHOP", kind: "purchase", details: ["^(?<name>.+)"] }],
  };
  const parse = (over: object) =>
    parsePack(
      JSON.stringify({
        id: "sbx",
        name: "Sandbox",
        country: "QA",
        currency: "QAR",
        timezone: "Asia/Qatar",
        senders: ["SBX"],
        templates: [{ id: "t", kind: "purchase", text: "Paid {amount:money}" }],
        statements: [{ ...layout, ...over }],
      }),
      "sbx.yaml",
    );

  test("are read with their patterns compiled", () => {
    const [statement] = parse({}).statements ?? [];
    expect(statement).toMatchObject({ accountKind: "deposit", currencies: { RIYAL: "QAR" } });
    expect(statement?.lines[0]?.details[0]?.exec("KIOSK")?.groups?.name).toBe("KIOSK");
  });

  test.each([
    [{ colour: 1 }, "statement savings: unknown key colour"],
    [{ account_kind: "loan" }, "account_kind must be one of"],
    [{ date: "DD/MM/YYYY HH:mm" }, "date must be a date with no time"],
    [{ columns: { ...layout.columns, debit: "" } }, "columns: debit must be text"],
    [{ currencies: { RIYAL: "riyal" } }, "RIYAL must be three capital letters"],
    [{ lines: [{ type: "SHOP", kind: "gap" }] }, "line SHOP: kind must be one of"],
    [{ lines: [layout.lines[0], layout.lines[0]] }, "line type SHOP is listed twice"],
    [{ lines: [{ type: "A", kind: "fee", details: ["("] }] }, "line A: details:"],
    [{ lines: [{ type: "A", kind: "fee", details: ["(?<iban>.)"] }] }, "unknown group iban"],
  ])("a mistake %j names what is wrong", (over, problem) => {
    expect(() => parse(over)).toThrow(problem);
  });
});

describe("the fees of a pack", () => {
  const templates = [
    { id: "sent", kind: "transfer_out", text: "Sent {amount:money}" },
    { id: "debited", kind: "debit", text: "Debited {amount:money}" },
  ];
  const fee = { transfer: "sent", fee: "debited", up_to: 2.5 };
  const withFees = (fees: unknown): Json => ({ ...base(), templates, fees });

  test("are read with the limit in minor units", () => {
    expect(parsePack(JSON.stringify(withFees([fee])), "sbx.yaml").fees).toEqual([
      { transfer: "sent", fee: "debited", upToMinor: 250, currency: "QAR" },
    ]);
  });

  test.each([
    ["fees must be a list", {}],
    ["each fee must be a mapping", ["sent"]],
    ["unknown key amount", [{ ...fee, amount: 1 }]],
    [
      "transfer must be the id of a template of kind transfer_out",
      [{ ...fee, transfer: "debited" }],
    ],
    ["fee must be the id of a template of kind debit or fee", [{ ...fee, fee: "nothing" }]],
    ["up_to must be an amount of QAR above zero", [{ ...fee, up_to: 0 }]],
    ["up_to must be an amount of QAR above zero", [{ ...fee, up_to: 0.123 }]],
    ["up_to must be an amount of QAR above zero", [{ ...fee, up_to: "5" }]],
  ])("%s", (problem, fees) => {
    expect(errorOf(withFees(fees))).toContain(problem);
  });
});
