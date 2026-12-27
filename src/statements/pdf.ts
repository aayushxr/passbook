// Turns a PDF into rows of positioned text. Import this module only when a file has to be
// read: the PDF library is large, and the collector must start fast.

import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import { normalise } from "../text.ts";
import { StatementError } from "./errors.ts";

/** Some text and where its left edge is, in points from the left of the page. */
export interface Cell {
  text: string;
  x: number;
}

/** The cells on one line of a page, left to right. */
export type TextRow = Cell[];

/** The file is locked, and no password was given or the one given is wrong. */
export class PdfPasswordError extends Error {
  override name = "PdfPasswordError";
}

/** How far apart, in points, two pieces of text can sit and still be on one line. */
const SAME_LINE = 2.5;

/** The library, loaded once. It warns that it cannot draw, which reading text does not need. */
async function loadLibrary() {
  const { warn, log } = console;
  console.warn = console.log = () => {};
  try {
    // @ts-expect-error The library ships no types for its worker.
    const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    // The library runs its worker in this thread when it finds one here.
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return await import("pdfjs-dist/legacy/build/pdf.mjs");
  } finally {
    console.warn = warn;
    console.log = log;
  }
}

/** Every row of every page, top to bottom. Reads the bytes given and nothing else. */
export async function readPdf(bytes: Uint8Array, password?: string): Promise<TextRow[]> {
  const { getDocument } = await loadLibrary();
  // Everything the library would fetch or draw with is off. It only has to find text.
  const task: PDFDocumentLoadingTask = getDocument({
    // The library takes the buffer over, and the caller may try again with a password.
    data: bytes.slice(),
    password,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  let document: PDFDocumentProxy;
  try {
    document = await task.promise;
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") {
      throw new PdfPasswordError(error.message);
    }
    throw new StatementError("the file is not a PDF passbook can read");
  }
  try {
    const rows: TextRow[] = [];
    for (let number = 1; number <= document.numPages; number++) {
      const { items } = await (await document.getPage(number)).getTextContent();
      const placed = items.flatMap((item) => {
        if (!("str" in item)) return [];
        // Control characters could act on the terminal the preview is printed in.
        const text = normalise(item.str.replace(/\p{C}/gu, ""));
        return text === ""
          ? []
          : [{ text, x: Number(item.transform[4]), y: Number(item.transform[5]) }];
      });
      placed.sort((a, b) => b.y - a.y || a.x - b.x);
      let line: typeof placed = [];
      const flush = () => {
        if (line.length === 0) return;
        rows.push(line.sort((a, b) => a.x - b.x).map(({ text, x }) => ({ text, x })));
        line = [];
      };
      for (const cell of placed) {
        if (line[0] && line[0].y - cell.y > SAME_LINE) flush();
        line.push(cell);
      }
      flush();
    }
    return rows;
  } finally {
    await task.destroy();
  }
}
