// What `passbook collect` does after a run (SPEC 9).

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import type { TestHome } from "../../test/helpers/home.ts";
import { createMessagesDb } from "../../test/helpers/messages-db.ts";
import { awaitsUpgrade } from "../ledger/index.ts";
import { MIGRATIONS } from "../ledger/schema.ts";
import type { Paths } from "../paths.ts";
import { type FakeSystem, fakeSystem, setupHome } from "../setup/testing.ts";
import { run } from "./collect.ts";

let home: TestHome;
let paths: Paths;
let system: FakeSystem;
beforeEach(() => {
  ({ home, paths } = setupHome());
  createMessagesDb(paths.messagesDb, []);
  system = fakeSystem();
  system.serverLoaded = true;
});
afterEach(() => home.cleanup());

/** A ledger as passbook 0.1.0 left it. */
function oldLedger() {
  mkdirSync(paths.dataDir, { recursive: true });
  const db = new Database(paths.ledgerDb, { create: true });
  for (const step of MIGRATIONS.slice(0, 3)) db.run(step);
  db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', '3')");
  db.close();
}

test("restarts a running server after it upgraded the ledger, and only then", async () => {
  oldLedger();
  expect(awaitsUpgrade(paths.ledgerDb)).toBe(true);
  expect(await run([], system, paths)).toBe(0);
  expect(system.calls).toEqual(["kickstart -k gui/501/io.github.aayushxr.passbook.serve"]);
  expect(awaitsUpgrade(paths.ledgerDb)).toBe(false);
  await run([], system, paths);
  expect(system.calls).toHaveLength(1);
});

test("starts no server that was not running", async () => {
  oldLedger();
  system.serverLoaded = false;
  await run([], system, paths);
  expect(system.calls).toEqual([]);
});
