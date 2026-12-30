// `passbook serve`: MCP over HTTP and the JSON API, on 127.0.0.1 only (SPEC 17).
//
// There are two listeners. The local one is for programs on this Mac. The remote one is
// open only while something is exposed, and is the only one a tunnel forwards to. So where
// a request came from is settled by the port it arrived on, and never by a header.

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import packageJson from "../../package.json" with { type: "json" };
import { errorName } from "../collect/problem.ts";
import { ConfigError, loadConfig } from "../config.ts";
import { ICON_PNG } from "../icon.ts";
import { ledgerProblem } from "../ledger/index.ts";
import { createServer, openForServing } from "../mcp/index.ts";
import { createTools, type ServerDeps } from "../mcp/tools.ts";
import type { Paths } from "../paths.ts";
import { checkAddress, checkCaller, type Policy } from "./access.ts";
import { apiCall, callerError } from "./api.ts";
import { type Exposure, needsToken } from "./state.ts";

const MAX_BODY_BYTES = 1024 * 1024;
const OWN_ROUTES = ["/mcp", "/healthz", "/favicon.ico"];

export interface ServeOptions {
  paths: Paths;
  port: number;
  /** What is exposed, or null. */
  exposure: Exposure | null;
  /** The token public callers must send. */
  token: string | null;
  /** Receives log lines, which never hold what a request asked for or was told. */
  log: (line: string) => void;
}

export interface Running {
  stop(): Promise<void>;
}

/** The port a new tunnel forwards to, next to the local one. */
export const remotePort = (port: number): number => port + 1;

export function startServer(options: ServeOptions): Running {
  const { port, exposure, token, log } = options;
  const listeners = [listen(port, { kind: "local", port }, options)];
  let remote: Exposure["mode"] | null = null;
  if (exposure !== null && needsToken(exposure) && token === null) {
    log("the token is missing from the Keychain, so nothing is exposed. Run `passbook expose`");
  } else if (exposure !== null) {
    try {
      listeners.push(listen(exposure.targetPort, { kind: "remote", exposure, token }, options));
    } catch (error) {
      void listeners[0]?.stop(true);
      throw error;
    }
    remote = exposure.mode;
  }
  log(`serving on 127.0.0.1:${port}, exposed: ${remote ?? "no"}`);
  return {
    async stop() {
      await Promise.all(listeners.map((listener) => listener.stop(true)));
    },
  };
}

function listen(port: number, policy: Policy, options: ServeOptions) {
  try {
    return Bun.serve({
      hostname: "127.0.0.1",
      port,
      maxRequestBodySize: MAX_BODY_BYTES,
      development: false,
      fetch: createHandler(policy, options),
      error: () => json(500, { error: "passbook could not answer" }),
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    throw new Error(
      `port ${port} is in use by another program. Set \`port\` under [server] in config.toml ` +
        "to a free one, with the port after it free too",
      { cause: error },
    );
  }
}

/** The request handler of one listener. */
export function createHandler(
  policy: Policy,
  options: Pick<ServeOptions, "paths" | "exposure" | "log">,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const { route, response } = await answer(request, policy, options);
    response.headers.set("cache-control", "no-store");
    response.headers.set("x-content-type-options", "nosniff");
    if (policy.kind === "remote") {
      options.log(`remote ${request.method} ${route} ${response.status}`);
    }
    return response;
  };
}

/**
 * Whether the caller may change what the user says (SPEC 21.5). Nobody may, until a device can be
 * given permission (SPEC 21.6). The local listener has no token, so it stays read-only.
 */
const callerMayChange = (_request: Request, _policy: Policy): boolean => false;

interface Answer {
  /** For the log, so never what the caller sent. */
  route: string;
  response: Response;
}

async function answer(
  request: Request,
  policy: Policy,
  { paths, exposure, log }: Pick<ServeOptions, "paths" | "exposure" | "log">,
): Promise<Answer> {
  const url = new URL(request.url);
  const call = apiCall(url);
  const route = OWN_ROUTES.includes(url.pathname) ? url.pathname : (call?.route ?? "(unknown)");
  const reply = (status: number, body: unknown, headers?: Record<string, string>): Answer => ({
    route,
    response: json(status, body, headers),
  });

  const wrongAddress = checkAddress(request, policy);
  if (wrongAddress) return reply(wrongAddress.status, { error: wrongAddress.error });
  if (route === "/healthz") {
    if (policy.kind === "remote") return reply(200, { ok: true });
    const { version } = packageJson;
    return reply(200, { ok: true, name: "passbook", version, exposed: exposure?.mode ?? null });
  }
  // Clients fetch the icon without the token. It is only the logo, the same for everyone.
  if (route === "/favicon.ico" && request.method === "GET") {
    return {
      route,
      response: new Response(ICON_PNG, { headers: { "content-type": "image/png" } }),
    };
  }
  const refusal = checkCaller(request, policy);
  if (refusal) {
    const challenge = refusal.status === 401 ? { "www-authenticate": "Bearer" } : undefined;
    return reply(refusal.status, { error: refusal.error }, challenge);
  }

  const mayChange = callerMayChange(request, policy);
  const { method } = request;
  const change =
    call?.changes && Object.hasOwn(call.changes, method) ? call.changes[method] : undefined;
  if (route === "/mcp") {
    if (request.method !== "POST") {
      return reply(405, { error: "MCP requests are POST" }, { allow: "POST" });
    }
  } else if (call === null) {
    return reply(404, { error: "there is nothing at this address" });
  } else if (change) {
    if (!mayChange) return reply(403, { error: "you may read the ledger and not change it" });
  } else if (method !== "GET" || !call.run) {
    const allow = [...(call.run ? ["GET"] : []), ...Object.keys(call.changes ?? {})].join(", ");
    return reply(405, { error: `this address takes ${allow}` }, { allow });
  }

  // Opened for each request, so a new config or a migrated ledger needs no restart.
  let deps: ServerDeps;
  try {
    const config = loadConfig(paths.configDir);
    if (policy.kind === "remote") config.includeMessageText = false;
    deps = { config, db: openForServing(paths.ledgerDb), mayChange, paths };
  } catch (error) {
    log(
      ledgerProblem(error, "try again") ??
        (error instanceof ConfigError && error.key !== null ? error.message : errorName(error)),
    );
    return reply(503, { error: "passbook cannot read its ledger. See the log on the Mac" });
  }
  try {
    if (change) return reply(200, await change(createTools(deps), await request.text()));
    if (call?.run) return reply(200, await call.run(createTools(deps)));
    return { route, response: await answerMcp(request, deps) };
  } catch (error) {
    const mistake = callerError(error);
    if (mistake) return reply(mistake.status, { error: mistake.error });
    log(`a request failed with ${errorName(error)}`);
    return reply(500, { error: "passbook could not answer" });
  } finally {
    deps.db.close();
  }
}

/** One request, one server: nothing is kept between them, so there are no sessions. */
async function answerMcp(request: Request, deps: ServerDeps): Promise<Response> {
  const server = createServer(deps);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    maxRequestBodySize: MAX_BODY_BYTES,
  });
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    // Read it all before the ledger closes.
    const body = await response.text();
    return new Response(body === "" ? null : body, {
      status: response.status,
      headers: response.headers,
    });
  } finally {
    await server.close();
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers });
}
