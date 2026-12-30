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
  expect(result.sharing).toEqual({ mode: "cloudflare", url: "https://passbook.example.com" });

  const ask = async (...requests: object[]) => {
    const asked = Bun.spawn([join(dir, "passbook"), "app"], {
      stdin: new Blob(requests.map((r, id) => `${JSON.stringify({ id, ...r })}\n`)),
      stdout: "pipe",
    });
    const lines = (await new Response(asked.stdout).text()).trim().split("\n");
    return lines.map((line) => JSON.parse(line)).sort((a, b) => a.id - b.id);
  };
  const wanted = { name: "Sample phone", may_change: true };
  const [paired, added] = await ask(
    { method: "device.pair", params: wanted },
    { method: "device.add", params: wanted },
  );
  expect(paired.result.address).toStartWith(
    "passbook://pair?address=https%3A%2F%2Fpassbook.example.com&code=",
  );
  const { id } = added.result.device;
  const [allowed] = await ask({ method: "device.allow", params: { id, may_change: false } });
  expect(allowed.result.device.may_change).toBe(false);
  const [listed] = await ask({ method: "devices" });
  expect(listed.result.devices).toEqual([allowed.result.device]);
  const [removed, off] = await ask(
    { method: "device.remove", params: { id } },
    { method: "sharing.set", params: { mode: "off" } },
  );
  expect(removed.result).toBeNull();
  expect(off.result).toEqual({ reachable: false });
});
