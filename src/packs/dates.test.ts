import { expect, test } from "bun:test";
import { assertTimezone, parseDateFormat } from "./dates.ts";

test("a format with no time gives an ISO date, whatever the zone", () => {
  const format = parseDateFormat("DD-MM-YYYY");
  expect(format.hasTime).toBe(false);
  expect(format.parse("04-06-2026", "Asia/Qatar")).toBe("2026-06-04");
  expect(format.parse("04-06-2026", "America/New_York")).toBe("2026-06-04");
  expect(parseDateFormat("DD/MM/YY").parse("27/02/21", "Asia/Qatar")).toBe("2021-02-27");
  expect(parseDateFormat("YYYYMMDD").parse("20240229", "Asia/Qatar")).toBe("2024-02-29");
});

test("a format with a time gives the UTC instant of that wall clock", () => {
  const format = parseDateFormat("DD/MM/YYYY HH:mm:ss");
  expect(format.hasTime).toBe(true);
  expect(format.parse("12/09/2023 21:16:02", "Asia/Qatar")).toBe("2023-09-12T18:16:02.000Z");
  expect(format.parse("12/09/2023 21:16:02", "UTC")).toBe("2023-09-12T21:16:02.000Z");
  // A day that starts before UTC's does.
  expect(format.parse("01/01/2024 01:30:00", "Asia/Qatar")).toBe("2023-12-31T22:30:00.000Z");
});

test("a zone with summer time is read with the offset of that day", () => {
  const format = parseDateFormat("DD-MM-YYYY HH:mm");
  expect(format.parse("15-01-2024 12:00", "Europe/London")).toBe("2024-01-15T12:00:00.000Z");
  expect(format.parse("01-07-2024 12:00", "Europe/London")).toBe("2024-07-01T11:00:00.000Z");
  expect(format.parse("01-07-2024 12:00", "America/New_York")).toBe("2024-07-01T16:00:00.000Z");
});

test("month names and the 12 hour clock", () => {
  const format = parseDateFormat("hh:mm:ss A DD-MMM-YY");
  expect(format.parse("07:44:47 AM 12-Jun-23", "UTC")).toBe("2023-06-12T07:44:47.000Z");
  expect(format.parse("07:44:47 pm 12-JUN-23", "UTC")).toBe("2023-06-12T19:44:47.000Z");
  expect(format.parse("12:00:00 AM 12-dec-23", "UTC")).toBe("2023-12-12T00:00:00.000Z");
  expect(format.parse("12:00:00 PM 12-Dec-23", "UTC")).toBe("2023-12-12T12:00:00.000Z");
});

test("letters that are not tokens are literal, and spaces are loose", () => {
  const format = parseDateFormat("DD-MM-YYYY at HH:mm");
  expect(format.parse("04-06-2026 at 09:05", "UTC")).toBe("2026-06-04T09:05:00.000Z");
  expect(format.parse("04-06-2026 AT09:05", "UTC")).toBe("2026-06-04T09:05:00.000Z");
});

test("a date that does not exist is refused", () => {
  const date = parseDateFormat("DD-MM-YYYY");
  for (const raw of ["31-04-2026", "29-02-2023", "00-01-2026", "01-13-2026", "1-1-2026", "x"]) {
    expect(date.parse(raw, "UTC")).toBeUndefined();
  }
  const time = parseDateFormat("DD-MM-YYYY HH:mm:ss");
  for (const raw of ["01-01-2026 24:00:00", "01-01-2026 10:60:00", "01-01-2026 10:00:60"]) {
    expect(time.parse(raw, "UTC")).toBeUndefined();
  }
  const clock = parseDateFormat("DD-MM-YYYY hh:mm A");
  expect(clock.parse("01-01-2026 00:10 AM", "UTC")).toBeUndefined();
  expect(clock.parse("01-01-2026 13:10 PM", "UTC")).toBeUndefined();
});

test("the pattern has no capturing groups", () => {
  const { pattern } = parseDateFormat("HH:mm, DD-MMM-YY");
  const match = new RegExp(`^(${pattern})$`).exec("17:42, 09-Jul-20");
  expect(match).toHaveLength(2);
});

test("a format that cannot be read says why", () => {
  expect(() => parseDateFormat("DD-MM-YYY")).toThrow(/has "Y" outside a token/);
  expect(() => parseDateFormat("MMMM DD YYYY")).toThrow(/has "M" outside a token/);
  expect(() => parseDateFormat("DD-MM-MMM-YYYY")).toThrow(/one of MM and MMM/);
  expect(() => parseDateFormat("HH:mm")).toThrow(/needs DD/);
  expect(() => parseDateFormat("DD-MM-YYYY ss")).toThrow(/to read a time/);
  expect(() => parseDateFormat("DD-MM-YYYY HH:mm A")).toThrow(/hh and A together/);
});

test("assertTimezone accepts an IANA zone and refuses anything else", () => {
  expect(() => assertTimezone("Asia/Qatar")).not.toThrow();
  expect(() => assertTimezone("Asia/Nowhere")).toThrow(RangeError);
});
