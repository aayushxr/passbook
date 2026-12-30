import { describe, expect, test } from "bun:test";
import { sha256 } from "../text.ts";
import { derive } from "./index.ts";
import { at, config, type Entry, gapsOf, history, PACKS, run, txOf } from "./testing.ts";

/** Labels, a linked card, a gap, an internal pair and an unlabelled transfer. */
const STORY: Entry[] = [
  { at: "09:00", kind: "salary", account: "SAV1", amountMinor: 500_00, balanceMinor: 1000_00 },
  { at: "09:10", kind: "purchase", card: "DC1", amountMinor: 50_00, balanceMinor: 950_00 },
  { at: "09:20", kind: "purchase", card: "DC1", amountMinor: 20_00, balanceMinor: 930_00 },
  { at: "09:30", kind: "purchase", card: "DC1", amountMinor: 30_00, balanceMinor: 900_00 },
  { at: "10:00", kind: "transfer_out", account: "SAV1", amountMinor: 200_00, balanceMinor: 600_00 },
  { at: "10:02", kind: "transfer_in", account: "CUR1", amountMinor: 200_00, balanceMinor: 250_00 },
  { at: "11:00", kind: "transfer_out", amountMinor: 50_00, balanceMinor: 200_00 },
  { at: "12:00", kind: "purchase", card: "CC1", amountMinor: 40_00, balanceMinor: 960_00 },
];

describe("ids", () => {
  test("a transaction id is tx_ plus 16 hex characters of the guid's SHA-256", () => {
    const out = run([{ ...STORY[0], at: "09:00", kind: "salary", guid: "GUID-ONE" }]);
    expect(out.transactions[0]?.id).toBe(`tx_${sha256("GUID-ONE").slice(0, 16)}`);
  });

  test("a gap id hashes the account id and the ids on each side", () => {
    const out = run(STORY);
    const before = txOf(out, "m4").id;
    const after = txOf(out, "m5").id;
    expect(gapsOf(out).map((gap) => gap.id)).toEqual([
      `gap_${sha256(`alpha:SAV1|${before}|${after}`).slice(0, 16)}`,
    ]);
  });

  test("two calls give the same rows", () => {
    expect(run(STORY)).toEqual(run(STORY));
  });

  test("the order the messages are passed in does not matter", () => {
    const input = { packs: PACKS, config: config() };
    const messages = history(...STORY);
    const shuffled = [3, 7, 0, 5, 1, 6, 2, 4].flatMap((i) => messages[i] ?? []);
    expect(shuffled).toHaveLength(messages.length);
    expect(derive({ ...input, messages: shuffled })).toEqual(derive({ ...input, messages }));
  });

  test("a later message leaves earlier ids alone", () => {
    const ids = (entries: Entry[]) => run(entries).transactions.map((tx) => tx.id);
    const later: Entry = { at: "13:00", kind: "fee", account: "CUR1", amountMinor: 1_00 };
    expect(ids([...STORY, later]).slice(0, -1)).toEqual(ids(STORY));
  });
});

describe("the whole derivation", () => {
  test("puts every piece of a small history together", () => {
    const out = run(STORY);
    expect(out.accounts.map((account) => [account.id, account.kind, account.balanceMinor])).toEqual(
      [
        ["alpha:CC1", "credit_card", 960_00],
        ["alpha:CUR1", "deposit", 200_00],
        ["alpha:SAV1", "deposit", 600_00],
      ],
    );
    expect(out.cards.map((card) => [card.id, card.accountId, card.linkSource])).toEqual([
      ["alpha:CC1", "alpha:CC1", "self"],
      ["alpha:DC1", "alpha:SAV1", "chain"],
    ]);
    expect(
      out.transactions.map((tx) => [tx.kind, tx.accountId, tx.accountResolution, tx.internal]),
    ).toEqual([
      ["salary", "alpha:SAV1", "label", false],
      ["purchase", "alpha:SAV1", "card_link", false],
      ["purchase", "alpha:SAV1", "card_link", false],
      ["purchase", "alpha:SAV1", "card_link", false],
      ["gap", "alpha:SAV1", "chain", false],
      ["transfer_out", "alpha:SAV1", "label", true],
      ["transfer_in", "alpha:CUR1", "label", true],
      ["transfer_out", "alpha:CUR1", "chain", false],
      ["purchase", "alpha:CC1", "label", false],
    ]);
  });

  test("makes one transaction per message, plus the gap rows", () => {
    const out = run(STORY);
    expect(out.transactions.filter((tx) => tx.messageGuid !== null)).toHaveLength(STORY.length);
  });

  test("copies the event's fields onto the transaction", () => {
    const out = run([
      {
        at: "09:00",
        kind: "purchase",
        status: "pending",
        card: "CC1",
        amountMinor: 12_34,
        currency: "USD",
        approximate: true,
        merchant: "CORNER SHOP",
        counterparty: "SOMEONE",
        balanceMinor: 77_00,
        valueDate: "2026-03-01",
        reference: "REF1",
      },
    ]);
    expect(out.transactions).toEqual([
      {
        id: `tx_${sha256("m1").slice(0, 16)}`,
        messageGuid: "m1",
        bank: "alpha",
        accountId: "alpha:CC1",
        cardId: "alpha:CC1",
        kind: "purchase",
        direction: "debit",
        status: "pending",
        amountMinor: 12_34,
        currency: "USD",
        approximate: true,
        merchant: "CORNER SHOP",
        counterparty: "SOMEONE",
        balanceMinor: 77_00,
        balanceCurrency: "QAR",
        reference: "REF1",
        occurredAt: at("09:00"),
        valueDate: "2026-03-01",
        templateId: "purchase-template",
        accountResolution: "label",
        internal: false,
        windowStart: null,
        source: "text",
        postedOn: null,
        textAmountMinor: null,
        textCurrency: null,
        foreignAmountMinor: null,
        foreignCurrency: null,
        statementName: null,
        possibleDuplicate: false,
        addedMinor: null,
        feeId: null,
        feeMinor: null,
        feeOf: null,
        categoryId: null,
        categorySource: null,
        shop: null,
        note: null,
        excluded: false,
      },
    ]);
  });

  test("an empty history derives nothing", () => {
    expect(run([])).toEqual({ accounts: [], cards: [], transactions: [] });
  });

  test("does not change its input", () => {
    const input = { messages: history(...STORY), packs: PACKS, config: config() };
    const before = structuredClone(input);
    derive(input);
    expect(input).toEqual(before);
  });

  test("a message whose pack is not loaded still becomes a transaction", () => {
    const out = run([
      { at: "09:00", kind: "debit", account: "SAV1", amountMinor: 5_00, pack: "gone" },
    ]);
    expect(out.transactions).toMatchObject([{ bank: "gone", accountId: "gone:SAV1" }]);
  });
});

describe("time", () => {
  test("occurredAt is the printed time when there is one, else the arrival time", () => {
    const out = run([
      { at: "09:05", printed: "09:01", kind: "debit", account: "SAV1", amountMinor: 5_00 },
      { at: "09:06", kind: "debit", account: "SAV1", amountMinor: 5_00 },
    ]);
    expect(txOf(out, "m1").occurredAt).toBe(at("09:01"));
    expect(txOf(out, "m2").occurredAt).toBe(at("09:06"));
  });

  test("events are walked in arrival order, whatever time the bank printed", () => {
    // By printed time the second text would come first and break the chain.
    const out = run([
      {
        at: "09:00",
        printed: "09:30",
        kind: "salary",
        account: "SAV1",
        amountMinor: 500_00,
        balanceMinor: 1000_00,
      },
      {
        at: "09:05",
        printed: "09:04",
        kind: "debit",
        account: "SAV1",
        amountMinor: 100_00,
        balanceMinor: 900_00,
      },
    ]);
    expect(out.transactions.map((tx) => tx.messageGuid)).toEqual(["m1", "m2"]);
    expect(gapsOf(out)).toEqual([]);
    expect(out.accounts).toMatchObject([
      {
        balanceMinor: 900_00,
        balanceAt: at("09:04"),
        firstSeenAt: at("09:04"),
        lastSeenAt: at("09:30"),
      },
    ]);
  });

  test("texts that arrived in the same instant are ordered by row id", () => {
    const out = run([
      {
        at: "09:00",
        rowId: 20,
        kind: "debit",
        account: "SAV1",
        amountMinor: 100_00,
        balanceMinor: 900_00,
      },
      {
        at: "09:00",
        rowId: 10,
        kind: "salary",
        account: "SAV1",
        amountMinor: 500_00,
        balanceMinor: 1000_00,
      },
    ]);
    expect(out.transactions.map((tx) => tx.messageGuid)).toEqual(["m2", "m1"]);
    expect(gapsOf(out)).toEqual([]);
  });
});

describe("accounts", () => {
  test("take their nickname and credit limit from config", () => {
    const out = run(STORY, {
      accounts: {
        "alpha:SAV1": { nickname: "Savings" },
        "alpha:CC1": { nickname: "Card", creditLimit: "1000" },
        "alpha:SAV7": { nickname: "Never seen" },
      },
    });
    expect(
      out.accounts.map((account) => [account.id, account.nickname, account.creditLimitMinor]),
    ).toEqual([
      ["alpha:CC1", "Card", 1000_00],
      ["alpha:CUR1", null, null],
      ["alpha:SAV1", "Savings", null],
    ]);
  });

  test("are first and last seen at their earliest and latest events", () => {
    const out = run(STORY);
    expect(out.accounts.find((account) => account.id === "alpha:SAV1")).toMatchObject({
      firstSeenAt: at("09:00"),
      lastSeenAt: at("10:00"),
      balanceAt: at("10:00"),
    });
  });
});
