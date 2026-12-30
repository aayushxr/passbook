import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigError, EXAMPLE_CONFIG, loadConfig, parseConfig } from "./config.ts";
import { sha256 } from "./text.ts";

const DIR = "/tmp/passbook-config";

// The example in SPEC section 11.
const SPEC_EXAMPLE = `timezone = "Asia/Qatar"
include_message_text = true

[packs]
dir = "~/.config/passbook/packs"

[server]
port = 7277

[banks.qnb]
since = "2025-01-01"
default_account = "SAVPLUS1"

[accounts."qnb:SAVPLUS1"]
nickname = "Savings"
currency = "QAR"

[accounts."qnb:VISA2"]
nickname = "Visa"
credit_limit = 20000

[accounts."qnb:VISA1"]
shares_limit_with = "qnb:VISA2"

[cards."qnb:MDEBIT2"]
account = "qnb:SAVPLUS1"
`;

const SPEC_CONFIG = {
  timezone: "Asia/Qatar",
  includeMessageText: true,
  allowChanges: false,
  packsDir: join(homedir(), ".config", "passbook", "packs"),
  serverPort: 7277,
  banks: { qnb: { since: "2025-01-01", defaultAccount: "SAVPLUS1" } },
  accounts: {
    "qnb:SAVPLUS1": { nickname: "Savings", currency: "QAR" },
    "qnb:VISA2": { nickname: "Visa", creditLimit: "20000" },
    "qnb:VISA1": { sharesLimitWith: "qnb:VISA2" },
  },
  cards: { "qnb:MDEBIT2": { account: "qnb:SAVPLUS1" } },
};

/** The key a config is rejected for, or fails the test when it is accepted. */
function rejectedKey(toml: string): string | null {
  try {
    parseConfig(toml, DIR);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    expect(error.name).toBe("ConfigError");
    if (error.key !== null) expect(error.message).toContain(error.key);
    return error.key;
  }
  throw new Error("expected a ConfigError");
}

describe("parseConfig", () => {
  test("reads the example in the spec", () => {
    expect(parseConfig(SPEC_EXAMPLE, DIR)).toEqual({
      ...SPEC_CONFIG,
      hash: sha256(SPEC_EXAMPLE),
    });
  });

  test("treats a missing file as an empty config", () => {
    expect(parseConfig(null, DIR)).toEqual({
      timezone: "Asia/Qatar",
      includeMessageText: true,
      allowChanges: false,
      packsDir: join(DIR, "packs"),
      serverPort: 7277,
      banks: {},
      accounts: {},
      cards: {},
      hash: sha256(""),
    });
  });

  test("gives an empty file the same config and hash as a missing one", () => {
    expect(parseConfig("", DIR)).toEqual(parseConfig(null, DIR));
  });

  test("hashes the text of the file, so a comment changes the hash", () => {
    const hash = parseConfig("# a note\n", DIR).hash;
    expect(hash).toBe(sha256("# a note\n"));
    expect(hash).not.toBe(parseConfig(null, DIR).hash);
  });

  test("leaves out the keys a table does not set", () => {
    const config = parseConfig('[banks.qnb]\n[accounts."qnb:VISA2"]\n[cards."qnb:MDEBIT2"]\n', DIR);
    expect(config.banks).toEqual({ qnb: {} });
    expect(Object.keys(config.banks.qnb ?? { since: "" })).toEqual([]);
    expect(Object.keys(config.accounts["qnb:VISA2"] ?? { nickname: "" })).toEqual([]);
    expect(Object.keys(config.cards["qnb:MDEBIT2"] ?? { account: "" })).toEqual([]);
  });

  test("accepts an account no message has mentioned", () => {
    const config = parseConfig('[accounts."nobank:NOWHERE9"]\nnickname = "Later"\n', DIR);
    expect(config.accounts["nobank:NOWHERE9"]).toEqual({ nickname: "Later" });
  });

  test("accepts any IANA time zone", () => {
    expect(parseConfig('timezone = "Europe/London"\n', DIR).timezone).toBe("Europe/London");
  });

  test("can leave message text out of get_transaction", () => {
    expect(parseConfig("include_message_text = false\n", DIR).includeMessageText).toBe(false);
    expect(rejectedKey('include_message_text = "no"\n')).toBe("include_message_text");
  });

  test("lets an assistant change things only when it says so", () => {
    expect(parseConfig(null, DIR).allowChanges).toBe(false);
    expect(parseConfig("allow_changes = true\n", DIR).allowChanges).toBe(true);
    expect(rejectedKey('allow_changes = "yes"\n')).toBe("allow_changes");
  });

  test("accepts an unquoted date for since", () => {
    expect(parseConfig("[banks.qnb]\nsince = 2025-01-01\n", DIR).banks.qnb?.since).toBe(
      "2025-01-01",
    );
  });

  describe("packs.dir", () => {
    const packsDir = (dir: string) => parseConfig(`[packs]\ndir = "${dir}"\n`, DIR).packsDir;

    test("expands a leading ~ to the home directory", () => {
      expect(packsDir("~/banks")).toBe(join(homedir(), "banks"));
      expect(packsDir("~")).toBe(homedir());
    });

    test("keeps an absolute path", () => {
      expect(packsDir("/srv/packs")).toBe("/srv/packs");
    });

    test("resolves a relative path against the config directory", () => {
      expect(packsDir("mine")).toBe(join(DIR, "mine"));
      expect(packsDir("~other/packs")).toBe(join(DIR, "~other", "packs"));
    });
  });

  describe("credit_limit", () => {
    const limit = (value: string) =>
      parseConfig(`[accounts."qnb:VISA2"]\ncredit_limit = ${value}\n`, DIR).accounts["qnb:VISA2"]
        ?.creditLimit;

    test("keeps the amount as text, since only the derivation knows the currency", () => {
      expect(limit("20000")).toBe("20000");
      expect(limit("20_000")).toBe("20000");
      expect(limit("20000.50")).toBe("20000.5");
      expect(limit("0.07")).toBe("0.07");
      expect(limit("20000.125")).toBe("20000.125");
      expect(limit("12345678901234.56")).toBe("12345678901234.56");
    });

    test("is checked against the account's currency when the config gives it", () => {
      const both = (value: string, currency: string) =>
        `[accounts."qnb:VISA2"]\ncurrency = "${currency}"\ncredit_limit = ${value}\n`;
      expect(parseConfig(both("20000.125", "KWD"), DIR).accounts["qnb:VISA2"]).toEqual({
        currency: "KWD",
        creditLimit: "20000.125",
      });
      expect(rejectedKey(both("20000.125", "QAR"))).toBe('accounts."qnb:VISA2".credit_limit');
    });

    test.each([
      "0",
      "-5",
      "20000.00005",
      "1e21",
      "1e-7",
      "inf",
      "nan",
      '"20000"',
      "true",
      "[20000]",
    ])("rejects %s", (value) => {
      expect(rejectedKey(`[accounts."qnb:VISA2"]\ncredit_limit = ${value}\n`)).toBe(
        'accounts."qnb:VISA2".credit_limit',
      );
    });
  });

  test.each([
    ['[accounts."qnb:VISA1"]\nshares_limit_with = "VISA2"', "shares_limit_with"],
    ['[accounts."qnb:VISA1"]\nshares_limit_with = "qnb:VISA1"', "shares_limit_with"],
    ['[accounts."qnb:VISA1"]\nshares_limit_with = "cbq:VISA2"', "shares_limit_with"],
    [
      '[accounts."qnb:VISA1"]\nshares_limit_with = "qnb:VISA2"\n' +
        '[accounts."qnb:VISA2"]\nshares_limit_with = "qnb:VISA3"',
      "shares_limit_with",
    ],
    ['[accounts."qnb:VISA1"]\nshares_limit_with = "qnb:VISA2"\ncredit_limit = 5', "credit_limit"],
  ])("a shared limit that cannot be right in %j", (toml, key) => {
    expect(rejectedKey(toml)).toBe(`accounts."qnb:VISA1".${key}`);
  });

  describe("errors name the key", () => {
    test.each([
      ['timezon = "Asia/Qatar"', "timezon"],
      ['[pack]\ndir = "x"', "pack"],
      ['[packs]\ndirectory = "x"', "packs.directory"],
      ['[banks.qnb]\nsinse = "2025-01-01"', "banks.qnb.sinse"],
      ['[banks.qnb]\ndefaultAccount = "SAVPLUS1"', "banks.qnb.defaultAccount"],
      ['[accounts."qnb:VISA2"]\nlimit = 1', 'accounts."qnb:VISA2".limit'],
      ['[accounts."qnb:VISA2"]\ncreditLimitMinor = 1', 'accounts."qnb:VISA2".creditLimitMinor'],
      ['[cards."qnb:MDEBIT2"]\nnickname = "x"', 'cards."qnb:MDEBIT2".nickname'],
      ['[banks."my bank"]\nsinse = "2025-01-01"', 'banks."my bank".sinse'],
    ])("unknown key in %j", (toml, key) => {
      expect(rejectedKey(toml)).toBe(key);
    });

    test.each([
      ["timezone = 3", "timezone"],
      ['timezone = "Qatar/Nowhere"', "timezone"],
      ['timezone = ""', "timezone"],
      ['packs = "~/packs"', "packs"],
      ["[packs]\ndir = 1", "packs.dir"],
      ['[packs]\ndir = ""', "packs.dir"],
      ["banks = []", "banks"],
      ['[banks]\nqnb = "2025-01-01"', "banks.qnb"],
      ["[[banks.qnb]]\nsince = 2025-01-01", "banks.qnb"],
      ["[banks.qnb]\nsince = 20250101", "banks.qnb.since"],
      ['[banks.qnb]\nsince = "01/01/2025"', "banks.qnb.since"],
      ['[banks.qnb]\nsince = "2025-02-30"', "banks.qnb.since"],
      ["[banks.qnb]\nsince = 2025-01-01T00:00:00Z", "banks.qnb.since"],
      ["[banks.qnb]\ndefault_account = 1", "banks.qnb.default_account"],
      ["[server]\nport = 80", "server.port"],
      ["[server]\nport = 65535", "server.port"],
      ['[server]\nport = "7277"', "server.port"],
      ["accounts = 1", "accounts"],
      ['[accounts."qnb:VISA2"]\ncurrency = "riyal"', 'accounts."qnb:VISA2".currency'],
      ['[accounts."qnb:VISA2"]\ncurrency = 1', 'accounts."qnb:VISA2".currency'],
      ['[accounts."qnb:VISA2"]\nnickname = 7', 'accounts."qnb:VISA2".nickname'],
      ['[accounts."qnb:VISA2"]\nnickname = " "', 'accounts."qnb:VISA2".nickname'],
      ["cards = true", "cards"],
      ['[cards."qnb:MDEBIT2"]\naccount = false', 'cards."qnb:MDEBIT2".account'],
    ])("wrong type in %j", (toml, key) => {
      expect(rejectedKey(toml)).toBe(key);
    });

    test.each([
      ['[accounts.VISA2]\nnickname = "Visa"', "accounts.VISA2"],
      ['[accounts."qnb:"]\nnickname = "Visa"', 'accounts."qnb:"'],
      ['[accounts.":VISA2"]\nnickname = "Visa"', 'accounts.":VISA2"'],
      ['[cards.MDEBIT2]\naccount = "qnb:SAVPLUS1"', "cards.MDEBIT2"],
      ['[cards."qnb:MDEBIT2"]\naccount = "SAVPLUS1"', 'cards."qnb:MDEBIT2".account'],
    ])("id that is not <pack id>:<label> in %j", (toml, key) => {
      expect(rejectedKey(toml)).toBe(key);
    });

    test("never repeats a value from the file", () => {
      for (const toml of [
        '[accounts."qnb:VISA2"]\nnickname = "Private"\ncredit_limit = "98765"',
        '[cards."qnb:MDEBIT2"]\naccount = "PrivateLabel"',
        '[banks.qnb]\nsince = "98765"',
      ]) {
        try {
          parseConfig(toml, DIR);
          throw new Error("expected a ConfigError");
        } catch (error) {
          expect(error).toBeInstanceOf(ConfigError);
          expect((error as Error).message).not.toMatch(/Private|98765/);
        }
      }
    });
  });

  test("reports text that is not TOML without a key", () => {
    expect(rejectedKey("timezone = \n")).toBeNull();
    expect(() => parseConfig("timezone = \n", DIR)).toThrow(/config\.toml is not valid TOML/);
    expect(rejectedKey('timezone = "UTC"\ntimezone = "UTC"\n')).toBeNull();
  });

  test("keeps an id that collides with an object property as an ordinary key", () => {
    const config = parseConfig('[banks.__proto__]\nsince = "2025-01-01"\n', DIR);
    expect(Object.keys(config.banks)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(config.banks)).toBe(Object.prototype);
  });
});

describe("EXAMPLE_CONFIG", () => {
  test("is an empty config as written", () => {
    expect(parseConfig(EXAMPLE_CONFIG, DIR)).toEqual({
      ...parseConfig(null, DIR),
      hash: sha256(EXAMPLE_CONFIG),
    });
  });

  test("is the spec example once its settings are uncommented", () => {
    const uncommented = EXAMPLE_CONFIG.replace(/^#(?=\S)/gm, "");
    expect(uncommented).not.toBe(EXAMPLE_CONFIG);
    expect(parseConfig(uncommented, DIR)).toEqual({ ...SPEC_CONFIG, hash: sha256(uncommented) });
  });
});

describe("loadConfig", () => {
  const root = mkdtempSync(join(tmpdir(), "passbook-config-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test("returns an empty config when the file is missing", () => {
    expect(loadConfig(root)).toEqual(parseConfig(null, root));
  });

  test("returns an empty config when the directory is missing", () => {
    const missing = join(root, "missing");
    expect(loadConfig(missing)).toEqual(parseConfig(null, missing));
  });

  test("reads config.toml from the directory", () => {
    const dir = join(root, "written");
    mkdirSync(dir);
    writeFileSync(join(dir, "config.toml"), SPEC_EXAMPLE);
    expect(loadConfig(dir)).toEqual({ ...SPEC_CONFIG, hash: sha256(SPEC_EXAMPLE) });
  });

  test("throws a ConfigError for a bad file", () => {
    const dir = join(root, "bad");
    mkdirSync(dir);
    writeFileSync(join(dir, "config.toml"), "[banks.qnb]\nsince = 5\n");
    expect(() => loadConfig(dir)).toThrow(ConfigError);
  });

  test("does not hide a config it cannot read", () => {
    const dir = join(root, "unreadable");
    mkdirSync(join(dir, "config.toml"), { recursive: true });
    expect(() => loadConfig(dir)).toThrow();
    expect(() => loadConfig(dir)).not.toThrow(ConfigError);
  });
});
