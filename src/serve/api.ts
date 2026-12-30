// The read-only JSON API (SPEC 17.3): the tools of src/mcp/tools.ts as GET requests.

import { z } from "zod";
import { CursorGoneError, QueryError } from "../ledger/queries.ts";
import {
  type createTools,
  getBalanceHistoryInput,
  getSpendingSummaryInput,
  listChangesInput,
  listTransactionsInput,
  NotFoundError,
} from "../mcp/tools.ts";

type Tools = ReturnType<typeof createTools>;

export interface ApiCall {
  /** The path with its ids left out, for the log. */
  route: string;
  run(tools: Tools): unknown;
}

/** The call a URL stands for, or null when there is none. */
export function apiCall(url: URL): ApiCall | null {
  const path = url.pathname;
  const query = url.searchParams;
  /** Refuses parameters on a call that takes none, so a filter is never ignored. */
  const plain = (run: ApiCall["run"]): ApiCall["run"] => {
    return (tools) => {
      parseQuery(z.strictObject({}), query);
      return run(tools);
    };
  };
  switch (path) {
    case "/api/v1/status":
      return { route: path, run: plain((t) => t.getStatus()) };
    case "/api/v1/accounts":
      return { route: path, run: plain((t) => t.listAccounts()) };
    case "/api/v1/categories":
      return { route: path, run: plain((t) => t.listCategories()) };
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

/** The answer for an error that is the caller's doing, or null for any other. */
export function callerError(error: unknown): { status: number; error: string } | null {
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
  const result = schema.safeParse(Object.fromEntries(input));
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  const at = issue?.path.join(".");
  throw new QueryError(`${at ? `${at}: ` : ""}${issue?.message ?? "the input is not valid"}`);
}
