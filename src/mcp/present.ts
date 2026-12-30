// Turns query results into what a tool returns: snake_case names, every amount in both
// major and minor units with its currency, and times in the config's timezone (SPEC 12).

import type { RecordedPacks } from "../ledger/index.ts";
import {
  type AccountSummary,
  type BalanceHistory,
  type CashFlowMonth,
  type ChangesPage,
  isSpending,
  type LedgerStatus,
  type NetWorth,
  type SpendingSummary,
  type TransactionDetail,
  type TransactionPage,
} from "../ledger/queries.ts";
import { localTime, localTimeOrNull } from "../time.ts";
import type { Transaction } from "../types.ts";
import { toMajor, toMajorOrNull } from "./money.ts";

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
    ...(account.sharesLimitWith.length > 0 && { shares_limit_with: account.sharesLimitWith }),
  };
}

/**
 * One transaction. A balance is in the currency of the account, which is not always the
 * currency of the amount: a card purchase abroad is one example.
 */
export function presentTransaction(t: Transaction, timezone: string) {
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
    balance: t.balanceCurrency === null ? null : toMajorOrNull(t.balanceMinor, t.balanceCurrency),
    balance_minor: t.balanceMinor,
    balance_currency: t.balanceCurrency,
    occurred_at: localTime(t.occurredAt, timezone),
    value_date: t.valueDate,
    window_start: localTimeOrNull(t.windowStart, timezone),
    internal: t.internal,
    spending: isSpending(t),
    excluded: t.excluded,
    account_resolution: t.accountResolution,
    template_id: t.templateId,
    reference: t.reference,
    source: t.source,
    posted_on: t.postedOn,
    statement_name: t.statementName,
    possible_duplicate: t.possibleDuplicate,
    category: t.categoryId,
    category_source: t.categorySource,
    shop: t.shop,
    note: t.note,
    ...(t.addedMinor !== null && {
      added_amount: toMajor(t.addedMinor, t.currency),
      added_amount_minor: t.addedMinor,
    }),
    ...(t.feeMinor !== null && {
      fee_amount: toMajor(t.feeMinor, t.currency),
      fee_amount_minor: t.feeMinor,
      fee_id: t.feeId,
    }),
    ...(t.feeOf !== null && { fee_of: t.feeOf }),
    ...(t.textCurrency !== null && {
      text_amount: toMajorOrNull(t.textAmountMinor, t.textCurrency),
      text_amount_minor: t.textAmountMinor,
      text_currency: t.textCurrency,
    }),
    ...(t.foreignCurrency !== null && {
      foreign_amount: toMajorOrNull(t.foreignAmountMinor, t.foreignCurrency),
      foreign_amount_minor: t.foreignAmountMinor,
      foreign_currency: t.foreignCurrency,
    }),
  };
}

export function presentPage(page: TransactionPage, timezone: string) {
  return {
    transactions: page.transactions.map((t) => presentTransaction(t, timezone)),
    count: page.count,
    next_cursor: page.nextCursor,
  };
}

export function presentChanges(page: ChangesPage, timezone: string) {
  return {
    transactions: page.transactions.map((t) => presentTransaction(t, timezone)),
    gone: page.gone,
    cursor: page.cursor,
    more: page.more,
  };
}

/** The full row. `message_text` is present only when the query was asked for the text. */
export function presentDetail(detail: TransactionDetail, timezone: string) {
  return {
    ...presentTransaction(detail, timezone),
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

export function presentNetWorth(reports: NetWorth[], timezone: string) {
  return {
    currencies: reports.map(
      ({ currency, balancesMinor, cardDebtMinor, netWorthMinor, asOf, history }) => ({
        currency,
        as_of: localTimeOrNull(asOf, timezone),
        balances: toMajorOrNull(balancesMinor, currency),
        balances_minor: balancesMinor,
        card_debt: toMajorOrNull(cardDebtMinor, currency),
        card_debt_minor: cardDebtMinor,
        net_worth: toMajorOrNull(netWorthMinor, currency),
        net_worth_minor: netWorthMinor,
        history: history.map((point) => ({
          at: localTime(point.at, timezone),
          net_worth: toMajor(point.netWorthMinor, currency),
          net_worth_minor: point.netWorthMinor,
        })),
      }),
    ),
  };
}

export function presentCashFlow(currencies: { currency: string; months: CashFlowMonth[] }[]) {
  return {
    currencies: currencies.map(({ currency, months }) => ({
      currency,
      months: months.map((row) => {
        const net = row.incomingMinor - row.outgoingMinor;
        return {
          month: row.month,
          incoming: toMajor(row.incomingMinor, currency),
          incoming_minor: row.incomingMinor,
          incoming_count: row.incomingCount,
          outgoing: toMajor(row.outgoingMinor, currency),
          outgoing_minor: row.outgoingMinor,
          outgoing_count: row.outgoingCount,
          net: toMajor(net, currency),
          net_minor: net,
        };
      }),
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

export function presentStatus(status: LedgerStatus, packs: RecordedPacks, timezone: string) {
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
    statements: status.statements.map(({ accountId, startsOn, endsOn }) => ({
      account_id: accountId,
      starts_on: startsOn,
      ends_on: endsOn,
    })),
    packs: packs.loaded.map((pack) => ({
      id: pack.id,
      name: pack.name,
      templates: pack.templates,
    })),
    skipped_packs: packs.skipped.map(({ dir, error }) => ({ dir, error })),
  };
}
