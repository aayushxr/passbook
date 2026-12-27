// Turns query results into what a tool returns: snake_case names, every amount in both
// major and minor units with its currency, and times in the config's timezone (SPEC 12).

import {
  type AccountSummary,
  type BalanceHistory,
  isSpending,
  type LedgerStatus,
  type SpendingSummary,
  type TransactionDetail,
  type TransactionPage,
} from "../ledger/queries.ts";
import type { Transaction } from "../types.ts";
import { toMajor, toMajorOrNull } from "./money.ts";
import { localTime, localTimeOrNull } from "./time.ts";

/** What `get_status` says about one loaded pack. */
export interface PackSummary {
  id: string;
  name: string;
  /** How many templates the pack holds. */
  templates: number;
}

/** Account id to the currency its balance is in. */
export type AccountCurrencies = ReadonlyMap<string, string>;

export function presentAccount(account: AccountSummary, timezone: string) {
  const { currency } = account;
  const credit = account.kind === "credit_card";
  return {
    id: account.id,
    bank: account.bank,
    label: account.label,
    kind: account.kind,
    nickname: account.nickname,
    currency,
    balance: toMajorOrNull(account.balanceMinor, currency),
    balance_minor: account.balanceMinor,
    balance_at: localTimeOrNull(account.balanceAt, timezone),
    cards: account.cards.map((card) => ({
      id: card.id,
      label: card.label,
      kind: card.kind,
      link_source: card.linkSource,
    })),
    first_seen_at: localTime(account.firstSeenAt, timezone),
    last_activity_at: localTime(account.lastSeenAt, timezone),
    ...(credit && {
      available_credit: toMajorOrNull(account.availableCreditMinor, currency),
      available_credit_minor: account.availableCreditMinor,
    }),
    ...(credit &&
      account.creditLimitMinor !== null && {
        credit_limit: toMajor(account.creditLimitMinor, currency),
        credit_limit_minor: account.creditLimitMinor,
        outstanding: toMajorOrNull(account.outstandingMinor, currency),
        outstanding_minor: account.outstandingMinor,
      }),
  };
}

/**
 * One transaction. A balance is in the currency of the account, which is not always the
 * currency of the amount: a card purchase abroad is one example.
 */
export function presentTransaction(
  transaction: Transaction,
  accountCurrencies: AccountCurrencies,
  timezone: string,
) {
  const t = transaction;
  const balanceCurrency =
    t.balanceMinor === null
      ? null
      : ((t.accountId === null ? undefined : accountCurrencies.get(t.accountId)) ?? t.currency);
  return {
    id: t.id,
    bank: t.bank,
    account_id: t.accountId,
    card_id: t.cardId,
    kind: t.kind,
    direction: t.direction,
    status: t.status,
    amount: toMajorOrNull(t.amountMinor, t.currency),
    amount_minor: t.amountMinor,
    currency: t.currency,
    approximate: t.approximate,
    merchant: t.merchant,
    counterparty: t.counterparty,
    balance: balanceCurrency === null ? null : toMajorOrNull(t.balanceMinor, balanceCurrency),
    balance_minor: t.balanceMinor,
    balance_currency: balanceCurrency,
    occurred_at: localTime(t.occurredAt, timezone),
    value_date: t.valueDate,
    window_start: localTimeOrNull(t.windowStart, timezone),
    internal: t.internal,
    spending: isSpending(t),
    account_resolution: t.accountResolution,
    template_id: t.templateId,
  };
}

export function presentPage(
  page: TransactionPage,
  accountCurrencies: AccountCurrencies,
  timezone: string,
) {
  return {
    transactions: page.transactions.map((t) => presentTransaction(t, accountCurrencies, timezone)),
    count: page.count,
    next_cursor: page.nextCursor,
  };
}

/** The full row. `message_text` is present only when the query was asked for the text. */
export function presentDetail(
  detail: TransactionDetail,
  accountCurrencies: AccountCurrencies,
  timezone: string,
) {
  return {
    ...presentTransaction(detail, accountCurrencies, timezone),
    message_guid: detail.messageGuid,
    ...(detail.rawText !== undefined && { message_text: detail.rawText }),
  };
}

export function presentSpending(
  summary: SpendingSummary,
  range: { startDate?: string; endDate?: string },
) {
  return {
    group_by: summary.groupBy,
    start_date: range.startDate ?? null,
    end_date: range.endDate ?? null,
    currencies: summary.currencies.map((entry) => ({
      currency: entry.currency,
      total: toMajor(entry.totalMinor, entry.currency),
      total_minor: entry.totalMinor,
      count: entry.count,
      groups: entry.groups.map((group) => ({
        key: group.key,
        amount: toMajor(group.amountMinor, entry.currency),
        amount_minor: group.amountMinor,
        count: group.count,
      })),
    })),
  };
}

export function presentBalanceHistory(history: BalanceHistory, timezone: string) {
  return {
    account_id: history.accountId,
    currency: history.currency,
    points: history.points.map((point) => ({
      at: localTime(point.at, timezone),
      balance: toMajor(point.balanceMinor, history.currency),
      balance_minor: point.balanceMinor,
      transaction_id: point.transactionId,
    })),
  };
}

export function presentStatus(
  status: LedgerStatus,
  packs: readonly PackSummary[],
  timezone: string,
) {
  const run = status.lastRun;
  return {
    timezone,
    last_message_at: localTimeOrNull(status.lastMessageAt, timezone),
    last_run: run && {
      id: run.id,
      started_at: localTime(run.startedAt, timezone),
      finished_at: localTimeOrNull(run.finishedAt, timezone),
      ok: run.ok,
      error: run.error,
      seen: run.seen,
      matched: run.matched,
      ignored: run.ignored,
      unmatched: run.unmatched,
      rejected: run.rejected,
    },
    messages: status.messages,
    unknown_shapes: status.unknownShapes,
    accounts: status.accounts,
    transactions: status.transactions,
    transactions_without_account: status.transactionsWithoutAccount,
    gaps: status.gaps,
    packs: packs.map((pack) => ({ id: pack.id, name: pack.name, templates: pack.templates })),
  };
}
