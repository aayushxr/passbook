// `passbook collect [--rebuild]`: one collector run (SPEC 9, 13). launchd sends what this
// prints to the collector log, so it holds counts and error names only (SPEC 2, rule 3).

import { type CollectResult, collect } from "../collect/index.ts";
import { awaitsUpgrade } from "../ledger/index.ts";
import { type Paths, resolvePaths } from "../paths.ts";
import { restartAgent, SERVER } from "../setup/agent.ts";
import { realSystem, type System } from "../setup/system.ts";

export async function run(
  args: string[],
  system: System = realSystem,
  paths: Paths = resolvePaths(),
): Promise<number> {
  if (args.some((arg) => arg !== "--rebuild")) {
    process.stderr.write("passbook: usage: passbook collect [--rebuild]\n");
    return 1;
  }
  const upgrades = awaitsUpgrade(paths.ledgerDb);
  const result = await collect({ paths, rebuild: args.length > 0 });
  // A server from before the upgrade cannot read the ledger any more.
  if (upgrades && !awaitsUpgrade(paths.ledgerDb) && system.platform === "darwin") {
    await restartAgent(system, SERVER);
  }
  if (!result.ok) {
    process.stderr.write(`passbook: ${result.finishedAt} ${result.error}: ${result.problem}\n`);
    return 1;
  }
  for (const { error } of result.skippedPacks) {
    process.stderr.write(`passbook: ${result.finishedAt} skipped ${error}\n`);
  }
  process.stdout.write(`${result.finishedAt} ${describe(result)}\n`);
  return 0;
}

function describe(result: CollectResult): string {
  if (result.skipped) return "another collector run is in progress, so this one did nothing";
  const { seen, matched, ignored, unmatched, rejected, reparsed } = result;
  const news =
    seen === 0
      ? "no new messages"
      : `${seen} new: ${matched} matched, ${ignored} ignored, ${unmatched} unmatched, ${rejected} rejected`;
  return reparsed === 0 ? news : `${news}. ${reparsed} stored parsed differently`;
}
