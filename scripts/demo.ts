// A made-up passbook for working on the Mac app, and for its tests (SPEC 19.5).
//
//   bun scripts/demo.ts <new directory>
//
// makes a home with invented texts, a ledger, a locked statement to import, and a `passbook`
// that answers the app. That one has no launchd, no network and no other programs, so nothing
// pressed in the app can change this Mac. It says that it is shared at a made-up address, so that
// pairing a device can be shown.

import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createApp } from "../src/app/index.ts";
import { serveLines } from "../src/app/protocol.ts";
import { collect } from "../src/collect/index.ts";
import { resolvePaths } from "../src/paths.ts";
import { writeExposure } from "../src/serve/state.ts";
import { agentPlist } from "../src/setup/agent.ts";
import type { System } from "../src/setup/system.ts";
import { createMessagesDb, type TestMessage } from "../test/helpers/messages-db.ts";
import { type FakeLine, statementPages, toPdf } from "../test/helpers/statement-pdf.ts";

const STATEMENT_PASSWORD = "demo";

const [first, second] = process.argv.slice(2);
if (first === "--answer" && second !== undefined) await answer(second);
else if (first !== undefined && !first.startsWith("-")) await create(resolve(first));
else throw new Error("usage: bun scripts/demo.ts <new directory>");

function environment(dir: string) {
  return {
    HOME: dir,
    PASSBOOK_MESSAGES_DB: join(dir, "chat.db"),
    PASSBOOK_DATA_DIR: join(dir, "data"),
    PASSBOOK_CONFIG_DIR: join(dir, "config"),
  };
}

function demoPaths(dir: string) {
  const paths = resolvePaths(environment(dir));
  // The launch agents of the passbook that is really installed are a path away.
  for (const path of Object.values(paths)) {
    if (!path.startsWith(`${dir}/`)) throw new Error(`${path} is outside the demo`);
  }
  return paths;
}

async function answer(dir: string): Promise<void> {
  const refuse = async () => ({ code: 1, problem: "the demo changes nothing on this Mac" });
  const system: System = {
    platform: "darwin",
    uid: 501,
    launchctl: refuse,
    open: refuse,
    run: async () => ({ ...(await refuse()), stdout: "" }),
    which: (program) => (program === "claude" ? join(dir, "claude") : null),
    getJson: async () => ({ name: "passbook" }),
    now: () => performance.now(),
    sleep: (ms) => Bun.sleep(ms),
  };
  const handle = createApp({
    paths: demoPaths(dir),
    binary: join(dir, "passbook"),
    system,
    home: dir,
    now: () => new Date(),
  });
  await serveLines(Bun.stdin.stream(), (line) => process.stdout.write(line), handle);
}

async function create(wanted: string): Promise<void> {
  if (existsSync(wanted)) throw new Error(`${wanted} exists already`);
  mkdirSync(wanted, { recursive: true });
  const dir = realpathSync(wanted);
  const paths = demoPaths(dir);
  const binary = join(dir, "passbook");
  mkdirSync(paths.configDir, { recursive: true });
  mkdirSync(dirname(paths.launchAgentPlist), { recursive: true });
  writeFileSync(
    paths.configFile,
    '[accounts."qnb:SAVPLUS1"]\nnickname = "Everyday savings"\n\n' +
      '[accounts."qnb:VISA1"]\ncredit_limit = 20000\n\n' +
      '[accounts."qnb:VISA2"]\nshares_limit_with = "qnb:VISA1"\n\n' +
      '[cards."qnb:MDEBIT1"]\naccount = "qnb:SAVPLUS1"\n',
  );
  const { texts, lines, opening } = invent(new Date());
  createMessagesDb(paths.messagesDb, texts);
  await collect({ paths });
  writeFileSync(paths.launchAgentPlist, agentPlist(binary, paths));
  writeExposure(paths.exposeFile, {
    mode: "cloudflare",
    host: "passbook.example.com",
    httpsPort: 443,
    targetPort: 7278,
  });
  writeFileSync(
    join(dir, "statement.pdf"),
    toPdf(statementPages({ lines, opening }), STATEMENT_PASSWORD),
  );
  writeFileSync(
    binary,
    `#!/bin/sh\nexec '${process.execPath}' '${import.meta.path}' --answer '${dir}'\n`,
  );
  chmodSync(binary, 0o755);
  console.log(`${dir} is ready. The password of statement.pdf is "${STATEMENT_PASSWORD}".

  cd app && PASSBOOK_BINARY='${binary}' swift run Passbook`);
}

/** Texts for this month and the two before it, and last month's statement. */
function invent(now: Date) {
  const texts: TestMessage[] = [];
  const lines: FakeLine[] = [];
  let savings = 842_050;
  let credit = 1_920_000;
  let opening = savings;
  const qar = (minor: number) => (minor / 100).toFixed(2);
  const at = (monthsAgo: number, day: number, hour: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, day, hour - 3, 20));
  const date = (when: Date) =>
    [when.getUTCDate(), when.getUTCMonth() + 1].map((n) => String(n).padStart(2, "0")).join("/") +
    `/${when.getUTCFullYear()}`;

  // An account in dollars, and one nobody has used for years.
  texts.push(
    {
      sender: "QNB",
      receivedAt: at(38, 5, 12),
      text: "Your account was debited, Details:\n\nAccount Number: SAVPLUS9\nAmount: QAR 50\nDate: 05-01-2020\nAvailable Balance: 12.00\n\nThank you,",
    },
    {
      sender: "QNB",
      receivedAt: at(2, 1, 7),
      text: "Funds were transferred from your account. Details: \nAccount number: ESAVERS1 \nAmount: USD 40 \nTo Account: SAMPLE SHOP \nAvailable Balance: 260 \nIn case the transaction is suspicious Please Call 40010020\n12/06/2026 07:44:47 AM",
    },
  );

  for (const monthsAgo of [2, 1, 0]) {
    if (monthsAgo === 1) opening = savings;
    const send = (when: Date, text: string) => {
      if (when < now) texts.push({ sender: "QNB", receivedAt: when, text });
    };
    /** Moves money on the savings account. A null text is one the bank never sent. */
    const move = (
      day: number,
      hour: number,
      amount: number,
      type: string,
      text: ((balance: string, date: string) => string) | null,
      details?: string[],
    ) => {
      const when = at(monthsAgo, day, hour);
      if (when >= now) return;
      savings += amount;
      if (text) send(when, text(qar(savings), date(when).replaceAll("/", "-")));
      if (monthsAgo === 1) lines.push({ date: date(when), type, amount, details });
    };
    const debitCard = (day: number, hour: number, amount: number, shop: string) =>
      move(
        day,
        hour,
        -amount,
        "NAPS-PURCHASE",
        (balance) =>
          `Your QNB debit card has been used, below are the details:\nDebit card: MDEBIT1\nAmount: QAR ${qar(amount)}\nLocation: ${shop}\nAvailable balance: QAR ${balance}.\nIn case the transaction is suspicious Please Call 40010020`,
      );
    const creditCard = (
      day: number,
      hour: number,
      amount: number,
      shop: string,
      card = "VISA1",
    ) => {
      const when = at(monthsAgo, day, hour);
      if (when >= now) return;
      credit -= amount;
      send(
        when,
        `Your credit card has been used for a purchase. \nDetails: \nCard number: ${card} \nAmount: QAR ${qar(amount)} approx. \nLocation: ${shop} \nAvailable balance: QAR ${qar(credit)}. \nKeep using your QNB credit card to enjoy unique benefits. \nIn case the transaction is suspicious Please Call 40010020`,
      );
    };

    move(
      1,
      8,
      1_250_000,
      "SALARY",
      (balance, day) =>
        `Your salary is credited to your account: \n\nAccount number: SAVPLUS1\nSalary amount: QAR 12500\nValue Date: ${day}\nAvailable Balance: ${balance}\n\nThank you,`,
    );
    move(
      1,
      11,
      -450_000,
      "FAWRAN DR",
      (balance) =>
        `Your funds transfer request using Fawran has been processed successfully, details: \n\nTo Alias: samplelandlord \nAmount: QAR 4500 \nThe Available Balance is: QAR ${balance}\n\nIn case this transaction is suspicious please call 40010020.`,
      ["1", "SAMPLE LANDLORD", "22"],
    );
    move(
      1,
      11,
      -50,
      "Charges/Fees",
      (balance, day) =>
        `Your account was debited, Details:\n\nAccount Number: SAVPLUS1\nAmount: QAR .5\nDate: ${day}\nAvailable Balance: ${balance}\n\nThank you,`,
    );
    debitCard(2, 10, 6_350, "PALM GROCERY DOHA");
    creditCard(3, 20, 18_900, "LANTERN BOOKS");
    // Last month and this one each have money that moved without a text.
    if (monthsAgo < 2) move(3, 15, -27_500, "FAWRAN DR", null, ["1", "SAMPLE PERSON", "22"]);
    debitCard(4, 13, 2_400, "CORNER CAFE");
    creditCard(6, 19, 31_275, "PEARL ELECTRONICS", "VISA2");
    debitCard(8, 18, 12_080, "PALM GROCERY DOHA");
    debitCard(11, 9, 1_500, "CORNER CAFE");
    if (monthsAgo === 1) {
      // Charged once, texted twice: the user has to say which text the statement means.
      send(
        at(1, 11, 10),
        `Your QNB debit card has been used, below are the details:\nDebit card: MDEBIT1\nAmount: QAR 15.00\nLocation: SAMPLE PARKING\nAvailable balance: QAR ${qar(savings)}.\nIn case the transaction is suspicious Please Call 40010020`,
      );
    }
    send(
      at(monthsAgo, 12, 21),
      "We are sorry to inform you that your attempted transaction with QNB Card MDEBIT1 for QAR 89.00 at SAMPLE STREAMING was declined. Please call 40010020 for assistance.\nIn case the transaction is suspicious please call 40010020.",
    );
    move(
      15,
      12,
      35_000,
      "FAWRAN CR",
      (balance, day) =>
        `There was a fund transfer to your account, Details: \n\nAccount number: SAVPLUS1 \nAmount: QAR 350 \nFrom Alias: samplefriend \nValue Date: ${day} \nThe Available Balance is: QAR ${balance}\n\nIn case this transaction is suspicious please call 40010020.`,
      ["1", "SAMPLE FRIEND", "22"],
    );
    debitCard(17, 14, 8_825, "DUNE PHARMACY");
    creditCard(20, 22, 5_600, "RIDE APP");
    debitCard(24, 18, 14_310, "PALM GROCERY DOHA");
    send(at(monthsAgo, 26, 9), "Dear Customer, a made-up advert that passbook does not know.");
  }
  return { texts, lines, opening };
}
