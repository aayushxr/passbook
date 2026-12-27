// `passbook mcp`: the stdio MCP server (SPEC 12, 13).

import { serveStdio } from "../mcp/index.ts";
import { resolvePaths } from "../paths.ts";

export async function run(args: string[]): Promise<number> {
  if (args.length > 0) {
    process.stderr.write("passbook: `mcp` takes no arguments\n");
    return 1;
  }
  // Returns when the client hangs up. A ledger it cannot serve is reported on stderr by
  // serveStdio, which sets the exit code itself, so carry that code out.
  await serveStdio(resolvePaths());
  return process.exitCode === 1 ? 1 : 0;
}
