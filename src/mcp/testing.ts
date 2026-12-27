// A seeded ledger for the MCP tests. Every value here is made up. Nothing in this file is
// imported by the program itself.

import type { Database } from "bun:sqlite";
import { parseConfig } from "../config.ts";
import { finishRun, replaceDerived, startRun, upsertMessages } from "../ledger/index.ts";
import { makeAccount, makeCard, makeMessage, makeTransaction } from "../ledger/testing.ts";
import type { Config, Transaction } from "../types.ts";

export const SAV = "qnb:SAVPLUS1";
export const VISA = "qnb:VISA2";
export const GAP_ID = "gap_0123456789abcdef";

/** What every seeded message's text starts with. No tool but `get_transaction` may show it. */
export const TEXT_MARK = "made-up text of";

export function testConfig(over: Partial<Config> = {}): Config {
  return { ...parseConfig(null, "/nonexistent"), ...over };
}

/**
 * The seeded transactions by a short name, oldest first. Qatar is three hours ahead of
 * UTC all year, so the day 2025-03-10 starts at 2025-03-09T21:00:00Z.
 */
export const SEED: Record<string, Transaction> = {
  // One second before midnight in Qatar on 9 March.
  a: makeTransaction("g-a", {
    accountId: SAV,
    cardId: "qnb:MDEBIT2",
    amountMinor: 4500,
    merchant: "NOOR MINI MART",
    balanceMinor: 995500,
    occurredAt: "2025-03-09T20:59:59.000Z",
    accountResolution: "card_link",
  }),
  // Midnight exactly, so the first instant of 10 March.
  b: makeTransaction("g-b", {
    accountId: SAV,
    cardId: "qnb:MDEBIT2",
    amountMinor: 12050,
    merchant: "NOOR MINI MART",
    balanceMinor: 983450,
    occurredAt: "2025-03-09T21:00:00.000Z",
    accountResolution: "card_link",
  }),
  c: makeTransaction("g-c", {
    accountId: SAV,
    kind: "cash_withdrawal",
    amountMinor: 50000,
    balanceMinor: 933450,
    occurredAt: "2025-03-10T09:00:00.000Z",
    templateId: "atm-withdrawal",
    accountResolution: "label",
  }),
  // Money that left between c and d without a text.
  gap: {
    ...makeTransaction("unused", {
      accountId: SAV,
      kind: "gap",
      status: "inferred",
      amountMinor: 7550,
      occurredAt: "2025-03-11T10:00:00.000Z",
      windowStart: "2025-03-10T09:00:00.000Z",
      templateId: null,
      accountResolution: "label",
    }),
    id: GAP_ID,
    messageGuid: null,
  },
  d: makeTransaction("g-d", {
    accountId: SAV,
    kind: "transfer_out",
    amountMinor: 20000,
    counterparty: "FALCON TRADING",
    balanceMinor: 905900,
    occurredAt: "2025-03-11T10:00:00.000Z",
    templateId: "fawran-out",
    accountResolution: "default",
  }),
  e: makeTransaction("g-e", {
    accountId: SAV,
    kind: "salary",
    direction: "credit",
    amountMinor: 300000,
    counterparty: "DUNE HOLDINGS",
    balanceMinor: 1205900,
    occurredAt: "2025-03-12T06:00:00.000Z",
    templateId: "salary",
    accountResolution: "label",
  }),
  // A card payment: both sides are the user's own accounts.
  f: makeTransaction("g-f", {
    accountId: SAV,
    kind: "transfer_out",
    amountMinor: 100000,
    balanceMinor: 1105900,
    occurredAt: "2025-03-13T07:00:00.000Z",
    templateId: "card-payment-out",
    accountResolution: "label",
    internal: true,
  }),
  g: makeTransaction("g-g", {
    accountId: VISA,
    cardId: VISA,
    kind: "card_payment",
    direction: "credit",
    amountMinor: 100000,
    balanceMinor: 1600000,
    occurredAt: "2025-03-13T07:01:00.000Z",
    templateId: "card-payment-in",
    accountResolution: "label",
    internal: true,
  }),
  // Spent abroad: the amount is in dollars and the balance in the card's riyals.
  h: makeTransaction("g-h", {
    accountId: VISA,
    cardId: VISA,
    amountMinor: 1234,
    currency: "USD",
    merchant: "CEDAR BOOKS",
    balanceMinor: 1595500,
    occurredAt: "2025-03-14T12:00:00.000Z",
    templateId: "credit-card-purchase",
    accountResolution: "label",
  }),
  // A currency with three decimal places, not yet final.
  i: makeTransaction("g-i", {
    accountId: VISA,
    cardId: VISA,
    status: "pending",
    approximate: true,
    amountMinor: 12345,
    currency: "KWD",
    merchant: "PEARL CAFE",
    occurredAt: "2025-03-15T12:00:00.000Z",
    templateId: "credit-card-purchase",
    accountResolution: "label",
  }),
  j: makeTransaction("g-j", {
    accountId: VISA,
    cardId: VISA,
    status: "declined",
    amountMinor: 99900,
    merchant: "ATLAS ELECTRONICS",
    occurredAt: "2025-03-16T12:00:00.000Z",
    templateId: "credit-card-declined",
    accountResolution: "label",
  }),
  // A text that named no account the derivation could find.
  k: makeTransaction("g-k", {
    kind: "fee",
    amountMinor: 250,
    occurredAt: "2025-03-17T12:00:00.000Z",
    templateId: "fee",
  }),
};

export const id = (name: string): string => {
  const transaction = SEED[name];
  if (!transaction) throw new Error(`no seeded transaction "${name}"`);
  return transaction.id;
};

/** Fills a migrated ledger with the rows above, their messages and two collector runs. */
export function seedLedger(db: Database): void {
  const transactions = Object.values(SEED);
  upsertMessages(db, [
    ...transactions
      .filter((t) => t.messageGuid !== null)
      .map((t, index) =>
        makeMessage(t.messageGuid ?? "", { rowId: index + 1, receivedAt: t.occurredAt }),
      ),
    makeMessage("g-ignored", {
      outcome: "ignored",
      rowId: 50,
      templateId: "otp",
      receivedAt: "2025-03-17T13:00:00.000Z",
    }),
    makeMessage("g-unknown-1", {
      outcome: "unmatched",
      rowId: 51,
      shapeHash: "aaaaaaaaaaaaaaaa",
      receivedAt: "2025-03-17T14:00:00.000Z",
    }),
    makeMessage("g-unknown-2", {
      outcome: "unmatched",
      rowId: 52,
      shapeHash: "aaaaaaaaaaaaaaaa",
      receivedAt: "2025-03-17T15:00:00.000Z",
    }),
    makeMessage("g-unknown-3", {
      outcome: "unmatched",
      rowId: 53,
      shapeHash: "bbbbbbbbbbbbbbbb",
      receivedAt: "2025-03-17T16:00:00.000Z",
    }),
    makeMessage("g-link", {
      outcome: "rejected",
      rowId: 54,
      receivedAt: "2025-03-17T17:30:00.000Z",
    }),
  ]);
  replaceDerived(db, {
    accounts: [
      makeAccount({
        id: SAV,
        nickname: "Savings",
        balanceMinor: 1105900,
        balanceAt: "2025-03-13T07:00:00.000Z",
        firstSeenAt: "2025-03-09T20:59:59.000Z",
        lastSeenAt: "2025-03-13T07:00:00.000Z",
      }),
      makeAccount({
        id: VISA,
        kind: "credit_card",
        creditLimitMinor: 2000000,
        balanceMinor: 1595500,
        balanceAt: "2025-03-14T12:00:00.000Z",
        firstSeenAt: "2025-03-13T07:01:00.000Z",
        lastSeenAt: "2025-03-16T12:00:00.000Z",
      }),
      // A credit card with no configured limit and no balance yet.
      makeAccount({ id: "cbq:CARD9", bank: "cbq", kind: "credit_card" }),
    ],
    cards: [
      makeCard({ id: "qnb:MDEBIT2", accountId: SAV, linkSource: "config" }),
      makeCard({ id: VISA, kind: "credit_card", accountId: VISA, linkSource: "self" }),
      makeCard({
        id: "cbq:CARD9",
        kind: "credit_card",
        accountId: "cbq:CARD9",
        linkSource: "self",
      }),
    ],
    transactions,
  });
  const first = startRun(db, "2025-03-16T00:00:00.000Z");
  finishRun(db, first, {
    ok: false,
    error: "MessagesPermissionError",
    startedAt: "2025-03-16T00:00:00.000Z",
    finishedAt: "2025-03-16T00:00:01.000Z",
    seen: 0,
    matched: 0,
    ignored: 0,
    unmatched: 0,
    rejected: 0,
  });
  const second = startRun(db, "2025-03-17T18:00:00.000Z");
  finishRun(db, second, {
    ok: true,
    error: null,
    startedAt: "2025-03-17T18:00:00.000Z",
    finishedAt: "2025-03-17T18:00:02.000Z",
    seen: 16,
    matched: 11,
    ignored: 1,
    unmatched: 3,
    rejected: 1,
  });
}
