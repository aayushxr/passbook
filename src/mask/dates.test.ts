import { expect, test } from "bun:test";
import { seededRandom } from "../../test/helpers/seeded-random.ts";
import { findDates } from "./dates.ts";

const SEEDS = Array.from({ length: 200 }, (_, seed) => seed + 1);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The dates found in `text`, as the text they cover. */
function found(text: string): string[] {
  return findDates(text).map((span) => text.slice(span.start, span.end));
}

/** Replaces the one date `text` holds, once per seed. */
function replacements(text: string): string[] {
  const spans = findDates(text);
  expect(spans).toHaveLength(1);
  const [span] = spans;
  if (!span) throw new Error("no date");
  return SEEDS.map((seed) => span.replace(seededRandom(seed)));
}

function isRealDate(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function fullYear(year: string): number {
  return year.length === 2 ? 2000 + Number(year) : Number(year);
}

test("finds each date and time, and nothing else", () => {
  expect(found("login was successful on 12/09/2023 21:16:02, thank you")).toEqual([
    "12/09/2023",
    "21:16:02",
  ]);
  expect(found("at KIOSK at 01:18, 15-Jul-20.Available Limit")).toEqual(["01:18", "15-Jul-20"]);
  expect(found("Value Date: 04-06-2026 ")).toEqual(["04-06-2026"]);
  expect(found("posted 2024-03-09T10:11")).toEqual(["2024-03-09", "10:11"]);
  expect(found("open from 7:03 am to 3:36 PM daily")).toEqual(["7:03 am", "3:36 PM"]);
  expect(found("due 9 March 2024, or Mar 9, 2024")).toEqual(["9 March 2024", "Mar 9, 2024"]);
  expect(found("on 09MAR2024 at 10:15 p.m.")).toEqual(["09MAR2024", "10:15 p.m."]);
});

test("leaves numbers that cannot be a date", () => {
  expect(found("card 5943-1234-5678-2729")).toEqual([]);
  expect(found("on 99/99/2020 or 31/31/2020")).toEqual([]);
  expect(found("QAR 12.50 and 1,234.50 and ref 12/3456")).toEqual([]);
  expect(found("ratio 77:99 and code 123:45")).toEqual([]);
  expect(found("you may 12 times in 2024")).toEqual([]);
});

test("an hour above 12 is a 24 hour time, and the word after it is not part of it", () => {
  expect(found("at 13:05 pm sharp")).toEqual(["13:05"]);
});

test("a day first date stays valid with the day first", () => {
  for (const written of replacements("on 27/09/2019 ok")) {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(written);
    expect(match).not.toBeNull();
    const [, day = "", month = "", year = ""] = match ?? [];
    expect(isRealDate(Number(year), Number(month), Number(day))).toBe(true);
    expect(written).not.toBe("27/09/2019");
  }
});

test("a month first date stays valid with the month first", () => {
  for (const written of replacements("on 09-27-19 ok")) {
    const match = /^(\d{2})-(\d{2})-(\d{2})$/.exec(written);
    expect(match).not.toBeNull();
    const [, month = "", day = "", year = ""] = match ?? [];
    expect(isRealDate(fullYear(year), Number(month), Number(day))).toBe(true);
  }
});

test("a date that reads both ways stays valid both ways", () => {
  for (const written of replacements("on 04/06/2026 ok")) {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(written);
    expect(match).not.toBeNull();
    const [, first = "", second = "", year = ""] = match ?? [];
    expect(isRealDate(Number(year), Number(second), Number(first))).toBe(true);
    expect(isRealDate(Number(year), Number(first), Number(second))).toBe(true);
  }
});

test("a year first date stays valid", () => {
  for (const written of replacements("on 2024.03.09 ok")) {
    const match = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(written);
    expect(match).not.toBeNull();
    const [, year = "", month = "", day = ""] = match ?? [];
    expect(isRealDate(Number(year), Number(month), Number(day))).toBe(true);
  }
});

test("a date with a month name keeps the style of the name", () => {
  const styles: [string, RegExp][] = [
    ["on 15-Jul-20 ok", /^(\d{2})-([A-Z][a-z]{2})-(\d{2})$/],
    ["on 15 JULY 2020 ok", /^(\d{2}) ([A-Z]{3,9}) (\d{4})$/],
    ["on 5jul2020 ok", /^(\d)([a-z]{3})(\d{4})$/],
  ];
  for (const [text, pattern] of styles) {
    for (const written of replacements(text)) {
      const match = pattern.exec(written);
      expect(match).not.toBeNull();
      const [, day = "", name = "", year = ""] = match ?? [];
      const month = MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
      expect(month).toBeGreaterThan(0);
      expect(isRealDate(fullYear(year), month, Number(day))).toBe(true);
    }
  }
  expect(new Set(replacements("on 15 JULY 2020 ok")).size).toBeGreaterThan(50);
});

test("a month first date with a name stays valid and keeps its comma", () => {
  for (const written of replacements("due March 9, 2024 ok")) {
    const match = /^([A-Z][a-z]+) (\d), (\d{4})$/.exec(written);
    expect(match).not.toBeNull();
    const [, name = "", day = "", year = ""] = match ?? [];
    const month = MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
    expect(isRealDate(Number(year), month, Number(day))).toBe(true);
  }
});

test("a 24 hour time stays valid and keeps its seconds", () => {
  for (const written of replacements("at 21:16:02 ok")) {
    const match = /^(\d{2}):(\d{2}):(\d{2})$/.exec(written);
    expect(match).not.toBeNull();
    const [, hour = "", minute = "", second = ""] = match ?? [];
    expect(Number(hour)).toBeLessThan(24);
    expect(Number(minute)).toBeLessThan(60);
    expect(Number(second)).toBeLessThan(60);
    expect(written).not.toBe("21:16:02");
  }
  for (const written of replacements("at 08:05 ok")) {
    const match = /^(\d{2}):(\d{2})$/.exec(written);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeLessThan(24);
    expect(Number(match?.[2])).toBeLessThan(60);
  }
});

test("a 12 hour time stays valid and keeps the way it writes am and pm", () => {
  for (const written of replacements("at 7:03 am ok")) {
    const match = /^(\d):(\d{2}) (am|pm)$/.exec(written);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThan(0);
    expect(Number(match?.[2])).toBeLessThan(60);
  }
  for (const written of replacements("at 11:45P.M. ok")) {
    const match = /^(\d{2}):(\d{2})(A\.M\.|P\.M\.)$/.exec(written);
    expect(match).not.toBeNull();
    expect(Number(match?.[1])).toBeGreaterThan(0);
    expect(Number(match?.[1])).toBeLessThan(13);
  }
});

test("two dates printed the same way share a format, and others do not", () => {
  const format = (text: string) => findDates(text).map((span) => span.format);
  expect(format("15-Jul-20")).toEqual(format("03-Dec-27"));
  expect(format("12/09/2023")).toEqual(format("01/01/2020"));
  expect(format("21:16:02")).toEqual(format("03:59:41"));
  expect(format("7:03 am")).toEqual(format("11:40 pm"));
  expect(format("12/09/2023")).not.toEqual(format("12-09-2023"));
  expect(format("12/09/2023")).not.toEqual(format("12/09/23"));
  expect(format("15-Jul-20")).not.toEqual(format("15-JUL-20"));
  expect(format("21:16:02")).not.toEqual(format("21:16"));
  expect(format("7:03 am")).not.toEqual(format("7:03"));
});

test("the same random numbers give the same date", () => {
  const [span] = findDates("on 12/09/2023");
  expect(span?.replace(seededRandom(5))).toBe(span?.replace(seededRandom(5)) ?? "");
});
