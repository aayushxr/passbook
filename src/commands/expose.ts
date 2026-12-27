// `passbook expose`: who beyond this Mac can reach the server (SPEC 17.4).

import { resolvePaths } from "../paths.ts";
import { parseHostname } from "../serve/cloudflare.ts";
import { expose, exposeOff, exposeStatus, showToken } from "../serve/expose.ts";
import { HTTPS_PORTS } from "../serve/tailscale.ts";
import { compiledBinary, realSystem, type System } from "../setup/system.ts";

const USAGE =
  "usage: passbook expose [status | tailscale [--port <n>] | funnel [--port <n>] | " +
  "cloudflare <host name> | off | token [--new]]";

export async function run(args: string[], system: System = realSystem): Promise<number> {
  const [action = "status", ...rest] = args;
  const options = {
    paths: resolvePaths(),
    binary: compiledBinary(),
    system,
    print: (line: string) => void process.stdout.write(`${line}\n`),
  };
  if (action === "tailscale" || action === "funnel") {
    await expose({ mode: action, httpsPort: httpsPort(rest) }, options);
  } else if (action === "cloudflare" && rest.length === 1) {
    await expose({ mode: action, host: parseHostname(rest[0] ?? "") }, options);
  } else if (action === "token" && (rest.length === 0 || rest.join() === "--new")) {
    await showToken(rest.length > 0, options);
  } else if (action === "off" && rest.length === 0) {
    await exposeOff(options);
  } else if (action === "status" && rest.length === 0) {
    await exposeStatus(options);
  } else {
    throw new Error(USAGE);
  }
  return 0;
}

function httpsPort(args: string[]): number {
  if (args.length === 0) return 443;
  const [flag, value, ...more] = args;
  if (flag !== "--port" || value === undefined || more.length > 0) throw new Error(USAGE);
  const port = Number(value);
  if (!HTTPS_PORTS.includes(port)) throw new Error("--port must be 443, 8443 or 10000");
  return port;
}
