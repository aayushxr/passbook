import { expect, test } from "bun:test";
import { resolvePaths } from "./paths.ts";

test("everything is under the home directory the environment names", () => {
  for (const path of Object.values(resolvePaths({ HOME: "/somewhere/else" }))) {
    expect(path).toStartWith("/somewhere/else/");
  }
});
