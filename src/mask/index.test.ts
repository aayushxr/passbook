import { expect, test } from "bun:test";
import { seededRandom } from "../../test/helpers/seeded-random.ts";
import type { PackLabel } from "../types.ts";
import { maskMessages } from "./index.ts";

// Every message here is invented. None comes from a real bank text.

const SEEDS = Array.from({ length: 100 }, (_, seed) => seed + 1);

const LABELS: PackLabel[] = [
  { prefix: "MDEBIT", kind: "debit_card" },
  { prefix: "VISA", kind: "credit_card" },
  { prefix: "SAVPLUS", kind: "deposit" },
];

interface Purchase {
  card: string;
  amount: string;
  merchant: string;
  balance: string;
  phone: string;
}

const PURCHASES: Purchase[] = [
  {
    card: "MDEBIT2",
    amount: "7,724.00",
    merchant: "ZUBARA GROCERY WLL",
    balance: "74.00",
    phone: "44407777",
  },
  {
    card: "MDEBIT2",
    amount: "18.50",
    merchant: "Falcon Tea House",
    balance: "1,055.50",
    phone: "44407777",
  },
  {
    card: "MDEBIT4",
    amount: "301",
    merchant: "DUNE PHARMACY",
    balance: "754.5",
    phone: "44407777",
  },
  {
    card: "VISA1",
    amount: "64.25",
    merchant: "Pearl Fuel Station",
    balance: "690.25",
    phone: "44407777",
  },
];

function purchaseText(purchase: Purchase): string {
  return [
    "Your debit card has been used for a purchase, details:",
    `Card number: ${purchase.card} `,
    `Amount: QAR ${purchase.amount}`,
    `Location: ${purchase.merchant}`,
    `Available balance: QAR ${purchase.balance}`,
    "",
    `In case the transaction is suspicious Please Call ${purchase.phone}.`,
  ].join("\r\n");
}

const LOGINS = [
  "Dear Customer, your login to Test Mobile Banking was successful on 12/09/2023 21:16:02",
  "Dear Customer, your login to Test Mobile Banking was successful on 30/11/2024 07:01:59",
  "Dear Customer, your login to Test Mobile Banking was successful on 03/02/2025 13:45:10",
];

function from(sender: string, texts: string[]): { sender: string; text: string }[] {
  return texts.map((text) => ({ sender, text }));
}

function purchases(): { sender: string; text: string }[] {
  return from("TESTBANK", PURCHASES.map(purchaseText));
}

/** Masks with enough samples to get every message of every group back, in order. */
function maskAll(messages: { sender: string; text: string }[], seed: number, labels?: PackLabel[]) {
  return maskMessages(messages, {
    minCount: 3,
    samples: messages.length,
    random: seededRandom(seed),
    ...(labels ? { labels } : {}),
  });
}

function digitRuns(text: string): string[] {
  return text.match(/\p{Nd}+/gu) ?? [];
}

/** The words of a text as their letters alone, lowercased. */
function letterWords(text: string): string[] {
  return text
    .split(/\s+/)
    .map((word) => word.replace(/\P{L}/gu, "").toLowerCase())
    .filter((word) => word.length > 0);
}

/** A word with each letter reduced to its case and each digit to `0`. */
function outline(word: string): string {
  return word
    .replace(/\p{Lu}/gu, "A")
    .replace(/\p{Ll}/gu, "a")
    .replace(/\p{Nd}/gu, "0");
}

test("no digit run of the input survives", () => {
  const input = purchases();
  for (const seed of SEEDS) {
    const { fixtures } = maskAll(input, seed);
    expect(fixtures).toHaveLength(input.length);
    fixtures.forEach((fixture, index) => {
      const before = digitRuns(input[index]?.text ?? "");
      const after = digitRuns(fixture.text);
      expect(after.map((run) => run.length)).toEqual(before.map((run) => run.length));
      after.forEach((run, position) => {
        expect(run).not.toBe(before[position] ?? "");
      });
      // The phone number is the one run long enough that it cannot turn up by chance.
      expect(fixture.text).not.toContain("44407777");
    });
  }
});

test("no varying word of the input survives", () => {
  const input = purchases();
  const varying = new Set(PURCHASES.flatMap((purchase) => letterWords(purchase.merchant)));
  for (const seed of SEEDS) {
    for (const fixture of maskAll(input, seed).fixtures) {
      for (const word of letterWords(fixture.text)) expect(varying.has(word)).toBe(false);
    }
  }
});

test("a varying word keeps its length and capitalisation", () => {
  const input = purchases();
  const { fixtures } = maskAll(input, 7);
  fixtures.forEach((fixture, index) => {
    const merchant = /Location: (.*)\r\n/.exec(fixture.text)?.[1] ?? "";
    expect(outline(merchant)).toBe(outline(PURCHASES[index]?.merchant ?? ""));
    expect(merchant).not.toBe(PURCHASES[index]?.merchant ?? "");
  });
});

test("fixed words survive, with the whitespace around them", () => {
  const input = purchases();
  for (const seed of SEEDS.slice(0, 20)) {
    const { fixtures } = maskAll(input, seed, LABELS);
    fixtures.forEach((fixture, index) => {
      expect(fixture.text).toMatch(
        /^Your debit card has been used for a purchase, details:\r\nCard number: \S+ \r\nAmount: QAR [\d,.]+\r\nLocation: .+\r\nAvailable balance: QAR [\d,.]+\r\n\r\nIn case the transaction is suspicious Please Call \d{8}\.$/,
      );
      const original = input[index]?.text ?? "";
      expect(fixture.text.replace(/\S+/g, "x")).toBe(original.replace(/\S+/g, "x"));
    });
  }
});

test("a label of the pack is kept, and without the pack it is not", () => {
  const input = purchases();
  for (const seed of SEEDS.slice(0, 20)) {
    const kept = maskAll(input, seed, LABELS).fixtures;
    expect(kept.map((fixture) => /Card number: (\S+)/.exec(fixture.text)?.[1])).toEqual(
      PURCHASES.map((purchase) => purchase.card),
    );
    const masked = maskAll(input, seed).fixtures;
    masked.forEach((fixture, index) => {
      const card = /Card number: (\S+)/.exec(fixture.text)?.[1] ?? "";
      expect(card).not.toBe(PURCHASES[index]?.card ?? "");
      expect(outline(card)).toBe(outline(PURCHASES[index]?.card ?? ""));
    });
  }
});

test("a label is found whatever its case, and words after it stay fixed", () => {
  const input = from("TESTBANK", [
    "Transfer from savplus1 completed today",
    "Transfer from SAVPLUS2 completed today",
    "Transfer from SavPlus12 completed today",
  ]);
  const { fixtures } = maskAll(input, 3, LABELS);
  expect(fixtures.map((fixture) => fixture.text)).toEqual(input.map((message) => message.text));
});

test("a long number after a label prefix is masked like any other", () => {
  const input = from("TESTBANK", [
    "Your account SAVPLUS20481234 was credited",
    "Your account SAVPLUS20481234 was credited",
    "Your account SAVPLUS20481234 was credited",
  ]);
  for (const seed of SEEDS) {
    for (const fixture of maskAll(input, seed, LABELS).fixtures) {
      expect(fixture.text).toMatch(/^Your account SAVPLUS\d{8} was credited$/);
      expect(fixture.text).not.toContain("20481234");
    }
  }
});

test("dates and times stay valid in the format they had", () => {
  const input = from("TESTBANK", LOGINS);
  const originals = new Set(LOGINS.map((text) => text.slice(-19)));
  for (const seed of SEEDS) {
    const { fixtures } = maskAll(input, seed);
    expect(fixtures).toHaveLength(3);
    for (const fixture of fixtures) {
      const match =
        /^Dear Customer, your login to Test Mobile Banking was successful on (\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(
          fixture.text,
        );
      expect(match).not.toBeNull();
      const [, day, month, year, hour, minute, second] = (match ?? []).map(Number);
      const date = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day ?? 0));
      expect(date.getUTCDate()).toBe(day ?? 0);
      expect(date.getUTCMonth()).toBe((month ?? 0) - 1);
      expect(hour).toBeLessThan(24);
      expect(minute).toBeLessThan(60);
      expect(second).toBeLessThan(60);
      expect(originals.has(fixture.text.slice(-19))).toBe(false);
      expect(originals.has(fixture.text.slice(-19, -9))).toBe(false);
    }
  }
});

test("a date inside a word leaves the rest of the word fixed", () => {
  const input = from("TESTBANK", [
    "Your card was charged at 01:18, 15-Jul-20.Available Limit: QAR77.59.For help call us",
    "Your card was charged at 16:44, 08-Mar-21.Available Limit: QAR6,647.43.For help call us",
    "Your card was charged at 09:02, 31-Jan-26.Available Limit: QAR88.22.For help call us",
  ]);
  for (const seed of SEEDS) {
    for (const fixture of maskAll(input, seed).fixtures) {
      expect(fixture.text).toMatch(
        /^Your card was charged at \d{2}:\d{2}, \d{2}-[A-Z][a-z]{2}-\d{2}\.Available Limit: QAR[\d,]+\.\d{2}\.For help call us$/,
      );
      for (const original of ["15-Jul-20", "08-Mar-21", "31-Jan-26", "01:18", "16:44", "09:02"]) {
        expect(fixture.text).not.toContain(original);
      }
    }
  }
});

test("a group smaller than the minimum is skipped and counted", () => {
  const input = [
    ...purchases(),
    ...from("TESTBANK", LOGINS.slice(0, 2)),
    ...from("TESTBANK", ["Your cheque book is ready at the Harbour branch"]),
  ];
  const { fixtures, skippedGroups } = maskAll(input, 1);
  expect(skippedGroups).toBe(2);
  expect(fixtures).toHaveLength(PURCHASES.length);
  for (const fixture of fixtures) {
    expect(fixture.text).toStartWith("Your debit card");
  }

  const strict = maskMessages(input, { minCount: 5, samples: 3, random: seededRandom(1) });
  expect(strict).toEqual({ fixtures: [], keptWords: [], skippedGroups: 3 });

  const loose = maskMessages(input, { minCount: 2, samples: 9, random: seededRandom(1) });
  expect(loose.skippedGroups).toBe(1);
  expect(loose.fixtures).toHaveLength(PURCHASES.length + 2);
});

test("a single message is never written, whatever the minimum", () => {
  const input = from("TESTBANK", ["Dear Hamad Alpha, your cheque book 778812 is ready"]);
  for (const minCount of [1, 0, -3, Number.NaN]) {
    expect(maskMessages(input, { minCount, samples: 3, random: seededRandom(1) })).toEqual({
      fixtures: [],
      keptWords: [],
      skippedGroups: 1,
    });
  }
});

test("groups follow the first five words once digits are removed", () => {
  const input = from("TESTBANK", [
    "145103 is your login code for attempt 3",
    "is your login code for 990217 today",
    "77 is your 4 login code for you",
    "is your login pass for 5 minutes",
  ]);
  const { fixtures, skippedGroups } = maskAll(input, 4);
  expect(fixtures).toHaveLength(3);
  expect(skippedGroups).toBe(1);
});

test("amounts of different sizes do not split a group", () => {
  const texts = ["QAR 45", "QAR 7,724.00", "QAR 1,234,567.5"].map(
    (amount) => `Paid ${amount} at a shop today`,
  );
  const { fixtures, skippedGroups } = maskAll(from("TESTBANK", texts), 1);
  expect(skippedGroups).toBe(0);
  expect(fixtures).toHaveLength(3);
});

test("a redacted word never survives, in fixed text or anywhere else", () => {
  const texts = ["12.00", "15.50", "7,018.25"].map(
    (amount) => `Dear HAMAD Alpha, Hamad's card paid QAR ${amount}. Regards, Alphabet Bank`,
  );
  for (const seed of SEEDS) {
    const { fixtures } = maskMessages(from("TESTBANK", texts), {
      minCount: 3,
      samples: 3,
      random: seededRandom(seed),
      redact: ["hamad", "Alpha"],
    });
    expect(fixtures).toHaveLength(3);
    for (const { text } of fixtures) {
      expect(text).toMatch(/^Dear [A-Z]{5} [A-Z][a-z]{4}, [A-Z][a-z]{4}'s card paid QAR /);
      expect(text).not.toMatch(/hamad/i);
      expect(text).not.toMatch(/alpha\b/i);
      // Whole words only.
      expect(text).toEndWith("Regards, Alphabet Bank");
    }
  }
});

test("redacting beats a label and a date, and a phrase is redacted word by word", () => {
  const texts = ["1", "2", "3"].map((n) => `Card VISA1 of Omar\nMay on 9 May 2024 number ${n}`);
  const { fixtures } = maskMessages(from("TESTBANK", texts), {
    minCount: 3,
    samples: 3,
    random: seededRandom(4),
    labels: LABELS,
    redact: ["VISA1", "Omar  May"],
  });
  for (const { text } of fixtures) expect(text).not.toMatch(/VISA1|Omar|May/);
});

test("lists the words it kept, once each and without the ones it made up", () => {
  const texts = ["ZUBARA GROCERY", "Falcon Tea", "DUNE"].map(
    (merchant) => `Dear Hamad, dear Card 12 used\nat ${merchant}\nThank you.`,
  );
  const { keptWords } = maskMessages(
    [...from("TESTBANK", texts), ...from("TESTBANK", ["Skipped words here"])],
    { minCount: 3, samples: 1, random: seededRandom(1) },
  );
  expect(keptWords).toEqual(["Dear", "Hamad", "Card", "used", "at", "Thank", "you"]);
});

test("messages from different senders are never compared", () => {
  const texts = ["Payment of QAR 15 received", "Payment of QAR 220 received"];
  const split = maskAll([...from("ALPHABANK", texts), ...from("BETABANK", texts)], 2);
  expect(split).toEqual({ fixtures: [], keptWords: [], skippedGroups: 2 });

  const spelled = maskAll([...from("Tb SMS", texts), ...from("tbsms", texts)], 2);
  expect(spelled.skippedGroups).toBe(0);
  expect(spelled.fixtures.map((fixture) => fixture.sender)).toEqual([
    "Tb SMS",
    "Tb SMS",
    "tbsms",
    "tbsms",
  ]);
});

test("writes at most the asked number of samples per group, with ids in order", () => {
  const many = from(
    "TESTBANK",
    Array.from({ length: 9 }, (_, index) => `Payment of QAR ${100 + index} received from shop`),
  );
  const { fixtures, skippedGroups } = maskMessages([...many, ...from("TESTBANK", LOGINS)], {
    minCount: 3,
    samples: 2,
    random: seededRandom(11),
  });
  expect(skippedGroups).toBe(0);
  expect(fixtures.map((fixture) => fixture.id)).toEqual(["m001", "m002", "m003", "m004"]);
  expect(fixtures.slice(0, 2).every((fixture) => fixture.text.startsWith("Payment of"))).toBe(true);
  expect(fixtures.slice(2).every((fixture) => fixture.text.startsWith("Dear Customer"))).toBe(true);
  for (const fixture of fixtures) {
    expect(Object.keys(fixture)).toEqual(["id", "sender", "text"]);
    expect(fixture.sender).toBe("TESTBANK");
  }

  const none = maskMessages(many, { minCount: 3, samples: 0, random: seededRandom(11) });
  expect(none).toEqual({ fixtures: [], keptWords: [], skippedGroups: 0 });
});

test("the same random numbers give the same fixtures", () => {
  const input = [...purchases(), ...from("TESTBANK", LOGINS)];
  const options = { minCount: 3, samples: 2 };
  const first = maskMessages(input, { ...options, random: seededRandom(21) });
  const again = maskMessages(input, { ...options, random: seededRandom(21) });
  const other = maskMessages(input, { ...options, random: seededRandom(22) });
  expect(again).toEqual(first);
  expect(other).not.toEqual(first);
});

test("does not change the messages it was given, and works without a random source", () => {
  const input = purchases();
  const copy = structuredClone(input);
  const { fixtures } = maskMessages(input, { minCount: 3, samples: 3 });
  expect(input).toEqual(copy);
  expect(fixtures).toHaveLength(3);
  for (const fixture of fixtures) expect(fixture.text).not.toContain("44407777");
});

test("a line only some messages have is masked whole", () => {
  const base = PURCHASES.slice(0, 3).map(purchaseText);
  const input = from("TESTBANK", [
    ...base,
    `${purchaseText(PURCHASES[3] as Purchase)}\r\nReference: QUARTZ LANTERN 55120934`,
  ]);
  for (const seed of SEEDS) {
    const last = maskAll(input, seed).fixtures.at(-1)?.text ?? "";
    const line = last.split("\r\n").at(-1) ?? "";
    expect(outline(line)).toBe(outline("Reference: QUARTZ LANTERN 55120934"));
    for (const word of ["Reference", "QUARTZ", "LANTERN", "55120934"]) {
      expect(line).not.toContain(word);
    }
  }
});

test("a line in the middle that only some messages have leaks nothing", () => {
  const withNote = (purchase: Purchase, note: string) =>
    purchaseText(purchase).replace("\r\nAvailable", `\r\nNote: ${note}\r\nAvailable`);
  const input = from("TESTBANK", [
    purchaseText(PURCHASES[0] as Purchase),
    purchaseText(PURCHASES[1] as Purchase),
    withNote(PURCHASES[2] as Purchase, "Gift for Thuraya Kestrel"),
  ]);
  for (const seed of SEEDS) {
    const text = maskAll(input, seed).fixtures.at(-1)?.text ?? "";
    for (const word of ["Gift", "Thuraya", "Kestrel", "DUNE", "PHARMACY"]) {
      expect(text).not.toContain(word);
    }
    expect(text).toStartWith("Your debit card has been used for a purchase, details:\r\nCard");
  }
});

test("words every message shares in the middle of a line are still treated as varying", () => {
  const input = from("TESTBANK", [
    "You paid QAR 15 to Amira Stone at Corner Shop today",
    "You paid QAR 220 to Bilal Reed Marsh at Corner Shop today",
    "You paid QAR 8 to Chen at Corner Shop today",
  ]);
  const { fixtures } = maskAll(input, 9);
  for (const fixture of fixtures) {
    expect(fixture.text).toMatch(/^You paid QAR \d+ to .+ at Corner Shop today$/);
    for (const name of ["Amira", "Stone", "Bilal", "Reed", "Marsh", "Chen"]) {
      expect(fixture.text).not.toContain(name);
    }
  }
});

test("masks Arabic letters and digits in kind", () => {
  const input = from("TESTBANK", [
    "تم خصم مبلغ ٤٥٢ ريال من بطاقتك لدى سوق الواحة",
    "تم خصم مبلغ ٩٠١٣ ريال من بطاقتك لدى مقهى النخيل الأزرق",
    "تم خصم مبلغ ٦٧ ريال من بطاقتك لدى صيدلية",
  ]);
  for (const seed of SEEDS.slice(0, 30)) {
    const { fixtures } = maskAll(input, seed);
    expect(fixtures).toHaveLength(3);
    fixtures.forEach((fixture, index) => {
      expect(fixture.text).toMatch(
        /^تم خصم مبلغ [٠-٩]+ ريال من بطاقتك لدى [\p{Script=Arabic} ]+$/u,
      );
      expect(digitRuns(fixture.text)[0]).not.toBe(digitRuns(input[index]?.text ?? "")[0] ?? "");
      for (const word of ["سوق", "الواحة", "مقهى", "النخيل", "الأزرق", "صيدلية"]) {
        expect(fixture.text.split(" ")).not.toContain(word);
      }
    });
  }
});

test("an empty list gives no fixtures", () => {
  expect(maskMessages([], { minCount: 3, samples: 3 })).toEqual({
    fixtures: [],
    keptWords: [],
    skippedGroups: 0,
  });
});
