// Runs the fixtures of every pack in `packs/`, and checks that each is embedded.

import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { builtinPacks } from "../src/packs/builtin.ts";
import { loadPacks, testPack } from "../src/packs/index.ts";
import { sha256 } from "../src/text.ts";

const PACKS_DIR = join(import.meta.dir, "..", "packs");

/** The directories under `packs/` that hold a `pack.yaml`. One without is not a pack yet. */
const packs = readdirSync(PACKS_DIR)
  .sort()
  .filter((name) => existsSync(join(PACKS_DIR, name, "pack.yaml")));

for (const name of packs) {
  test(`pack ${name} passes its fixtures`, async () => {
    const { fixtures, failures } = await testPack(join(PACKS_DIR, name));
    expect(failures).toEqual([]);
    expect(fixtures).toBeGreaterThan(0);
  });
}

test("every pack in packs/ is embedded through src/packs/builtin.ts, and no other", async () => {
  expect(Object.keys(builtinPacks).sort()).toEqual(packs);
  for (const name of packs) {
    const onDisk = await Bun.file(join(PACKS_DIR, name, "pack.yaml")).text();
    expect(sha256(builtinPacks[name] ?? "")).toBe(sha256(onDisk));
  }
});

test("the built-in packs load together", async () => {
  const loaded = await loadPacks({});
  expect(loaded).toHaveLength(packs.length);
});
