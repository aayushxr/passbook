# Writing a bank pack

A bank pack teaches passbook the wording of one bank's texts. It is two files:

- `pack.yaml` holds the templates.
- `fixtures.json` holds sample messages and the result each one should give.

You need an account at the bank, so that you have its texts. You do not need to know TypeScript.

If your bank already has a pack and only some texts are missed, go to [Fix or extend an existing pack](#fix-or-extend-an-existing-pack).

This guide builds a pack for Dune Bank, which does not exist. Every message in it is invented. Run the commands from a checkout of the repository, after `bun install`.

## 1. Get masked messages

`passbook mask` reads your texts from one sender and writes samples with the personal details replaced. Your terminal app needs Full Disk Access for this. Turn it on in System Settings, Privacy & Security.

Use the sender name as Messages shows it. Capitals and spaces do not matter.

```sh
mkdir -p ~/dunebank
bun run passbook mask --sender "DuneBank" --out ~/dunebank/fixtures.json
```

```text
Wrote 9 fixtures to /Users/you/dunebank/fixtures.json, from 11 messages.
Skipped 2 groups with fewer than 3 messages.
Kept these words: Dune Bank card purchase Amount QAR At Time Balance transfer received Account From Date passcode Use it to approve a payment of Do not share
If one is personal, such as your name, run this again with --redact <word>.
Read the file before you share it. Masking by rule can miss a name.
```

The command replaces the file if it already exists, so do not run it again over fixtures you have edited.

It sorts messages into groups by their first five words, ignoring numbers. In each group, words that every message shares are kept as the bank's wording. Words that differ are replaced with made-up ones. Digits and dates become random.

Look for your own name in the words it kept. To replace a word everywhere, name it with `--redact`. You can give the option more than once:

```sh
bun run passbook mask --sender "DuneBank" --out ~/dunebank/fixtures.json --redact Hamad --redact Alpha
```

Three options change what you get:

- `--redact <word>` replaces a word wherever it stands, in capitals or lowercase. It must be the whole word as the bank writes it.
- `--min-count <n>` sets how many messages a group needs. The default is 3 and the lowest is 2. Smaller groups are skipped, because one message cannot show which words are fixed.
- `--samples <n>` sets how many messages to write per group. The default is 3.

### Read the masked file

Read every message before you share the file or commit it. Masking keeps any word that is the same in every message of a group. If each text starts with "Dear" and your name, your name is still there unless you gave it to `--redact`. So is a shop, if every message in the group came from that shop.

Replace anything personal by hand with something invented.

For a kind of message that was skipped, write a fixture by hand. Copy the bank's wording and invent every name, number, amount and date.

## 2. Describe the bank

Three of the masked messages look like this:

```text
Dune Bank card purchase
Card: DCARD9
Amount: QAR 36.11
At: ICAR FIGALAV
Time: 01/05/2026 23:47
Balance: QAR 6,522.38
```

```text
Dune Bank transfer received
Account: SAVER9
Amount: QAR 5,166.12
From: NUCU L
Date: 10/11/2023
Balance: QAR 5,400.86
```

```text
Dune Bank passcode: 209191. Use it to approve a payment of QAR 43.87 at MACA UCOLONE. Do not share it.
```

Create `~/dunebank/pack.yaml`:

```yaml
id: dunebank
name: Dune Bank
country: QA
currency: QAR
timezone: Asia/Qatar
senders: ["DuneBank"]
labels:
  - { prefix: SAVER, kind: deposit }
  - { prefix: DCARD, kind: debit_card }
templates:
  - id: card-purchase
    kind: purchase
    text: |
      Dune Bank card purchase
      Card: {card:label}
      Amount: {currency:currency} {amount:money}
      At: {merchant:text}
      Time: {occurred_at:date(DD/MM/YYYY HH:mm)}
      Balance: {balance_currency:currency} {balance:money}

  - id: transfer-in
    kind: transfer_in
    text: |
      Dune Bank transfer received
      Account: {account:label}
      Amount: {currency:currency} {amount:money}
      From: {counterparty:text}
      Date: {value_date:date(DD/MM/YYYY)}
      Balance: {balance_currency:currency} {balance:money}

  - id: passcode
    kind: ignore
    text: |
      Dune Bank passcode: {_:digits}. Use it to approve a payment of
      {_:currency} {_:money} at {_:text}. Do not share it.
```

The keys above `templates` describe the bank:

| Key | Meaning |
|---|---|
| `id` | Short name in lowercase letters, digits, `-` and `_`. Account ids start with it |
| `name` | The bank's name |
| `country` | Two-letter country code |
| `currency` | The currency to assume when neither the texts nor the config say what an account is in |
| `timezone` | The time zone the bank prints times in |
| `senders` | Every sender name the bank uses |
| `labels` | The short names the bank prints for accounts and cards, without the number at the end. Leave it out if the bank prints none |
| `fees` | Optional. For a bank that sends a separate text for the fee of a transfer. See [Fees](#fees) |

A label's `kind` is `deposit`, `debit_card` or `credit_card`. Here `SAVER1` is a deposit account and `DCARD1` is a debit card.

## 3. Say what each message should give

Open `~/dunebank/fixtures.json`. Keep at least one message for each template, and add an `expect` to each:

```json
[
  {
    "id": "m001",
    "sender": "DuneBank",
    "text": "Dune Bank transfer received\nAccount: SAVER9\nAmount: QAR 5,166.12\nFrom: NUCU L\nDate: 10/11/2023\nBalance: QAR 5,400.86",
    "expect": {
      "outcome": "matched",
      "template": "transfer-in",
      "fields": {
        "account": "SAVER9",
        "amount": 516612,
        "currency": "QAR",
        "counterparty": "NUCU L",
        "value_date": "2023-11-10",
        "balance": 540086,
        "balance_currency": "QAR"
      }
    }
  },
  {
    "id": "m004",
    "sender": "DuneBank",
    "text": "Dune Bank passcode: 209191. Use it to approve a payment of QAR 43.87 at MACA UCOLONE. Do not share it.",
    "expect": { "outcome": "ignored", "template": "passcode" }
  },
  {
    "id": "m007",
    "sender": "DuneBank",
    "text": "Dune Bank card purchase\nCard: DCARD9\nAmount: QAR 36.11\nAt: ICAR FIGALAV\nTime: 01/05/2026 23:47\nBalance: QAR 6,522.38",
    "expect": {
      "outcome": "matched",
      "template": "card-purchase",
      "fields": {
        "card": "DCARD9",
        "amount": 3611,
        "currency": "QAR",
        "merchant": "ICAR FIGALAV",
        "occurred_at": "2026-05-01T20:47:00.000Z",
        "balance": 652238,
        "balance_currency": "QAR"
      }
    }
  }
]
```

`fields` lists every value the template captures, and nothing else.

- Money is in minor units, so QAR 36.11 is `3611`.
- A date is `YYYY-MM-DD`.
- A date with a time is in UTC. Qatar is three hours ahead, so 23:47 becomes 20:47.

The `outcome` is one of:

| Outcome | Use it for | Also needs |
|---|---|---|
| `matched` | A transaction | `template` and `fields` |
| `ignored` | A message an `ignore` template recognises | `template` |
| `unmatched` | A message that is not a transaction and has no template, such as an advert | |
| `rejected` | A message with an `http://` or `https://` link. passbook never matches these | |

Do not mark a transaction as `unmatched` to make the test pass. Write a template for it.

## 4. Test the pack

```sh
bun run passbook pack test ~/dunebank
```

```text
ok: 3 fixtures
```

A failure names the fixture and the difference. If you had written the amount as `36.11`, you would see:

```text
m007: fields differ: amount expected 36.11, got 3611
passbook: 1 failure in 3 fixtures
```

The test also fails when:

- a fixture has no `expect`
- a fixture matches more than one template
- a fixture expects `matched` and its text mentions a passcode or PIN
- a template has no fixture that uses it

## 5. Use the pack

Copy the pack into your local packs directory once it passes. passbook skips a local pack that does not load and carries on with the other banks. `passbook status` then names the pack and the problem. Messages it had already read are kept, and new ones are read once you correct the pack.

```sh
mkdir -p ~/.config/passbook/packs
cp -R ~/dunebank ~/.config/passbook/packs/
```

The next collector run picks it up and reads the bank's older messages too. Then run `passbook status` to see the counts, and `passbook unmatched --show` to see what your templates missed.

A local pack with the same `id` as a built-in one replaces it.

## 6. Send it as a pull request

Bank packs are added through pull requests on GitHub. Read every fixture once more for real names, numbers and amounts before you push, because anyone can see what you push.

1. [Fork the repository](https://github.com/aayushxr/passbook/fork) and clone your fork:

   ```sh
   git clone https://github.com/<your GitHub name>/passbook.git
   cd passbook
   bun install
   git switch -c dunebank-pack
   ```

2. Copy your two files into a folder named after the pack's `id`:

   ```sh
   mkdir packs/dunebank
   cp ~/dunebank/pack.yaml ~/dunebank/fixtures.json packs/dunebank/
   ```

3. Add the pack to `src/packs/builtin.ts`, so that it ships with passbook. It takes one `import` line, and one name in the list:

   ```ts
   import cbq from "../../packs/cbq/pack.yaml" with { type: "text" };
   import dunebank from "../../packs/dunebank/pack.yaml" with { type: "text" };
   import qnb from "../../packs/qnb/pack.yaml" with { type: "text" };

   export const builtinPacks: Record<string, string> = {
     cbq,
     dunebank,
     qnb,
   };
   ```

   If the `id` has a dash, write the import without it and name both in the list: `"dune-bank": dunebank,`.

4. Add a row for the bank to the table under "Supported banks" in `README.md`. Say what the pack covers and what it does not.

5. Run the checks:

   ```sh
   bun run passbook pack test packs/dunebank
   bun test
   bun run typecheck
   bun run lint
   ```

6. Commit only the files you meant to change, push, and open the pull request:

   ```sh
   git status
   git add packs/dunebank src/packs/builtin.ts README.md
   git commit -m "Add a Dune Bank pack"
   git push -u origin dunebank-pack
   ```

   GitHub prints a link that opens the pull request.

In the description, say:

- roughly how recent the texts are
- which kinds of text the pack covers
- which kinds you know are missing
- that you checked the fixtures for real data

A pack does not have to cover everything. One that reads card purchases and transfers is already useful, and others can add to it.

### What happens next

GitHub runs the same checks on your pull request. A reviewer then reads the templates and the fixtures. They look for real data first, then for a passcode text that could match a transaction template, and for templates so loose that they match the wrong text. They cannot try the pack on real texts unless they use that bank, so what you say about your own results helps. You can quote the `Messages` line of `passbook status`, which holds only counts. Never share the output of `passbook unmatched --show`, which holds your real messages.

## Fix or extend an existing pack

Banks change their wording. If yours has a pack but some of its texts are missed:

1. Run `bun run passbook unmatched --show` to see them. They are real messages, so keep the output to yourself.
2. In your fork, open `packs/<id>/pack.yaml` and add a template for the new wording. Keep the old template, because people still have older texts. Change it only if it is wrong.
3. Add a masked or invented fixture for the new wording to `packs/<id>/fixtures.json`. Leave the fixtures that are there alone: they show that the older texts still match.
4. Run `bun run passbook pack test packs/<id>`.
5. Try it on your own ledger. A local pack takes the place of the built-in one with the same `id`:

   ```sh
   mkdir -p ~/.config/passbook/packs
   cp -R packs/<id> ~/.config/passbook/packs/
   ```

   After the next collector run, `passbook status` shows how many texts match. Delete that copy once a version of passbook with your change is out. Until you do, it hides every later update to the pack.
6. Open a pull request as in [step 6](#6-send-it-as-a-pull-request). You do not need to touch `src/packs/builtin.ts` or the table.

If you cannot write the template yourself, open an issue with the wording. Invent every name, number, amount and date in it.

## Template reference

### How matching works

- A template must match the whole message, from the first word to the last.
- Line breaks and repeated spaces count as one space, in the message and in the template. A space in the template also matches no space at all.
- Fixed text matches in capitals or lowercase.
- Templates are tried in order and the first match wins. `pack test` fails if a fixture matches two, so do not rely on the order.

### Template keys

| Key | Meaning |
|---|---|
| `id` | A name for the template, without spaces |
| `kind` | What the message is. See below |
| `text` or `regex` | The wording. Use exactly one |
| `status` | `posted`, `pending` or `declined`. The default is `posted` |
| `direction` | `debit` or `credit`, when the default for the kind is wrong |
| `card_kind` | `debit_card` or `credit_card`, for a card captured with `last4`. Leave it out if the text does not say which it is |
| `set` | Fixed values to add, such as `{ approximate: true }` |
| `types` | Placeholder types for a `regex` template |

The kinds, and the direction each one has by default:

| Direction | Kinds |
|---|---|
| Debit, money out | `purchase`, `cash_withdrawal`, `transfer_out`, `debit`, `fee` |
| Credit, money in | `transfer_in`, `salary`, `credit`, `refund`, `card_payment` |
| None | `ignore`, for a message that is not a transaction |

`card_payment` is a credit because it describes the credit card receiving the payment. For the text that says your deposit account paid the card, use `card_payment` with `direction: debit`. passbook does not count it as spending.

### Placeholders

A placeholder is `{field:type}`. Add `?` after the type if the value is sometimes missing, as in `{amount:money?}`. To write a literal brace, double it: `{{` or `}}`.

| Type | Matches |
|---|---|
| `money` | `1,234.50`, `7724`, `.1` or `-828.17`. It cannot have more decimal places than the currency allows |
| `currency` | Three capital letters |
| `label` | One of the pack's label prefixes followed by digits |
| `last4` | Four digits |
| `digits` | One or more digits |
| `word` | Any text without a space |
| `text` | Any text, as short as possible |
| `date(FORMAT)` | A date, with or without a time |
| `lit(TEXT)` | Exactly this text. The value is `true` when it is there |

Date formats use these tokens: `DD`, `MM`, `MMM` (a month such as `Jul`), `YYYY`, `YY`, `HH` (24-hour), `hh` (12-hour, needs `A`), `mm`, `ss` and `A` (`AM` or `PM`).

Use `lit` for words the bank adds only sometimes:

```yaml
text: "Amount: {currency:currency} {amount:money} {approximate:lit(approx.)?} spent"
```

### Fields

| Field | Types | Meaning |
|---|---|---|
| `account` | `label` | The deposit account |
| `card` | `label`, `last4` | The card |
| `amount`, `currency` | `money`, `currency` | The transaction amount |
| `balance`, `balance_currency` | `money`, `currency` | The balance after the transaction. For a credit card, the credit left to spend |
| `merchant` | text types | Where a card was used |
| `counterparty` | text types | The other side of a transfer |
| `reference` | text types | The bank's reference |
| `value_date` | `date` without a time | The date the bank printed |
| `occurred_at` | `date` with a time | The time the bank printed |
| `approximate` | `lit` | The amount is not final |
| `pending` | `lit` | The transaction has not settled |
| `_` | any | Matches the value and throws it away |

The text types are `text`, `word`, `digits`, `last4` and `label`. Each field can appear once in a template, except `_`, which can appear any number of times.

Capture the balance whenever the bank prints it. passbook uses balances to link debit cards to accounts and to notice missing texts.

If a text names no card or account, do not capture a credit card's available limit as `balance`. Match it with `{_:money}`. Otherwise passbook could take it for the balance of a deposit account.

If a text prints an amount or a balance without a currency, leave `currency` or `balance_currency` out. passbook then uses the account's currency.

If the bank prints a label for a card, use `label`. If it prints only the last four digits, use `last4`, and set `card_kind` when the text says "credit card" or "debit card" or prints an available limit. passbook ties a debit card to a deposit account by its balances. It does not tie a credit card named by four digits to any account.

### Passcodes

Give every passcode, PIN and activation code message an `ignore` template, and match the code with `{_:digits}`. passbook keeps the full text of messages that match any other kind, so a passcode message must never match a transaction template. The pack test fails when a fixture expects `matched` and its text mentions a passcode, PIN or similar, but it can only check the messages in your fixtures.

### Regex templates

Use `regex` when `text` cannot describe the wording. Named groups are the fields. passbook guesses the type of most fields, but dates need an entry in `types`.

```yaml
- id: card-declined
  kind: purchase
  status: declined
  regex: 'Dune Bank: (?:payment|purchase) on (?<card>DCARD\d+) at (?<merchant>.+) on (?<value_date>\d{2}/\d{2}/\d{4}) was declined\.'
  types: { value_date: date(DD/MM/YYYY) }
```

The regex must also match the whole message, and ignores case. Line breaks have already become single spaces. Unlike in `text`, a space in a regex matches exactly one space.

The built-in [QNB pack](../packs/qnb/pack.yaml) has more examples.

### Fees

Some banks charge for a transfer in a text of its own that does not say what it was for. Name the two templates, and passbook links the fee to its transfer:

```yaml
fees:
  - { transfer: transfer-out, fee: account-debited, up_to: 5.00 }
```

The two texts must be about the same account and arrive within a minute of each other. `up_to` is the largest amount that can be the fee, in the pack's currency.

### Statements

A pack can also describe the bank's PDF statement, so that `passbook import` can read it. This part is optional. [`packs/qnb/pack.yaml`](../packs/qnb/pack.yaml) has a complete example under `statements`.

| Key | Meaning |
|---|---|
| `id` | A name for the layout |
| `account_kind` | `deposit` or `credit_card` |
| `date` | Format of the date column, such as `DD/MM/YYYY` |
| `columns` | What the bank prints above `date`, `description`, `debit`, `credit` and `balance` |
| `summary` | What it prints above `account`, `currency`, `debit`, `credit`, `opening` and `closing` |
| `opening`, `closing` | The description of the rows with the first and the last balance |
| `currencies` | The bank's name for each currency, with its code |
| `lines` | Each `type` the bank prints on the first row of a line, with its `kind` and patterns for `details` |

`details` patterns are regular expressions. They run on the rows below the first, joined by line breaks, and the first one that fits is used. They can capture `name`, `reference`, `day`, `month`, `year`, `hour`, `minute`, `currency` and `amount`. The last two are for a purchase in another currency.

passbook refuses a statement that does not add up, so a mistake in the layout shows at once. Never commit a real statement. Test with an invented one, as `src/statements/read.test.ts` does.
