import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinPacks } from "./builtin.ts";
import { loadPacks, PackError } from "./index.ts";
import { loadPacksFrom } from "./load.ts";

const yaml = (id: string, name: string) => `
id: ${id}
name: ${name}
country: QA
currency: QAR
timezone: Asia/Qatar
senders: [${id}]
templates:
  - { id: hello, kind: ignore, text: "Hello from ${name}" }
`;

let root: string;

async function writePack(dir: string, folder: string, text: string): Promise<void> {
  await mkdir(join(dir, folder), { recursive: true });
  await Bun.write(join(dir, folder, "pack.yaml"), text);
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "passbook-packs-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("loadPacksFrom", () => {
  const builtin = { beta: yaml("beta", "Built-in Beta"), alpha: yaml("alpha", "Built-in Alpha") };

  test("built-in packs come first, in name order", async () => {
    const packs = await loadPacksFrom(builtin, undefined);
    expect(packs.map((pack) => pack.name)).toEqual(["Built-in Alpha", "Built-in Beta"]);
  });

  test("a local directory that does not exist adds nothing", async () => {
    const packs = await loadPacksFrom(builtin, join(root, "absent"));
    expect(packs.map((pack) => pack.id)).toEqual(["alpha", "beta"]);
  });

  test("a local pack replaces the built-in one with its id, and new ones follow", async () => {
    const dir = join(root, "local");
    await writePack(dir, "beta", yaml("beta", "Local Beta"));
    await writePack(dir, "gamma", yaml("gamma", "Local Gamma"));
    await mkdir(join(dir, "empty"), { recursive: true });
    await Bun.write(join(dir, "notes.txt"), "not a pack");

    const packs = await loadPacksFrom(builtin, dir);
    expect(packs.map((pack) => pack.name)).toEqual(["Built-in Alpha", "Local Beta", "Local Gamma"]);
  });

  test("a local pack that is wrong names its file", async () => {
    const dir = join(root, "broken");
    await writePack(dir, "delta", "id: delta\n");
    const loading = loadPacksFrom({}, dir);
    await expect(loading).rejects.toBeInstanceOf(PackError);
    await expect(loading).rejects.toThrow(
      `pack ${join(dir, "delta", "pack.yaml")}: name is missing`,
    );
  });

  test("a built-in pack that is wrong names itself", async () => {
    await expect(loadPacksFrom({ delta: "id: delta\n" }, undefined)).rejects.toThrow(
      "pack built-in delta: name is missing",
    );
  });

  test("two local packs cannot share an id", async () => {
    const dir = join(root, "twins");
    await writePack(dir, "one", yaml("same", "One"));
    await writePack(dir, "two", yaml("same", "Two"));
    await expect(loadPacksFrom({}, dir)).rejects.toThrow(
      /another local pack already has the id same/,
    );
  });

  test("two built-in packs cannot share an id", async () => {
    const twins = { one: yaml("same", "One"), two: yaml("same", "Two") };
    await expect(loadPacksFrom(twins, undefined)).rejects.toThrow(
      /another built-in pack already has the id same/,
    );
  });
});

describe("loadPacks", () => {
  test("returns the embedded packs when there is no local directory", async () => {
    const packs = await loadPacks({});
    expect(packs).toHaveLength(Object.keys(builtinPacks).length);
  });

  test("adds the packs of a local directory", async () => {
    const dir = join(root, "mine");
    await writePack(dir, "omega", yaml("omega", "Local Omega"));
    const packs = await loadPacks({ localDir: dir });
    expect(packs.map((pack) => pack.id)).toContain("omega");
    expect(packs).toHaveLength(Object.keys(builtinPacks).length + 1);
  });
});
