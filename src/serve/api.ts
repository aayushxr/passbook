// The JSON API (SPEC 17.3, 21.5): the tools of src/mcp/tools.ts as GET requests, and the changes
// a caller with permission can make.

import { z } from "zod";
import { CursorGoneError, NotFoundError, QueryError } from "../ledger/queries.ts";
import {
  createCategoryInput,
  type createTools,
  explainGapInput,
  getBalanceHistoryInput,
  getSpendingSummaryInput,
  listChangesInput,
  listTransactionsInput,
  NotAllowedError,
  setCategoryRuleInput,
  updateCategoryInput,
  updateTransactionInput,
} from "../mcp/tools.ts";
import { LedgerBusyError } from "../statements/errors.ts";

type Tools = ReturnType<typeof createTools>;

export interface ApiCall {
  /** The path with its ids left out, for the log. */
  route: string;
  /** Answers GET. Left out at an address that only takes changes. */
  run?(tools: Tools): unknown;
  /** The changes this address takes, by method. `body` is what the caller sent. */
  changes?: Record<string, (tools: Tools, body: string) => Promise<unknown>>;
}

/** The call a URL stands for, or null when there is none. */
export function apiCall(url: URL): ApiCall | null {
  const path = url.pathname;
  const query = url.searchParams;
  /** Refuses parameters on a call that takes none, so a filter is never ignored. */
  const plain =
    <T>(run: (tools: Tools, body: string) => T) =>
    (tools: Tools, body = ""): T => {
      parseQuery(z.strictObject({}), query);
      return run(tools, body);
    };
  switch (path) {
    case "/api/v1/status":
      return { route: path, run: plain((t) => t.getStatus()) };
    case "/api/v1/accounts":
      return { route: path, run: plain((t) => t.listAccounts()) };
    case "/api/v1/categories":
      return {
        route: path,
        run: plain((t) => t.listCategories()),
        changes: {
          POST: plain((t, body) => t.createCategory(parseBody(createCategoryInput, body))),
        },
      };
    case "/api/v1/transactions":
      return {
        route: path,
        run: (t) => t.listTransactions(parseQuery(listTransactionsInput, query)),
      };
    case "/api/v1/changes":
      return { route: path, run: (t) => t.listChanges(parseQuery(listChangesInput, query)) };
    case "/api/v1/spending":
      return {
        route: path,
        run: (t) => t.getSpendingSummary(parseQuery(getSpendingSummaryInput, query)),
      };
  }
  const transaction = /^\/api\/v1\/transactions\/([^/]+)$/.exec(path)?.[1];
  if (transaction !== undefined) {
    return {
      route: "/api/v1/transactions/{id}",
      run: plain((t) => t.getTransaction({ id: decode(transaction) })),
      changes: {
        PATCH: plain((t, body) => {
          const change = parseBody(updateTransactionInput.omit({ id: true }), body);
          return t.updateTransaction({ ...change, id: decode(transaction) });
        }),
      },
    };
  }
  const gap = /^\/api\/v1\/transactions\/([^/]+)\/gap$/.exec(path)?.[1];
  if (gap !== undefined) {
    return {
      route: "/api/v1/transactions/{id}/gap",
      run: plain((t) => t.gapPurchases({ id: decode(gap) })),
      changes: {
        PUT: plain((t, body) => {
          const said = parseBody(explainGapInput.omit({ id: true, forget: true }), body);
          return t.explainGap({ ...said, id: decode(gap) });
        }),
        DELETE: plain((t, body) => {
          noBody(body);
          return t.explainGap({ id: decode(gap), forget: true });
        }),
      },
    };
  }
  const rule = /^\/api\/v1\/rules\/([^/]+)$/.exec(path)?.[1];
  if (rule !== undefined) {
    const match = () => parse(setCategoryRuleInput.pick({ match: true }), { match: decode(rule) });
    return {
      route: "/api/v1/rules/{match}",
      changes: {
        PUT: plain((t, body) => {
          const { category } = parseBody(setCategoryRuleInput.pick({ category: true }), body);
          return t.setCategoryRule({ ...match(), category });
        }),
        DELETE: plain((t, body) => {
          noBody(body);
          return t.setCategoryRule({ ...match(), remove: true });
        }),
      },
    };
  }
  const category = /^\/api\/v1\/categories\/([^/]+)$/.exec(path)?.[1];
  if (category !== undefined) {
    return {
      route: "/api/v1/categories/{id}",
      changes: {
        PATCH: plain((t, body) => {
          const change = parseBody(updateCategoryInput.omit({ id: true }), body);
          return t.updateCategory({ ...change, id: decode(category) });
        }),
        DELETE: plain((t, body) => {
          noBody(body);
          return t.removeCategory({ id: decode(category) });
        }),
      },
    };
  }
  const account = /^\/api\/v1\/accounts\/([^/]+)\/balances$/.exec(path)?.[1];
  if (account !== undefined) {
    const input = getBalanceHistoryInput.omit({ account_id: true });
    return {
      route: "/api/v1/accounts/{id}/balances",
      run: (t) => t.getBalanceHistory({ ...parseQuery(input, query), account_id: decode(account) }),
    };
  }
  return null;
}

/** The answer for an error the caller can do something about, or null for any other. */
export function callerError(error: unknown): { status: number; error: string } | null {
  if (error instanceof NotAllowedError) return { status: 403, error: error.message };
  if (error instanceof LedgerBusyError) return { status: 503, error: error.message };
  if (error instanceof NotFoundError) return { status: 404, error: error.message };
  if (error instanceof CursorGoneError) return { status: 410, error: error.message };
  if (error instanceof QueryError) return { status: 400, error: error.message };
  return null;
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new QueryError("the id in the path is not valid percent-encoding");
  }
}

const LISTS = new Set(["account_ids", "banks", "kinds", "statuses", "categories"]);
const NUMBERS = new Set(["limit", "min_amount", "max_amount", "amount"]);
const FLAGS = new Set(["spending_only"]);

/** Reads a query string as a tool's input. A list is repeated, or separated by commas. */
function parseQuery<T extends z.ZodType>(schema: T, query: URLSearchParams): z.output<T> {
  const input = new Map<string, unknown>();
  for (const name of new Set(query.keys())) {
    const values = query.getAll(name);
    const [value = "", ...more] = values;
    if (LISTS.has(name)) {
      input.set(
        name,
        values.flatMap((list) => list.split(",")),
      );
      continue;
    }
    if (more.length > 0) throw new QueryError(`${name} may be given only once`);
    if (NUMBERS.has(name) && value.trim() !== "") input.set(name, Number(value));
    else if (FLAGS.has(name) && /^(true|false)$/.test(value)) input.set(name, value === "true");
    else input.set(name, value);
  }
  return parse(schema, Object.fromEntries(input));
}

function parseBody<T extends z.ZodType>(schema: T, body: string): z.output<T> {
  let input: unknown;
  try {
    input = JSON.parse(body);
  } catch {
    throw new QueryError("the body is not valid JSON");
  }
  return parse(schema, input);
}

function noBody(body: string): void {
  if (body !== "") throw new QueryError("this request takes no body");
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  const at = issue?.path.join(".");
  throw new QueryError(`${at ? `${at}: ` : ""}${issue?.message ?? "the input is not valid"}`);
}
