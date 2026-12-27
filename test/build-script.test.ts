import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CODE_SIGN_IDENTIFIER } from "../src/paths.ts";

const SCRIPT = join(import.meta.dir, "..", "scripts", "build.sh");

test("the build script signs with the identifier in src/paths.ts", () => {
  expect(readFileSync(SCRIPT, "utf8")).toContain(`\nidentifier=${CODE_SIGN_IDENTIFIER} `);
});
