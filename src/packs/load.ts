// Finds the packs to use: the built-in ones, then the user's own.

import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { normalise } from "../text.ts";
import type { Pack, SkippedPack } from "../types.ts";
import { builtinPacks } from "./builtin.ts";
import { PackError } from "./errors.ts";
import { isMapping } from "./mapping.ts";
import { parsePack } from "./parse.ts";

export interface LoadedPacks {
  /** Built-in packs in name order, then the local ones that replace none. */
  packs: Pack[];
  /** The directory of each local pack in `packs`, by pack id. */
  localDirs: Map<string, string>;
  /** Local packs that could not be used. `id` is null when the file does not give one. */
  skipped: (SkippedPack & { id: string | null })[];
}

/** The directories under `dir` that hold a `pack.yaml`, in order. None when `dir` is absent. */
async function localPackDirs(dir: string | undefined): Promise<string[]> {
  if (dir === undefined) return [];
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const found: string[] = [];
  for (const name of names.sort()) {
    if (await Bun.file(join(dir, name, "pack.yaml")).exists()) found.push(name);
  }
  return found;
}

/** The id a pack file gives, however wrong the rest of it is. */
function idOf(yamlText: string): string | null {
  try {
    const document = Bun.YAML.parse(yamlText);
    return isMapping(document) && typeof document.id === "string" ? document.id : null;
  } catch {
    return null;
  }
}

/** One line for a local pack that failed. Only a `PackError` is written to be shown. */
function describe(dir: string, error: unknown): string {
  if (error instanceof PackError) return normalise(error.message);
  return `pack ${dir}: cannot be read (${error instanceof Error ? error.name : "Error"})`;
}

/**
 * Parses built-in pack texts, then the packs under `localDir`. A local pack takes the
 * place of a built-in one with the same id. A local pack that is wrong is skipped, so that
 * one mistake does not stop the other banks. Throws `PackError` on a built-in one.
 */
export async function loadPacksFrom(
  builtin: Record<string, string>,
  localDir: string | undefined,
): Promise<LoadedPacks> {
  const packs = new Map<string, Pack>();
  for (const name of Object.keys(builtin).sort()) {
    const source = `built-in ${name}`;
    const pack = parsePack(builtin[name] ?? "", source);
    if (packs.has(pack.id)) {
      throw new PackError(`pack ${source}: another built-in pack already has the id ${pack.id}`);
    }
    packs.set(pack.id, pack);
  }

  const localDirs = new Map<string, string>();
  const skipped: LoadedPacks["skipped"] = [];
  for (const dir of await localPackDirs(localDir)) {
    let text = "";
    try {
      text = await Bun.file(join(localDir ?? "", dir, "pack.yaml")).text();
      const pack = parsePack(text, dir);
      const twin = localDirs.get(pack.id);
      if (twin !== undefined) {
        throw new PackError(`pack ${dir}: the local pack ${twin} already has the id ${pack.id}`);
      }
      localDirs.set(pack.id, dir);
      packs.set(pack.id, pack);
    } catch (error) {
      skipped.push({ dir, id: idOf(text), error: describe(dir, error) });
    }
  }
  return { packs: [...packs.values()], localDirs, skipped };
}

/** The packs embedded in the binary, then the ones in `localDir` (SPEC section 3). */
export function loadPacks(opts: { localDir?: string } = {}): Promise<LoadedPacks> {
  return loadPacksFrom(builtinPacks, opts.localDir);
}
