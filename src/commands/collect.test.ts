import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { type TestHome, testHome } from "../../test/helpers/home.ts";
import { createMessagesDb } from "../../test/helpers/messages-db.ts";

const CLI = join(import.meta.dir, "..", "cli.ts");

let home: TestHome;
beforeEach(() => {
  home = testHome();
});
afterEach(() => home.cleanup());

async function passbookCollect(...args: string[]) {
  const child = Bun.spawn([process.execPath, CLI, "collect", ...args], {
    env: home.env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

test("prints counts, then that there is nothing new", async () => {
  createMessagesDb(home.paths.messagesDb, [{ sender: "QNB", text: "A private sentence" }]);
  const first = await passbookCollect();
  expect(first).toMatchObject({ stderr: "", code: 0 });
  expect(first.stdout).toMatch(/^\S+Z 1 new: 0 matched, 0 ignored, 1 unmatched, 0 rejected\n$/);
  for (const args of [[], ["--rebuild"]]) {
    const again = await passbookCollect(...args);
    expect(again).toMatchObject({ stderr: "", code: 0 });
    expect(again.stdout).toMatch(/^\S+Z no new messages\n$/);
  }
});

test("names a pack it skipped and still succeeds", async () => {
  createMessagesDb(home.paths.messagesDb, []);
  home.writePack("dunebank", "id: dunebank\n");
  const result = await passbookCollect();
  expect(result.code).toBe(0);
  expect(result.stdout).toMatch(/^\S+Z no new messages\n$/);
  expect(result.stderr).toMatch(/^passbook: \S+Z skipped pack dunebank: name is missing\n$/);
});

test("exits non-zero with one line when it fails", async () => {
  const missing = await passbookCollect();
  expect(missing).toMatchObject({ stdout: "", code: 1 });
  expect(missing.stderr).toMatch(/^passbook: \S+Z MessagesNotFoundError: [^\n]+\n$/);
  const usage = await passbookCollect("--all");
  expect(usage).toEqual({
    stdout: "",
    stderr: "passbook: usage: passbook collect [--rebuild]\n",
    code: 1,
  });
});
