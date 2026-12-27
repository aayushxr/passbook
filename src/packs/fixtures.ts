// Runs a pack against its fixtures (SPEC 6.4).

import { join } from "node:path";
import { normalise, senderKey } from "../text.ts";
import type { MatchResult, Pack } from "../types.ts";
import { PackError } from "./errors.ts";
import { isMapping, type Mapping } from "./mapping.ts";
import { matchingTemplates, matchMessage } from "./match.ts";
import { parsePack } from "./parse.ts";

/**
 * Wording of a message that carries a passcode. The ledger stores the text of whatever a
 * transaction template matches, so no such message may be one. A digit may touch the word,
 * as in `OTP123456`, but a letter may not, as in `SPINNER`.
 */
const PASSCODE = new RegExp(
  `(?<!\\p{L})(?:${[
    "[mt]?pins?(?: ?codes?)?",
    "otps?",
    "one[- ]?time[- ]?(?:pass(?:word|code)|pin|code)s?",
    "pass[- ]?(?:word|code)s?",
    "(?:access|activation|authori[sz]ation|login|security|verification)[- ]codes?",
  ].join("|")})(?!\\p{L})|${[
    "كلمة (?:السر|المرور)",
    "الرقم السري",
    "رمز (?:الأمان|التحقق|التفعيل|المرور)",
  ].join("|")}`,
  "iu",
);

function describeResult(result: MatchResult): string {
  switch (result.outcome) {
    case "matched":
    case "ignored":
      return `${result.outcome} by ${result.templateId}`;
    case "rejected":
      return `rejected for a ${result.reason}`;
    default:
      return "unmatched";
  }
}

/** One phrase per field that differs between what a fixture expects and what the pack gave. */
function fieldDifferences(expected: Mapping, actual: Mapping): string[] {
  const differences: string[] = [];
  for (const field of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const want = JSON.stringify(expected[field]);
    const got = JSON.stringify(actual[field]);
    if (want === got) continue;
    if (!Object.hasOwn(actual, field)) differences.push(`${field} expected ${want}, not given`);
    else if (!Object.hasOwn(expected, field)) differences.push(`${field} not expected, got ${got}`);
    else differences.push(`${field} expected ${want}, got ${got}`);
  }
  return differences;
}

/** What is wrong with a fixture's `expect` given the pack's result. Null when they agree. */
function compare(expect: unknown, result: MatchResult): string | null {
  if (!isMapping(expect) || Object.keys(expect).length === 0) return "no expect yet";
  const { outcome, template, fields, ...rest } = expect;
  const extra = Object.keys(rest)[0];
  if (extra !== undefined) return `expect has an unknown key ${extra}`;

  const names = outcome === "matched" || outcome === "ignored";
  if (!names && outcome !== "unmatched" && outcome !== "rejected") {
    return "expect.outcome must be matched, ignored, unmatched or rejected";
  }
  if (names && typeof template !== "string") return `expect.template must name a template`;
  if (!names && template !== undefined) return `expect.template does not belong with ${outcome}`;
  if (outcome === "matched" && !isMapping(fields)) return "expect.fields must list the fields";
  if (outcome !== "matched" && fields !== undefined) {
    return `expect.fields does not belong with ${outcome}`;
  }

  const expected = names ? `${outcome} by ${template}` : outcome;
  const got = "templateId" in result ? describeResult(result) : result.outcome;
  if (expected !== got) return `expected ${expected}, got ${describeResult(result)}`;
  if (result.outcome === "matched" && isMapping(fields)) {
    const differences = fieldDifferences(fields, result.fields);
    if (differences.length > 0) return `fields differ: ${differences.join("; ")}`;
  }
  return null;
}

async function readFixtures(file: string): Promise<unknown[] | string> {
  if (!(await Bun.file(file).exists())) return `${file}: not found`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await Bun.file(file).text());
  } catch (error) {
    return `${file}: not valid JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
  return Array.isArray(parsed) ? parsed : `${file}: must be a list of fixtures`;
}

/** What is wrong with one fixture. Adds the template it reached to `exercised`. */
function checkFixture(pack: Pack, fixture: Mapping, exercised: Set<string>): string[] {
  const { sender, text, expect } = fixture;
  if (typeof sender !== "string") return ["sender must be text"];
  if (typeof text !== "string" && text !== null) return ["text must be text or null"];
  if (!pack.senders.includes(senderKey(sender))) {
    return [`sender ${sender} is not one of the pack's senders`];
  }

  const problems: string[] = [];
  const result = matchMessage([pack], sender, text);
  if (text !== null && (result.outcome === "matched" || result.outcome === "ignored")) {
    exercised.add(result.templateId);
    const matching = matchingTemplates(pack, text);
    if (matching.length > 1) {
      problems.push(`matches more than one template: ${matching.join(", ")}`);
    }
  }
  const mismatch = compare(expect, result);
  if (mismatch !== null) problems.push(mismatch);
  if (isMapping(expect) && expect.outcome === "matched" && PASSCODE.test(normalise(text ?? ""))) {
    problems.push("a transaction must not hold a passcode or PIN, because its text is stored");
  }
  return problems;
}

/**
 * Loads the pack in `dir` and runs every fixture beside it. A failure is one line: a
 * fixture that does not give what it expects, has no `expect`, matches two templates, or
 * holds a passcode and expects to match, and a template no fixture exercises. A pack that does not load is one failure.
 */
export async function testPack(dir: string): Promise<{ fixtures: number; failures: string[] }> {
  const packFile = join(dir, "pack.yaml");
  if (!(await Bun.file(packFile).exists())) {
    return { fixtures: 0, failures: [`${packFile}: not found`] };
  }
  let pack: Pack;
  try {
    pack = parsePack(await Bun.file(packFile).text(), packFile);
  } catch (error) {
    if (error instanceof PackError) return { fixtures: 0, failures: [error.message] };
    throw error;
  }
  const fixtures = await readFixtures(join(dir, "fixtures.json"));
  if (typeof fixtures === "string") return { fixtures: 0, failures: [fixtures] };

  const failures: string[] = [];
  const seen = new Set<string>();
  const exercised = new Set<string>();
  for (const [index, fixture] of fixtures.entries()) {
    if (!isMapping(fixture) || typeof fixture.id !== "string") {
      failures.push(`fixture #${index + 1}: must be a mapping with id, sender, text and expect`);
      continue;
    }
    if (seen.has(fixture.id)) failures.push(`${fixture.id}: this id is used twice`);
    seen.add(fixture.id);
    for (const problem of checkFixture(pack, fixture, exercised)) {
      failures.push(`${fixture.id}: ${problem}`);
    }
  }

  for (const template of pack.templates) {
    if (!exercised.has(template.id)) {
      failures.push(`template ${template.id}: no fixture exercises it`);
    }
  }
  return { fixtures: fixtures.length, failures };
}
