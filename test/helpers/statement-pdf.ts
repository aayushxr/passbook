// A made-up QNB savings statement, as rows of text or as a PDF. Nothing here comes from a real
// statement but the places of the columns and the bank's own headings.

import { createHash } from "node:crypto";
import type { TextRow } from "../../src/statements/pdf.ts";

export interface FakeLine {
  /** `DD/MM/YYYY`. */
  date: string;
  type: string;
  /** Negative for a debit, in dirhams. */
  amount: number;
  /** Rows below the first. */
  details?: string[];
}

export interface FakeStatement {
  lines: FakeLine[];
  opening?: number;
  currency?: string;
  number?: string;
  /** Changes to the finished pages, for statements that are wrong. */
  edit?: (pages: TextRow[][]) => void;
}

const LINES_PER_PAGE = 12;

const money = (minor: number): string => {
  const text = (Math.abs(minor) / 100).toFixed(2).replace(/\B(?=(?:\d{3})+\.)/g, ",");
  return minor < 0 ? `-${text}` : text;
};

const row = (...cells: [number, string][]): TextRow => cells.map(([x, text]) => ({ x, text }));

export function statementPages(fake: FakeStatement): TextRow[][] {
  const { lines, opening = 100_000, currency = "QATARI RIYAL", number = "1111-222222-333" } = fake;
  const sum = (sign: number) =>
    lines.reduce((total, { amount }) => (amount * sign > 0 ? total + amount : total), 0);
  const closing = opening + sum(1) + sum(-1);
  const top = (): TextRow[] => [
    row([317, "Sample heading"], [456, "Tower 1, 0000"]),
    row([298, "Bank Statement"], [494, "P.O. Box 0000, Doha, Qatar"]),
  ];
  const foot = (): TextRow => row([185, "This statement is invented."], [540, "Page"]);
  const pages: TextRow[][] = [
    [
      ...top(),
      row(
        [42, "Account"],
        [117, "Account Type"],
        [192, "Currency"],
        [268, "Total Debit"],
        [343, "Total Credit"],
        [419, "Opening Balance"],
        [500, "Closing Balance"],
      ),
      row([42, "رقم الحساب"], [500, "رصيد الاقفال"]),
      row(
        [42, number],
        [117, "Saving Plus"],
        [192, currency],
        [268, money(sum(-1))],
        [343, money(sum(1))],
        [419, money(opening)],
        [500, money(closing)],
      ),
      row([42, "Date"], [122, "Description"], [338, "Debit"], [419, "Credit"], [500, "Balance"]),
      row([122, "OPENING BALANCE"], [500, money(opening)]),
    ],
  ];
  let balance = opening;
  for (const [i, line] of lines.entries()) {
    if (i > 0 && i % LINES_PER_PAGE === 0) {
      pages.at(-1)?.push(foot());
      pages.push(top());
    }
    balance += line.amount;
    pages
      .at(-1)
      ?.push(
        row(
          [42, line.date],
          [122, line.type],
          [line.amount < 0 ? 338 : 419, money(line.amount)],
          [500, money(balance)],
        ),
        ...(line.details ?? []).map((text) => row([122, text])),
      );
  }
  pages
    .at(-1)
    ?.push(
      row([122, "CLOSING BALANCE"], [500, money(balance)]),
      row([122, "Notes stand here and are no part of any line."]),
      foot(),
    );
  fake.edit?.(pages);
  return pages;
}

export const statementRows = (fake: FakeStatement): TextRow[] => statementPages(fake).flat();

// ---------------------------------------------------------------- PDF

const PADDING = Buffer.from(
  "28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a",
  "hex",
);
const FILE_ID = Buffer.from("00112233445566778899aabbccddeeff", "hex");
const PERMISSIONS = -4;

const md5 = (...parts: Buffer[]): Buffer => createHash("md5").update(Buffer.concat(parts)).digest();

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Array.from({ length: 256 }, (_, i) => i);
  const swap = (i: number, j: number) => {
    [s[i], s[j]] = [s[j] ?? 0, s[i] ?? 0];
  };
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 255;
    swap(i, j);
  }
  let i = 0;
  let j = 0;
  return Buffer.from(
    data.map((byte) => {
      i = (i + 1) & 255;
      j = (j + (s[i] ?? 0)) & 255;
      swap(i, j);
      return byte ^ (s[((s[i] ?? 0) + (s[j] ?? 0)) & 255] ?? 0);
    }),
  );
}

/** The key and the dictionary of the PDF standard's 128-bit password lock (revision 3). */
function lock(password: string): { key: Buffer; dictionary: string } {
  const padded = Buffer.concat([Buffer.from(password, "latin1"), PADDING]).subarray(0, 32);
  const repeat = (start: Buffer) => {
    let hash = start;
    for (let i = 0; i < 50; i++) hash = md5(hash);
    return hash;
  };
  const rounds = (key: Buffer, start: Buffer) => {
    let out = start;
    for (let i = 0; i < 20; i++) out = rc4(Buffer.from(key.map((byte) => byte ^ i)), out);
    return out;
  };
  const owner = rounds(repeat(md5(padded)), padded);
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(PERMISSIONS);
  const key = repeat(md5(padded, owner, permissions, FILE_ID));
  const user = Buffer.concat([rounds(key, md5(PADDING, FILE_ID)), Buffer.alloc(16)]);
  return {
    key,
    dictionary:
      `<< /Filter /Standard /V 2 /R 3 /Length 128 /P ${PERMISSIONS} ` +
      `/O <${owner.toString("hex")}> /U <${user.toString("hex")}> >>`,
  };
}

/** A small PDF of these pages. Text outside Latin 1 is left out. */
export function toPdf(pages: TextRow[][], password?: string): Uint8Array {
  const locked = password === undefined ? null : lock(password);
  const objects: Buffer[] = [];
  const pageId = (i: number) => 4 + i * 2;
  objects[1] = Buffer.from("<< /Type /Catalog /Pages 2 0 R >>");
  objects[2] = Buffer.from(
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(" ")}] >>`,
  );
  objects[3] = Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  for (const [i, rows] of pages.entries()) {
    const text = rows
      .flatMap((cells, r) =>
        cells
          .filter((cell) => /^[ -~]*$/.test(cell.text))
          .map(
            (cell) =>
              `BT /F1 6 Tf ${cell.x} ${780 - r * 9} Td (${cell.text.replace(/[\\()]/g, "\\$&")}) Tj ET`,
          ),
      )
      .join("\n");
    const id = pageId(i) + 1;
    const suffix = Buffer.from([id & 255, id >> 8, 0, 0, 0]);
    const plain = Buffer.from(text, "latin1");
    const stream = locked ? rc4(md5(locked.key, suffix), plain) : plain;
    objects[pageId(i)] = Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${id} 0 R ` +
        "/Resources << /Font << /F1 3 0 R >> >> >>",
    );
    objects[id] = Buffer.concat([
      Buffer.from(`<< /Length ${stream.length} >>\nstream\n`),
      stream,
      Buffer.from("\nendstream"),
    ]);
  }
  const lockId = objects.length;
  if (locked) objects[lockId] = Buffer.from(locked.dictionary);
  const parts = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let at = parts[0]?.length ?? 0;
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = at;
    const part = Buffer.concat([
      Buffer.from(`${id} 0 obj\n`),
      objects[id] ?? Buffer.alloc(0),
      Buffer.from("\nendobj\n"),
    ]);
    parts.push(part);
    at += part.length;
  }
  const id = FILE_ID.toString("hex");
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length}\n0000000000 65535 f \n` +
        offsets
          .slice(1)
          .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
          .join("") +
        `trailer\n<< /Size ${objects.length} /Root 1 0 R /ID [<${id}> <${id}>] ` +
        `${locked ? `/Encrypt ${lockId} 0 R ` : ""}>>\nstartxref\n${at}\n%%EOF\n`,
    ),
  );
  return new Uint8Array(Buffer.concat(parts));
}
