// The `date(FORMAT)` placeholder: a format becomes a pattern and a parser.

import { literalPattern } from "./regex.ts";

/** Longest first, so `YYYY` is not read as two `YY`. */
const TOKENS = ["YYYY", "MMM", "DD", "MM", "YY", "HH", "hh", "mm", "ss", "A"] as const;

type Token = (typeof TOKENS)[number];

const TOKEN_PATTERN: Record<Token, string> = {
  YYYY: "\\d{4}",
  YY: "\\d{2}",
  MMM: "[A-Za-z]{3}",
  MM: "\\d{2}",
  DD: "\\d{2}",
  HH: "\\d{2}",
  hh: "\\d{2}",
  mm: "\\d{2}",
  ss: "\\d{2}",
  A: "[AaPp][Mm]",
};

/** A letter from this set that is not part of a token is a mistake, such as `YYY`. */
const TOKEN_LETTER = /[DMYHhmsA]/;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export interface DateFormat {
  /** Pattern source with no capturing groups. */
  pattern: string;
  /** True when the format reads a time of day as well as a date. */
  hasTime: boolean;
  /**
   * `YYYY-MM-DD` for a date, a UTC ISO time for a date and time read in `timezone`.
   * Undefined when the text is not a real date.
   */
  parse(raw: string, timezone: string): string | undefined;
}

/** Throws an `Error` whose message says what is wrong with the format. */
export function parseDateFormat(format: string): DateFormat {
  const seen = new Set<Token>();
  let pattern = "";
  let capture = "";
  let literal = "";
  const flushLiteral = () => {
    pattern += literalPattern(literal);
    capture += literalPattern(literal);
    literal = "";
  };

  let at = 0;
  while (at < format.length) {
    const token = TOKENS.find((candidate) => format.startsWith(candidate, at));
    if (token) {
      if (seen.has(token)) throw new Error(`date format "${format}" uses ${token} twice`);
      seen.add(token);
      flushLiteral();
      pattern += TOKEN_PATTERN[token];
      capture += `(?<${token}>${TOKEN_PATTERN[token]})`;
      at += token.length;
      continue;
    }
    const char = format.charAt(at);
    if (TOKEN_LETTER.test(char)) {
      throw new Error(
        `date format "${format}" has "${char}" outside a token; the tokens are DD MM MMM YYYY YY HH hh mm ss A`,
      );
    }
    literal += char;
    at += 1;
  }
  flushLiteral();

  const has = (token: Token) => seen.has(token);
  const exactlyOne = (a: Token, b: Token) => has(a) !== has(b);
  if (!has("DD") || !exactlyOne("MM", "MMM") || !exactlyOne("YYYY", "YY")) {
    throw new Error(`date format "${format}" needs DD, one of MM and MMM, and one of YYYY and YY`);
  }
  const hasTime = has("HH") || has("hh") || has("mm") || has("ss") || has("A");
  if (hasTime) {
    if (!exactlyOne("HH", "hh") || !has("mm")) {
      throw new Error(`date format "${format}" needs HH or hh, and mm, to read a time`);
    }
    if (has("hh") !== has("A")) {
      throw new Error(`date format "${format}" needs hh and A together; HH is the 24 hour clock`);
    }
  }

  const anchored = new RegExp(`^${capture}$`, "u");
  return {
    pattern,
    hasTime,
    parse(raw, timezone) {
      const parts = anchored.exec(raw)?.groups;
      if (!parts) return undefined;
      const year = parts.YYYY !== undefined ? Number(parts.YYYY) : 2000 + Number(parts.YY);
      const month =
        parts.MM !== undefined
          ? Number(parts.MM)
          : MONTHS.indexOf((parts.MMM ?? "").toLowerCase()) + 1;
      const day = Number(parts.DD);
      if (year < 1000 || month < 1 || month > 12) return undefined;
      if (day < 1 || day > daysInMonth(year, month)) return undefined;
      if (!hasTime) return `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}`;

      let hour = Number(parts.HH ?? parts.hh);
      if (parts.hh !== undefined) {
        if (hour < 1 || hour > 12) return undefined;
        hour = (hour % 12) + ((parts.A ?? "").toLowerCase() === "pm" ? 12 : 0);
      }
      const minute = Number(parts.mm);
      const second = Number(parts.ss ?? "0");
      if (hour > 23 || minute > 59 || second > 59) return undefined;
      const wall = Date.UTC(year, month - 1, day, hour, minute, second);
      return new Date(zonedToUtc(wall, timezone)).toISOString();
    },
  };
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

const clocks = new Map<string, Intl.DateTimeFormat>();

/** Throws a `RangeError` when the runtime does not know the zone. */
export function assertTimezone(timezone: string): void {
  clockFor(timezone);
}

function clockFor(timezone: string): Intl.DateTimeFormat {
  let clock = clocks.get(timezone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    clocks.set(timezone, clock);
  }
  return clock;
}

/** What a clock in the zone shows at an instant, written as if that reading were UTC. */
function wallClockAt(instant: number, timezone: string): number {
  const read: Record<string, number> = {};
  for (const part of clockFor(timezone).formatToParts(new Date(instant))) {
    if (part.type !== "literal") read[part.type] = Number(part.value);
  }
  return Date.UTC(
    read.year ?? 0,
    (read.month ?? 1) - 1,
    read.day ?? 1,
    read.hour ?? 0,
    read.minute ?? 0,
    read.second ?? 0,
  );
}

/** The instant at which a clock in the zone shows the given wall time. */
function zonedToUtc(wall: number, timezone: string): number {
  const firstGuess = wall - (wallClockAt(wall, timezone) - wall);
  return wall - (wallClockAt(firstGuess, timezone) - firstGuess);
}
