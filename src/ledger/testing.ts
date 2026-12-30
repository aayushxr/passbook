// Helpers for tests that need a ledger. Every value here is made up. Nothing in this
// file is imported by the program itself.

import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../text.ts";
import type { Account, Card, MessageRow, ParsedEvent, Transaction } from "../types.ts";
import { migrate, openLedger } from "./index.ts";

export interface TempLedger {
  /** A fresh directory that holds nothing else. */
  dir: string;
  path: string;
  /** Open for writing, with migrations applied. */
  db: Database;
  /** Closes `db` and deletes the directory. */
  cleanup(): void;
}

/** A migrated ledger in its own temporary directory, at `<dir>/data/ledger.db`. */
export function tempLedger(): TempLedger {
  const dir = mkdtempSync(join(tmpdir(), "passbook-ledger-"));
  const path = join(dir, "data", "ledger.db");
  const db = openLedger(path);
  migrate(db);
  return {
    dir,
    path,
    db,
    cleanup() {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The id a transaction gets from its message guid (SPEC 8.1). */
export function txId(guid: string): string {
  return `tx_${sha256(guid).slice(0, 16)}`;
}

export function makeAccount(over: Partial<Account> & Pick<Account, "id">): Account {
  const [bank = "", label = ""] = over.id.split(":");
  return {
    bank,
    label,
    kind: "deposit",
    currency: "QAR",
    nickname: null,
    creditLimitMinor: null,
    limitId: null,
    balanceMinor: null,
    balanceAt: null,
    firstSeenAt: "2025-01-01T00:00:00.000Z",
    lastSeenAt: "2025-01-01T00:00:00.000Z",
    ...over,
  };
}

export function makeCard(over: Partial<Card> & Pick<Card, "id">): Card {
  const [bank = "", label = ""] = over.id.split(":");
  return { bank, label, kind: "debit_card", accountId: null, linkSource: "none", ...over };
}

/**
 * A posted card purchase unless told otherwise. `id` and `messageGuid` come from `guid`,
 * and a balance is in riyals.
 */
export function makeTransaction(guid: string, over: Partial<Transaction> = {}): Transaction {
  return {
    id: txId(guid),
    messageGuid: guid,
    bank: "qnb",
    accountId: null,
    cardId: null,
    kind: "purchase",
    direction: "debit",
    status: "posted",
    amountMinor: 1000,
    currency: "QAR",
    approximate: false,
    merchant: null,
    counterparty: null,
    balanceMinor: null,
    balanceCurrency: (over.balanceMinor ?? null) === null ? null : "QAR",
    reference: null,
    occurredAt: "2025-01-01T00:00:00.000Z",
    valueDate: null,
    templateId: "debit-card-purchase",
    accountResolution: "none",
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
    ...over,
  };
}

export function makeEvent(over: Partial<ParsedEvent> = {}): ParsedEvent {
  return {
    kind: "purchase",
    direction: "debit",
    status: "posted",
    amountMinor: 1000,
    currency: "QAR",
    approximate: false,
    ...over,
  };
}

/** A matched message unless told otherwise. */
export function makeMessage(guid: string, over: Partial<MessageRow> = {}): MessageRow {
  const outcome = over.outcome ?? "matched";
  const matched = outcome === "matched";
  return {
    guid,
    rowId: 1,
    sender: "QNB",
    receivedAt: "2025-01-01T00:00:00.000Z",
    packId: "qnb",
    outcome,
    templateId: matched ? "debit-card-purchase" : null,
    shapeHash: "0000000000000000",
    rawText: matched ? `made-up text of ${guid}` : null,
    parsed: matched ? makeEvent() : null,
    ...over,
  };
}
