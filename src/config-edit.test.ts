import { describe, expect, test } from "bun:test";
import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXAMPLE_CONFIG, parseConfig } from "./config.ts";
import { editConfig, saveSetting } from "./config-edit.ts";

const FILE = `# mine
timezone = "Asia/Qatar"

# the card
[accounts."qnb:VISA2"]   # shared
nickname = "Visa"
credit_limit = 20000

[banks.qnb]
since = "2026-01-01"
`;

describe("editConfig", () => {
  test("changes, adds and removes a key, and nothing else", () => {
    const visa = ["accounts", "qnb:VISA2"];
    expect(editConfig(FILE, [...visa, "nickname"], 'My "Visa"')).toBe(
      FILE.replace('"Visa"', '"My \\"Visa\\""'),
    );
    expect(editConfig(FILE, [...visa, "credit_limit"], null)).toBe(
      FILE.replace("credit_limit = 20000\n", ""),
    );
    expect(editConfig(FILE, ["banks", "qnb", "default_account"], "SAVPLUS1")).toBe(
      FILE.replace("[banks.qnb]\n", '[banks.qnb]\ndefault_account = "SAVPLUS1"\n'),
    );
    expect(editConfig(FILE, ["include_message_text"], false)).toBe(
      FILE.replace('Qatar"\n', 'Qatar"\ninclude_message_text = false\n'),
    );
  });

  test("adds a table that is not there", () => {
    const edited = editConfig(FILE, ["accounts", "qnb:SAVPLUS1", "nickname"], "Savings");
    expect(edited).toBe(`${FILE}\n[accounts."qnb:SAVPLUS1"]\nnickname = "Savings"\n`);
    expect(editConfig("", ["server", "port"], 7300)).toBe("[server]\nport = 7300\n");
  });

  test("works on the example config", () => {
    let text = EXAMPLE_CONFIG;
    text = editConfig(text, ["accounts", "qnb:VISA2", "credit_limit"], 500);
    text = editConfig(text, ["include_message_text"], false);
    const config = parseConfig(text, "/tmp");
    expect(config.accounts["qnb:VISA2"]?.creditLimit).toBe("500");
    expect(config.includeMessageText).toBe(false);
  });

  test("taking out what is not there changes nothing", () => {
    expect(editConfig(FILE, ["accounts", "qnb:NONE", "nickname"], null)).toBe(FILE);
    expect(editConfig(FILE, ["banks", "qnb", "default_account"], null)).toBe(FILE);
  });

  test("refuses a layout it does not follow", () => {
    const inline = 'accounts = { "qnb:VISA2" = { nickname = "Visa" } }\n';
    expect(() => editConfig(inline, ["accounts", "qnb:VISA2", "nickname"], "X")).toThrow(
      /by hand|not valid/,
    );
    const long = '[banks.qnb]\nsince = """\n2026-01-01"""\n';
    expect(() => editConfig(long, ["banks", "qnb", "since"], "2026-02-01")).toThrow(
      /by hand|not valid/,
    );
  });
});

test("saveSetting keeps a link and refuses a config that would not load", () => {
  const dir = mkdtempSync(join(tmpdir(), "passbook-config-"));
  try {
    const real = join(dir, "dotfiles.toml");
    writeFileSync(real, FILE);
    symlinkSync(real, join(dir, "config.toml"));
    saveSetting(dir, ["accounts", "qnb:VISA2", "nickname"], "Card");
    expect(lstatSync(join(dir, "config.toml")).isSymbolicLink()).toBe(true);
    const saved = readFileSync(real, "utf8");
    expect(saved).toContain('nickname = "Card"');
    expect(() => saveSetting(dir, ["accounts", "qnb:VISA2", "credit_limit"], -5)).toThrow(
      "must be a positive amount",
    );
    expect(readFileSync(real, "utf8")).toBe(saved);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
