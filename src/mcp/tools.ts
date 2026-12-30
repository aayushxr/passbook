// What the tools of SPEC 12 take and return, apart from how they are served. The MCP
// server and the JSON API both call these. Each one runs a query from src/ledger/queries.ts
// and presents the result. This module holds no SQL.

import type { Database } from "bun:sqlite";
import { z } from "zod";
import packageJson from "../../package.json" with { type: "json" };
import { listCategories, listRules } from "../categories/index.ts";
import {
  createCategory,
  removeCategory,
  removeRule,
  setRule,
  updateCategory,
  updateTransaction,
} from "../edits/categories.ts";
import type { EditContext } from "../edits/change.ts";
import { explainGap, forgetGap } from "../edits/gaps.ts";
import { GAP_KINDS, purchasesFor } from "../gaps/index.ts";
import { recordedPacks } from "../ledger/index.ts";
import {
  balanceHistory,
  cashFlow,
  getTransaction,
  ledgerStatus,
  listAccounts,
  listChanges,
  listTransactions,
  MAX_CHANGES,
  NotFoundError,
  netWorth,
  QueryError,
  spendingSummary,
} from "../ledger/queries.ts";
import type { Paths } from "../paths.ts";
import { isIsoDate } from "../time.ts";
import type { Config } from "../types.ts";
import {
  presentAccount,
  presentBalanceHistory,
  presentCashFlow,
  presentChanges,
  presentDetail,
  presentNetWorth,
  presentPage,
  presentSpending,
  presentStatus,
  presentTransaction,
} from "./present.ts";

export interface ServerDeps {
  /** An open ledger. The server only reads it. */
  db: Database;
  config: Config;
  /** Whether this caller may change what the user says (SPEC 21.5). Not unless it says so. */
  mayChange?: boolean;
  /** Where a change is made. It opens the ledger for itself, so `db` stays read-only. */
  paths?: Paths;
}

/** The caller may only read. */
export class NotAllowedError extends QueryError {
  override name = "NotAllowedError";
}

/** How long a change waits for a collector run before it is refused. */
const LOCK_WAIT_MS = 3000;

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
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional()
    .describe("Currency of the amount, like QAR"),
  cash_flow_only: z
    .boolean()
    .optional()
    .describe("True keeps spending and external credits, including refunds, unless excluded"),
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

export const getCashFlowInput = getSpendingSummaryInput.omit({ group_by: true });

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

const text = (max: number) => z.string().trim().min(1).max(max);

const categoryInput = z
  .string()
  .min(1)
  .nullable()
  .optional()
  .describe("A category id from list_categories, like `groceries`, or null for no category");

export const updateTransactionInput = z.strictObject({
  id: z.string().min(1).describe("The transaction, by its id from list_transactions"),
  category: categoryInput,
  reset_category: z
    .boolean()
    .optional()
    .describe(
      "True forgets the category the user gave this one, so that passbook decides it again. " +
        "Not together with `category`",
    ),
  note: text(500).nullable().optional().describe("The user's note about it, or null for none"),
  excluded: z
    .boolean()
    .optional()
    .describe("True leaves this row out of spending and cash flow. False restores the usual rules"),
});

export const setCategoryRuleInput = z.strictObject({
  match: text(100).describe(
    "The name of the shop or person, or its first whole words, like `corner shop`",
  ),
  category: categoryInput,
  remove: z.boolean().optional().describe("True removes the rule. Not together with `category`"),
});

export const explainGapInput = z.strictObject({
  id: z
    .string()
    .min(1)
    .describe("The gap, by its id. With `forget` also the purchase it was added to"),
  kind: z
    .enum([...new Set([...GAP_KINDS.debit, ...GAP_KINDS.credit])])
    .optional()
    .describe(
      `What it was. Money out: ${GAP_KINDS.debit.join(", ")}. Money in: ` +
        GAP_KINDS.credit.join(", "),
    ),
  name: text(100).nullable().optional().describe("The shop or person, with `kind`"),
  date: z
    .string()
    .refine(isIsoDate, "must be a date written YYYY-MM-DD")
    .nullable()
    .optional()
    .describe("The day it happened, YYYY-MM-DD, with `kind`. It has to be within the gap"),
  purchase_id: z
    .string()
    .min(1)
    .optional()
    .describe("The purchase it was part of, such as a tip. Instead of `kind`"),
  forget: z.boolean().optional().describe("True takes back what was said. Only with `id`"),
});

export const createCategoryInput = z.strictObject({ name: text(40) });

export const updateCategoryInput = z.strictObject({
  id: z.string().min(1),
  name: text(40).optional(),
  hidden: z.boolean().optional(),
});

// ---------------------------------------------------------------- tools

/** The tools over the ledger in `deps.db`. Bad input throws a `QueryError`. */
export function createTools({ db, config, mayChange = false, paths }: ServerDeps) {
  // Only `getTransaction` ever returns message text.
  const { timezone, includeMessageText } = config;

  const context = (): EditContext => {
    if (!mayChange || !paths)
      throw new NotAllowedError("you may read the ledger and not change it");
    return { paths, now: new Date(), lockWaitMs: LOCK_WAIT_MS };
  };
  /** The row as it is after a change. Null when only what was said about it was left. */
  const changedRow = (id: string) => {
    const row = getTransaction(db, id, { includeText: false });
    return { transaction: row && presentTransaction(row, timezone) };
  };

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
        cashFlowOnly: input.cash_flow_only,
        currency: input.currency,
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

    getNetWorth: () => presentNetWorth(netWorth(db, timezone), timezone),

    getCashFlow(input: z.infer<typeof getCashFlowInput>) {
      return presentCashFlow(
        cashFlow(db, {
          timezone,
          startDate: input.start_date,
          endDate: input.end_date,
          accountIds: input.account_ids,
        }),
      );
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
      presentChanges(listChanges(db, { ...input, timezone }), timezone),

    listCategories: () => ({
      categories: listCategories(db),
      rules: listRules(db).map(({ match, categoryId }) => ({ match, category: categoryId })),
    }),

    getStatus: () => ({
      version: packageJson.version,
      may_change: mayChange,
      ...presentStatus(ledgerStatus(db), recordedPacks(db), timezone),
    }),

    /** The purchases a gap could be part of. */
    gapPurchases({ id }: { id: string }) {
      const gap = getTransaction(db, id, { includeText: false });
      if (!gap) throw new NotFoundError(`no transaction has the id "${id}"`);
      const found =
        gap.status === "inferred" ? purchasesFor(db, gap, listAccounts(db), timezone) : [];
      return { purchases: found.map((tx) => presentTransaction(tx, timezone)) };
    },

    // Changes (SPEC 21.5). Each answer is read once the change is saved.

    async updateTransaction(input: z.infer<typeof updateTransactionInput>) {
      const by = context();
      const { id, category, reset_category: reset, note, excluded } = input;
      if (reset && category !== undefined) {
        throw new QueryError("reset_category cannot be combined with category");
      }
      if (!reset && category === undefined && note === undefined && excluded === undefined) {
        throw new QueryError("nothing to change. Give category, reset_category, note or excluded");
      }
      const said = category === undefined ? undefined : { id: category };
      await updateTransaction(id, { category: reset ? "forget" : said, note, excluded }, by);
      return changedRow(id);
    },

    async setCategoryRule(input: z.infer<typeof setCategoryRuleInput>) {
      const by = context();
      const { match, category, remove } = input;
      if (remove) {
        if (category !== undefined) {
          throw new QueryError("remove cannot be combined with category");
        }
        return { ...(await removeRule(match, by)) };
      }
      if (category === undefined) throw new QueryError("category is missing. It can be null");
      return { ...(await setRule({ match, category }, by)) };
    },

    async explainGap(input: z.infer<typeof explainGapInput>) {
      const by = context();
      const { id, kind, name, date, purchase_id: purchaseId, forget } = input;
      const named = kind !== undefined || name !== undefined || date !== undefined;
      if (forget) {
        if (named || purchaseId !== undefined) {
          throw new QueryError("forget cannot be combined with what the gap was");
        }
        await forgetGap(id, by);
        return changedRow(id);
      }
      if (purchaseId !== undefined) {
        if (named) throw new QueryError("purchase_id cannot be combined with kind, name or date");
        await explainGap(id, { purchaseId }, by);
        return changedRow(purchaseId);
      }
      if (kind === undefined) throw new QueryError("give kind or purchase_id");
      await explainGap(id, { kind, name: name ?? null, happenedOn: date ?? null }, by);
      return changedRow(id);
    },

    async createCategory({ name }: z.infer<typeof createCategoryInput>) {
      return { category: await createCategory(name, context()) };
    },

    async updateCategory({ id, ...change }: z.infer<typeof updateCategoryInput>) {
      const by = context();
      if (change.name === undefined && change.hidden === undefined) {
        throw new QueryError("nothing to change. Give name or hidden");
      }
      return { category: await updateCategory(id, change, by) };
    },

    async removeCategory({ id }: { id: string }) {
      return { category: await removeCategory(id, context()) };
    },
  };
}
