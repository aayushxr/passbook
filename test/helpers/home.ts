// A passbook home for one test: its own Messages database, data and config directories in
// a temporary directory. Nothing here can reach the real ones.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openLedger } from "../../src/ledger/index.ts";
import { type Paths, resolvePaths } from "../../src/paths.ts";

export interface TestHome {
  dir: string;
  paths: Paths;
  /** The environment that points a child process at this home. */
  env: Record<string, string>;
  writeConfig(toml: string): void;
  /** Writes `packs/<name>/pack.yaml` in the config directory. */
  writePack(name: string, yaml: string): void;
  cleanup(): void;
}

export function testHome(): TestHome {
  const dir = mkdtempSync(join(tmpdir(), "passbook-home-"));
  const env = {
    HOME: dir,
    PASSBOOK_MESSAGES_DB: join(dir, "chat.db"),
    PASSBOOK_DATA_DIR: join(dir, "data"),
    PASSBOOK_CONFIG_DIR: join(dir, "config"),
  };
  const paths = resolvePaths(env);
  mkdirSync(paths.configDir, { recursive: true });
  return {
    dir,
    paths,
    env,
    writeConfig: (toml) => writeFileSync(paths.configFile, toml),
    writePack(name, yaml) {
      mkdirSync(join(paths.configDir, "packs", name), { recursive: true });
      writeFileSync(join(paths.configDir, "packs", name, "pack.yaml"), yaml);
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Every row of every ledger table but `runs`, for comparing before and after. */
export function ledgerContents(path: string): Record<string, unknown[]> {
  const db = openLedger(path);
  try {
    const tables = ["meta", "messages", "accounts", "cards", "transactions"];
    return Object.fromEntries(
      tables.map((table) => [table, db.query(`SELECT * FROM ${table} ORDER BY 1`).all()]),
    );
  } finally {
    db.close();
  }
}
