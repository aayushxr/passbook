// These two commands are never run for real here. A fake stands in for launchd.

import { expect, test } from "bun:test";
import { fakeSystem } from "../setup/testing.ts";
import { run as setup } from "./setup.ts";
import { run as uninstall } from "./uninstall.ts";

test("arguments are refused, and so is setup from source", async () => {
  const system = fakeSystem();
  expect(setup(["--force"], system)).rejects.toThrow("usage: passbook setup");
  expect(uninstall(["--force"], system)).rejects.toThrow("usage: passbook uninstall");
  expect(setup([], system)).rejects.toThrow("setup needs the compiled passbook");
  expect(system.calls).toEqual([]);
});
