// Table rows as SQLite returns them, and their mapping to the shared types.

import type {
  Account,
  AccountKind,
  AccountResolution,
  Card,
  CardLinkSource,
  CategorySource,
  Direction,
  MessageRow,
  Outcome,
  ParsedEvent,
  Transaction,
  TransactionKind,
  TransactionSource,
  TransactionStatus,
} from "../types.ts";

export interface MessageRecord {
  guid: string;
  rowid: number;
  sender: string;
  received_at: string;
  pack_id: string | null;
  outcome: Outcome;
  template_id: string | null;
  shape_hash: string | null;
  raw_text: string | null;
  parsed: string | null;
}

export function messageFromRecord(r: MessageRecord): MessageRow {
  return {
    guid: r.guid,
    rowId: r.rowid,
    sender: r.sender,
    receivedAt: r.received_at,
    packId: r.pack_id,
    outcome: r.outcome,
    templateId: r.template_id,
    shapeHash: r.shape_hash,
    rawText: r.raw_text,
    parsed: r.parsed === null ? null : (JSON.parse(r.parsed) as ParsedEvent),
  };
}

export interface AccountRecord {
  id: string;
  bank: string;
  label: string;
  kind: AccountKind;
  currency: string;
  nickname: string | null;
  credit_limit_minor: number | null;
  limit_id: string | null;
  balance_minor: number | null;
  balance_at: string | null;
  first_seen_at: string;
  last_seen_at: string;
}

export function accountFromRecord(r: AccountRecord): Account {
  return {
    id: r.id,
    bank: r.bank,
    label: r.label,
    kind: r.kind,
    currency: r.currency,
    nickname: r.nickname,
    creditLimitMinor: r.credit_limit_minor,
    limitId: r.limit_id,
    balanceMinor: r.balance_minor,
    balanceAt: r.balance_at,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at,
  };
}

export interface CardRecord {
  id: string;
  bank: string;
  label: string;
  kind: Card["kind"];
  account_id: string | null;
  link_source: CardLinkSource;
}

export function cardFromRecord(r: CardRecord): Card {
  return {
    id: r.id,
    bank: r.bank,
    label: r.label,
    kind: r.kind,
    accountId: r.account_id,
    linkSource: r.link_source,
  };
}

export interface TransactionRecord {
  id: string;
  message_guid: string | null;
  bank: string;
  account_id: string | null;
  card_id: string | null;
  kind: TransactionKind;
  direction: Direction;
  status: TransactionStatus;
  amount_minor: number | null;
  currency: string;
  approximate: number;
  merchant: string | null;
  counterparty: string | null;
  balance_minor: number | null;
  balance_currency: string | null;
  reference: string | null;
  occurred_at: string;
  value_date: string | null;
  template_id: string | null;
  account_resolution: AccountResolution;
  internal: number;
  window_start: string | null;
  source: TransactionSource;
  posted_on: string | null;
  text_amount_minor: number | null;
  text_currency: string | null;
  foreign_amount_minor: number | null;
  foreign_currency: string | null;
  statement_name: string | null;
  possible_duplicate: number;
  added_minor: number | null;
  fee_id: string | null;
  fee_minor: number | null;
  fee_of: string | null;
  category_id: string | null;
  category_source: CategorySource | null;
  shop: string | null;
  note: string | null;
  excluded: number;
  position: number;
}

/** The `transactions` columns in table order, for SELECT lists. */
export const TRANSACTION_COLUMNS =
  "id, message_guid, bank, account_id, card_id, kind, direction, status, amount_minor, " +
  "currency, approximate, merchant, counterparty, balance_minor, balance_currency, " +
  "reference, occurred_at, value_date, template_id, account_resolution, internal, window_start, " +
  "source, posted_on, text_amount_minor, text_currency, foreign_amount_minor, foreign_currency, " +
  "statement_name, possible_duplicate, added_minor, fee_id, fee_minor, fee_of, category_id, " +
  "category_source, shop, note, excluded, position";

export function transactionFromRecord(r: TransactionRecord): Transaction {
  return {
    id: r.id,
    messageGuid: r.message_guid,
    bank: r.bank,
    accountId: r.account_id,
    cardId: r.card_id,
    kind: r.kind,
    direction: r.direction,
    status: r.status,
    amountMinor: r.amount_minor,
    currency: r.currency,
    approximate: r.approximate !== 0,
    merchant: r.merchant,
    counterparty: r.counterparty,
    balanceMinor: r.balance_minor,
    balanceCurrency: r.balance_currency,
    reference: r.reference,
    occurredAt: r.occurred_at,
    valueDate: r.value_date,
    templateId: r.template_id,
    accountResolution: r.account_resolution,
    internal: r.internal !== 0,
    windowStart: r.window_start,
    source: r.source,
    postedOn: r.posted_on,
    textAmountMinor: r.text_amount_minor,
    textCurrency: r.text_currency,
    foreignAmountMinor: r.foreign_amount_minor,
    foreignCurrency: r.foreign_currency,
    statementName: r.statement_name,
    possibleDuplicate: r.possible_duplicate !== 0,
    addedMinor: r.added_minor,
    feeId: r.fee_id,
    feeMinor: r.fee_minor,
    feeOf: r.fee_of,
    categoryId: r.category_id,
    categorySource: r.category_source,
    shop: r.shop,
    note: r.note,
    excluded: r.excluded !== 0,
  };
}

export interface RunRecord {
  id: number;
  started_at: string;
  finished_at: string | null;
  ok: number | null;
  error: string | null;
  seen: number;
  matched: number;
  ignored: number;
  unmatched: number;
  rejected: number;
}
