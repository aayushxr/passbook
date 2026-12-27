import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLI = join(import.meta.dir, "..", "cli.ts");

// A made-up bank with one template and one fixture.
const PACK = `
id: sbx
name: Sandbox Bank
country: QA
currency: QAR
timezone: Asia/Qatar
senders: [SBX]
templates:
  - { id: otp, kind: ignore, text: "Your code is {_:digits}" }
`;

const fixture = (template: string) => [
  {
    id: "f1",
    sender: "SBX",
    text: "Your code is 123456",
    expect: { outcome: "ignored", template },
  },
];

let root: string;

async function writePack(name: string, fixtures: unknown): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "pack.yaml"), PACK);
  await Bun.write(join(dir, "fixtures.json"), JSON.stringify(fixtures));
  return dir;
}

async function passbook(...args: string[]) {
  const child = Bun.spawn(["bun", "run", CLI, ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { stdout, stderr, code };
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "passbook-pack-test-"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

test("exits zero when every fixture passes", async () => {
  const result = await passbook("pack", "test", await writePack("good", fixture("otp")));
  expect(result).toEqual({ stdout: "ok: 1 fixture\n", stderr: "", code: 0 });
});

test("prints one line per failure and exits non-zero", async () => {
  const result = await passbook("pack", "test", await writePack("bad", fixture("login")));
  expect(result.code).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(
    "f1: expected ignored by login, got ignored by otp\npassbook: 1 failure in 1 fixture\n",
  );
});

test("exits non-zero without a directory", async () => {
  const result = await passbook("pack", "test");
  expect(result.code).toBe(1);
  expect(result.stderr).toBe("passbook: usage: passbook pack test <dir>\n");
});
