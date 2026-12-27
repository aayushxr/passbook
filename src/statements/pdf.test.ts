import { describe, expect, spyOn, test } from "bun:test";
import { statementPages, toPdf } from "../../test/helpers/statement-pdf.ts";
import { StatementError } from "./errors.ts";
import { PdfPasswordError, readPdf } from "./pdf.ts";

const pages = statementPages({
  lines: Array.from({ length: 14 }, () => ({
    date: "02/03/2026",
    type: "INT/PFT",
    amount: 5,
    details: ["A (made up) row"],
  })),
});
const latin = pages
  .flat()
  .map((row) => row.filter(({ text }) => /^[ -~]*$/.test(text)))
  .filter((row) => row.length > 0);

describe("readPdf", () => {
  test("gives every row of every page with its cells in place", async () => {
    expect(pages).toHaveLength(2);
    expect(await readPdf(toPdf(pages))).toEqual(latin);
  });

  test("opens a locked file with its password only", async () => {
    const bytes = toPdf(pages, "made-up-1");
    await expect(readPdf(bytes)).rejects.toBeInstanceOf(PdfPasswordError);
    await expect(readPdf(bytes, "wrong")).rejects.toBeInstanceOf(PdfPasswordError);
    expect(await readPdf(bytes, "made-up-1")).toEqual(latin);
  });

  test("refuses a file that is not a PDF", async () => {
    await expect(readPdf(new TextEncoder().encode("Date,Amount"))).rejects.toBeInstanceOf(
      StatementError,
    );
  });

  test("prints nothing", async () => {
    const spies = [spyOn(console, "log"), spyOn(console, "warn"), spyOn(console, "error")];
    await readPdf(toPdf(pages));
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
  });
});
