// Finds the packs to use: the built-in ones, then the user's own.

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Pack } from "../types.ts";
import { builtinPacks } from "./builtin.ts";
import { PackError } from "./errors.ts";
import { parsePack } from "./parse.ts";

/** The `pack.yaml` of every directory under `dir`, in name order. None when `dir` is absent. */
async function localPackFiles(dir: string | undefined): Promise<string[]> {
  if (dir === undefined) return [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const files: string[] = [];
  for (const name of names.sort()) {
    const file = join(dir, name, "pack.yaml");
    if (await Bun.file(file).exists()) files.push(file);
  }
  return files;
}

/**
 * Parses built-in pack texts, then the packs under `localDir`. A local pack takes the
 * place of a built-in one with the same id. Throws `PackError` on a pack that is wrong.
 */
export async function loadPacksFrom(
  builtin: Record<string, string>,
  localDir: string | undefined,
): Promise<Pack[]> {
  const packs = new Map<string, Pack>();
  for (const name of Object.keys(builtin).sort()) {
    const source = `built-in ${name}`;
    const pack = parsePack(builtin[name] ?? "", source);
    if (packs.has(pack.id)) {
      throw new PackError(`pack ${source}: another built-in pack already has the id ${pack.id}`);
    }
    packs.set(pack.id, pack);
  }
  const local = new Set<string>();
  for (const file of await localPackFiles(localDir)) {
    const pack = parsePack(await Bun.file(file).text(), file);
    if (local.has(pack.id)) {
      throw new PackError(`pack ${file}: another local pack already has the id ${pack.id}`);
    }
    local.add(pack.id);
    packs.set(pack.id, pack);
  }
  return [...packs.values()];
}

/** The packs embedded in the binary, then the ones in `localDir` (SPEC section 3). */
export function loadPacks(opts: { localDir?: string } = {}): Promise<Pack[]> {
  return loadPacksFrom(builtinPacks, opts.localDir);
}
