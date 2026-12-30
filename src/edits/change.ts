// Changes to what the user said, which end in a rebuild (SPEC 20, 21).

import type { Database } from "bun:sqlite";
import { rebuild } from "../collect/rebuild.ts";
import { loadConfig } from "../config.ts";
import { recordedPacks, replaceDerived } from "../ledger/index.ts";
import { listStatements } from "../ledger/statements.ts";
import type { Paths } from "../paths.ts";
import { withLedger } from "../statements/import.ts";
import type { Config, DeriveOutput } from "../types.ts";

export interface EditContext {
  paths: Paths;
  now: Date;
  /** How long to wait for a collector run to end. Half a minute when left out. */
  lockWaitMs?: number;
}

/**
 * Runs `change` and works every row out again, in one transaction and with no collector run
 * beside it. When `change` or `check` throws, the ledger stays as it was.
 */
export async function changeLedger<T>(
  { paths, lockWaitMs }: EditContext,
  change: (db: Database, config: Config) => T,
  check: (out: DeriveOutput) => void = () => {},
): Promise<T> {
  return withLedger(
    paths,
    (db) => {
      // Read once nothing else runs. An older one would undo a setting saved during the wait.
      const config = loadConfig(paths.configDir);
      return db
        .transaction(() => {
          const result = change(db, config);
          const { output } = rebuild(db, config, recordedPacks(db).known, listStatements(db));
          check(output);
          replaceDerived(db, output);
          return result;
        })
        .immediate();
    },
    lockWaitMs,
  );
}
