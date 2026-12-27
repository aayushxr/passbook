import { expect, test } from "bun:test";
import { localTime, localTimeOrNull } from "./time.ts";

test("shows the wall clock of the timezone with its offset", () => {
  expect(localTime("2025-03-09T20:59:59.000Z", "Asia/Qatar")).toBe("2025-03-09T23:59:59+03:00");
  expect(localTime("2025-03-09T21:00:00.000Z", "Asia/Qatar")).toBe("2025-03-10T00:00:00+03:00");
  expect(localTime("2025-03-09T21:00:00.000Z", "UTC")).toBe("2025-03-09T21:00:00+00:00");
});

test("follows daylight saving and offsets that are not whole hours", () => {
  expect(localTime("2025-01-15T12:00:00.000Z", "America/New_York")).toBe(
    "2025-01-15T07:00:00-05:00",
  );
  expect(localTime("2025-07-15T12:00:00.000Z", "America/New_York")).toBe(
    "2025-07-15T08:00:00-04:00",
  );
  expect(localTime("2025-03-09T20:00:00.000Z", "Asia/Kolkata")).toBe("2025-03-10T01:30:00+05:30");
});

test("drops the fraction of a second and names the same instant", () => {
  const shown = localTime("2025-03-09T20:59:59.750Z", "Asia/Qatar");
  expect(shown).toBe("2025-03-09T23:59:59+03:00");
  expect(new Date(shown).toISOString()).toBe("2025-03-09T20:59:59.000Z");
});

test("null stays null, and a value that is not a time is an error", () => {
  expect(localTimeOrNull(null, "Asia/Qatar")).toBeNull();
  expect(localTimeOrNull("2025-03-09T21:00:00.000Z", "Asia/Qatar")).toBe(
    "2025-03-10T00:00:00+03:00",
  );
  expect(() => localTime("yesterday", "Asia/Qatar")).toThrow(RangeError);
});
