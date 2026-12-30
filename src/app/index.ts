// What the Mac app can ask of passbook (SPEC 19). The app holds no logic of its own about
// money, texts or statements: it asks here and shows the answer.

import type { Database } from "bun:sqlite";
import { z } from "zod";
import packageJson from "../../package.json";
import { collect } from "../collect/index.ts";
import { loadConfig } from "../config.ts";
import { saveSetting } from "../config-edit.ts";
import {
  categoriseShop,
  createCategory,
  removeCategory,
  removeRule,
  rulePreview,
  updateCategory,
  updateTransaction,
} from "../edits/categories.ts";
import { explainGap, forgetGap } from "../edits/gaps.ts";
import { putBack, removeFromLedger } from "../edits/removals.ts";
import { GAP_KINDS } from "../gaps/index.ts";
import type { Device } from "../ledger/devices.ts";
import { listMessages } from "../ledger/index.ts";
import { isAccountId, listRemoved } from "../ledger/removed.ts";
import { createTools, getTransactionInput, listTransactionsInput } from "../mcp/tools.ts";
import { parseHostname } from "../serve/cloudflare.ts";
import {
  addDevice,
  allDevices,
  deviceName,
  removeDevice,
  setMayChange,
  startPairing,
} from "../serve/devices.ts";
import { expose, exposeOff } from "../serve/expose.ts";
import { installServer } from "../serve/install.ts";
import { newToken, readToken } from "../serve/token.ts";
import { CollectorRunError, setup, uninstall } from "../setup/index.ts";
import { readLedger, readLedgerAsync } from "../setup/read-ledger.ts";
import { unmatchedBySender } from "../setup/unmatched.ts";
import { undoImport } from "../statements/import.ts";
import { isIsoDate, localDate, localTime, localTimeOrNull } from "../time.ts";
import type { Handler } from "./protocol.ts";
import {
  type AppDeps,
  connectClaude,
  installedState,
  linkCommand,
  messagesAccess,
} from "./state.ts";
import { missingMonths, StatementImporter, statementList } from "./statements.ts";

const none = z.strictObject({});
const picks = z.record(z.string().regex(/^\d+$/), z.string().nullable()).default({});
const statement = z.strictObject({ id: z.string(), account_id: z.string(), picks });
const accountId = z.string().regex(/^[^:\s]+:\S+$/);
const label = z.string().trim().min(1);
const one = z.strictObject({ id: z.string().min(1) });
const naming = z.strictObject({
  id: z.string().min(1),
  kind: z.enum([...GAP_KINDS.debit, ...GAP_KINDS.credit]),
  name: label.max(100).nullable(),
  date: z.string().refine(isIsoDate).nullable(),
});
const newDevice = z.strictObject({ name: deviceName, may_change: z.boolean() });

/** The settings the app can change, and no others. */
const setting = z.discriminatedUnion("name", [
  z.strictObject({
    name: z.literal("nickname"),
    account_id: accountId,
    value: label.nullable(),
  }),
  z.strictObject({
    name: z.literal("credit_limit"),
    account_id: accountId,
    value: z.number().positive().nullable(),
  }),
  z.strictObject({
    name: z.literal("shares_limit_with"),
    account_id: accountId,
    value: accountId.nullable(),
  }),
  z.strictObject({
    name: z.literal("default_account"),
    bank: z.string().min(1),
    value: label.nullable(),
  }),
  z.strictObject({ name: z.literal("include_message_text"), value: z.boolean() }),
]);

const sharing = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("off") }),
  z.strictObject({ mode: z.enum(["tailscale", "funnel"]) }),
  z.strictObject({ mode: z.literal("cloudflare"), host: z.string().min(1) }),
]);

export function createApp(deps: AppDeps): Handler {
  const { paths, binary, system, now } = deps;
  const importer = new StatementImporter(paths, now);
  const quiet = () => {};
  const options = { paths, binary, system, print: quiet };

  /** Runs `use` with the ledger's tools. The text of a message is the user's own to see. */
  const withTools = <T>(use: (tools: ReturnType<typeof createTools>, db: Database) => T): T => {
    const config = { ...loadConfig(paths.configDir), includeMessageText: true };
    return readLedger(paths.ledgerDb, (db) => use(createTools({ db, config }), db));
  };

  const presentDevice = ({ id, name, mayChange, createdAt, lastSeenAt }: Device) => {
    const { timezone } = loadConfig(paths.configDir);
    return {
      id,
      name,
      may_change: mayChange,
      created_at: localTimeOrNull(createdAt, timezone),
      last_seen_at: localTimeOrNull(lastSeenAt, timezone),
    };
  };

  const context = () => ({ paths, now: now() });

  // Changes wait for each other. Questions do not.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(change: () => Promise<T>): Promise<T> => {
    const run = last.then(change, change);
    last = run.catch(() => {});
    return run;
  };

  /** Reads new texts now, and works everything out again after a setting has changed. */
  const collectNow = async () => {
    const run = await collect({ paths, now });
    return { ok: run.ok, error: run.error, problem: run.problem, new_messages: run.seen };
  };

  const methods: Record<string, (params: unknown) => Promise<unknown> | unknown> = {
    async state(params) {
      none.parse(params);
      return { version: packageJson.version, ...(await installedState(deps)) };
    },

    async overview(params) {
      none.parse(params);
      const config = loadConfig(paths.configDir);
      const today = localDate(now().toISOString(), config.timezone);
      const { month, previous } = periods(today);
      const missing = await readLedgerAsync(paths.ledgerDb, (db) => missingMonths(db, config));
      return withTools((tools) => ({
        today,
        status: tools.getStatus(),
        ...tools.listAccounts(),
        spending: tools.getSpendingSummary({ ...month, group_by: "merchant" }).currencies,
        previous: tools
          .getSpendingSummary({ ...previous, group_by: "month" })
          .currencies.map(({ currency, total }) => ({ currency, total })),
        recent: tools.listTransactions({ limit: 5 }).transactions,
        missing,
      }));
    },

    transactions: (params) =>
      withTools((tools) => tools.listTransactions(listTransactionsInput.parse(params))),
    transaction: (params) =>
      withTools((tools) => tools.getTransaction(getTransactionInput.parse(params))),

    "gap.purchases": (params) => withTools((tools) => tools.gapPurchases(one.parse(params))),
    "gap.name"(params) {
      const { id, kind, name, date } = naming.parse(params);
      return inTurn(() => explainGap(id, { kind, name, happenedOn: date }, context()));
    },
    "gap.add"(params) {
      const { id, purchase_id } = one.extend({ purchase_id: z.string().min(1) }).parse(params);
      return inTurn(() => explainGap(id, { purchaseId: purchase_id }, context()));
    },
    "gap.forget"(params) {
      const { id } = one.parse(params);
      return inTurn(() => forgetGap(id, context()));
    },

    categories(params) {
      none.parse(params);
      return withTools((tools) => tools.listCategories());
    },
    "category.save"(params) {
      const { id, name, hidden } = z
        .strictObject({
          id: z.string().min(1).nullable(),
          name: label.max(40),
          hidden: z.boolean(),
        })
        .parse(params);
      return inTurn(async () => {
        const saved =
          id === null
            ? await createCategory(name, context())
            : await updateCategory(id, { name, hidden }, context());
        return { id: saved.id };
      });
    },
    "category.delete"(params) {
      const { id } = one.parse(params);
      return inTurn(async () => void (await removeCategory(id, context())));
    },
    "rule.preview"(params) {
      const { id, match } = one.extend({ match: z.string().max(100).nullable() }).parse(params);
      return rulePreview(id, match, paths);
    },
    "rule.delete"(params) {
      const { match } = z.strictObject({ match: z.string().min(1) }).parse(params);
      return inTurn(async () => void (await removeRule(match, context())));
    },
    "transaction.categorise"(params) {
      const { id, category, match } = one
        .extend({
          category: z.string().min(1).nullable(),
          match: z.string().min(1).max(100).nullable(),
        })
        .parse(params);
      return inTurn(() =>
        match === null
          ? updateTransaction(id, { category: { id: category } }, context())
          : categoriseShop({ id, category, match }, context()),
      );
    },
    "transaction.uncategorise"(params) {
      const { id } = one.parse(params);
      return inTurn(() => updateTransaction(id, { category: "forget" }, context()));
    },
    "transaction.note"(params) {
      const { id, note } = one.extend({ note: label.max(500).nullable() }).parse(params);
      return inTurn(() => updateTransaction(id, { note }, context()));
    },

    unmatched(params) {
      none.parse(params);
      if (messagesAccess(paths.messagesDb) !== "ok") {
        throw new Error("passbook cannot read Messages. Check its permission in Health");
      }
      const { timezone } = loadConfig(paths.configDir);
      const rows = readLedger(paths.ledgerDb, (db) => listMessages(db, "unmatched"));
      return { senders: unmatchedBySender(rows, paths.messagesDb, timezone) };
    },

    collect(params) {
      none.parse(params);
      return inTurn(collectNow);
    },

    setup(params) {
      none.parse(params);
      return inTurn(async () => {
        try {
          await setup({ ...options, openSettings: false });
          return { ok: true, reason: null };
        } catch (error) {
          if (!(error instanceof CollectorRunError)) throw error;
          return { ok: false, reason: error.reason };
        }
      });
    },
    uninstall(params) {
      none.parse(params);
      return inTurn(() => uninstall({ paths, system, print: quiet }));
    },
    "command.link"(params) {
      none.parse(params);
      return inTurn(() => linkCommand(deps));
    },
    "claude.connect"(params) {
      none.parse(params);
      return inTurn(() => connectClaude(deps));
    },

    statements(params) {
      none.parse(params);
      const config = loadConfig(paths.configDir);
      return readLedgerAsync(paths.ledgerDb, (db) => statementList(db, config));
    },
    "import.open"(params) {
      const { file, password } = z
        .strictObject({ file: z.string().min(1), password: z.string().min(1).optional() })
        .parse(params);
      return inTurn(() => importer.open(file, password));
    },
    "import.preview"(params) {
      const { id, account_id, picks } = statement.parse(params);
      return inTurn(() => importer.preview(id, account_id, picks));
    },
    "import.save"(params) {
      const { id, account_id, picks } = statement.parse(params);
      return inTurn(() => importer.save(id, account_id, picks));
    },
    "import.close"(params) {
      none.parse(params);
      return inTurn(async () => importer.close());
    },
    "import.undo"(params) {
      const { id } = z.strictObject({ id: z.string().min(1) }).parse(params);
      return inTurn(async () => void (await undoImport(id, paths)));
    },

    settings(params) {
      none.parse(params);
      const config = loadConfig(paths.configDir);
      return {
        include_message_text: config.includeMessageText,
        config_file: paths.configFile,
        removed: readLedger(paths.ledgerDb, listRemoved).map(({ id }) => id),
        default_accounts: Object.fromEntries(
          Object.entries(config.banks).flatMap(([bank, { defaultAccount }]) =>
            defaultAccount === undefined ? [] : [[bank, defaultAccount]],
          ),
        ),
        accounts: Object.fromEntries(
          Object.entries(config.accounts).map(([id, account]) => [
            id,
            {
              nickname: account.nickname ?? null,
              credit_limit: account.creditLimit === undefined ? null : Number(account.creditLimit),
              shares_limit_with: account.sharesLimitWith ?? null,
            },
          ]),
        ),
      };
    },
    "settings.set"(params) {
      const change = setting.parse(params);
      return inTurn(async () => {
        const path =
          change.name === "include_message_text"
            ? [change.name]
            : change.name === "default_account"
              ? ["banks", change.bank, change.name]
              : ["accounts", change.account_id, change.name];
        saveSetting(paths.configDir, path, change.value);
        return collectNow();
      });
    },

    "ledger.remove"(params) {
      const { id } = one.parse(params);
      return inTurn(() => removeFromLedger(id, context()));
    },
    "ledger.restore"(params) {
      const { id } = one.parse(params);
      return inTurn(async () => {
        await putBack(id, context());
        // An account is back already. A bank's texts have to be read again.
        return isAccountId(id) ? { ok: true, problem: null } : collectNow();
      });
    },

    "sharing.set"(params) {
      const request = sharing.parse(params);
      return inTurn(async () => {
        if (request.mode === "off") {
          await exposeOff(options);
          return { reachable: false };
        }
        const wanted =
          request.mode === "cloudflare"
            ? { mode: request.mode, host: parseHostname(request.host) }
            : { mode: request.mode, httpsPort: 443 };
        return { reachable: await expose(wanted, options) };
      });
    },
    async devices(params) {
      none.parse(params);
      return { devices: (await allDevices(paths, system)).map(presentDevice) };
    },
    "device.add"(params) {
      const { name, may_change } = newDevice.parse(params);
      return inTurn(async () => {
        const { token, device } = await addDevice({ name, mayChange: may_change }, paths, now());
        return { token, device: presentDevice(device) };
      });
    },
    "device.pair"(params) {
      const { name, may_change } = newDevice.parse(params);
      return inTurn(async () => {
        const wanted = { name, mayChange: may_change };
        const { address, expiresAt } = await startPairing(wanted, paths, now());
        const { timezone } = loadConfig(paths.configDir);
        return { address, expires_at: localTime(expiresAt, timezone) };
      });
    },
    "device.allow"(params) {
      const { id, may_change } = one.extend({ may_change: z.boolean() }).parse(params);
      return inTurn(async () => ({
        device: presentDevice(await setMayChange(id, may_change, paths, now())),
      }));
    },
    "device.remove"(params) {
      const { id } = one.parse(params);
      return inTurn(() => removeDevice(id, options, now()));
    },

    async token(params) {
      none.parse(params);
      return { token: await readToken(system) };
    },
    "token.new"(params) {
      none.parse(params);
      return inTurn(async () => {
        await newToken(system);
        // The server reads the token when it starts.
        const { server } = await installedState(deps);
        if (server.program !== null) await installServer(options);
      });
    },
  };

  return async (method, params) => {
    const answer = Object.hasOwn(methods, method) ? methods[method] : undefined;
    if (!answer) throw new Error(`this passbook does not know "${method}"`);
    try {
      return await answer(params);
    } catch (error) {
      // A zod error can repeat what was sent.
      if (error instanceof z.ZodError) {
        const [issue] = error.issues;
        throw new Error(`${method}: ${issue?.path.join(".") || "the request"} is not valid`);
      }
      throw error;
    }
  };
}

/** This month so far, and the same days of the month before. The ends are exclusive. */
export function periods(today: string) {
  const [year = 0, month = 0, day = 0] = today.split("-").map(Number);
  const date = (y: number, m: number, d: number) =>
    new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
  const daysBefore = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
  return {
    month: { start_date: date(year, month, 1), end_date: date(year, month, day + 1) },
    previous: {
      start_date: date(year, month - 1, 1),
      end_date: date(year, month - 1, Math.min(day, daysBefore) + 1),
    },
  };
}
