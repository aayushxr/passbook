// Finds the dates and times a bank prints in a message, and writes a random valid one in
// the same format in their place (SPEC section 14, step 4).

export type Random = () => number;

/** One date or time in a text. */
export interface DateSpan {
  start: number;
  end: number;
  /** The same for two dates printed the same way, whatever their values. */
  format: string;
  /** A random valid date or time in this format that differs from the one in the text. */
  replace(random: Random): string;
}

const SHORT_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const LONG_MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

// Long names first, so that `March` is not read as `Mar` with letters left over.
const MONTH = `${LONG_MONTHS.join("|")}|Sept|${SHORT_MONTHS.join("|")}`;

/** Every day up to this one exists in every month, so a random date is always valid. */
const LAST_SAFE_DAY = 28;

const FIRST_YEAR = 2015;
const LAST_YEAR = 2028;

/** How often a replacement is drawn again when it comes out equal to the original. */
const REDRAWS = 8;

/** An integer from `min` to `max`, both included. */
export function pick(random: Random, min: number, max: number): number {
  return Math.min(max, min + Math.floor(random() * (max - min + 1)));
}

/** One format: where it occurs, and how to describe and replace an occurrence. */
interface Pattern {
  regex: RegExp;
  /** Null when the digits cannot be a date, such as a month of 14. */
  read(match: RegExpExecArray): { format: string; length: number; write: Writer } | null;
}

type Writer = (random: Random) => string;

const PATTERNS: Pattern[] = [
  // 2024-03-09, 2024/03/09
  {
    regex: /(?<!\p{Nd})(\d{4})([-/.])(\d{2})\2(\d{2})(?!\p{Nd})/gu,
    read(match) {
      const [whole, year = "", separator = "", month = "", day = ""] = match;
      if (!isYear(year) || !inRange(month, 1, 12) || !inRange(day, 1, 31)) return null;
      return {
        format: `ymd${separator}`,
        length: whole.length,
        write: (random) =>
          [
            writeYear(year, random),
            two(pick(random, 1, 12)),
            two(pick(random, 1, LAST_SAFE_DAY)),
          ].join(separator),
      };
    },
  },
  // 09/03/2024, 9-3-24, and the same with the month first
  {
    regex: /(?<!\p{Nd})(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?!\p{Nd})/gu,
    read(match) {
      const [whole, first = "", separator = "", second = "", year = ""] = match;
      const dayFirst = inRange(first, 1, 31) && inRange(second, 1, 12);
      const monthFirst = inRange(first, 1, 12) && inRange(second, 1, 31);
      if (!dayFirst && !monthFirst) return null;
      if (year.length === 4 && !isYear(year)) return null;
      // When both readings hold, both numbers stay at 12 or below, so the result is
      // valid whichever one the bank means.
      const firstMax = dayFirst && monthFirst ? 12 : dayFirst ? LAST_SAFE_DAY : 12;
      const secondMax = dayFirst && monthFirst ? 12 : dayFirst ? 12 : LAST_SAFE_DAY;
      return {
        format: `dmy${separator}${year.length}`,
        length: whole.length,
        write: (random) =>
          [
            writeNumber(first, 1, firstMax, random),
            writeNumber(second, 1, secondMax, random),
            writeYear(year, random),
          ].join(separator),
      };
    },
  },
  // 09-Mar-24, 9 March 2024, 09MAR2024
  {
    regex: new RegExp(
      `(?<![\\p{L}\\p{Nd}])(\\d{1,2})([-/. ]?)(${MONTH})\\2(\\d{4}|\\d{2})(?!\\p{Nd})`,
      "giu",
    ),
    read(match) {
      const [whole, day = "", separator = "", month = "", year = ""] = match;
      if (!inRange(day, 1, 31)) return null;
      if (year.length === 4 && !isYear(year)) return null;
      return {
        format: `dMy${separator}${year.length}${monthStyle(month)}`,
        length: whole.length,
        write: (random) =>
          [
            writeNumber(day, 1, LAST_SAFE_DAY, random),
            writeMonth(month, random),
            writeYear(year, random),
          ].join(separator),
      };
    },
  },
  // Mar 9, 2024 and March 09 2024
  {
    regex: new RegExp(`(?<![\\p{L}\\p{Nd}])(${MONTH}) (\\d{1,2})(,?) (\\d{4})(?!\\p{Nd})`, "giu"),
    read(match) {
      const [whole, month = "", day = "", comma = "", year = ""] = match;
      if (!inRange(day, 1, 31) || !isYear(year)) return null;
      return {
        format: `Mdy${comma}${monthStyle(month)}`,
        length: whole.length,
        write: (random) =>
          `${writeMonth(month, random)} ${writeNumber(day, 1, LAST_SAFE_DAY, random)}${comma} ${writeYear(year, random)}`,
      };
    },
  },
  // 21:16, 21:16:02, 9:16 pm, 09:16 P.M.
  {
    regex:
      /(?<![\p{Nd}:])(\d{1,2}):(\d{2})(?::(\d{2}))?(?![\p{Nd}:])(?:( ?)([ap])(\.?m\.?)(?!\p{L}))?/giu,
    read(match) {
      const [whole, hour = "", minute = "", second, gap = "", half, rest = ""] = match;
      if (!inRange(minute, 0, 59) || (second !== undefined && !inRange(second, 0, 59))) return null;
      const clock = (hours: string, random: Random) =>
        [
          hours,
          two(pick(random, 0, 59)),
          ...(second === undefined ? [] : [two(pick(random, 0, 59))]),
        ].join(":");
      const seconds = second === undefined ? "" : "s";
      if (half !== undefined && inRange(hour, 1, 12)) {
        const upper = half === half.toUpperCase();
        return {
          format: `time${seconds}${gap}${upper ? "A" : "a"}${rest}`,
          length: whole.length,
          write: (random) => {
            const letter = pick(random, 0, 1) === 0 ? "a" : "p";
            const hours = writeNumber(hour, 1, 12, random);
            return `${clock(hours, random)}${gap}${upper ? letter.toUpperCase() : letter}${rest}`;
          },
        };
      }
      if (!inRange(hour, 0, 23)) return null;
      // An hour above 12 followed by "am" is a 24 hour time with a word after it.
      const length = half === undefined ? whole.length : timeLength(hour, minute, second);
      return {
        format: `time${seconds}`,
        length,
        write: (random) => clock(writeNumber(hour, 0, 23, random), random),
      };
    },
  },
];

/** The dates and times in `text`, in order. None overlaps another. */
export function findDates(text: string): DateSpan[] {
  const found: (DateSpan & { priority: number })[] = [];
  PATTERNS.forEach((pattern, priority) => {
    for (const match of text.matchAll(pattern.regex)) {
      const read = pattern.read(match);
      if (!read) continue;
      const original = text.slice(match.index, match.index + read.length);
      found.push({
        start: match.index,
        end: match.index + read.length,
        format: read.format,
        replace: (random) => differentFrom(original, read.write, random),
        priority,
      });
    }
  });

  found.sort((a, b) => a.start - b.start || a.priority - b.priority);
  const spans: DateSpan[] = [];
  let end = 0;
  for (const { priority: _, ...span } of found) {
    if (span.start < end) continue;
    spans.push(span);
    end = span.end;
  }
  return spans;
}

function differentFrom(original: string, write: Writer, random: Random): string {
  let written = write(random);
  for (let redraw = 0; written === original && redraw < REDRAWS; redraw++) written = write(random);
  return written;
}

function inRange(digits: string, min: number, max: number): boolean {
  const value = Number(digits);
  return value >= min && value <= max;
}

function isYear(digits: string): boolean {
  return inRange(digits, 1900, 2099);
}

function two(value: number): string {
  return String(value).padStart(2, "0");
}

function timeLength(hour: string, minute: string, second: string | undefined): number {
  return hour.length + 1 + minute.length + (second === undefined ? 0 : 1 + second.length);
}

/**
 * A number from `min` to `max`, written the way `original` is. One digit stays one digit.
 * A leading zero shows the format pads. Two digits with no leading zero do not show
 * whether it pads, so the result has two digits without one as well.
 */
function writeNumber(original: string, min: number, max: number, random: Random): string {
  if (original.length === 1) return String(pick(random, Math.max(min, 1), Math.min(max, 9)));
  if (original.startsWith("0") || max < 10) return two(pick(random, min, max));
  return String(pick(random, Math.max(min, 10), max));
}

function writeYear(original: string, random: Random): string {
  const year = pick(random, FIRST_YEAR, LAST_YEAR);
  return original.length === 4 ? String(year) : two(year % 100);
}

/** `l` for a long name and `s` for a short one, then the case: `U`, `l` or `T`. */
function monthStyle(original: string): string {
  const long = original.length > 3 && original.toLowerCase() !== "sept";
  const letterCase =
    original === original.toUpperCase() ? "U" : original === original.toLowerCase() ? "l" : "T";
  return `${long ? "l" : "s"}${letterCase}`;
}

function writeMonth(original: string, random: Random): string {
  const style = monthStyle(original);
  const names = style.startsWith("l") ? LONG_MONTHS : SHORT_MONTHS;
  const name = names[pick(random, 0, 11)] ?? "Jan";
  if (style.endsWith("U")) return name.toUpperCase();
  if (style.endsWith("l")) return name.toLowerCase();
  return name;
}
