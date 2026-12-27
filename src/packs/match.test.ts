import { describe, expect, test } from "bun:test";
import type { MatchResult, Pack } from "../types.ts";
import { matchMessage, PackError, parsePack } from "./index.ts";

// A made-up bank. Every message below is invented for the test.
const pack = parsePack(
  String.raw`
id: sbx
name: Sandbox Bank
country: QA
currency: QAR
timezone: Asia/Qatar
senders: ["Sandbox Bank", "SBX"]
labels:
  - { prefix: SAVE, kind: deposit }
  - { prefix: SAVEPLUS, kind: deposit }
  - { prefix: DEBIT, kind: debit_card }
  - { prefix: CREDIT, kind: credit_card }
templates:
  - id: card-purchase
    kind: purchase
    text: |
      Card {card:label} was used.
      Amount: {currency:currency?} {amount:money} {approximate:lit(approx.)?}
      At: {merchant:text} {pending:lit(* PENDING)?}
      Balance: {balance_currency:currency} {balance:money}.
      Time: {occurred_at:date(DD/MM/YYYY HH:mm:ss)}
      Ref {reference:word}. Call {_:digits}.
  - id: transfer-in
    kind: transfer_in
    text: "Transfer to {account:label} of {amount:money} from {counterparty:text?} on {value_date:date(DD-MM-YYYY)}."
  - id: card-ending
    kind: cash_withdrawal
    card_kind: debit_card
    text: "Card ending {card:last4} withdrew {currency:currency}{amount:money} at {occurred_at:date(hh:mm A, DD-MMM-YY)}."
  - id: declined
    kind: purchase
    status: declined
    text: "Declined: {currency:currency} {amount:money?} at {merchant:text}."
  - id: reversal
    kind: purchase
    direction: credit
    set: { approximate: true, reference: REVERSAL }
    text: "Reversed {amount:money} under {{promo}} (terms*) + more?"
  - id: fee
    kind: fee
    regex: 'Fee of (?<currency>[A-Z]{3}) (?<amount>[\d.,]+) charged to (?<account>\S+)(?: ref (?<reference>\w+))?(?<pending> \(pending\))?'
  - id: card-regex
    kind: purchase
    regex: 'Card \*\*(?<card>\d+) spent (?<amount>\S+) on (?<occurred_at>.+) at (?<merchant>.*)'
    types: { card: last4, occurred_at: "date(HH:mm, DD-MMM-YY)" }
  - id: otp
    kind: ignore
    text: "Your one time password is {_:digits}. Do not share it."
`,
  "sbx.yaml",
);

const match = (text: string | null, sender = "SBX") => matchMessage([pack], sender, text);

/** The matched result, so a test can read its fields. Fails the test on any other outcome. */
function matched(result: MatchResult): Extract<MatchResult, { outcome: "matched" }> {
  if (result.outcome !== "matched") throw new Error(`expected a match, got ${result.outcome}`);
  return result;
}

const UNMATCHED: MatchResult = { outcome: "unmatched", packId: "sbx" };

describe("text templates", () => {
  test("every placeholder type yields its value", () => {
    const result = match(
      "Card DEBIT2 was used.\r\nAmount: QAR 1,234.50 approx.\r\nAt: CORNER  SHOP   DOHA * PENDING\r\n" +
        "Balance: QAR 74.\r\nTime: 12/09/2023 21:16:02\r\nRef AB-77. Call 44001122.",
    );
    expect(result).toEqual({
      outcome: "matched",
      packId: "sbx",
      templateId: "card-purchase",
      fields: {
        card: "DEBIT2",
        currency: "QAR",
        amount: 123450,
        approximate: true,
        merchant: "CORNER SHOP DOHA",
        pending: true,
        balance_currency: "QAR",
        balance: 7400,
        occurred_at: "2023-09-12T18:16:02.000Z",
        reference: "AB-77",
      },
      event: {
        kind: "purchase",
        direction: "debit",
        status: "pending",
        amountMinor: 123450,
        currency: "QAR",
        approximate: true,
        card: "DEBIT2",
        merchant: "CORNER SHOP DOHA",
        balanceMinor: 7400,
        balanceCurrency: "QAR",
        occurredAt: "2023-09-12T18:16:02.000Z",
        reference: "AB-77",
      },
    });
  });

  test("an optional placeholder that is absent leaves no field", () => {
    const result = matched(
      match(
        "Card DEBIT2 was used. Amount: 5 At: SHOP Balance: QAR .1. Time: 01/01/2024 00:00:00 Ref X1. Call 1.",
      ),
    );
    expect(result.fields).toEqual({
      card: "DEBIT2",
      amount: 500,
      merchant: "SHOP",
      balance_currency: "QAR",
      balance: 10,
      occurred_at: "2023-12-31T21:00:00.000Z",
      reference: "X1",
    });
    // The currency falls back to the pack's, and the flags to false and posted.
    expect(result.event.currency).toBe("QAR");
    expect(result.event.approximate).toBe(false);
    expect(result.event.status).toBe("posted");
  });

  test("a label takes the longest prefix, and optional text may be missing", () => {
    const result = matched(match("Transfer to SAVEPLUS3 of 10 from on 04-06-2026."));
    expect(result.templateId).toBe("transfer-in");
    expect(result.fields).toEqual({ account: "SAVEPLUS3", amount: 1000, value_date: "2026-06-04" });
    expect(result.event.direction).toBe("credit");
    expect(result.event.valueDate).toBe("2026-06-04");

    const named = matched(match("Transfer to SAVE1 of 10 from Mona  Farah on 04-06-2026."));
    expect(named.fields.counterparty).toBe("Mona Farah");
    expect(named.event.counterparty).toBe("Mona Farah");
  });

  test("last4, a month name and a 12 hour clock", () => {
    const result = matched(match("Card ending 4321 withdrew KWD12.345 at 07:05 PM, 09-Jul-20."));
    expect(result.fields).toEqual({
      card: "4321",
      currency: "KWD",
      amount: 12345,
      occurred_at: "2020-07-09T16:05:00.000Z",
    });
    const midnight = matched(match("Card ending 4321 withdrew QAR5 at 12:30 AM, 01-Jan-21."));
    expect(midnight.fields.occurred_at).toBe("2020-12-31T21:30:00.000Z");
  });

  test("the event says what the card is when the template does", () => {
    const ending = matched(match("Card ending 4321 withdrew QAR5 at 07:05 PM, 09-Jul-20."));
    expect(ending.event).toMatchObject({ card: "4321", cardKind: "debit_card" });
    // It is about the text and not in it, so it is not one of the fields.
    expect(ending.fields).not.toHaveProperty("card_kind");
    const silent = matched(match("Card **4321 spent 5 on 07:05, 09-Jul-20 at NOOR"));
    expect(silent.event).not.toHaveProperty("cardKind");
  });

  test("the event says when the bank printed no currency", () => {
    const bare = matched(match("Card **4321 spent 5 on 07:05, 09-Jul-20 at NOOR"));
    expect(bare.event).toMatchObject({ amountMinor: 500, currency: "QAR", currencyAssumed: true });
    const printed = matched(match("Card ending 4321 withdrew QAR5 at 07:05 PM, 09-Jul-20."));
    expect(printed.event).not.toHaveProperty("currencyAssumed");
  });

  test("an amount with more decimal places than its currency allows does not match", () => {
    expect(match("Card ending 4321 withdrew QAR12.345 at 07:05 PM, 09-Jul-20.")).toEqual(UNMATCHED);
    expect(match("Card ending 4321 withdrew JPY12.5 at 07:05 PM, 09-Jul-20.")).toEqual(UNMATCHED);
    const yen = matched(match("Card ending 4321 withdrew JPY1,200 at 07:05 PM, 09-Jul-20."));
    expect(yen.fields.amount).toBe(1200);
  });

  test("a date that does not exist does not match", () => {
    expect(match("Card ending 4321 withdrew QAR5 at 07:05 PM, 31-Feb-20.")).toEqual(UNMATCHED);
    expect(match("Card ending 4321 withdrew QAR5 at 13:05 PM, 09-Jul-20.")).toEqual(UNMATCHED);
    expect(match("Card ending 4321 withdrew QAR5 at 07:05 PM, 09-Jux-20.")).toEqual(UNMATCHED);
    expect(match("Transfer to SAVE1 of 10 from A on 31-04-2026.")).toEqual(UNMATCHED);
  });

  test("a status on the template, and an amount the bank left out", () => {
    const result = matched(match("Declined: QAR  at WEB SHOP."));
    expect(result.fields).toEqual({ currency: "QAR", merchant: "WEB SHOP" });
    expect(result.event.status).toBe("declined");
    expect(result.event.amountMinor).toBeNull();
  });

  test("a negative balance keeps its sign", () => {
    const result = matched(
      match(
        "Card CREDIT1 was used. Amount: USD 1 At: SHOP Balance: QAR -828.17. Time: 01/01/2024 10:00:00 Ref X. Call 1.",
      ),
    );
    expect(result.fields.balance).toBe(-82817);
    expect(result.event.balanceMinor).toBe(-82817);
  });

  test("set adds constants, direction overrides the kind, and {{ is a brace", () => {
    const result = matched(match("Reversed 20 under {promo} (terms*) + more?"));
    expect(result.templateId).toBe("reversal");
    expect(result.fields).toEqual({ amount: 2000, approximate: true, reference: "REVERSAL" });
    expect(result.event.direction).toBe("credit");
    expect(result.event.approximate).toBe(true);
    expect(result.event.reference).toBe("REVERSAL");
    // The punctuation is literal, not a pattern.
    expect(match("Reversed 20 under {promo} (terms) + more")).toEqual(UNMATCHED);
  });

  test("an ignore template gives no fields", () => {
    expect(match("Your one time password is 123456. Do not share it.")).toEqual({
      outcome: "ignored",
      packId: "sbx",
      templateId: "otp",
    });
  });
});

describe("whitespace and case", () => {
  test("literal text matches in any case", () => {
    const result = match("DECLINED: QAR 5 AT Web Shop.");
    expect(matched(result).fields).toEqual({ currency: "QAR", amount: 500, merchant: "Web Shop" });
  });

  test("a placeholder keeps its case rules", () => {
    expect(match("Declined: qar 5 at WEB SHOP.")).toEqual(UNMATCHED);
    expect(match("Transfer to save1 of 10 from A on 04-06-2026.")).toEqual(UNMATCHED);
  });

  test("whitespace in the template matches none, one or many in the message", () => {
    expect(matched(match("Declined:QAR5at SHOP.")).fields.amount).toBe(500);
    expect(matched(match("  Declined:\r\n\r\n QAR \t 5 \n at   SHOP.  ")).fields.amount).toBe(500);
  });

  test("whitespace the template does not have does not match", () => {
    expect(match("Card ending 4321 withdrew QAR 5 at 07:05 PM, 09-Jul-20.")).toEqual(UNMATCHED);
  });

  test("a template must match the whole message", () => {
    expect(match("Declined: QAR 5 at SHOP. And more")).toEqual(UNMATCHED);
    expect(match("Note. Declined: QAR 5 at SHOP.")).toEqual(UNMATCHED);
  });
});

describe("regex templates", () => {
  test("named groups take the default type of their field", () => {
    const result = matched(match("Fee of QAR 2.50 charged to SAVE1 ref AB12 (pending)"));
    expect(result.templateId).toBe("fee");
    expect(result.fields).toEqual({
      currency: "QAR",
      amount: 250,
      account: "SAVE1",
      reference: "AB12",
      pending: true,
    });
    expect(result.event.direction).toBe("debit");
    expect(result.event.status).toBe("pending");
  });

  test("a group that took no part leaves no field, and case is ignored", () => {
    const result = matched(match("fee of QAR 2.50 CHARGED to SAVE1"));
    expect(result.fields).toEqual({ currency: "QAR", amount: 250, account: "SAVE1" });
    expect(result.event.status).toBe("posted");
  });

  test("a captured value that does not fit its type does not match", () => {
    expect(match("Fee of QAR 2.505 charged to SAVE1")).toEqual(UNMATCHED);
    expect(match("Fee of QAR 2.50 charged to NOPE1")).toEqual(UNMATCHED);
    expect(match("Fee of qar 2.50 charged to SAVE1")).toEqual(UNMATCHED);
  });

  test("the types map changes a field's type", () => {
    const result = matched(match("Card **9876 spent 15 on 17:42, 09-Jul-20 at BLUE CAFE"));
    expect(result.fields).toEqual({
      card: "9876",
      amount: 1500,
      occurred_at: "2020-07-09T14:42:00.000Z",
      merchant: "BLUE CAFE",
    });
    expect(match("Card **98765 spent 15 on 17:42, 09-Jul-20 at BLUE CAFE")).toEqual(UNMATCHED);
  });

  test("a regex must match the whole message too", () => {
    expect(match("Fee of QAR 2.50 charged to SAVE1 today")).toEqual(UNMATCHED);
  });
});

describe("matchMessage", () => {
  test("a message with a link is rejected before any template is tried", () => {
    const rejected: MatchResult = { outcome: "rejected", packId: "sbx", reason: "link" };
    expect(match("Declined: QAR 5 at https://shop.example.")).toEqual(rejected);
    expect(match("Your one time password is 1. Do not share it. HTTP://x.example")).toEqual(
      rejected,
    );
  });

  test("a bare domain is not a link", () => {
    expect(matched(match("Declined: QAR 5 at APPLE.COM/BILL.")).fields.merchant).toBe(
      "APPLE.COM/BILL",
    );
  });

  test("a message with no text is unmatched", () => {
    expect(match(null)).toEqual(UNMATCHED);
  });

  test("senders compare by key", () => {
    for (const sender of ["SBX", "sbx", "Sandbox Bank", "sandbox  bank", "SANDBOXBANK"]) {
      expect(match("Your one time password is 1. Do not share it.", sender).outcome).toBe(
        "ignored",
      );
    }
  });

  test("a sender no pack claims has no pack", () => {
    expect(match("Your one time password is 1. Do not share it.", "OTHER")).toEqual({
      outcome: "unmatched",
      packId: null,
    });
    expect(match("see http://x.example", "OTHER")).toEqual({
      outcome: "rejected",
      packId: null,
      reason: "link",
    });
    expect(match(null, "OTHER")).toEqual({ outcome: "unmatched", packId: null });
  });

  test("templates are tried in file order, across every pack that claims the sender", () => {
    const yaml = (id: string, first: string, second: string) => `
id: ${id}
name: Overlap
country: QA
currency: QAR
timezone: Asia/Qatar
senders: [OVERLAP]
templates:
  - { id: ${first}, kind: ignore, text: "Hello {_:text}" }
  - { id: ${second}, kind: credit, text: "Hello {counterparty:word}" }
`;
    const one = parsePack(yaml("one", "wide", "narrow"), "one.yaml");
    const two = parsePack(yaml("two", "also-wide", "also-narrow"), "two.yaml");
    expect(matchMessage([one, two], "overlap", "Hello there")).toEqual({
      outcome: "ignored",
      packId: "one",
      templateId: "wide",
    });
    expect(matchMessage([two, one], "overlap", "Hello there")).toMatchObject({
      packId: "two",
      templateId: "also-wide",
    });
    expect(matchMessage([one, two], "overlap", "Goodbye")).toEqual({
      outcome: "unmatched",
      packId: "one",
    });
  });

  test("a pack built by hand is compiled on first use, and a bad one names its template", () => {
    const byHand: Pack = {
      ...pack,
      id: "hand",
      templates: [{ id: "hello", kind: "ignore", status: "posted", text: "Hello {_:word}" }],
    };
    expect(matchMessage([byHand], "SBX", "hello you").outcome).toBe("ignored");

    const broken: Pack = {
      ...byHand,
      templates: [{ id: "hello", kind: "ignore", status: "posted", text: "Hello {_:wrd}" }],
    };
    expect(() => matchMessage([broken], "SBX", "hello you")).toThrow(PackError);
    expect(() => matchMessage([broken], "SBX", "hello you")).toThrow(/pack hand, template hello/);
  });
});
