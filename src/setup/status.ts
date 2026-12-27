// The text of `passbook status`: the facts of the `get_status` tool, one to a line.

import type { Database } from "bun:sqlite";
import { recordedPacks } from "../ledger/index.ts";
import { ledgerStatus } from "../ledger/queries.ts";
import { presentStatus } from "../mcp/present.ts";

export function statusText(db: Database, timezone: string): string {
  const status = presentStatus(ledgerStatus(db), recordedPacks(db), timezone);
  const { messages } = status;
  const rows: [string, string | number][] = [
    ["Last message", status.last_message_at ?? "none"],
    ["Last run", describeRun(status.last_run)],
    ["Messages", counts(messages)],
    ["Unknown wordings", status.unknown_shapes],
    ["Accounts", status.accounts],
    ["Transactions", status.transactions],
    ["Without an account", status.transactions_without_account],
    ["Gaps", status.gaps],
    ...status.statements.map(({ account_id, starts_on, ends_on }): [string, string] => [
      "Statement",
      `${account_id}, ${starts_on} to ${ends_on}`,
    ]),
    [
      "Packs",
      status.packs.map((pack) => `${pack.id} (${pack.templates} templates)`).join(", ") || "none",
    ],
    ...status.skipped_packs.map(({ error }): [string, string] => [
      "Skipped pack",
      error.replace(/^pack /, ""),
    ]),
    ["Timezone", status.timezone],
  ];
  const width = Math.max(...rows.map(([name]) => name.length)) + 2;
  return rows.map(([name, value]) => `${name.padEnd(width)}${value}\n`).join("");
}

function describeRun(run: ReturnType<typeof presentStatus>["last_run"]): string {
  if (run === null) return "none";
  if (run.finished_at === null) return `${run.started_at}, not finished`;
  if (!run.ok) return `${run.finished_at}, failed with ${run.error ?? "an unnamed error"}`;
  return `${run.finished_at}, ok, ${run.seen} new${run.seen > 0 ? `: ${counts(run)}` : ""}`;
}

function counts(of: { matched: number; ignored: number; unmatched: number; rejected: number }) {
  return `${of.matched} matched, ${of.ignored} ignored, ${of.unmatched} unmatched, ${of.rejected} rejected`;
}
