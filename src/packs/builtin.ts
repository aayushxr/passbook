// The packs that ship inside the binary. A text import makes `bun build --compile` embed
// the file. Each pack adds one import and its name to the list, for example:
//
//   import qnb from "../../packs/qnb/pack.yaml" with { type: "text" };

import cbq from "../../packs/cbq/pack.yaml" with { type: "text" };
import qnb from "../../packs/qnb/pack.yaml" with { type: "text" };

/** Pack file texts, keyed by the directory name under `packs/`. */
export const builtinPacks: Record<string, string> = {
  cbq,
  qnb,
};
