// Changes one setting in config.toml and leaves the rest of the file, comments included, as
// it is (SPEC 19.3). Bun reads TOML but does not write it, so this edits lines. Every edit is
// checked by reading the result back: a file laid out in a way this does not follow is
// refused, never damaged.

import { chmodSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, configKey, parseConfig } from "./config.ts";

export type SettingValue = string | number | boolean | null;

type Table = { [key: string]: unknown };

/** `text` with the setting at `path` set to `value`, or taken out when that is null. */
export function editConfig(text: string, path: readonly string[], value: SettingValue): string {
  const key = path.at(-1) ?? "";
  const table = path.slice(0, -1);
  const lines = text.split("\n");

  // Where the table's own lines are. The top of the file has no heading.
  let start = 0;
  if (table.length > 0) {
    const at = lines.findIndex((line) => sameHeading(line, table));
    start = at === -1 ? lines.length : at + 1;
    if (at === -1 && value !== null) {
      while (lines.at(-1)?.trim() === "") lines.pop();
      if (lines.length > 0) lines.push("");
      lines.push(`[${configKey(table)}]`, "");
      start = lines.length - 1;
    }
  }
  const next = lines.findIndex((line, i) => i >= start && /^\s*\[/.test(line));
  const end = next === -1 ? lines.length : next;
  const own = lines.findIndex((line, i) => i >= start && i < end && keyOf(line) === key);
  const written = `${configKey([key])} = ${JSON.stringify(value)}`;
  if (own !== -1) lines.splice(own, 1, ...(value === null ? [] : [written]));
  else if (value !== null)
    lines.splice(table.length > 0 ? start : lastTopLine(lines, end), 0, written);

  const edited = lines.join("\n");
  if (!Bun.deepEquals(read(edited), expected(read(text), path, value), true)) {
    throw new ConfigError(
      configKey(path),
      `config.toml is laid out in a way passbook cannot edit. Change ${configKey(path)} by hand`,
    );
  }
  return edited;
}

/** Edits the file, and leaves it alone when the result would not be a valid config. */
export function saveSetting(configDir: string, path: readonly string[], value: SettingValue): void {
  let file = join(configDir, "config.toml");
  let text = "";
  try {
    // The file can be a link into someone's dotfiles, which a rename would replace.
    file = realpathSync(file);
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const edited = editConfig(text, path, value);
  parseConfig(edited, configDir);
  const partial = `${file}.new`;
  writeFileSync(partial, edited, { mode: 0o600 });
  chmodSync(partial, 0o600);
  renameSync(partial, file);
}

const read = (text: string): Table => {
  try {
    return Bun.TOML.parse(text) as Table;
  } catch {
    throw new ConfigError(null, "config.toml is not valid TOML, so passbook will not change it");
  }
};

/** What the file should say after the edit. An emptied table may stay. */
function expected(root: Table, path: readonly string[], value: SettingValue): Table {
  const copy = structuredClone(root);
  let table = copy;
  for (const part of path.slice(0, -1)) {
    if (!Object.hasOwn(table, part)) {
      if (value === null) return copy;
      table[part] = {};
    }
    table = table[part] as Table;
  }
  const key = path.at(-1) ?? "";
  if (value === null) delete table[key];
  else table[key] = value;
  return copy;
}

function sameHeading(line: string, table: readonly string[]): boolean {
  if (!/^\s*\[[^[]/.test(line)) return false;
  try {
    let at = Bun.TOML.parse(line) as Table;
    for (const part of table) {
      if (!Object.hasOwn(at, part)) return false;
      at = at[part] as Table;
    }
    return Object.keys(at).length === 0;
  } catch {
    return false;
  }
}

/** The key a line sets, or null. */
function keyOf(line: string): string | null {
  const key = /^\s*([A-Za-z0-9_-]+|"[^"]*"|'[^']*')\s*=/.exec(line)?.[1];
  return key?.replace(/^["']|["']$/g, "") ?? null;
}

/** After the last setting above the first table, so it does not land under a comment for one. */
function lastTopLine(lines: string[], end: number): number {
  for (let i = end - 1; i >= 0; i--) if (keyOf(lines[i] ?? "") !== null) return i + 1;
  return 0;
}
