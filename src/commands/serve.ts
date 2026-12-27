// `passbook serve`: the HTTP server, and the agent that keeps it running (SPEC 17).

import { loadConfig } from "../config.ts";
import { resolvePaths } from "../paths.ts";
import { removeServer } from "../serve/expose.ts";
import { startServer } from "../serve/index.ts";
import { installServer } from "../serve/install.ts";
import { needsToken, readExposure } from "../serve/state.ts";
import { readToken } from "../serve/token.ts";
import { compiledBinary, realSystem, type System } from "../setup/system.ts";

export async function run(args: string[], system: System = realSystem): Promise<number> {
  const [action, ...rest] = args;
  if (rest.length > 0 || (action && action !== "install" && action !== "uninstall")) {
    throw new Error("usage: passbook serve [install | uninstall]");
  }
  const paths = resolvePaths();
  const print = (line: string) => process.stdout.write(`${line}\n`);
  if (action === "install") {
    const port = await installServer({ paths, binary: compiledBinary(), system });
    print(`The local server is running at http://127.0.0.1:${port}`);
    print(`  MCP   http://127.0.0.1:${port}/mcp`);
    print(`  API   http://127.0.0.1:${port}/api/v1/accounts`);
    return 0;
  }
  if (action === "uninstall") {
    await removeServer({ paths, system, print });
    return 0;
  }

  const exposure = readExposure(paths.exposeFile);
  const server = startServer({
    paths,
    port: loadConfig(paths.configDir).serverPort,
    exposure,
    token: exposure && needsToken(exposure) ? await readToken(system) : null,
    log: (line) => print(`${new Date().toISOString()} ${line}`),
  });
  await new Promise<void>((resolve) => {
    process.once("SIGTERM", resolve);
    process.once("SIGINT", resolve);
  });
  await server.stop();
  return 0;
}
