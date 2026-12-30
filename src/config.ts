// Loads and validates config.toml (SPEC section 11). Every key is optional.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { MAX_MINOR_UNIT_DIGITS, toMinorUnits } from "./money.ts";
import { sha256 } from "./text.ts";
import { isIsoDate, isTimezone } from "./time.ts";
import type { Config } from "./types.ts";

export const DEFAULT_TIMEZONE = "Asia/Qatar";
export const DEFAULT_SERVER_PORT = 7277;

/**
 * A config file passbook cannot use. `key` is the dotted path of the key at fault, such as
 * `accounts."qnb:VISA2".credit_limit`, or null when the file is not valid TOML. The
 * message names the key and never repeats a value from the file.
 */
export class ConfigError extends Error {
  override name = "ConfigError";
  readonly key: string | null;

  constructor(key: string | null, message: string) {
    super(message);
    this.key = key;
  }
}

/** What `passbook setup` writes when there is no config. Every setting is commented out. */
export const EXAMPLE_CONFIG = `# passbook settings. Every key is optional, and an empty file is a valid config.
# To use a setting, remove the "#" in front of it and in front of its [table] line.

# The time zone that date filters and displayed times use.
#timezone = "Asia/Qatar"

# Whether an assistant can read the original text of a transaction's message. Change it to
# false to keep the text on this Mac.
#include_message_text = true

# Whether an assistant on this Mac can change categories, rules and notes, and say what a gap
# was, when you ask it to. Restart the assistant after changing it.
#allow_changes = false

# Where your own bank packs live. A pack here replaces a built-in pack with the same id.
#[packs]
#dir = "~/.config/passbook/packs"

# The port \`passbook serve\` listens on. It also uses the next one up.
#[server]
#port = 7277

# One table per bank, named by pack id.
# since: leave out messages from before this date.
# default_account: the account label to use when a message names no account.
#[banks.qnb]
#since = "2025-01-01"
#default_account = "SAVPLUS1"

# One table per account, named "<pack id>:<label>".
# currency: the currency of the account's balance, for a bank that does not print it.
# credit_limit: in that currency, so 20000 means QAR 20,000.
#[accounts."qnb:SAVPLUS1"]
#nickname = "Savings"
#currency = "QAR"

#[accounts."qnb:VISA2"]
#nickname = "Visa"
#credit_limit = 20000

# For credit cards that draw on one limit. Set credit_limit on the other card only.
#[accounts."qnb:VISA1"]
#shares_limit_with = "qnb:VISA2"

# One table per card, to name the account it draws on when passbook cannot tell. A card the
# bank names only by its last four digits is "cbq:1234".
#[cards."qnb:MDEBIT2"]
#account = "qnb:SAVPLUS1"
`;

type Table = Record<string, unknown>;
type Path = readonly string[];

const ROOT_KEYS = [
  "timezone",
  "include_message_text",
  "allow_changes",
  "packs",
  "server",
  "banks",
  "accounts",
  "cards",
];
const ACCOUNT_KEYS = ["nickname", "currency", "credit_limit", "shares_limit_with"];
const ID_FORM = '"<pack id>:<label>", like "qnb:SAVPLUS1"';

/**
 * Validates the text of a config file. `tomlText` is null when there is no file, which is
 * an empty config. `configDir` is where the file lives: the default packs directory is
 * inside it and a relative `packs.dir` is resolved against it.
 */
export function parseConfig(tomlText: string | null, configDir: string): Config {
  const root = parseToml(tomlText ?? "");
  checkKeys(root, [], ROOT_KEYS);

  const packs = root.packs === undefined ? {} : table(root.packs, ["packs"], ["dir"]);
  const dir = optionalString(packs, ["packs", "dir"]);

  const server = root.server === undefined ? {} : table(root.server, ["server"], ["port"]);

  const config: Config = {
    timezone: readTimezone(root.timezone),
    includeMessageText: optionalBoolean(root, ["include_message_text"]) ?? true,
    allowChanges: optionalBoolean(root, ["allow_changes"]) ?? false,
    packsDir: dir === undefined ? resolve(configDir, "packs") : expandDir(dir, configDir),
    serverPort: readPort(server.port),
    banks: section(root, "banks", ["since", "default_account"], (entry, path) => {
      const bank: Config["banks"][string] = {};
      if (entry.since !== undefined) bank.since = readDate(entry.since, [...path, "since"]);
      const defaultAccount = optionalString(entry, [...path, "default_account"]);
      if (defaultAccount !== undefined) bank.defaultAccount = defaultAccount;
      return bank;
    }),
    accounts: section(root, "accounts", ACCOUNT_KEYS, (entry, path) => {
      requireId(path);
      const account: Config["accounts"][string] = {};
      const nickname = optionalString(entry, [...path, "nickname"]);
      if (nickname !== undefined) account.nickname = nickname;
      const currency = optionalString(entry, [...path, "currency"]);
      if (currency !== undefined) {
        if (!/^[A-Z]{3}$/.test(currency)) {
          fail([...path, "currency"], 'must be a currency code in capitals, like "QAR"');
        }
        account.currency = currency;
      }
      if (entry.credit_limit !== undefined) {
        const limitPath = [...path, "credit_limit"];
        account.creditLimit = readCreditLimit(entry.credit_limit, limitPath);
        if (currency !== undefined && toMinorUnits(account.creditLimit, currency) === undefined) {
          fail(limitPath, `is too large or has more decimal places than ${currency} allows`);
        }
      }
      const limitPath = [...path, "shares_limit_with"];
      const shares = optionalString(entry, limitPath);
      if (shares !== undefined) {
        if (!isId(shares)) fail(limitPath, `must be an account id, ${ID_FORM}`);
        account.sharesLimitWith = shares;
      }
      return account;
    }),
    cards: section(root, "cards", ["account"], (entry, path) => {
      requireId(path);
      const card: Config["cards"][string] = {};
      const account = optionalString(entry, [...path, "account"]);
      if (account !== undefined) {
        if (!isId(account)) fail([...path, "account"], `must be an account id, ${ID_FORM}`);
        card.account = account;
      }
      return card;
    }),
    hash: sha256(tomlText ?? ""),
  };
  checkSharedLimits(config.accounts);
  return config;
}

/** One account holds the limit, and every account that shares it names that one. */
function checkSharedLimits(accounts: Config["accounts"]): void {
  for (const [id, { sharesLimitWith, creditLimit }] of Object.entries(accounts)) {
    if (sharesLimitWith === undefined) continue;
    const path = ["accounts", id, "shares_limit_with"];
    if (sharesLimitWith === id) fail(path, "must name another account");
    if (sharesLimitWith.split(":")[0] !== id.split(":")[0]) {
      fail(path, "must name an account at the same bank");
    }
    if (Object.hasOwn(accounts, sharesLimitWith) && accounts[sharesLimitWith]?.sharesLimitWith) {
      fail(path, "must name the account that holds the limit, not one that shares it");
    }
    if (creditLimit !== undefined) {
      fail(["accounts", id, "credit_limit"], "belongs on the account named in shares_limit_with");
    }
  }
}

/** Reads `config.toml` from `configDir`. A missing file is an empty config. */
export function loadConfig(configDir: string): Config {
  let text: string | null;
  try {
    text = readFileSync(join(configDir, "config.toml"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    text = null;
  }
  return parseConfig(text, configDir);
}

function parseToml(text: string): Table {
  try {
    return Bun.TOML.parse(text) as Table;
  } catch (error) {
    const reason = error instanceof Error ? error.message.replace(/^TOML Parse error:\s*/, "") : "";
    throw new ConfigError(null, `config.toml is not valid TOML${reason ? `: ${reason}` : ""}`);
  }
}

/** `banks.qnb.since`, with any part that is not a bare TOML key in quotes. */
export function configKey(path: Path): string {
  return path
    .map((part) => (/^[A-Za-z0-9_-]+$/.test(part) ? part : JSON.stringify(part)))
    .join(".");
}

function fail(path: Path, problem: string): never {
  const key = configKey(path);
  throw new ConfigError(key, `config.toml: ${key} ${problem}`);
}

function checkKeys(value: Table, path: Path, allowed: readonly string[]): void {
  for (const key of Object.keys(value)) {
    if (allowed.includes(key)) continue;
    const unknown = configKey([...path, key]);
    throw new ConfigError(unknown, `config.toml: unknown key ${unknown}`);
  }
}

/** A TOML table, and nothing else: arrays and dates are objects too. */
function table(value: unknown, path: Path, allowed?: readonly string[]): Table {
  if (typeof value !== "object" || value === null) fail(path, "must be a table");
  if (Object.getPrototypeOf(value) !== Object.prototype) fail(path, "must be a table");
  if (allowed) checkKeys(value as Table, path, allowed);
  return value as Table;
}

/** Reads a section whose tables are keyed by an id, such as `[banks.<pack id>]`. */
function section<T>(
  root: Table,
  name: string,
  allowed: readonly string[],
  read: (entry: Table, path: Path) => T,
): Record<string, T> {
  if (root[name] === undefined) return {};
  const entries = Object.entries(table(root[name], [name])).map(([id, entry]): [string, T] => {
    const path = [name, id];
    return [id, read(table(entry, path, allowed), path)];
  });
  // fromEntries defines own properties, so an id like `__proto__` stays an ordinary key.
  return Object.fromEntries(entries);
}

function optionalBoolean(table: Table, path: Path): boolean | undefined {
  const value = table[path.at(-1) ?? ""];
  if (value !== undefined && typeof value !== "boolean") fail(path, "must be true or false");
  return value;
}

function optionalString(entry: Table, path: Path): string | undefined {
  const value = entry[path[path.length - 1] ?? ""];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") fail(path, "must be a non-empty string");
  return value;
}

function isId(value: string): boolean {
  return /^[^:\s]+:\S+$/.test(value);
}

function requireId(path: Path): void {
  if (!isId(path[path.length - 1] ?? "")) fail(path, `must be named ${ID_FORM}`);
}

function readTimezone(value: unknown): string {
  if (value === undefined) return DEFAULT_TIMEZONE;
  if (typeof value === "string" && isTimezone(value)) return value;
  return fail(["timezone"], `must be an IANA time zone, like "${DEFAULT_TIMEZONE}"`);
}

function readPort(value: unknown): number {
  if (value === undefined) return DEFAULT_SERVER_PORT;
  // The next port up is used too.
  if (typeof value === "number" && Number.isInteger(value) && value >= 1024 && value < 65535) {
    return value;
  }
  return fail(["server", "port"], "must be a whole number from 1024 to 65534");
}

function readDate(value: unknown, path: Path): string {
  // An unquoted TOML date arrives as a Temporal.PlainDate, which prints as the same date.
  const unquoted = Object.prototype.toString.call(value) === "[object Temporal.PlainDate]";
  const text = unquoted ? String(value) : value;
  if (typeof text !== "string" || !isIsoDate(text)) {
    fail(path, 'must be a date, like "2025-01-01"');
  }
  return text;
}

/**
 * The limit as decimal text. The account's currency decides how many decimal places it may
 * have, and only the derivation knows that, so this checks no more than any currency allows.
 */
function readCreditLimit(value: unknown, path: Path): string {
  const text = typeof value === "number" ? String(value) : "";
  if (!/^\d+(?:\.\d+)?$/.test(text) || Number(text) <= 0 || !fitsSomeCurrency(text)) {
    fail(path, "must be a positive amount, like 20000 or 20000.50");
  }
  return text;
}

function fitsSomeCurrency(amount: string): boolean {
  return (amount.split(".")[1]?.length ?? 0) <= MAX_MINOR_UNIT_DIGITS;
}

/** A leading `~` is the home directory. Anything else relative is relative to the config. */
function expandDir(dir: string, configDir: string): string {
  if (dir === "~") return homedir();
  if (dir.startsWith("~/")) return join(homedir(), dir.slice(2));
  return resolve(configDir, dir);
}
