// Turns one sender's real messages into fixtures that are safe to publish (SPEC section 14).
// Wording the bank repeats is kept. Digits, dates and words that change between messages
// are replaced.

import { NUMBER, openingKey, senderKey } from "../text.ts";
import type { PackLabel } from "../types.ts";
import { type DateSpan, findDates, pick, type Random } from "./dates.ts";

export interface MaskOptions {
  /** Groups with fewer messages are skipped. Below 2 counts as 2. */
  minCount: number;
  /** The most fixtures to write for one group. */
  samples: number;
  /** Account and card labels of the sender's pack. A label in a message is kept as it is. */
  labels?: PackLabel[];
  /**
   * Words to replace wherever they stand, such as the user's own name. Compared whole and
   * ignoring case. A phrase counts as its separate words.
   */
  redact?: string[];
  /** Returns a number from 0 up to, not including, 1. Default: `Math.random`. */
  random?: Random;
}

export interface MaskedFixture {
  id: string;
  sender: string;
  text: string;
}

export interface MaskResult {
  fixtures: MaskedFixture[];
  /** The words the fixtures took over from the messages, once each, in order. */
  keptWords: string[];
  /** Groups left out for having fewer than `minCount` messages. */
  skippedGroups: number;
}

/**
 * One message cannot show which of its words are fixed, so a group of one is never
 * written, whatever `minCount` says.
 */
const SMALLEST_GROUP = 2;

/**
 * The longest run of digits a kept label may end in. A longer run after a label prefix is
 * more likely an account or card number than the bank's short label.
 */
const LABEL_DIGITS = 3;

/** How often a made-up word is drawn again when it comes out as a word of the input. */
const REDRAWS = 20;

const CONSONANTS = "bcdfghjklmnprstvwz";
const VOWELS = "aeiou";
const ARABIC_LETTERS = "ابتثجحخدذرزسشصضطظعغفقكلمنهوي";

const DIGIT_RUN = /\p{Nd}+/gu;

/** Where each digit block this module writes back in kind starts. Others become ASCII. */
const DIGIT_ZEROS = [0x30, 0x660, 0x6f0];

type Part =
  | { kind: "text"; text: string }
  | { kind: "date"; date: DateSpan }
  | { kind: "label"; text: string }
  | { kind: "redacted"; text: string };

interface Word {
  start: number;
  end: number;
  parts: Part[];
  /** Equal for two words that differ only in their numbers and in the values of dates. */
  shape: string;
}

interface Message {
  sender: string;
  text: string;
  /** The words of each line that has any. */
  lines: Word[][];
}

/**
 * Masks the messages of one sender or several. Messages are grouped by sender and by
 * their first words, and a group too small to compare is skipped. The same `random`
 * sequence gives the same result.
 */
export function maskMessages(
  messages: { sender: string; text: string }[],
  opts: MaskOptions,
): MaskResult {
  const random = opts.random ?? Math.random;
  // A count that is not a number skips nothing in a comparison, so it falls back as well.
  const minCount = Math.max(Number.isNaN(opts.minCount) ? 0 : opts.minCount, SMALLEST_GROUP);
  const redact = (opts.redact ?? []).flatMap((phrase) => phrase.split(/\s+/)).filter(Boolean);
  const patterns: Patterns = {
    redacted: wordPattern(redact),
    label: labelPattern(opts.labels ?? []),
  };

  const groups = new Map<string, Message[]>();
  for (const { sender, text } of messages) {
    const key = groupKey(sender, text);
    const group = groups.get(key) ?? [];
    group.push({ sender, text, lines: readLines(text, patterns) });
    groups.set(key, group);
  }

  const fixtures: MaskedFixture[] = [];
  const kept = new Map<string, string>();
  let skippedGroups = 0;
  for (const group of groups.values()) {
    if (group.length < minCount) {
      skippedGroups++;
      continue;
    }
    const fixed = fixedWords(group);
    const avoid = varyingTexts(group, fixed);
    for (const word of redact) avoid.add(lettersOf(word));
    for (const index of sample(group.length, opts.samples, random)) {
      const message = group[index];
      if (!message) continue;
      for (const word of fixedText(message, fixed)) {
        const key = word.toLowerCase();
        if (!kept.has(key)) kept.set(key, word);
      }
      fixtures.push({
        id: `m${String(fixtures.length + 1).padStart(3, "0")}`,
        sender: message.sender,
        text: maskMessage(message, fixed, avoid, random),
      });
    }
  }
  return { fixtures, keptWords: [...kept.values()], skippedGroups };
}

/** The sender, then the first five words of the text with its digits removed. */
function groupKey(sender: string, text: string): string {
  return `${senderKey(sender)}\n${openingKey(text)}`;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Matches any of the words, whole and in any case, or nothing when there are none. */
function wordPattern(words: string[]): RegExp | null {
  if (words.length === 0) return null;
  const longestFirst = [...words].sort((a, b) => b.length - a.length).map(escapeRegExp);
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${longestFirst.join("|")})(?![\\p{L}\\p{N}])`, "giu");
}

/** Matches a label of the pack, or nothing when the pack has none. */
function labelPattern(labels: PackLabel[]): RegExp | null {
  const prefixes = [...new Set(labels.map((label) => label.prefix))]
    .filter((prefix) => prefix.length > 0)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  if (prefixes.length === 0) return null;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${prefixes.join("|")})\\d{1,${LABEL_DIGITS}}(?![\\p{L}\\p{N}])`,
    "giu",
  );
}

// ---------------------------------------------------------------- Reading

type Span = { start: number; end: number } & (
  | { kind: "date"; date: DateSpan }
  | { kind: "label" }
  | { kind: "redacted" }
);

interface Patterns {
  redacted: RegExp | null;
  label: RegExp | null;
}

function readLines(text: string, patterns: Patterns): Word[][] {
  const spans = findSpans(text, patterns);
  const lines: Word[][] = [];
  for (const line of text.matchAll(/[^\r\n]+/g)) {
    const words: { start: number; end: number }[] = [];
    for (const match of line[0].matchAll(/\S+/gu)) {
      const start = line.index + match.index;
      const end = start + match[0].length;
      const last = words.at(-1);
      // A date such as `9 March 2024` holds spaces and is still one word.
      if (last && spans.some((span) => span.start < last.end && span.end > start)) last.end = end;
      else words.push({ start, end });
    }
    if (words.length > 0) lines.push(words.map((word) => readWord(text, word, spans)));
  }
  return lines;
}

/** What in the text is not plain words, in order. The first kind listed wins an overlap. */
function findSpans(text: string, patterns: Patterns): Span[] {
  const found: Span[] = [];
  const add = (span: Span) => {
    if (!found.some((other) => other.start < span.end && other.end > span.start)) found.push(span);
  };
  for (const kind of ["redacted", "label"] as const) {
    for (const match of patterns[kind] ? text.matchAll(patterns[kind]) : []) {
      add({ kind, start: match.index, end: match.index + match[0].length });
    }
  }
  for (const date of findDates(text)) add({ kind: "date", date, start: date.start, end: date.end });
  return found.sort((a, b) => a.start - b.start);
}

function readWord(text: string, word: { start: number; end: number }, spans: Span[]): Word {
  const parts: Part[] = [];
  let at = word.start;
  const addText = (end: number) => {
    if (end > at) parts.push({ kind: "text", text: text.slice(at, end) });
  };
  for (const span of spans) {
    if (span.start < word.start || span.end > word.end) continue;
    addText(span.start);
    parts.push(
      span.kind === "date"
        ? { kind: "date", date: span.date }
        : { kind: span.kind, text: text.slice(span.start, span.end) },
    );
    at = span.end;
  }
  addText(word.end);

  const shape = parts
    .map((part) => {
      if (part.kind === "date") return `\u0001${part.date.format}\u0001`;
      if (part.kind === "label") return "\u0002";
      if (part.kind === "redacted") return "\u0003";
      return part.text.replace(NUMBER, "#");
    })
    .join("");
  return { ...word, parts, shape };
}

// ---------------------------------------------------------------- Comparing

/** For one line: how many words at its start and at its end every message shares. */
interface FixedWords {
  start: number;
  end: number;
}

/**
 * Compares the group line by line. A line some message lacks has no fixed words, since
 * nothing shows which of them the bank repeats.
 */
function fixedWords(group: Message[]): FixedWords[] {
  const lineCount = Math.max(...group.map((message) => message.lines.length));
  const fixed: FixedWords[] = [];
  for (let line = 0; line < lineCount; line++) {
    const rows = group.map((message) => message.lines[line] ?? []);
    const shortest = Math.min(...rows.map((row) => row.length));
    const shared = (fromStart: boolean, offset: number) => {
      const shapes = rows.map((row) => row[fromStart ? offset : row.length - 1 - offset]?.shape);
      return shapes.every((shape) => shape !== undefined && shape === shapes[0]);
    };
    let start = 0;
    while (start < shortest && shared(true, start)) start++;
    let end = 0;
    while (end < shortest - start && shared(false, end)) end++;
    fixed.push({ start, end });
  }
  return fixed;
}

function isFixed(fixed: FixedWords[], line: number, index: number, length: number): boolean {
  const { start, end } = fixed[line] ?? { start: 0, end: 0 };
  return index < start || index >= length - end;
}

/** The words of a message that the bank repeats, which masking keeps. */
function fixedText(message: Message, fixed: FixedWords[]): string[] {
  return message.lines.flatMap((words, line) =>
    words
      .filter((_, index) => isFixed(fixed, line, index, words.length))
      .flatMap((word) => word.parts)
      .flatMap((part) =>
        part.kind === "text" ? (part.text.match(/\p{L}[\p{L}\p{M}'’]*/gu) ?? []) : [],
      ),
  );
}

/**
 * The letters of every piece of text that varies in the group. No made-up word may have
 * the letters of one.
 */
function varyingTexts(group: Message[], fixed: FixedWords[]): Set<string> {
  const texts = new Set<string>();
  for (const message of group) {
    message.lines.forEach((words, line) => {
      words.forEach((word, index) => {
        if (isFixed(fixed, line, index, words.length)) return;
        for (const part of word.parts) {
          if (part.kind === "text") texts.add(lettersOf(part.text));
        }
      });
    });
  }
  return texts;
}

/** Up to `count` of the indexes below `length`, chosen at random and returned in order. */
function sample(length: number, count: number, random: Random): number[] {
  const indexes = Array.from({ length }, (_, index) => index);
  if (count >= length) return indexes;
  const chosen: number[] = [];
  while (chosen.length < count && indexes.length > 0) {
    chosen.push(...indexes.splice(pick(random, 0, indexes.length - 1), 1));
  }
  return chosen.sort((a, b) => a - b);
}

// ---------------------------------------------------------------- Writing

/** The message with its words replaced. The whitespace between them is left as it was. */
function maskMessage(
  message: Message,
  fixed: FixedWords[],
  avoid: Set<string>,
  random: Random,
): string {
  let masked = "";
  let at = 0;
  message.lines.forEach((words, line) => {
    words.forEach((word, index) => {
      const keep = isFixed(fixed, line, index, words.length);
      masked += message.text.slice(at, word.start);
      for (const part of word.parts) {
        if (part.kind === "date") masked += part.date.replace(random);
        else if (part.kind === "label") masked += part.text;
        else if (part.kind === "redacted") masked += makeUp(part.text, avoid, random);
        else if (keep) masked += maskDigits(part.text, random);
        else masked += makeUp(part.text, avoid, random);
      }
      at = word.end;
    });
  });
  return masked + message.text.slice(at);
}

/** Every digit replaced by a random one. No run of digits comes out as it went in. */
function maskDigits(text: string, random: Random): string {
  return text.replace(DIGIT_RUN, (run) => {
    const digits = [...run].map((digit) => {
      const code = digit.codePointAt(0) ?? 0x30;
      const zero = DIGIT_ZEROS.find((start) => code >= start && code < start + 10) ?? 0x30;
      return { zero, value: zero === 0x30 && code > 0x39 ? -1 : code - zero };
    });
    // A run never starts with a zero, so that an amount still reads as one.
    const values = digits.map((_, index) => pick(random, index === 0 ? 1 : 0, 9));
    if (digits.every((digit, index) => digit.value === values[index])) {
      const last = values.length - 1;
      const others = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter((value) => value !== values[last]);
      values[last] = others[pick(random, 0, others.length - 1)] ?? 1;
    }
    return digits
      .map((digit, index) => String.fromCodePoint(digit.zero + (values[index] ?? 1)))
      .join("");
  });
}

/**
 * A made-up word in place of `text`: each letter becomes a random letter of the same
 * case, each digit a random digit, and punctuation stays.
 */
function makeUp(text: string, avoid: Set<string>, random: Random): string {
  const numbered = maskDigits(text, random);
  if (!/\p{L}/u.test(numbered)) return numbered;
  let word = replaceLetters(numbered, random);
  for (let redraw = 0; avoid.has(lettersOf(word)) && redraw < REDRAWS; redraw++) {
    word = replaceLetters(numbered, random);
  }
  return word;
}

/** The letters of `text`, lowercased, with everything else dropped. */
function lettersOf(text: string): string {
  return text.replace(/\P{L}/gu, "").toLowerCase();
}

function replaceLetters(text: string, random: Random): string {
  // Consonants and vowels take turns, so the result reads as a word.
  let consonant = pick(random, 0, 3) > 0;
  let word = "";
  for (const char of text) {
    if (!/\p{L}/u.test(char)) {
      word += char;
      continue;
    }
    if (/\p{Script=Arabic}/u.test(char)) {
      word += letterOf(ARABIC_LETTERS, random);
      continue;
    }
    const letter = letterOf(consonant ? CONSONANTS : VOWELS, random);
    word += /\p{Lu}/u.test(char) ? letter.toUpperCase() : letter;
    consonant = !consonant;
  }
  return word;
}

function letterOf(letters: string, random: Random): string {
  return letters[pick(random, 0, letters.length - 1)] ?? "";
}
