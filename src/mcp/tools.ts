// What the tools of SPEC 12 take and return, apart from how they are served. The MCP
// server and the JSON API both call these. Each one runs a query from src/ledger/queries.ts
// and presents the result. This module holds no SQL.

import type { Database } from "bun:sqlite";
import { z } from "zod";
import { listCategories } from "../categories/index.ts";
import { recordedPacks } from "../ledger/index.ts";
import {
  balanceHistory,
  getTransaction,
  ledgerStatus,
  listAccounts,
  listChanges,
  listTransactions,
  MAX_CHANGES,
  QueryError,
  spendingSummary,
} from "../ledger/queries.ts";
import type { Config } from "../types.ts";
import {
  presentAccount,
  presentBalanceHistory,
  presentChanges,
  presentDetail,
  presentPage,
  presentSpending,
  presentStatus,
} from "./present.ts";

export interface ServerDeps {
  /** An open ledger. The server only reads it. */
  db: Database;
  config: Config;
  /** Whether this caller may change what the user says (SPEC 21.5). Not unless it says so. */
  mayChange?: boolean;
}

/** The caller named a transaction or an account that is not in the ledger. */
export class NotFoundError extends QueryError {
  override name = "NotFoundError";
}

const KINDS = [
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
  "gap",
] as const;

const STATUSES = ["posted", "pending", "declined", "inferred", "not_on_statement"] as const;

// ---------------------------------------------------------------- inputs

const dateInput = (which: string) =>
  z.string().optional().describe(`${which}, as a calendar date YYYY-MM-DD in the user's timezone`);

const START = "First day to include";
const END = "The day after the last day to include";

const accountIdsInput = z
  .array(z.string().min(1))
  .optional()
  .describe("Keep only these accounts. Ids come from list_accounts, like `qnb:SAVPLUS1`");

const amountInput = (meaning: string) =>
  z
    .number()
    .min(0)
    .optional()
    .describe(
      `${meaning}, in major units, like 250 or 12.5. It is compared with each row's amount in ` +
        "that row's own currency",
    );

export const listTransactionsInput = z.strictObject({
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Rows per page, 1 to 100. Default 25"),
  cursor: z
    .string()
    .optional()
    .describe(
      "`next_cursor` of the page before. It carries that page's sort, so keep the filters and " +
        "the sort the same on every page",
    ),
  type: z
    .enum(["debit", "credit"])
    .optional()
    .describe("Keep only money out (`debit`) or only money in (`credit`)"),
  start_date: dateInput(START),
  end_date: dateInput(END),
  account_ids: accountIdsInput,
  banks: z
    .array(z.string().min(1))
    .optional()
    .describe("Keep only these banks, by pack id, like `qnb`"),
  kinds: z.array(z.enum(KINDS)).optional().describe("Keep only these kinds of transaction"),
  statuses: z
    .array(z.enum(STATUSES))
    .optional()
    .describe(
      "Keep only these statuses. Default every one but `declined`, whose rows appear only when " +
        "named here",
    ),
  min_amount: amountInput("Smallest amount to include"),
  max_amount: amountInput("Largest amount to include"),
  amount: amountInput("Exact amount to find. Cannot be combined with `min_amount` or `max_amount`"),
  query: z
    .string()
    .optional()
    .describe(
      "Text to find in the merchant, the counterparty, `statement_name`, `shop` or `note`, " +
        "ignoring case",
    ),
  categories: z
    .array(z.string().min(1))
    .optional()
    .describe(
      "Keep only these categories, by id from list_categories, like `groceries`. `none` keeps " +
        "rows without a category",
    ),
  spending_only: z.boolean().optional().describe("True keeps only rows that count as spending"),
  sort_by: z
    .enum(["date", "amount"])
    .optional()
    .describe("Sort by time (`date`, the default) or by amount"),
  sort_order: z
    .enum(["asc", "desc"])
    .optional()
    .describe("`desc` (the default) is newest or largest first"),
});

export const getTransactionInput = z.strictObject({
  id: z
    .string()
    .min(1)
    .describe("A transaction id from list_transactions, like `tx_…`, `st_…` or `gap_…`"),
});

export const getSpendingSummaryInput = z.strictObject({
  start_date: dateInput(START),
  end_date: dateInput(END),
  group_by: z
    .enum(["merchant", "shop", "category", "account", "day", "month", "kind"])
    .optional()
    .describe("How to split each currency's total. Default `merchant`"),
  account_ids: accountIdsInput,
});

export const getBalanceHistoryInput = z.strictObject({
  account_id: z.string().min(1).describe("An account id from list_accounts, like `qnb:SAVPLUS1`"),
  start_date: dateInput(START),
  end_date: dateInput(END),
});

/** Only the JSON API has this one (SPEC 21.7). */
export const listChangesInput = z.strictObject({
  since: z.string().optional(),
  limit: z.number().int().min(1).max(MAX_CHANGES).optional(),
});

// ---------------------------------------------------------------- tools

/** The tools over the ledger in `deps.db`. Bad input throws a `QueryError`. */
export function createTools({ db, config }: ServerDeps) {
  // Only `getTransaction` ever returns message text.
  const { timezone, includeMessageText } = config;
  return {
    listAccounts: () => ({
      accounts: listAccounts(db).map((account) => presentAccount(account, timezone)),
    }),

    listTransactions(input: z.infer<typeof listTransactionsInput>) {
      const page = listTransactions(db, {
        timezone,
        limit: input.limit,
        cursor: input.cursor,
        type: input.type,
        startDate: input.start_date,
        endDate: input.end_date,
        accountIds: input.account_ids,
        banks: input.banks,
        kinds: input.kinds,
        statuses: input.statuses,
        minAmount: input.min_amount,
        maxAmount: input.max_amount,
        amount: input.amount,
        query: input.query,
        spendingOnly: input.spending_only,
        categories: input.categories,
        sortBy: input.sort_by,
        sortOrder: input.sort_order,
      });
      return presentPage(page, timezone);
    },

    getTransaction({ id }: z.infer<typeof getTransactionInput>) {
      const detail = getTransaction(db, id, { includeText: includeMessageText });
      if (!detail) {
        throw new NotFoundError(
          `no transaction has the id "${id}". Ids come from list_transactions`,
        );
      }
      return presentDetail(detail, timezone);
    },

    getSpendingSummary(input: z.infer<typeof getSpendingSummaryInput>) {
      const range = { startDate: input.start_date, endDate: input.end_date };
      const summary = spendingSummary(db, {
        timezone,
        ...range,
        groupBy: input.group_by,
        accountIds: input.account_ids,
      });
      return presentSpending(summary, range);
    },

    getBalanceHistory(input: z.infer<typeof getBalanceHistoryInput>) {
      const history = balanceHistory(db, {
        accountId: input.account_id,
        timezone,
        startDate: input.start_date,
        endDate: input.end_date,
      });
      if (!history) {
        throw new NotFoundError(
          `no account has the id "${input.account_id}". Ids come from list_accounts`,
        );
      }
      return presentBalanceHistory(history, timezone);
    },

    /** For the JSON API alone. There is no tool for it. */
    listChanges: (input: z.infer<typeof listChangesInput>) =>
      presentChanges(listChanges(db, input), timezone),

    listCategories: () => ({ categories: listCategories(db) }),

    getStatus: () => presentStatus(ledgerStatus(db), recordedPacks(db), timezone),
  };
}
