// How the Mac app and `passbook app` talk (SPEC 19.1): one JSON object to a line, requests on
// stdin and answers on stdout, in whatever order they finish.

export interface Request {
  id: number;
  method: string;
  params?: unknown;
}

/** Answers one method, or throws an error whose message the app shows as it is. */
export type Handler = (method: string, params: unknown) => Promise<unknown>;

/** Serves requests until the input ends, and then until each one is answered. */
export async function serveLines(
  input: AsyncIterable<Uint8Array>,
  write: (line: string) => void,
  handle: Handler,
): Promise<void> {
  const open = new Set<Promise<void>>();
  const decoder = new TextDecoder();
  let rest = "";
  const take = (line: string) => {
    if (line.trim() === "") return;
    const answer = answerLine(line, handle).then((out) => write(`${JSON.stringify(out)}\n`));
    open.add(answer);
    void answer.finally(() => open.delete(answer));
  };
  for await (const chunk of input) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) take(line);
  }
  take(rest);
  await Promise.all(open);
}

async function answerLine(line: string, handle: Handler): Promise<object> {
  let request: Request;
  try {
    request = JSON.parse(line) as Request;
    if (typeof request.id !== "number" || typeof request.method !== "string") throw new Error();
  } catch {
    // The line is not repeated: it can hold a password.
    return { id: null, error: { code: "BadRequest", message: "the request is not valid" } };
  }
  try {
    const result = await handle(request.method, request.params ?? {});
    return { id: request.id, result: result ?? null };
  } catch (error) {
    return {
      id: request.id,
      error:
        error instanceof Error
          ? { code: error.name, message: error.message }
          : { code: "Error", message: String(error) },
    };
  }
}
