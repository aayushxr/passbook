// The JSON API (SPEC 17.3, 21.5): the tools of src/mcp/tools.ts as GET requests, and the changes
// a caller with permission can make.

import { z } from "zod";
import { CursorGoneError, NotFoundError, QueryError } from "../ledger/queries.ts";
import {
  createCategoryInput,
  type createTools,
  explainGapInput,
  getBalanceHistoryInput,
  getCashFlowInput,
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

interface Asked {
  /** What stands in the path for the part in braces. Throws when it cannot be decoded. */
  part(): string;
  query: URLSearchParams;
  body: string;
}

interface Route {
  /** The path, with a part that differs in braces. */
  route: string;
  get?(tools: Tools, asked: Asked): unknown;
  changes?: Record<string, (tools: Tools, asked: Asked) => Promise<unknown>>;
}

/** Refuses parameters on a call that takes none, so a filter is never ignored. */
const plain =
  <T>(run: (tools: Tools, asked: Asked) => T) =>
  (tools: Tools, asked: Asked): T => {
    parseQuery(z.strictObject({}), asked.query);
    return run(tools, asked);
  };

/** The same for a change that takes no body either. */
const bare = <T>(run: (tools: Tools, asked: Asked) => T) =>
  plain((tools, asked): T => {
    if (asked.body !== "") throw new QueryError("this request takes no body");
    return run(tools, asked);
  });

const matchIn = (asked: Asked) =>
  parse(setCategoryRuleInput.pick({ match: true }), { match: asked.part() });

/** Every address but the one for pairing. openapi.yaml describes each, and a test compares them. */
export const ROUTES: readonly Route[] = [
  { route: "/api/v1/status", get: plain((t) => t.getStatus()) },
  { route: "/api/v1/accounts", get: plain((t) => t.listAccounts()) },
  { route: "/api/v1/net-worth", get: plain((t) => t.getNetWorth()) },
  {
    route: "/api/v1/accounts/{id}/balances",
    get(t, { part, query }) {
      const input = parseQuery(getBalanceHistoryInput.omit({ account_id: true }), query);
      return t.getBalanceHistory({ ...input, account_id: part() });
    },
  },
  {
    route: "/api/v1/transactions",
    get: (t, { query }) => t.listTransactions(parseQuery(listTransactionsInput, query)),
  },
  {
    route: "/api/v1/transactions/{id}",
    get: plain((t, { part }) => t.getTransaction({ id: part() })),
    changes: {
      PATCH: plain((t, { part, body }) => {
        const change = parseBody(updateTransactionInput.omit({ id: true }), body);
        return t.updateTransaction({ ...change, id: part() });
      }),
    },
  },
  {
    route: "/api/v1/transactions/{id}/gap",
    get: plain((t, { part }) => t.gapPurchases({ id: part() })),
    changes: {
      PUT: plain((t, { part, body }) => {
        const said = parseBody(explainGapInput.omit({ id: true, forget: true }), body);
        return t.explainGap({ ...said, id: part() });
      }),
      DELETE: bare((t, { part }) => t.explainGap({ id: part(), forget: true })),
    },
  },
  {
    route: "/api/v1/changes",
    get: (t, { query }) => t.listChanges(parseQuery(listChangesInput, query)),
  },
  {
    route: "/api/v1/cash-flow",
    get: (t, { query }) => t.getCashFlow(parseQuery(getCashFlowInput, query)),
  },
  {
    route: "/api/v1/spending",
    get: (t, { query }) => t.getSpendingSummary(parseQuery(getSpendingSummaryInput, query)),
  },
  {
    route: "/api/v1/categories",
    get: plain((t) => t.listCategories()),
    changes: {
      POST: plain((t, { body }) => t.createCategory(parseBody(createCategoryInput, body))),
    },
  },
  {
    route: "/api/v1/categories/{id}",
    changes: {
      PATCH: plain((t, { part, body }) => {
        const change = parseBody(updateCategoryInput.omit({ id: true }), body);
        return t.updateCategory({ ...change, id: part() });
      }),
      DELETE: bare((t, { part }) => t.removeCategory({ id: part() })),
    },
  },
  {
    route: "/api/v1/rules/{match}",
    changes: {
      PUT: plain((t, asked) => {
        const { category } = parseBody(setCategoryRuleInput.pick({ category: true }), asked.body);
        return t.setCategoryRule({ ...matchIn(asked), category });
      }),
      DELETE: bare((t, asked) => t.setCategoryRule({ ...matchIn(asked), remove: true })),
    },
  },
];

const PATTERNS = ROUTES.map((route) => ({
  ...route,
  pattern: new RegExp(`^${route.route.replace(/\{\w+\}/, "([^/]+)")}$`),
}));

/** The call a URL stands for, or null when there is none. */
export function apiCall(url: URL): ApiCall | null {
  for (const { route, pattern, get, changes } of PATTERNS) {
    const found = pattern.exec(url.pathname);
    if (!found) continue;
    const asked = (body: string): Asked => ({
      part: () => decode(found[1] ?? ""),
      query: url.searchParams,
      body,
    });
    return {
      route,
      ...(get && { run: (tools: Tools) => get(tools, asked("")) }),
      ...(changes && {
        changes: Object.fromEntries(
          Object.entries(changes).map(([method, change]) => [
            method,
            (tools: Tools, body: string) => change(tools, asked(body)),
          ]),
        ),
      }),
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
const FLAGS = new Set(["spending_only", "cash_flow_only"]);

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

function parse<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const [issue] = result.error.issues;
  const at = issue?.path.join(".");
  throw new QueryError(`${at ? `${at}: ` : ""}${issue?.message ?? "the input is not valid"}`);
}
