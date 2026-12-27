import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let parent: string;
beforeEach(() => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "passbook-demo-")));
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

test("the demo stays in its own directory", async () => {
  const dir = join(parent, "demo");
  const script = join(import.meta.dir, "..", "scripts", "demo.ts");
  expect(await Bun.spawn(["bun", script, dir], { stdout: "ignore" }).exited).toBe(0);
  const app = Bun.spawn([join(dir, "passbook"), "app"], {
    stdin: new Blob(['{"id":1,"method":"state"}\n']),
    stdout: "pipe",
  });
  const { result } = JSON.parse(await new Response(app.stdout).text());
  expect(result).toMatchObject({ ledger: true, messages: "ok", server: { program: null } });
  expect(result.collector).toEqual({ program: join(dir, "passbook"), ours: true });
  expect(result.command.path).toStartWith(dir);
});
