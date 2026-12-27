// `passbook mask --sender <name> --out <file>`: writes masked fixtures for one sender, so
// that someone can contribute a pack without publishing their finances (SPEC section 14).

import { writeFileSync } from "node:fs";
import { loadConfig } from "../config.ts";
import { maskMessages } from "../mask/index.ts";
import { openMessages, readMessages } from "../messages/index.ts";
import { loadPacks } from "../packs/index.ts";
import { resolvePaths } from "../paths.ts";
import { count, senderKey } from "../text.ts";
import type { Pack, PackLabel } from "../types.ts";

const DEFAULT_MIN_COUNT = 3;
const DEFAULT_SAMPLES = 3;

const USAGE =
  "passbook mask --sender <name> --out <file> [--redact <word>]... [--min-count <n>] [--samples <n>]";

export interface MaskRequest {
  /** Path of the Messages database. */
  messagesDb: string;
  /** The sender as the user typed it. Compared after `senderKey()`. */
  sender: string;
  /** The file to write. An existing file is replaced. */
  out: string;
  minCount: number;
  samples: number;
  /** Words to replace wherever they stand. */
  redact?: string[];
  /** Loaded packs. The labels of a pack that lists the sender are kept in the fixtures. */
  packs: Pack[];
  random?: () => number;
}

export interface MaskSummary {
  /** Messages from the sender that had text. */
  messages: number;
  fixtures: number;
  /** The words the fixtures took over from the messages. */
  keptWords: string[];
  skippedGroups: number;
}

/**
 * Reads every message from the sender, masks them and writes the fixtures file. Throws
 * when Messages holds no text from the sender, and then writes nothing.
 */
export function writeMaskedFixtures(request: MaskRequest): MaskSummary {
  const key = senderKey(request.sender);
  const db = openMessages(request.messagesDb);
  let messages: { sender: string; text: string }[];
  try {
    messages = readMessages(db, { senderKeys: [key], afterRowId: 0 }).flatMap((message) =>
      message.text === null ? [] : [{ sender: message.sender, text: message.text }],
    );
  } finally {
    db.close();
  }
  if (messages.length === 0) throw new Error(`no messages from the sender "${request.sender}"`);

  const { fixtures, keptWords, skippedGroups } = maskMessages(messages, {
    minCount: request.minCount,
    samples: request.samples,
    redact: request.redact ?? [],
    labels: labelsForSender(request.packs, key),
    ...(request.random ? { random: request.random } : {}),
  });
  writeFileSync(request.out, `${JSON.stringify(fixtures, null, 2)}\n`);
  return { messages: messages.length, fixtures: fixtures.length, keptWords, skippedGroups };
}

/** The account and card labels of every pack that lists the sender key. */
export function labelsForSender(packs: Pack[], key: string): PackLabel[] {
  return packs.filter((pack) => pack.senders.includes(key)).flatMap((pack) => pack.labels);
}

export async function run(args: string[]): Promise<number> {
  const options = parseArgs(args);
  const paths = resolvePaths();
  // The labels of a pack that lists the sender are kept, so the fixtures stay usable.
  const { packs, skipped } = await loadPacks({ localDir: loadConfig(paths.configDir).packsDir });
  for (const { error } of skipped) process.stderr.write(`passbook: skipped ${error}\n`);
  const summary = writeMaskedFixtures({ messagesDb: paths.messagesDb, ...options, packs });

  const lines = [
    `Wrote ${count(summary.fixtures, "fixture")} to ${options.out}, from ${count(summary.messages, "message")}.`,
    `Skipped ${count(summary.skippedGroups, "group")} with fewer than ${count(options.minCount, "message")}.`,
    ...(summary.keptWords.length > 0
      ? [
          `Kept these words: ${summary.keptWords.join(" ")}`,
          "If one is personal, such as your name, run this again with --redact <word>.",
        ]
      : []),
    "Read the file before you share it. Masking by rule can miss a name.",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

interface Options {
  sender: string;
  out: string;
  minCount: number;
  samples: number;
  redact: string[];
}

function parseArgs(args: string[]): Options {
  const values = new Map<string, string>();
  const redact: string[] = [];
  const known = ["--redact", "--sender", "--out", "--min-count", "--samples"];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    const equals = arg.indexOf("=");
    const name = equals === -1 ? arg : arg.slice(0, equals);
    if (!known.includes(name)) throw new Error(`mask: unknown argument "${name}", usage: ${USAGE}`);
    const value = equals === -1 ? args[++index] : arg.slice(equals + 1);
    if (value === undefined || value === "") {
      throw new Error(`mask: ${name} needs a value, usage: ${USAGE}`);
    }
    if (name === "--redact") {
      if (!/[\p{L}\p{N}]/u.test(value))
        throw new Error("mask: --redact must hold a letter or digit");
      redact.push(value);
      continue;
    }
    if (values.has(name)) throw new Error(`mask: ${name} is given twice, usage: ${USAGE}`);
    values.set(name, value);
  }

  const sender = values.get("--sender");
  const out = values.get("--out");
  if (sender === undefined) throw new Error(`mask: --sender is required, usage: ${USAGE}`);
  if (out === undefined) throw new Error(`mask: --out is required, usage: ${USAGE}`);
  return {
    sender,
    out,
    // One message cannot show which of its words are fixed.
    minCount: wholeNumber(values, "--min-count", DEFAULT_MIN_COUNT, 2),
    samples: wholeNumber(values, "--samples", DEFAULT_SAMPLES, 1),
    redact,
  };
}

function wholeNumber(
  values: Map<string, string>,
  name: string,
  fallback: number,
  min: number,
): number {
  const text = values.get(name);
  if (text === undefined) return fallback;
  const value = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`mask: ${name} must be a whole number, ${min} or more`);
  }
  return value;
}
