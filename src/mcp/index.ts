// The stdio MCP server and its six read-only tools (SPEC 12). Every tool calls a function
// in src/ledger/queries.ts and presents the result. This module holds no SQL and never
// opens the Messages database.

import type { Database } from "bun:sqlite";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import packageJson from "../../package.json" with { type: "json" };
import { loadConfig } from "../config.ts";
import {
  assertSchemaSupported,
  getMeta,
  LedgerNotFoundError,
  LedgerOutdatedError,
  LedgerTooNewError,
  LedgerUnreadableError,
  openLedger,
} from "../ledger/index.ts";
import {
  balanceHistory,
  getTransaction,
  ledgerStatus,
  listAccounts,
  listTransactions,
  QueryError,
  spendingSummary,
} from "../ledger/queries.ts";
import type { Paths } from "../paths.ts";
import type { Config } from "../types.ts";
import { filterToMinor } from "./money.ts";
import {
  type AccountCurrencies,
  type PackSummary,
  presentAccount,
  presentBalanceHistory,
  presentDetail,
  presentPage,
  presentSpending,
  presentStatus,
} from "./present.ts";

export type { PackSummary } from "./present.ts";

export interface ServerDeps {
  /** An open ledger. The server only reads it. */
  db: Database;
  config: Config;
  /** Whether `get_transaction` returns the original message text. No other tool ever does. */
  includeRawText: boolean;
  /**
   * The packs `get_status` reports as loaded. `serveStdio` reads them from the ledger,
   * where the collector records them. Leave it out and the tool reports none.
   */
  packs?: readonly PackSummary[];
}

// ---------------------------------------------------------------- descriptions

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

const STATUSES = ["posted", "pending", "declined", "inferred"] as const;

const SPENDING_RULE =
  "A row counts as spending when it is a debit, its status is `posted` or `pending`, its kind " +
  "is `purchase`, `cash_withdrawal`, `transfer_out`, `debit` or `fee`, and it is not a move " +
  "between the user's own accounts. Declined rows, gap rows and credits never count.";

const GAP_RULE =
  "A row of kind `gap` (status `inferred`) is not a transaction the bank reported. It is money " +
  "that moved without a text: two balances in a row on the account did not add up, and the " +
  "row holds the difference. It happened some time between `window_start` and `occurred_at` " +
  "and has no merchant.";

const MONEY_RULE =
  "Every amount comes twice: as a decimal number in major units of its currency (`amount`: " +
  "45.5 means QAR 45.50) and as the same value in whole minor units (`amount_minor`: 4550).";

const timeRule = (timezone: string): string =>
  `Times are local time in ${timezone}, written with the UTC offset.`;

const dateRule = (timezone: string): string =>
  `\`start_date\` and \`end_date\` are calendar dates \`YYYY-MM-DD\` in ${timezone}. The start ` +
  "is inclusive and the end is exclusive, so the single day 10 March 2025 is start_date " +
  "2025-03-10 with end_date 2025-03-11. Leave either out for no bound on that side.";

const instructions = (timezone: string): string =>
  [
    "passbook is a read-only ledger built from the bank SMS this Mac receives. It knows only " +
      "what those texts said: there are no categories, and a balance is as fresh as the last " +
      "text that reported one.",
    MONEY_RULE,
    `${timeRule(timezone)} Date filters are calendar dates in the same timezone, start ` +
      "inclusive and end exclusive.",
    GAP_RULE,
    SPENDING_RULE,
    "Call get_status to see how recent the data is before treating a period as complete.",
  ].join("\n\n");

const listAccountsDescription = (timezone: string): string =>
  [
    "Lists every bank account and credit card account seen in the user's bank SMS, with the " +
      "latest balance a text reported. Takes no input. Returns `accounts`.",
    "Each account has `id` (`<bank>:<label>`, the value other tools take as an account id), " +
      "`bank`, `label`, `kind` (`deposit` or `credit_card`), `nickname` (set by the user, or " +
      "null), `currency`, `balance` and `balance_minor` with `balance_at` (the last balance a " +
      "text reported and when; null when no text has carried one), `cards` (the cards that " +
      "draw on the account, each with `id`, `label`, `kind` and `link_source`), `first_seen_at` " +
      "and `last_activity_at` (the newest text that named the account).",
    "For a credit card account the balance is the available credit, not the amount owed. It " +
      "is repeated as `available_credit`. `credit_limit` and `outstanding` (the limit minus " +
      "the available credit, so what is owed) appear only when the user has set a credit " +
      "limit in the passbook config.",
    `Each amount is a decimal number in major units of the account's \`currency\`, with the ` +
      "same value in whole minor units beside it under the name ending `_minor`. " +
      timeRule(timezone),
  ].join("\n\n");

const listTransactionsDescription = (timezone: string): string =>
  [
    "Lists transactions read from the user's bank SMS, one page at a time, newest first " +
      "unless sorted otherwise. Returns `transactions`, `count` (the rows in this page) and " +
      "`next_cursor` (pass it back as `cursor` for the next page; null on the last page).",
    "Each row has `id`, `bank`, `account_id`, `card_id`, `kind`, `direction` (`debit` is " +
      "money out, `credit` is money in), `status`, `amount`, `amount_minor` and `currency`, " +
      "`approximate` (true when the bank marked the amount as not final), `merchant` (where " +
      "a card was used), `counterparty` (the other side of a transfer), `balance`, " +
      "`balance_minor` and `balance_currency` (the account balance the text reported after " +
      "the transaction, which is available credit for a credit card; null when the text " +
      "carried none), `occurred_at`, `value_date` (a date the bank printed, if any), " +
      "`internal` (true for both sides of a move between the user's own accounts), " +
      "`spending` (true when the row counts as spending), `account_resolution` (how the " +
      "account was worked out; `none` means it could not be) and `template_id`.",
    `${MONEY_RULE} ${timeRule(timezone)} ${dateRule(timezone)}`,
    "Rows with status `posted`, `pending` and `inferred` are returned by default. Declined " +
      "rows are left out unless `statuses` names `declined`. Internal moves are returned and " +
      "marked `internal`.",
    GAP_RULE,
    `\`spending_only\` keeps only rows that count as spending. ${SPENDING_RULE}`,
  ].join("\n\n");

const getTransactionDescription = (includeRawText: boolean, timezone: string): string =>
  [
    "Returns one transaction by its `id`: every field `list_transactions` gives for a row, " +
      "plus `message_guid`" +
      (includeRawText
        ? " and `message_text`, the original text of the bank message the transaction was " +
          "read from. A gap row has no message, so its `message_guid` and `message_text` are " +
          "null."
        : ". This server does not return the text of the bank message."),
    `${MONEY_RULE} ${timeRule(timezone)}`,
    GAP_RULE,
  ].join("\n\n");

const getSpendingSummaryDescription = (timezone: string): string =>
  [
    "Totals what the user spent in a period, per currency, split into groups. Returns " +
      "`group_by`, `start_date`, `end_date` and `currencies`: one entry for each currency " +
      "spent in, with `currency`, `total`, `total_minor`, `count` (how many transactions) and " +
      "`groups`. Each group has `key`, `amount`, `amount_minor` and `count`. Amounts in " +
      "different currencies are never added together.",
    "`key` depends on `group_by`: for `merchant` it is the merchant, or the counterparty of a " +
      "transfer; for `account` the account id; for `day` a date `YYYY-MM-DD`; for `month` " +
      "`YYYY-MM`; for `kind` the transaction kind. A null key gathers the rows that have no " +
      "such value. Day and month groups are in date order, other groups largest first.",
    `${SPENDING_RULE} Refunds are not subtracted. Because gap rows are left out, the true ` +
      "figure is higher when money left an account without a text: list_transactions with " +
      "kinds [`gap`] shows those.",
    `Each amount is a decimal number in major units of the entry's \`currency\`, with the ` +
      `same value in whole minor units beside it. ${dateRule(timezone)} Days and months are ` +
      `calendar days and months in ${timezone}.`,
  ].join("\n\n");

const getBalanceHistoryDescription = (timezone: string): string =>
  [
    "Returns the balance of one account over time, oldest first: one point for each " +
      "transaction whose text reported a balance. Returns `account_id`, `currency` and " +
      "`points`, each with `at`, `balance`, `balance_minor` and `transaction_id`.",
    "For a credit card account the balance is the available credit, not the amount owed. A " +
      "transaction whose text carried no balance gives no point, and gap rows never do, so " +
      "the points are the balances the bank stated and nothing is filled in between them.",
    `\`balance\` is a decimal number in major units of \`currency\` and \`balance_minor\` the ` +
      `same value in whole minor units. ${timeRule(timezone)} ${dateRule(timezone)}`,
  ].join("\n\n");

const getStatusDescription = (timezone: string): string =>
  [
    "Reports how fresh and how complete the ledger is. Takes no input and returns counts and " +
      "times only, never an amount or message text. Use it to judge whether the other tools " +
      "can be missing recent transactions.",
    "Returns `last_message_at` (when the newest bank text of any outcome arrived), " +
      "`last_run` (the collector's most recent run: `started_at`, `finished_at`, `ok`, the " +
      "`error` name when it failed, and how many messages it `seen`, `matched`, `ignored`, " +
      "`unmatched` and `rejected`; null when it has never run), `messages` (every message in " +
      "the ledger by outcome: `matched` became a transaction, `ignored` was recognised as " +
      "not a transaction, `unmatched` fitted no template, `rejected` was refused because it " +
      "carried a link), `unknown_shapes` (how many different wordings the unmatched messages " +
      "have), `accounts`, `transactions` (every row, gap rows included), " +
      "`transactions_without_account`, `gaps` (rows that stand for money that moved without " +
      "a text), `packs` (the bank packs loaded, each with `id`, `name` and `templates`, its " +
      "template count) and `timezone`.",
    timeRule(timezone),
  ].join("\n\n");

// ---------------------------------------------------------------- results

type Output = Record<string, unknown>;

function failure(message: string): CallToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/**
 * Runs one tool. A `QueryError` is the caller's mistake and its message is written for
 * the caller. Anything else is reported by name only, since this module cannot vouch for
 * what an unexpected message holds.
 */
function answer(run: () => Output): CallToolResult {
  try {
    const output = run();
    return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
  } catch (error) {
    if (error instanceof QueryError) return failure(error.message);
    const name = error instanceof Error ? error.name : "Error";
    return failure(`passbook could not read the ledger (${name})`);
  }
}

const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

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
      `${meaning}, in major units with at most two decimal places, like 250 or 12.5. ` +
        "It is compared with each row's amount in that row's own currency",
    );

const listTransactionsInput = z.strictObject({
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
      "Keep only these statuses. Default `posted`, `pending` and `inferred`; `declined` rows " +
        "appear only when named here",
    ),
  min_amount: amountInput("Smallest amount to include"),
  max_amount: amountInput("Largest amount to include"),
  amount: amountInput("Exact amount to find. Cannot be combined with `min_amount` or `max_amount`"),
  query: z
    .string()
    .optional()
    .describe("Text to find in the merchant or the counterparty, ignoring case"),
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

const getTransactionInput = z.strictObject({
  id: z.string().min(1).describe("A transaction id from list_transactions, like `tx_…` or `gap_…`"),
});

const getSpendingSummaryInput = z.strictObject({
  start_date: dateInput(START),
  end_date: dateInput(END),
  group_by: z
    .enum(["merchant", "account", "day", "month", "kind"])
    .optional()
    .describe("How to split each currency's total. Default `merchant`"),
  account_ids: accountIdsInput,
});

const getBalanceHistoryInput = z.strictObject({
  account_id: z.string().min(1).describe("An account id from list_accounts, like `qnb:SAVPLUS1`"),
  start_date: dateInput(START),
  end_date: dateInput(END),
});

// ---------------------------------------------------------------- server

/** An MCP server with the six tools of SPEC 12 over the ledger in `deps.db`. */
export function createServer(deps: ServerDeps): McpServer {
  const { db, config, includeRawText } = deps;
  const packs = deps.packs ?? [];
  const { timezone } = config;

  const server = new McpServer(
    { name: "passbook", version: packageJson.version },
    { instructions: instructions(timezone) },
  );

  /** A transaction's balance is in its account's currency, which only the account knows. */
  const accountCurrencies = (): AccountCurrencies =>
    new Map(listAccounts(db).map((account) => [account.id, account.currency]));

  server.registerTool(
    "list_accounts",
    {
      title: "List accounts",
      description: listAccountsDescription(timezone),
      annotations: READ_ONLY,
    },
    () =>
      answer(() => ({
        accounts: listAccounts(db).map((account) => presentAccount(account, timezone)),
      })),
  );

  server.registerTool(
    "list_transactions",
    {
      title: "List transactions",
      description: listTransactionsDescription(timezone),
      inputSchema: listTransactionsInput,
      annotations: READ_ONLY,
    },
    (input) =>
      answer(() => {
        const minor = (name: "min_amount" | "max_amount" | "amount"): number | undefined => {
          const value = input[name];
          return value === undefined ? undefined : filterToMinor(name, value);
        };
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
          minAmountMinor: minor("min_amount"),
          maxAmountMinor: minor("max_amount"),
          amountMinor: minor("amount"),
          query: input.query,
          spendingOnly: input.spending_only,
          sortBy: input.sort_by,
          sortOrder: input.sort_order,
        });
        return presentPage(page, accountCurrencies(), timezone);
      }),
  );

  server.registerTool(
    "get_transaction",
    {
      title: "Get transaction",
      description: getTransactionDescription(includeRawText, timezone),
      inputSchema: getTransactionInput,
      annotations: READ_ONLY,
    },
    ({ id }) =>
      answer(() => {
        const detail = getTransaction(db, id, { includeText: includeRawText });
        if (!detail) {
          throw new QueryError(
            `no transaction has the id "${id}". Ids come from list_transactions`,
          );
        }
        return presentDetail(detail, accountCurrencies(), timezone);
      }),
  );

  server.registerTool(
    "get_spending_summary",
    {
      title: "Get spending summary",
      description: getSpendingSummaryDescription(timezone),
      inputSchema: getSpendingSummaryInput,
      annotations: READ_ONLY,
    },
    (input) =>
      answer(() => {
        const range = { startDate: input.start_date, endDate: input.end_date };
        const summary = spendingSummary(db, {
          timezone,
          ...range,
          groupBy: input.group_by,
          accountIds: input.account_ids,
        });
        return presentSpending(summary, range);
      }),
  );

  server.registerTool(
    "get_balance_history",
    {
      title: "Get balance history",
      description: getBalanceHistoryDescription(timezone),
      inputSchema: getBalanceHistoryInput,
      annotations: READ_ONLY,
    },
    (input) =>
      answer(() => {
        const history = balanceHistory(db, {
          accountId: input.account_id,
          timezone,
          startDate: input.start_date,
          endDate: input.end_date,
        });
        if (!history) {
          throw new QueryError(
            `no account has the id "${input.account_id}". Ids come from list_accounts`,
          );
        }
        return presentBalanceHistory(history, timezone);
      }),
  );

  server.registerTool(
    "get_status",
    {
      title: "Get status",
      description: getStatusDescription(timezone),
      annotations: READ_ONLY,
    },
    () => answer(() => presentStatus(ledgerStatus(db), packs, timezone)),
  );

  return server;
}

// ---------------------------------------------------------------- stdio

/** One line for a ledger this server cannot serve, or null for any other error. */
function ledgerProblem(error: unknown): string | null {
  if (error instanceof LedgerNotFoundError) {
    return (
      `there is no ledger at ${error.path} yet. Run \`passbook setup\`, or \`passbook collect\` ` +
      "once, then start the server again"
    );
  }
  if (error instanceof LedgerUnreadableError) {
    return (
      `the ledger at ${error.path} cannot be read. Run \`passbook collect\` once, or ` +
      "`passbook setup`, so the collector finishes creating it, then start the server again"
    );
  }
  if (error instanceof LedgerTooNewError) {
    return (
      `the ledger was written by a newer passbook (schema ${error.found}, and this one reads ` +
      `up to ${error.supported}). Upgrade passbook, then start the server again`
    );
  }
  if (error instanceof LedgerOutdatedError) {
    return (
      `the ledger is from an older passbook (schema ${error.found}, and this one needs ` +
      `${error.supported}). Run \`passbook collect\` once to bring it up to date, then start ` +
      "the server again"
    );
  }
  return null;
}

function openForServing(path: string): Database {
  const db = openLedger(path, { readonly: true });
  try {
    assertSchemaSupported(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/** The packs the last good collector run loaded. None when no run has recorded them. */
function recordedPacks(db: Database): PackSummary[] {
  return JSON.parse(getMeta(db, "packs") ?? "[]") as PackSummary[];
}

/**
 * Serves the ledger over MCP on stdin and stdout until the client closes the stream.
 * Stdout carries the protocol and nothing else.
 *
 * A ledger that is missing, unreadable, too new or not yet migrated is not thrown: this
 * prints one line that says what to do on stderr, sets the process exit code to 1 and
 * returns. Any other failure, such as a config that does not validate, is thrown.
 */
export async function serveStdio(paths: Paths): Promise<void> {
  const config = loadConfig(paths.configDir);
  let db: Database;
  try {
    db = openForServing(paths.ledgerDb);
  } catch (error) {
    const problem = ledgerProblem(error);
    if (problem === null) throw error;
    process.stderr.write(`passbook: ${problem}\n`);
    process.exitCode = 1;
    return;
  }

  try {
    const packs = recordedPacks(db);
    const server = createServer({ db, config, includeRawText: true, packs });
    const closed = new Promise<void>((resolve) => {
      server.server.onclose = resolve;
    });
    // The transport does not watch for the end of stdin, which is how a client hangs up.
    // Close on the next turn of the loop, so a request that arrived just before the end
    // still gets its answer.
    const hangUp = (): void => {
      setImmediate(() => {
        server.close().catch(() => {});
      });
    };
    process.stdin.once("end", hangUp);
    process.stdin.once("close", hangUp);
    await server.connect(new StdioServerTransport());
    await closed;
  } finally {
    db.close();
  }
}
