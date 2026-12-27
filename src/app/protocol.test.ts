import { expect, test } from "bun:test";
import { serveLines } from "./protocol.ts";

const encode = (text: string) => new TextEncoder().encode(text);

test("answers each line, whole or split, and says nothing of a bad one", async () => {
  const out: string[] = [];
  async function* input() {
    yield encode('{"id":1,"method":"slow"}\n{"id":2,"meth');
    yield encode('od":"echo","params":{"a":"é"}}\n');
    yield encode('{"password":"hunter2"\n\n{"id":3,"method":"fail"}');
  }
  await serveLines(
    input(),
    (line) => out.push(line),
    async (method, params) => {
      if (method === "slow") await Bun.sleep(5);
      if (method === "fail") throw new RangeError("no");
      return method === "echo" ? params : undefined;
    },
  );
  expect(out.join("")).not.toContain("hunter2");
  const answers = out.map((line) => JSON.parse(line)).sort((a, b) => (a.id ?? 9) - (b.id ?? 9));
  expect(answers).toEqual([
    { id: 1, result: null },
    { id: 2, result: { a: "é" } },
    { id: 3, error: { code: "RangeError", message: "no" } },
    { id: null, error: { code: "BadRequest", message: "the request is not valid" } },
  ]);
  // The slow one finished last.
  expect(JSON.parse(out.at(-1) ?? "").id).toBe(1);
});
