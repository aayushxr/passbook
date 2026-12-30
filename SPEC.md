# passbook spec

passbook turns the bank SMS a Mac already receives into a local ledger, and serves that
ledger to an AI assistant over MCP. Qatar has no account aggregator, so the texts are the
only machine-readable record a customer gets in real time.

Each person runs their own copy on their own Mac. There is no hosted service and no
account. passbook itself sends nothing anywhere. An MCP client that reads the ledger
normally sends what it reads to its model provider, so connecting one is what lets data
leave the machine.

## 1. Scope

Section 17 holds milestone 2 and section 18 what is built of milestone 3: savings account
statements from QNB. Credit card statements are next. Section 19 holds milestone 4, and section 21
milestone 5. Both are built.

| Milestone | Contents |
|---|---|
| 1 | Collector, bank packs for QNB and Commercial Bank, the ledger, the stdio MCP server, the CLI, setup under launchd |
| 2 | A local HTTP server with MCP over HTTP and a JSON API, plus `passbook expose` for Tailscale Serve, Tailscale Funnel and Cloudflare Tunnel |
| 3 | A statement importer that replaces gap rows with real ones and settles pending amounts |
| 4 | A Mac app to set passbook up, look at the ledger, import statements and choose what is shared |
| 5 | Categories and notes, changes through the API and MCP, a token for each device, and a way for an app to stay in sync |

Out of scope for all of them: writing to a bank, scraping internet banking, storing bank
credentials, budgets, and any screen for a phone. An app for those is a project of its own that
reads passbook through its API (section 21.8).

## 2. Privacy rules

These hold everywhere in the code. A change that breaks one is a bug.

1. The ledger stores message text only for messages a transaction template matched.
   An ignored, unmatched or rejected message leaves a row with no text.
2. No passcode, PIN or one-time password is ever written to the ledger, a log or stdout
   by the collector. Rule 1 does most of this work. Templates must also never capture
   one into a field, and a message that carries one must never match a transaction
   template. `passbook pack test` checks this on the fixtures.
3. Log lines never contain message text, amounts, merchants or balances. They contain
   counts, ids, template ids and error names.
4. The collector makes no network connection. The MCP server and `passbook serve`
   read the ledger and config, and never open the Messages database. They write to the ledger
   only what section 21.5 lets a caller with permission change, and the server also what section
   21.6 keeps about devices.
   `passbook serve` listens on 127.0.0.1 only and connects to nothing. Only `passbook
   expose`, which the user runs, lets another device in.
5. Only `passbook unmatched --show` and `passbook mask` print text from unmatched
   messages, and only to the terminal or a file the user names. The Mac app shows it in a
   window, when the user asks for it, and stores it nowhere.
6. Fixtures in the repository are masked. No real amount, balance, card number, phone
   number, reference, alias, merchant or person name is committed.
7. The ledger keeps no statement file, password, IBAN, account number or card number, and
   not the text a statement prints about a line. Section 18.1 lists what it does keep.
   Importing works only in a terminal or the app on this Mac, never through MCP or HTTP.
8. The text of a message never leaves this Mac through `passbook serve`, whatever
   `include_message_text` says. Programs on this Mac still get it unless that is false.

## 3. Processes and files

Four processes share one SQLite file.

| Process | Started by | Reads | Writes | Needs Full Disk Access |
|---|---|---|---|---|
| `passbook collect` | launchd, when Messages writes | Messages database, config, packs | ledger | yes |
| `passbook mcp` | the MCP client, over stdio | ledger, config | ledger, when `allow_changes` is on (section 21.5) | no |
| `passbook app` | the Mac app, over stdio (section 19) | everything the others do | ledger, config, what `setup`, `import` and `expose` write | for unmatched messages |
| `passbook serve` | launchd, once installed | ledger, config, `expose.json`, its Keychain item | ledger: devices, and changes from those with permission (sections 21.5 and 21.6) | no |

`passbook import`, which the user runs, reads one statement file and writes the ledger too.
It holds the collector's lock while it does, and so does a change through `mcp`, `app` or `serve`.
Only writes about devices do without it, because no rebuild touches them.

| Path | Purpose | Override |
|---|---|---|
| `~/Library/Messages/chat.db` | Messages database, opened read-only | `PASSBOOK_MESSAGES_DB` |
| `~/Library/Application Support/passbook/ledger.db` | the ledger | `PASSBOOK_DATA_DIR` (directory) |
| `~/Library/Application Support/passbook/collect.lock` | empty file that keeps two runs from overlapping (section 9) | `PASSBOOK_DATA_DIR` (directory) |
| `~/.config/passbook/config.toml` | settings | `PASSBOOK_CONFIG_DIR` (directory) |
| `~/.config/passbook/packs/<id>/pack.yaml` | local packs, override built-in ones with the same id | `packs.dir` in config |
| `~/Library/Logs/passbook/collect.log` | collector log | none |
| `~/Library/Logs/passbook/serve.log` | server log | none |
| `~/Library/Logs/passbook/tunnel.log` | cloudflared's fatal errors | none |
| `~/Library/Application Support/passbook/cloudflared*` | config, credentials and pid of passbook's own Cloudflare tunnel (section 17.5) | `PASSBOOK_DATA_DIR` (directory) |
| `~/Library/Application Support/passbook/expose.json` | what is exposed (section 17.4) | `PASSBOOK_DATA_DIR` (directory) |

The data directory has mode 0700 and the ledger file 0600. The ledger uses WAL mode so
the MCP server can read while the collector writes. The MCP server and `serve` open it
read-only. A change opens it once more, to write, for as long as the change takes.

Tests set the three environment overrides and never touch the real paths.

## 4. Source layout

One package, one binary. Runtime is Bun, language is TypeScript with `strict` on.

```
packs/<id>/pack.yaml        bank pack
packs/<id>/fixtures.json    masked messages with expected results
categories/qa.yaml          the shared list of shops (section 21.3)
openapi.yaml                the JSON API, for people who build an app (section 21.8)
src/cli.ts                  argument parsing, one function call per subcommand
src/types.ts                types shared across modules (section 5)
src/paths.ts                resolves the paths in section 3
src/config.ts               loads and validates config.toml
src/config-edit.ts          changes one setting in it
src/app/                    what the Mac app asks for, over stdio
src/text.ts                 normalise(), shapeHash(), senderKey(), first-words grouping
src/money.ts                decimal places of currencies, printed amounts to minor units
src/time.ts                 timezone conversion and formatting, calendar dates
src/commands/               one file per subcommand: its arguments and its output
src/packs/                  pack loader, template compiler, matcher, field parsers
src/messages/               Messages database reader
src/ledger/                 schema, migrations, writes, queries
src/derive/                 account resolution, balance chain, gaps, internal transfers
src/categories/             the shared list of shops, matching names, categories and notes
src/edits/                  changes to what the user said, for the app, the API and MCP
src/collect/                one collector run, end to end, and the rebuild it ends in
src/statements/             PDF reader, statement layout, matching, import and its preview
src/mcp/                    the tools, the MCP server and stdio
src/serve/                  HTTP server, JSON API, who may connect, expose
src/mask/                   fixture masking
src/setup/                  launchd agent, permission check, text of status and unmatched
scripts/build.sh            compile and sign
test/                       cross-module tests; unit tests sit next to the code as *.test.ts
```

Rules for all code:

- Logic lives in modules that take their inputs as parameters. Only `src/cli.ts` and
  `src/paths.ts` read environment variables.
- Money is an integer count of minor units plus an ISO 4217 code. No floating point
  arithmetic on money. QAR has two decimal places.
- Times are stored as UTC ISO 8601 strings with a `Z`. Date filters and display use the
  `timezone` from config, default `Asia/Qatar`.
- Runtime dependencies are `@modelcontextprotocol/sdk`, `zod` and, for statements,
  `pdfjs-dist`. The last is loaded only when a PDF is read, and nothing is ever fetched for
  it. YAML, TOML and SQLite come from Bun. Add another dependency only when a ticket says so.
- `bun test`, `bun run typecheck` and `bun run lint` pass on every commit.

## 5. Shared types

`src/types.ts` is the contract between modules. It is written before any module and
changes to it are called out in the pull request. The main shapes:

- `IncomingMessage`: `rowId`, `guid`, `sender`, `text` (may be null), `receivedAt`.
- `Pack`: `id`, `name`, `country`, `currency`, `timezone`, `senders`, `labels`,
  `templates`, `hash`.
- `ParsedEvent`: the fields a template produced, in the vocabulary of section 6.3.
- `MatchResult`: `matched` with `templateId` and `event`, or `ignored` with
  `templateId`, or `unmatched`, or `rejected` with a reason.
- `Transaction`, `Account`, `Card`: the derived rows of section 8.
- `PackSummary`, `SkippedPack`, `KnownPack`: what the ledger records about packs.

## 6. Bank packs

A pack teaches passbook one bank. It is data, not code. A person who holds an account
at a bank can write its pack, and use it from the local packs directory, without knowing
TypeScript. Adding a pack to the built-in ones also takes two lines in
`src/packs/builtin.ts`: an import, and its name in the list.

### 6.1 Pack file

```yaml
id: qnb
name: Qatar National Bank
country: QA
currency: QAR
timezone: Asia/Qatar
senders: ["QNB"]
labels:
  - { prefix: SAVPLUS, kind: deposit }
  - { prefix: MDEBIT, kind: debit_card }
  - { prefix: VISA, kind: credit_card }
templates:
  - id: debit-card-purchase
    kind: purchase
    text: |
      Your debit card has been used for a purchase, details:
      Card number: {card:label}
      Amount: {currency:currency} {amount:money}
      Location: {merchant:text}
      Available balance: {balance_currency:currency} {balance:money}
      In case the transaction is suspicious Please Call {_:digits}.
  - id: login-notice
    kind: ignore
    text: "Dear Customer, your login to QNB Mobile Banking was successful on {_:text}"
```

`senders` are compared after `senderKey()`, which lowercases and removes whitespace, so
`cb sms` and `Cb SMS` are one sender.

`labels` lists the prefixes the bank prints for accounts and cards. A label is a prefix
followed by digits, for example `SAVPLUS1`. `kind` is `deposit`, `debit_card` or
`credit_card`.

`fees` is optional and names the texts that hold the fee of a transfer (section 10.5), by the ids
of the two templates and the largest amount that is taken for a fee:
`{ transfer: fawran-transfer-out, fee: account-debited, up_to: 5.00 }`.

### 6.2 Templates

A template has an `id`, a `kind`, and either `text` or `regex`.

`kind` is one of `purchase`, `cash_withdrawal`, `transfer_out`, `transfer_in`, `salary`,
`debit`, `credit`, `refund`, `fee`, `card_payment`, or `ignore`. An `ignore` template
recognises a message that is not a transaction, such as a login notice or a passcode,
so that it does not count as unknown.

Optional keys:

- `status`: `posted` (default), `pending` or `declined`.
- `direction`: `debit` or `credit`. The default comes from the kind. `purchase`,
  `cash_withdrawal`, `transfer_out`, `debit` and `fee` are debits. `transfer_in`,
  `salary`, `credit`, `refund` and `card_payment` are credits.
- `set`: constant fields to add, for example `{ approximate: true }`.
- `card_kind`: `debit_card` or `credit_card`, for a template that captures a card by its
  last four digits from a text that says which it is. A printed available limit says credit
  card. Leave it out when the text does not say. A label needs none, because its prefix
  says it.

Matching:

1. The message and the template text are both normalised: `\r\n` becomes `\n`, every run
   of whitespace becomes one space, and the ends are trimmed.
2. A template must match the whole normalised message.
3. Literal text matches without regard to case. A whitespace run in the template
   matches zero or more whitespace characters.
4. Templates are tried in file order and the first match wins. `passbook pack test`
   fails when a fixture matches more than one template, so order never decides a real
   message.
5. Before any template is tried, a message containing `http://` or `https://` is
   rejected. Bank alerts carry no links. A bare domain cannot be the test, because
   merchant names such as `APPLE.COM/BILL` are legitimate.

Placeholders have the form `{name:type}`. A trailing `?` on the type makes the
placeholder optional. `{{` is a literal `{` and `}}` is a literal `}`.

| Type | Matches | Value |
|---|---|---|
| `money` | `1,234.50`, `7724`, `.1`, `-828.17` | minor units, negative when the bank prints a minus |
| `currency` | three capital letters | the code |
| `label` | one of the pack's label prefixes plus digits | the label |
| `last4` | four digits | the digits |
| `digits` | one or more digits | discarded unless named |
| `word` | a run without whitespace | the text |
| `text` | anything, as little as possible | trimmed text |
| `date(FORMAT)` | a date or date and time; tokens `DD MM MMM YYYY YY HH hh mm ss A`, where `MMM` is a month name such as `Jul`, `hh` a 12-hour hour and `A` is `AM` or `PM` | ISO date or UTC time, read in the pack's timezone |
| `lit(TEXT)` | the literal TEXT | `true` when present |

An amount with more decimal places than the currency allows does not match. Decimal
places come from a built-in ISO 4217 table. A `text` value is taken from the normalised
message, so runs of spaces inside it are single spaces.

Each field takes only the types that fit it: `amount` and `balance` take `money`, `card`
takes `label` or `last4`, `value_date` takes a date without a time and `occurred_at` a
date with a time. Any other pairing is a pack error.

A `regex` template uses named groups with the same field names, plus a `types` map
where a field needs a non-default type.

### 6.3 Field vocabulary

| Field | Meaning |
|---|---|
| `account` | deposit account label |
| `card` | card label, or the last four digits when the bank prints those |
| `amount`, `currency` | the transaction amount. Without a `currency`, the amount is in the account's |
| `balance`, `balance_currency` | balance after the transaction. Available balance for a deposit account, available credit for a credit card. Discard an available limit in a text that names no card or account |
| `merchant` | where a card was used |
| `counterparty` | the other side of a transfer: an alias, a name or an account |
| `value_date`, `occurred_at` | dates the bank printed |
| `reference` | the bank's reference for the transaction |
| `approximate` | true when the bank marked the amount as not final |
| `pending` | true sets `status` to `pending` |
| `_` | discard |

A name outside this table is a pack error. A passcode is never captured into a named
field.

### 6.4 Fixtures

`fixtures.json` is a list of `{ id, sender, text, expect }`. `expect` is one of:

```json
{ "outcome": "matched", "template": "debit-card-purchase",
  "fields": { "card": "MDEBIT2", "amount": 772400, "currency": "QAR",
              "merchant": "NOOR MINI MART", "balance": 7400,
              "balance_currency": "QAR" } }
{ "outcome": "ignored", "template": "login-notice" }
{ "outcome": "unmatched" }
{ "outcome": "rejected" }
```

`fields` lists every field the template yields and no others, by the names of section
6.3, with money in minor units. A message with a link expects `rejected`. A fixture with
no `expect` yet fails the pack test. So does one that expects `matched` and holds the
wording of a passcode or PIN, in English or Arabic, because the ledger would store its
text. `passbook pack test <dir>` loads the pack, runs every fixture and prints one line
per failure. It exits non-zero on any failure, on a fixture that matches two templates,
and on a template no fixture exercises. `bun test` runs it for every pack in `packs/`.

Every transactional message in a pack's fixtures must expect `matched`. `unmatched` is
allowed only for messages that are not transactions.

## 7. Reading Messages

`src/messages` opens the Messages database read-only and returns incoming messages
whose sender key is in a given set and whose `ROWID` is above a cursor, in `ROWID` order.

- `message.date` counts nanoseconds from 2001-01-01 UTC. Values below 10^11 are seconds,
  from older macOS versions.
- `is_from_me = 0` only.
- When `message.text` is null the reader tries to decode `attributedBody`. If that
  fails the message has null text and the collector records it as unmatched.
- A database that cannot be opened because of permissions raises a
  `MessagesPermissionError`, which the collector records in its run row.

Tests build a small database with the same tables and columns. They never read the real
one.

## 8. The ledger

### 8.1 Tables

`messages` is the ingest log. It, the imported statements (section 18.1) and what the
user said about gaps, categories, notes and exclusions (sections 20 and 21.4) are the source of truth.
Everything else is derived from them and from config, and the collector rebuilds the derived tables
on every run.

```
meta(key, value)
  schema_version, cursor_rowid, packs_hash, config_hash,
  packs           -- JSON list of { id, name, templates }, templates being a count
  skipped_packs   -- JSON list of { dir, error }, local packs that did not load
  known_packs     -- JSON list of { id, currency, labels, dir }, every pack that ever loaded

gap_notes(gap_id PK, amount_minor, kind, name, happened_on, purchase_id, created_at)
                  -- what the user said about gaps, section 20

categories, category_rules, transaction_notes   -- section 21.4
devices, pairings                               -- section 21.6
changes, change_marks                           -- section 21.7

messages(guid PK, rowid, sender, received_at, pack_id,
         outcome,        -- matched | ignored | unmatched | rejected
         template_id, shape_hash,
         raw_text,       -- only when outcome = matched
         parsed)         -- JSON ParsedEvent, only when outcome = matched

runs(id, started_at, finished_at, ok, error,
     seen, matched, ignored, unmatched, rejected)

accounts(id, bank, label, kind, currency, nickname, credit_limit_minor, limit_id,
         balance_minor, balance_at, first_seen_at, last_seen_at)

cards(id, bank, label, kind, account_id, link_source)

removed(id PK, removed_at)   -- banks and accounts the user took out, section 22

transactions(id, message_guid, bank, account_id, card_id,
             kind, direction, status, amount_minor, currency, approximate,
             merchant, counterparty, balance_minor, balance_currency, reference,
             occurred_at, value_date, template_id, account_resolution, internal,
             window_start,
             source,         -- text | statement | both | manual
             posted_on, text_amount_minor, text_currency,
             foreign_amount_minor, foreign_currency,
             statement_name, possible_duplicate,
             added_minor,    -- the part that came from gaps, section 20
             fee_id, fee_minor, fee_of,   -- a transfer and its fee, section 10.5
             category_id, category_source, shop, note, excluded,   -- section 21
             position)       -- order of derivation, which breaks ties in time
```

- An account id is `<pack id>:<label>`, for example `qnb:SAVPLUS1`. Account `kind` is
  `deposit` or `credit_card`. A credit card is an account, and its balance is available
  credit.
- A card id has the same form, with the last four digits in place of a label when that is
  all the bank prints: `cbq:1234`. The `cards` table holds every card. A row names the
  account the card draws on, and its `link_source` is `config`, `chain` or `none`. A credit
  card with a label points at its own account, with `link_source` `self`. `kind` is null for
  a card named by its digits when no text says what it is, or when two texts disagree.
- A transaction id is `tx_` plus the first 16 hex characters of the SHA-256 of the
  message guid. A gap row's id is `gap_` plus the same hash over the account id and the
  ids of the transactions on each side. A row only a statement has gets `st_` plus the same
  hash over the account id and the line's date, amount and balance. Ids therefore survive a
  rebuild.
- `status` is `posted`, `pending`, `declined`, `inferred` or `not_on_statement`. Only gap
  rows are `inferred`, including those section 10.3 names as card payments. Section 18.4 explains the last one.
- `shape_hash` is the first 16 hex characters of the SHA-256 of the normalised text with
  every digit, of any script, replaced by `#`. It lets `passbook status` say how many
  distinct unknown messages arrived without keeping any of them.

Migrations are numbered SQL steps applied in order inside a transaction. The collector
runs them. The MCP server, `status` and `unmatched` refuse a ledger that is newer than they
understand, or that the collector has yet to migrate.

### 8.2 Queries

`src/ledger/queries.ts` holds every read the MCP tools need, as plain functions that
take an open database and typed parameters. Milestone 2 calls the same functions from
the HTTP server, so no query logic lives in `src/mcp`.

## 9. A collector run

`passbook collect` does one run and exits.

1. Open the ledger, apply migrations, insert a `runs` row.
2. Load built-in packs and local packs, and the config. Compute `packs_hash` and
   `config_hash`. A local pack that is wrong is skipped, and recorded with its directory and
   its error. A built-in pack that is wrong fails the run.
3. Read messages above `cursor_rowid` for every pack sender. Skip a message older than
   its bank's `since`.
4. For each message, run the matcher and insert a `messages` row. A matched message
   keeps its text and parsed event. Any other outcome keeps neither.
5. If `packs_hash` changed, parse everything again. Matched rows are parsed from their
   stored text. Every other row is read again from Messages by guid, where it still
   exists. A row that now matches gains text and a parsed event. A matched row that is now
   `ignored` or `rejected` loses them. One that is now `unmatched` loses them only if
   Messages still has the message. If the message is gone from there, the row keeps its old
   text, event and template, because nothing could bring the transaction back.
6. Rebuild `accounts`, `cards` and `transactions` from the matched rows and the config
   (section 10), with the imported statements laid over them (section 18), then what the user said
   about gaps (section 20), then the categories, notes and exclusions (section 21), in one transaction.
7. Store the cursor and hashes, and finish the `runs` row with counts.
8. If step 1 brought an older ledger up to date, restart the server of section 17 when it is
   running. It is still the build from before the upgrade, and cannot read the ledger any more.

While a local pack is skipped, step 5 leaves its stored rows as they are, whatever their
outcome. The pack is recognised by the id its directory had when it last loaded, by the
`id` in the file, or by the name of the directory. New messages from its senders wait until
it loads again, unless another pack lists the sender. When a local pack that replaces a
built-in one is skipped, the built-in one reads new messages in its place.

Steps 4 to 7 commit in one transaction, so a crash leaves the ledger as it was before
the run. The counts cover messages new to the ledger, not ones parsed again.

A second run with no new messages changes nothing. `passbook collect --rebuild` forces
step 5.

When `packs_hash` or `config_hash` changed, or with `--rebuild`, step 3 reads from the
start of Messages instead of the cursor and adds what the ledger lacks. A new sender or
an earlier `since` therefore brings in older messages. A later `since` deletes nothing
from `messages`, but step 6 leaves out rows older than it.

Only one run works at a time. It holds a lock on `collect.lock` in the data directory,
which the operating system releases when the process ends. A run that finds it held exits
zero without touching the ledger.

If Messages cannot be opened, the run row records `ok = 0` and the error name, and the
derived tables are left as they were.

## 10. Deriving transactions

`src/derive` is a pure function from matched events, pack labels and currencies, and config
to accounts, cards and transactions. It does no I/O, which keeps it easy to test.

Events are ordered by `received_at`, then `rowid`, except where section 10.2 swaps two.

### 10.1 Which account

Each event resolves to an account, and `account_resolution` records how.

| Event carries | Account | `account_resolution` |
|---|---|---|
| a deposit label | that account | `label` |
| a credit card label | that card's account | `label` |
| a debit card label | the card's linked account | `card_link` |
| the last four digits of a card | the card's linked account | `card_link` |
| no label and no card | see below | `chain`, `default`, `sole` or `none` |

A card's linked account comes from `[cards."<id>"] account` in config when set, for
example `[cards."cbq:1234"]`. Otherwise it is inferred from the balance chain. For each
deposit account of the same bank, count how often the card's events continue that
account's balance. The account with the most continuations wins when it has at least three
and at least twice the runner-up. With no winner the card is unlinked, `link_source` is
`none`, and its events have no account. They never fall back to `default` or `sole`.

The limit a credit card prints is never a deposit account's balance. A card that its texts
call a credit card is therefore never inferred to draw on a deposit account, and a config
entry that links it to one is not used. In the same way a debit card is never linked to a
credit card account. To follow a credit card the bank names only by its digits, there must
be a credit card label to link it to.

An event with no label and no card, such as a QNB Fawran transfer, is resolved in this
order:

1. `none`, at once, for a card payment with direction credit. The money reached a credit
   card the text does not name, so it is on no deposit account.
2. `chain`: exactly one deposit account of the bank has a balance that this event's amount
   turns into this event's balance.
3. `default`: the bank's `default_account` in config.
4. `sole`: the bank has exactly one deposit account.
5. `none`: no account. `passbook status` counts these.

`default` and `sole` are not used when the event prints a balance in another currency than
the account's.

The currency of an account is the first of these that is known:

1. `currency` in the account's config table.
2. The currency printed with its balances. When texts disagree, the most common one.
3. The most common currency of the amounts in texts that name the account itself. Texts
   that name a card do not count, because a card can be used abroad.
4. The pack's currency.

An amount or a balance the bank printed without a currency is in the account's currency.
`balance_currency` on a transaction is the currency printed with the balance, else the
account's, else the pack's. It is never taken from the amount.

### 10.2 Balance chain and gaps

For each account, walk its events in order, skipping declined ones. An event that states a
balance is checked against `expected`: the last stated balance, moved by every event since,
this one included. A debit lowers it and a credit raises it. For a credit card account the
balance is available credit, so a purchase lowers it the same way.

- An event that states no balance is carried. Its amount counts in `expected` at the next
  stated balance.
- If the stated balance equals `expected`, allowing one minor unit, the chain holds.
- If any amount since the last stated balance is unknown or in another currency than the
  account's, nobody can say what the balance should be. The chain starts again at this
  event and there is no gap.
- Otherwise money moved without a matched message. Insert a gap row before the event: kind
  `gap`, status `inferred`, amount the absolute difference, direction from its sign,
  `window_start` the time of the event that stated the last balance, `occurred_at` this
  event's time, and `balance_minor` null.

A balance printed in another currency than the account's is treated as no balance.

Credit cards joined by `shares_limit_with` in config draw on one limit, so they have one
chain. An event on any of them moves it, the newest stated balance is the balance of all of
them, and they share a currency and a credit limit. A gap goes on the account of the event it
comes before. `limit_id` is the account that holds the limit, on every account that uses it.

A carried event that is on the account only by `default` or `sole` may belong elsewhere.
When the balance holds without such events, the chain holds.

Texts can arrive out of order. When the chain breaks at an event, and swapping it with
the next event on the same account received within 120 seconds makes both hold, the
derivation uses the swapped order and inserts no gap. This includes an event with no label,
which resolves in the swapped order. A carried event that arrived up to 120 seconds before
a balance that does not yet include it is moved after that balance in the same way.

Resolution and the chain are one walk, so both see the events in the same order. The order
it ends with, with each gap row just before the event that revealed it, is stored as
`position` and breaks ties between rows with the same time.

The first balance of an account starts the chain and produces no gap.

### 10.3 Internal transfers

A debit on one of the user's accounts and a credit of the same amount and currency on
another, within ten minutes, are two sides of one move. Both rows get `internal = 1`.
Only rows that can be such a move take part: `transfer_out`, `transfer_in`,
`card_payment`, `debit`, `credit` and `gap`. A purchase, a cash withdrawal or a fee went to
someone else, whatever another account shows.

A gap row can be one side, so a card payment whose credit side sent no text is still
paired. Its money moved at an unknown time between `window_start` and `occurred_at`, so it
is measured from the nearest end of that window, and a time inside the window is no
distance at all.

Two gap rows pair in one case only, a card payment that sent no text on either side: one is
money out of a deposit account, the other the same amount into a credit card account at the
same bank, their windows overlap, and neither has another gap it could pair with. Any other
two gap rows never pair: neither is something the bank reported, and equal
amounts are not enough to say that one paid the other.

Each row pairs at most once, with the nearest candidate in time. A row the bank reported is
preferred to a gap row.

A gap row paired as money from a deposit account to a credit card gets the kind
`card_payment`. Its status stays `inferred`, and its id and window stay as they were. It no
longer counts as a gap. When a statement is laid over the rows (section 18.4) it starts as a
gap again before the pairing.

### 10.4 Spending

A transaction counts as spending when its direction is debit, its status is `posted` or
`pending`, its kind is `purchase`, `cash_withdrawal`, `transfer_out`, `debit` or `fee`,
and both `internal` and `excluded` are 0. Declined rows, gap rows and credits never count, nor
does a text that is `not_on_statement`. When a text and a statement row are marked
`possible_duplicate`, only the statement row counts.

### 10.5 Fees of a transfer

A bank can charge for a transfer in a text of its own that does not say what it was for. A pack
lists such pairs under `fees` (section 6.1). After the statements are laid over the rows, a row
of the `fee` template becomes the fee of a row of the `transfer` template when both are on the same
account, at most a minute apart in either order, and its amount is at most `up_to` in the pack's
currency. A row that is declined, `not_on_statement`, a possible duplicate or `internal` is no fee.
Nearer pairs come first, and each row is in one pair.

The fee gets the kind `fee` and the transfer's id in `fee_of`. The transfer gets `fee_id` and
`fee_minor`, and its own amount stays as it is. Both rows stay, because the bank lists both.
Each counts as spending unless the user excludes it.

## 11. Config

```toml
timezone = "Asia/Qatar"
include_message_text = true
allow_changes = false

[packs]
dir = "~/.config/passbook/packs"

[server]
port = 7277

[banks.qnb]
since = "2025-01-01"
default_account = "SAVPLUS1"

[accounts."qnb:SAVPLUS1"]
nickname = "Savings"
currency = "QAR"

[accounts."qnb:VISA2"]
nickname = "Visa"
credit_limit = 20000

[accounts."qnb:VISA1"]
shares_limit_with = "qnb:VISA2"

[cards."qnb:MDEBIT2"]
account = "qnb:SAVPLUS1"
```

Every key is optional and a missing file is an empty config. `include_message_text` is
true unless set. When it is false, `get_transaction` leaves out the text of the message.
`allow_changes` is false unless set. When it is true, an assistant over stdio gets the tools that
change something (section 21.5). It says nothing about the HTTP server, where each device has a
permission of its own (section 21.6).
`currency` is the currency of the account's balance, for a bank that does not print it.
`server.port` is where `passbook serve` listens. It also uses the next port up.
`credit_limit` is in major units of the account's currency. `shares_limit_with` names the
credit card account at the same bank that holds the limit. That account may not share another
one's, and `credit_limit` goes on it alone. An unknown key or a wrong
type is an error that names the key. A config entry for an account no message has
mentioned is not an error.

## 12. MCP tools

`passbook mcp` serves seven tools that read over stdio, and three that change something when the
caller may (section 21.5). Names and filters follow the Fold
MCP server where the meaning matches, so an assistant can use both the same way.

Amounts appear twice: `amount` as a decimal number in major units and `amount_minor` as
the integer. Dates in filters are `YYYY-MM-DD` in the config timezone, start inclusive
and end exclusive.

| Tool | Input | Output |
|---|---|---|
| `list_accounts` | none | Per account: id, bank, label, kind, nickname, currency, balance, balance time, linked cards, last activity. Credit cards add available credit, and credit limit and outstanding when a limit is configured, and the accounts that share the limit |
| `list_transactions` | `limit` 1 to 100 (default 25), `cursor`, `type` (`debit` or `credit`), `start_date`, `end_date`, `account_ids`, `banks`, `kinds`, `statuses`, `min_amount`, `max_amount`, `amount`, `query` (text in merchant, counterparty, the statement's name for them, shop or note), `categories` (ids, and `none` for rows without one), `spending_only`, `cash_flow_only`, `currency` (of the amount), `sort_by` (`date` or `amount`), `sort_order` | `transactions`, `count`, `next_cursor` |
| `get_transaction` | `id` | The full row, including the original message text unless `include_message_text` is false |
| `get_spending_summary` | `start_date`, `end_date`, `group_by` (`merchant`, `shop`, `category`, `account`, `day`, `month` or `kind`), `account_ids` | Total and groups per currency, each with amount and count, following section 10.4 |
| `get_balance_history` | `account_id`, `start_date`, `end_date` | Time and balance for each transaction that carried a balance in the account's currency |
| `list_categories` | none | Per category: id, name, whether it is hidden, whether it is built in. Also the user's rules, each with its `match` and category |
| `get_status` | none | The version of passbook, whether the caller may change things, last message time, last run and its result, message counts by outcome, unknown shape count, transactions with no account, gap count, the period of each statement, packs loaded with template counts, local packs skipped with their directory and error |

The three below are left out for a caller that may not change anything.

| Tool | Input | Output |
|---|---|---|
| `update_transaction` | `id`, `category` or `reset_category`, `note`, `excluded` | The changed `transaction` |
| `set_category_rule` | `match`, and `category` or `remove` | The folded `match` and how many rows `changed` |
| `explain_gap` | `id`, and `kind` with `name` and `date`, or `purchase_id`, or `forget` | The changed `transaction` |

`list_transactions` returns rows of every status but `declined` by default. Declined rows
appear only when `statuses` asks for them. `amount` cannot be combined with
`min_amount` or `max_amount`. An amount filter is in major units, and each row is compared
in the decimal places of its own currency. The cursor is opaque and fixes the sort, so a caller keeps
the same sort across pages.

Tool descriptions say what each field means, and say that a gap row is money that moved
without a text, not a transaction the bank reported.

## 13. Command line

| Command | Does |
|---|---|
| `passbook collect [--rebuild]` | one collector run. Prints its counts and each pack it skipped |
| `passbook import <file>` | adds a bank statement, after showing what it changes (section 18) |
| `passbook import list` | the statements added so far |
| `passbook import undo <id>` | takes one out again |
| `passbook remove <id>` | takes a bank or an account out of the ledger, after asking (section 22) |
| `passbook remove list`, `remove undo <id>` | the ids and what is removed, and letting one in again |
| `passbook mcp` | the stdio MCP server |
| `passbook serve [install \| uninstall]` | the HTTP server, or its launchd agent (section 17) |
| `passbook expose [status]` | whether the server is running and who can reach it |
| `passbook expose tailscale [--port <n>]` | lets the owner's own Tailscale devices reach it |
| `passbook expose funnel [--port <n>]` | lets anyone with a token reach it |
| `passbook expose cloudflare <host name>` | the same, at a name on the owner's own domain |
| `passbook expose off` | ends any of them |
| `passbook expose token [--new]` | prints the first token, or replaces it (section 21.6) |
| `passbook device add <name> [--allow-changes]` | makes a token for a device and prints it once (section 21.6) |
| `passbook device list` | the devices that have a token |
| `passbook device remove <id>` | ends the access of one |
| `passbook status` | the same facts as `get_status`, as text |
| `passbook unmatched [--show]` | counts of unknown messages by sender. `--show` reads Messages again and prints the texts, grouped by their first words |
| `passbook pack test <dir>` | runs a pack's fixtures |
| `passbook mask --sender <name> --out <file> [--redact <word>]... [--min-count <n>] [--samples <n>]` | writes masked fixtures for a sender |
| `passbook setup` | installs the launchd agent and checks permission |
| `passbook uninstall` | removes every launchd agent and ends any exposure. Leaves the ledger and config |

Every command exits non-zero on failure and prints one line that names the problem.

## 14. Masking

`passbook mask` exists so that someone can contribute a pack for their bank without
publishing their finances.

1. Read every message from the sender. Group messages by the first five words of the
   text with its numbers removed. A number with its separators, such as `1,234.50`, is
   removed whole, so amounts of different sizes stay in one group.
2. Skip a group with fewer than `--min-count` messages (default 3). One message cannot
   show which words are fixed.
3. Within a group, compare messages line by line. The words every message shares at the
   start and end of a line are fixed text. Words between them vary.
4. Replace every digit with a random digit. Replace a date or time with a random valid
   one in the same format.
5. Replace each varying word with a made-up word of the same length and capitalisation.
   Account and card labels are kept when a pack for the sender defines them. A word given
   with `--redact` is replaced wherever it stands, in fixed text too. It is compared whole
   and without regard to case, and a phrase counts as its separate words.
6. Write up to `--samples` messages per group (default 3) as fixtures without an `expect`,
   which the person writing the pack adds.

The command prints how many groups it skipped and the fixed words it kept, so that the user
can spot their own name among them, and tells the user to read the file before sharing it.
Masking by rule can miss a name.

## 15. Setup, launchd and signing

`passbook setup`:

1. Creates the data and config directories. Writes a commented example config when none
   exists.
2. Writes `~/Library/LaunchAgents/io.github.aayushxr.passbook.collect.plist`. The agent
   runs `<this binary> collect` when `chat.db` or `chat.db-wal` changes, and every 15
   minutes as a fallback, throttled to once per 10 seconds, logging to the collector log.
3. Loads the agent and starts one run.
4. Reads that run's row. On `MessagesPermissionError` it explains that the binary needs
   Full Disk Access, opens the Privacy pane of System Settings and exits non-zero. The
   check reads the agent's run because a run from a terminal borrows the terminal's
   permission and proves nothing.
5. Prints the command that registers the server with Claude Code.

`scripts/build.sh` compiles `dist/passbook` with `bun build --compile`. Built-in packs
are embedded in the binary. When `PASSBOOK_SIGN_IDENTITY` is set the script signs the
binary with that identity and the identifier `io.github.aayushxr.passbook`. macOS ties
a Full Disk Access grant to the signature, so a stable identity keeps the grant across
rebuilds. Without the variable the build is signed ad hoc and the grant is lost on each
rebuild.

When the binary is the one inside the Mac app, the agents also name the app in
`AssociatedBundleIdentifiers`. macOS then treats the app and its collector as one, so a single
Full Disk Access switch, named after the app, covers both.

## 16. Testing and done

Unit tests cover the template compiler and each field type, the Messages reader against
a synthetic database, ledger writes and every query, the derivation rules of section 10
with hand-built event lists, config validation, the MCP tools against a seeded ledger,
and masking.

One end-to-end test builds a synthetic Messages database from the QNB fixtures, runs
the collector twice, and checks that the second run changes nothing, that no row with an
outcome other than `matched` has text, and that the transaction count equals the number
of fixtures expecting `matched`.

Milestone 1 is done when, on the owner's real history:

- every transactional QNB text matches a template, and `passbook unmatched` lists only
  messages that are not transactions
- no passcode or PIN text is anywhere in the ledger
- each account's balance agrees with the bank's app on the day of the check
- an assistant can answer "what did I spend last week, and where" through the MCP tools

## 17. The HTTP server

`passbook serve` offers the tools of section 12 over HTTP, to programs that cannot start
a stdio server and to other devices.

### 17.1 Listeners

There are two listeners, both on 127.0.0.1.

| Listener | Port | Open |
|---|---|---|
| local | `server.port`, default 7277 | always |
| remote | the next one up | only while something is exposed |

A tunnel forwards to the remote listener and never to the local one. The port a request
arrives on decides its rules, and no header can change them.

`passbook serve install` keeps the server running with a second launchd agent,
`io.github.aayushxr.passbook.serve`. The server is not installed unless the user asks for it
or runs `passbook expose`. Config and ledger are opened for each request, so a change to
either needs no restart, except for the port. `passbook setup` restarts a server that is
installed, because it would otherwise keep running the old build.

### 17.2 Who may connect

Every request is checked in this order, and the first failure ends it.

1. The `Host` header must be the address the listener is for. This stops a web page that
   points its own host name at 127.0.0.1.
2. By listener and mode:

| Listener | Rule |
|---|---|
| local | No `Origin` header, or the server's own |
| remote, `tailscale` | The same, and `Tailscale-User-Login` must be the login that owns this Mac. Tailscale Serve sets that header and drops one the caller sent. Funnel never sets it. A token may be sent too, and must then be a known one |
| remote, `funnel` or `cloudflare` | `Authorization: Bearer <token>`, with the token of a device |

The remote listener always leaves out message text. `GET /healthz` skips the second check
and tells a remote caller only that something is there. `GET /favicon.ico` skips it too and
returns the logo, because clients fetch a server's icon without the token. `POST /api/v1/pair`
(section 21.6) needs no token either, only on the remote listener, and with `tailscale` it still needs
the login. Its body is at most 1 KB.

Each device has its own token of 32 random bytes. The ledger keeps only its hash, which is compared
in constant time. The first token, from before there were devices, is in the login Keychain. The
server reads it when it starts, so replacing or removing it restarts the installed server. No token
is ever logged. `passbook expose` makes none, and the remote listener opens without any.

### 17.3 Addresses

`POST /mcp` is MCP over Streamable HTTP without sessions. In the JSON API a GET takes the inputs of
the matching tool as query parameters. A list is separated by commas or repeated. An unknown
parameter is an error. The other methods change something, for a caller with permission.
`openapi.yaml` describes every address in full.

| Address | Tool |
|---|---|
| `/api/v1/accounts` | `list_accounts` |
| `/api/v1/accounts/{id}/balances` | `get_balance_history` |
| `/api/v1/transactions` | `list_transactions` |
| `/api/v1/transactions/{id}` | `get_transaction` |
| `/api/v1/spending` | `get_spending_summary` |
| `/api/v1/net-worth` | none, see below |
| `/api/v1/cash-flow` | none, see below |
| `/api/v1/categories` | `list_categories` |
| `/api/v1/changes` | none, see section 21.7 |
| `/api/v1/status` | `get_status` |
| `/api/v1/transactions/{id}/gap` | none, see section 21.5 |

Net worth is the sum of deposit balances less outstanding credit card debt, separately for each
currency. Each credit limit counts once. A card in credit has negative debt. Each balance comes
from its latest report. A missing balance or limit leaves its subtotal and net worth unknown.
History starts when all current deposit accounts in that currency have reported a balance.
Before the first card report it shows bank balances alone. Each credit limit enters the total
on its first balance report, including a report from any card sharing that limit. With only
cards, history starts at the first card balance. Passbook carries each reported balance forward
and gives the last figure on each day with a report in the configured time zone. It applies
today's configured limit from the first report because it has no history of limit changes.

Cash flow shows money in, money out and the difference for each active month in the configured
time zone, separately for each currency. Money out follows section 10.4. Money in includes refunds
and other posted or pending credits of known amount. It skips card payments, gaps, internal moves,
excluded rows and duplicate texts by the same rule as spending. The date range can cut a month short.
`cash_flow_only=true` on transactions lists the same rows. Use `type` to pick one direction and
`currency` to match a total.

The changes are in section 21.5, and `POST /api/v1/pair` is in section 21.6.

An error is `{"error": "<one line>"}` with status 400, 401, 403, 404, 405, 410, 500 or 503.
A 405 names the methods the address takes in `Allow`. A body over 1 MB is answered with 413 and no
body.
No response may be cached. For the remote listener the log has one line per request: method,
route with its ids left out, and status.

### 17.4 Exposing it

`passbook expose tailscale` and `passbook expose funnel` add one mapping to Tailscale, from
an HTTPS port to the remote listener. They leave every other mapping alone, and refuse an
HTTPS port that something else uses. Only one mode is active at a time, and the old one ends
before the new one starts. If any step fails, nothing is left exposed.

`expose.json` records the mode, the host name, both ports and the allowed login. A file that
does not validate exposes nothing. Ending an exposure closes the remote listener first, so
it takes effect even when Tailscale cannot be reached.

claude.ai connects from Anthropic's servers and only to port 443, so it needs `cloudflare`, or
`funnel` on the default port, with the token of a device as an `Authorization` header.

### 17.5 Cloudflare Tunnel

`passbook expose cloudflare <host name>` needs `cloudflared` installed and signed in with
`cloudflared tunnel login`.

1. Make a tunnel named `passbook-<random>`, unless there is one from before. Its credentials
   go in the data directory. The user's other tunnels and `~/.cloudflared/config.yml` are
   never read or changed.
2. Point the host name at it with `cloudflared tunnel route dns`. An existing DNS record is
   never replaced. cloudflared makes the wrong record when it is signed in to another domain,
   so the name it reports must be the one asked for.
3. End the old exposure, then run cloudflared with a third launchd agent,
   `io.github.aayushxr.passbook.tunnel`. Its config forwards that one host name to the remote
   listener and answers 404 for any other.
4. Wait for the pid file, which cloudflared writes once it is connected.

cloudflared logs only fatal errors, because its other errors quote the address of a request
with its query. Ending the exposure stops the agent. The tunnel and its DNS record stay,
because cloudflared cannot delete the record, and the command says so.

## 18. Statements

`passbook import <file>` reads a bank's own statement and lays it over what the texts gave. It
fills in what no text told of, settles amounts that were not final, and closes gaps.

### 18.1 What is kept

```
statements(id, bank, account_id, number_hash, last4, file_name, file_hash, currency,
           opening_minor, closing_minor, starts_on, ends_on, imported_at)

statement_lines(statement_id, position, posted_on, occurred_at, purchased_on,
                amount_minor, balance_minor, kind, name, reference,
                foreign_amount_minor, foreign_currency)

statement_picks(statement_id, position, transaction_id)
```

`number_hash` is the SHA-256 of the account number, which recognises the account next time.
Someone who has the ledger could find the number from it by trying them all. `file_hash` stops
a file from being imported twice. A name or reference that looks like an IBAN or a card number
is dropped.

### 18.2 Reading a file

A pack describes its bank's statements under `statements`: the headings of the table and of the
summary, the date format, the words of the opening and closing rows, the bank's names for
currencies, and for each type of line its `kind` and patterns for its `details`. Headings give
the columns their place, so a layout that shifts sideways still reads. A pattern may name the
groups `name`, `reference`, `day`, `month`, `year`, `hour`, `minute`, `currency` and `amount`. A
line of a type the pack does not list is kept as a plain debit or credit.

The statement must add up. Every balance is the one before it plus the line's amount, the lines
lead from the opening balance to the closing one and to both totals, and dates never go back.
Anything else refuses the whole file and names the line. Nothing is ever imported in part.

The period runs from the first line's date to the last one's.

### 18.3 Matching

Statements are laid over the derived rows on every rebuild, by a pure function. A text on the
account can match a line of the same direction posted from one day before it to seven days
after. The strongest reason comes first:

1. the same amount, and a printed time within two minutes
2. the same amount, a similar name and the printed day
3. the same amount and a similar name
4. the same amount and the printed day
5. the same amount
6. an amount that was approximate or pending, within 5%, and a similar name

The same amount can be in the account's currency or in that of the purchase. Lines and texts
that are alike pair in order. Where 4 to 6 leave more than one way, the import asks. When the
user does not say, both rows stay and are marked `possible_duplicate`.

A matched row takes the amount, status and posting date of the statement and keeps the time of
the text. `text_amount_minor` holds what the text said when that was another amount. The name
stays the text's when it has one, and `statement_name` holds the other. A line with no text is
a row of its own, at its printed time or else at the start of its day.

### 18.4 What a statement rules out

Statements whose periods touch cover one stretch. So do two at most 31 days apart when one ends
on the balance the next begins with.

- A text none of whose possible posting days lies outside the stretch, and that is on none of
  them, becomes `not_on_statement`. A text from the last seven days waits for the next
  statement.
- A gap row that lies wholly inside goes.
- The account's balance still comes from texts. They give what is available and a statement
  gives what is posted, so a row that only a statement has carries no balance.

Moves between own accounts (section 10.3) are paired again afterwards. A row with no time of day
can be anywhere from the day before it was posted to the end of that day.

### 18.5 An import

1. Refuse a file that was imported before. Ask for the password when the file is locked. It is
   never stored.
2. Read the file and check it.
3. Compare it with each account the bank's texts named, propose the one that shares the most
   lines, and ask. The next statement with the same account number is not asked about.
4. Refuse it when it lists other lines than an earlier statement for days both cover. Lines
   they share become one row.
5. Ask about unclear lines, show what would change with the spending before and after, and save
   only on a yes. The save and the rebuild are one transaction.

`passbook import undo <id>` deletes the statement and rebuilds, which gives back every row as it
was.

## 19. The Mac app

The app is a window onto passbook. It contains the compiled binary and asks it for everything,
so nothing about money, texts or statements is written twice.

### 19.1 `passbook app`

The app starts `passbook app` and keeps it running. Each line on stdin is a request,
`{"id": 1, "method": "overview", "params": {}}`, and each line on stdout an answer with the same
`id` and a `result` or an `error` with a `code` and a `message` the app shows as it is. Answers
come in whatever order they finish. The command ends when stdin does. It listens on no port, and
it is left out of `passbook help`.

A password travels on stdin only. It is never an argument, which every program on the Mac could
read, and an answer never repeats what a request held.

Methods that change something run one after the other. The rest do not wait.

### 19.2 Methods

| Method | Does |
|---|---|
| `state` | whether there is a ledger and where, whether Messages can be read, which program the collector, the server, the `passbook` command and Claude Code run and whether it is the app's own, and what is shared |
| `overview` | the facts of `get_status`, the accounts, this month's spending by merchant, that of the same days of the month before, the five newest rows, and the months with gaps that a statement would close |
| `transactions`, `transaction` | as `list_transactions` and `get_transaction`. The text of the message is always there, because `include_message_text` is about assistants |
| `gap.purchases`, `gap.name`, `gap.add`, `gap.forget` | section 20 |
| `categories`, `category.save`, `category.delete` | the categories and the user's rules, and changes to a category (section 21.1) |
| `transaction.categorise`, `transaction.uncategorise`, `rule.preview`, `rule.delete` | the category of one transaction or of everything with its name, how many that reaches, and forgetting either |
| `transaction.note` | what the user wrote about it |
| `unmatched` | the messages no template matched, by sender |
| `collect` | one collector run |
| `ledger.remove`, `ledger.restore` | section 22. `settings` lists the ids as `removed` |
| `setup`, `uninstall` | as the commands. `setup` answers with the name of the run's error and does not open System Settings, which the app does itself |
| `command.link` | makes `~/.local/bin/passbook` a link to the app's binary. It replaces an older passbook once the app's own collector is installed, and never another program |
| `claude.connect` | registers the app's binary with Claude Code |
| `statements`, `import.*` | section 19.4 |
| `settings`, `settings.set` | section 19.3 |
| `sharing.set` | as `passbook expose` with `tailscale`, `funnel`, `cloudflare` or `off` |
| `token`, `token.new` | reads or replaces the first token |
| `devices` | the devices, the first token among them, with when each was last here |
| `device.add` | adds one, and answers with its token, once |
| `device.pair` | answers with the address to show as a QR code and when it ends |
| `device.allow`, `device.remove` | changes whether one may change things, or ends its access |

### 19.3 Settings

The app changes an account's `nickname`, `credit_limit` and `shares_limit_with`, a bank's
`default_account`, and `include_message_text`. It edits that one line of `config.toml` and leaves
the rest of the file, comments included. The edit is read back before it is saved: a file laid out
in a way the editor does not follow, or a value the config does not accept, is refused and the file
stays as it was. A collector run follows, so that the change shows at once.

### 19.4 Importing

`import.open` reads a file. It answers that the file is locked, or with what the file is and the
accounts it could be for. The password is used once and not kept. `import.preview` takes the
account and what the user picked for unclear lines, and gives what would change. `import.save`
makes the same checks again and saves. The opened statement stays in memory between the calls and
goes with `import.close`, the next file or the end of the command. `import.undo` takes a statement
out.

### 19.5 The interface

`app/` is a Swift package for macOS 26. `PassbookKit` holds the client of 19.1 and the types it
answers with, `PassbookUI` every window, and `Passbook` only starts it.

- The app holds no rules about money. A figure on screen comes from an answer. The app only
  formats it, and subtracts last month's spending from this month's.
- It loads `state`, `overview`, `settings` and `categories` when it opens, after each change, when
  something else writes to the ledger, and once a minute.
  The Sharing page loads `devices` as often, and every two seconds while a QR code is on screen, to say
  when the device has paired.
- With no ledger it shows the setup, which waits for permission, runs `setup` and offers
  `command.link` and `claude.connect`. With a ledger and a collector that is not the app's own, it
  offers to take over.
- The overview is one column: what was spent this month, the accounts and the latest transactions.
  An account with nothing new for a year is folded away.
- The transactions are ruled lines like those of a bank book, with a column each for money out,
  money in and the balance. A gap is drawn as a hatched hole. The currency stands beside a figure
  in a line only when it is not that of most accounts.
- A name the bank printed in capitals is shown in small letters. The original text keeps them.
- Controls have the user's accent colour. Only the mark is oxblood. Its outline is in
  `app/Resources/AppIcon.icon`, `BookMark.swift` and `docs/images`, and the three change together.
- With no window open it lives in the menu bar only. The menu says whether the API and MCP are
  active, and quits. It never shows an amount. The API is active when the server answers, and MCP
  when the server answers or Claude Code is connected.
- It notifies once when a problem starts: no permission, no Messages, no collector, a failed run,
  or no run for an hour while the Mac was awake. A notification holds no amount.
- Hiding amounts also hides the text of a message. The lock is a cover for the windows and does
  not encrypt anything.
- A password is dropped from the interface as soon as it is sent. A token or a pairing address is held
  by the sheet that shows it, and is gone when the sheet closes or the lock comes on.
- The only request it makes itself is to GitHub for the newest release, on a click or once a day
  if the user turned that on.
- Text on screen goes through Swift's localisation, in English for now.

`scripts/demo.ts` makes a home with invented texts and a `passbook` that answers the app without
launchd, the network or other programs. The app's tests and work on the app use it. It refuses any
path outside its own directory.

### 19.6 The bundle

`scripts/build-app.sh` writes `dist/passbook.app`. The program is at `Contents/Helpers/passbook`.
macOS counts it as part of the app, both when the app starts it and when launchd does, because the
agents name the app in `AssociatedBundleIdentifiers`. One Full Disk Access switch covers both.

The program is signed first, with its entitlements (section 15), and the app around it after that,
with the hardened runtime and none.

`scripts/release.sh` makes the download from it: signed with a Developer ID, notarised, with the
ticket stapled, as `passbook-<version>.zip`, and the Homebrew cask from `scripts/cask.rb`. It is for
Apple silicon only. The cask is called `passbook`, which is how the app knows that Homebrew
installed it. Upgrading leaves the background jobs in place, and removing keeps the ledger.

## 20. Saying what a gap was

A statement fills a gap in. Until there is one, the user can say what it was: in the Mac app, or
through the API or MCP with permission (section 21.5).
There are two answers, kept in `gap_notes` and laid over the rows at the end of every rebuild:

- **It was something of its own.** The gap row gets the kind, the name and the day the user gives.
  Its status becomes `posted` and its source `manual`, so it counts as spending by the rule of
  section 10.4. Money out can be `purchase`, `cash_withdrawal`, `transfer_out`, `fee` or
  `card_payment`, and money in `refund`, `transfer_in`, `salary`, `credit` or `card_payment`. The
  day has to be within the gap's window. The row keeps its id and `window_start`.
- **It was part of a purchase**, such as a tip or a final price. The purchase's amount grows by the
  gap, or shrinks when money came back, `added_minor` says by how much, and the gap row goes. The
  purchase has to meet the spending rule of section 10.4 apart from any exclusion, be on the
  same account or one that shares its limit, be in the same currency, keep an amount above zero,
  and have its amount from a text only. The app and the API offer those from 14 days before the
  gap to the day it ends.

A gap the user explained is not paired by section 10.3, so a card payment passbook worked out can
be corrected in the same way.

A note is tied to the gap's id and amount. It does nothing when the gap is gone, because a late text
or a statement accounts for the money, or when the amount is another one, or when a statement has
settled the purchase. If there is still a gap then, it shows as one. The note stays, so undoing an
import brings the answer back.

`gap.name` and `gap.add` save a note and rebuild in one transaction, and refuse one that would
change nothing. `gap.forget` takes the id of a named row or of a purchase and removes what was said.
`explain_gap` and `/api/v1/transactions/{id}/gap` do the same (section 21.5).

## 21. Categories, changes and sync

Milestone 5 makes passbook something other programs can be built on: categories (21.1 to 21.4),
changes from outside (21.5), devices (21.6), sync (21.7), and a contract that describes the API for
people who build an app (21.8).

### 21.1 The categories

A transaction has one category or none. There are no subcategories and no splits.

| Id | Name | Id | Name |
|---|---|---|---|
| `groceries` | Groceries | `travel` | Travel |
| `eating_out` | Eating out | `entertainment` | Entertainment |
| `transport` | Transport | `subscriptions` | Subscriptions |
| `fuel` | Fuel | `family` | Family |
| `shopping` | Shopping | `gifts` | Gifts and charity |
| `home` | Home | `fees` | Bank fees |
| `bills` | Bills | `cash` | Cash |
| `health` | Health | `transfers` | Transfers |
| `education` | Education | `income` | Income |

The user can rename or hide a built-in one and add others. An id never changes and is never used
again, so a rename touches no transaction. Hiding only takes a category out of the lists to choose
from. One the user added can be deleted, and what was in it is decided again by 21.2.

### 21.2 How a category is chosen

The first of these that gives one decides:

| Order | Decided by | `category_source` |
|---|---|---|
| 1 | What the user said about this transaction | `user` |
| 2 | The user's rule for its shop or person | `rule` |
| 3 | The shared list, for a kind whose other side is a shop: its shops first, then its words | `list` |
| 4 | Its kind: `fee` is `fees`, `cash_withdrawal` is `cash`, `transfer_out` and `transfer_in` are `transfers`, `salary` is `income` | `kind` |
| 5 | None | null |

- "No category" is an answer the user can give in 1 and 2. It stops the search.
- A person is never looked up in the shared list. A transfer to someone stays in `transfers` until
  the user has a rule for them.
- A gap, a declined row, a card payment and a move between the user's own accounts have no category.
  A gap the user named (section 20) is decided like any other row.
- A refund is decided like a purchase. Section 10.4 still leaves it out of spending.
- Saying what a transaction is applies to its shop or person, past and future, unless the user asks
  for this one alone.

A suggestion from an assistant is not a source of its own. It takes effect only when the assistant
saves it as a rule, which needs the permission of 21.5.

### 21.3 Rules and the shared list

Names are compared after folding: Unicode compatibility form, capitals to small letters, every other
sign to a space, and no branch or terminal number at the end. The name of a payment company in front
of the shop's, such as `PAYPAL *`, is taken off.

A rule or a shop in the list fits a name that is the same or starts with the same whole words. Banks
cut long names off, so from 16 letters on either may also end in the middle of a word. The same name
comes first, then the longest that fits. A new rule starts from the name of the shop in the shared
list, or else the whole name, and the user can shorten it.

`categories/qa.yaml` in the repository is the shared list, compiled into the binary like the packs:

```yaml
- match: sample market      # the folded name, or its start
  name: Sample Market       # what to show
  category: groceries
- word: pharmacy            # anywhere in the name, when no shop fits
  category: health
```

It holds shops the public can walk into or order from, and never a person, a landlord or an employer.
People add to it by pull request. A test refuses an unknown category, a name that is not folded and
two entries that match alike. `name` gives a shop with many branches one name to be grouped by.

### 21.4 What is kept

```
categories(id PK, name, hidden)      -- built-in ones appear once changed
category_rules(match PK, category_id, created_at)
transaction_notes(transaction_id PK, category_id, sets_category, note, excluded, created_at)
transactions += category_id, category_source, shop, note, excluded
```

The first three are a source of truth, like `gap_notes`. The columns on `transactions` are derived on
every rebuild, after section 20, so a change to the shared list reaches old transactions.

`list_transactions` has the filter `categories`, where `none` asks for rows without one.
`get_spending_summary` has the groups `category` and `shop`, and every transaction has `category`,
`category_source`, `shop`, `note` and `excluded`. `list_categories` and `GET /api/v1/categories` give
the list. Spending with no category is a group of its own with a null key, so that a total always
adds up.

### 21.5 Changes from outside

The API and MCP can change a category, a rule, a note, an exclusion and what a gap was (section 20).
No request can change an amount the bank gave, a text, a statement, the config or who has access.

Any transaction can have `excluded` set to true to leave it out of spending and cash flow, including
the lists filtered by `spending_only` or `cash_flow_only`. False is the default and restores the
usual rules. The row stays in history and sync. Its exclusion has no effect on balances, net worth,
reconciliation or any other transaction.

| Address | Tool | Body |
|---|---|---|
| `PATCH /api/v1/transactions/{id}` | `update_transaction` | `category` (an id, or null for "no category") for this one alone, or `reset_category: true` to forget what was said about this one, `note` (text or null), `excluded` (boolean) |
| `PUT /api/v1/rules/{match}` | `set_category_rule` | `category` (an id or null) |
| `DELETE /api/v1/rules/{match}` | `set_category_rule` with `remove: true` | none |
| `POST /api/v1/categories` | none | `name` |
| `PATCH`, `DELETE /api/v1/categories/{id}` | none | `name`, `hidden`; none |
| `PUT /api/v1/transactions/{id}/gap` | `explain_gap` | `kind`, `name`, `date`, or `purchase_id` |
| `DELETE /api/v1/transactions/{id}/gap` | `explain_gap` with `forget: true` | none |
| `GET /api/v1/transactions/{id}/gap` | none | the purchases it could be part of. Only reads |

- Every change goes through the code the Mac app uses, under the collector's lock, with a rebuild in
  the same transaction. The answer holds the changed row as `transaction` (the purchase, when a gap
  was added to one), the changed `category`, or for a rule its folded `match` and how many rows
  `changed`. `transaction` is null when a note about a gap was forgotten and its row is gone.
- A field that is left out stays as it was. An unknown field, or a body that asks for
  no change, is 400. Saying the same thing again is fine, so a client can repeat a request.
- `match` is folded by 21.3 before it is used. A rule that fits no transaction is refused, since it is
  most likely a typing error.
- `list_categories` and `GET /api/v1/categories` also return the user's `rules`.
- Changes are off until the user turns them on for a device (21.6). MCP over stdio has a switch of its
  own, `allow_changes` in config, false unless set. A client without permission is not offered the
  tools and gets 403 from the API.
- The local listener has no token, and any program on the Mac can reach it. It stays read-only.
- Each change through the remote listener is logged as its method, route and status, by rule 3 of
  section 2.
- When the collector holds the lock for longer than three seconds the answer is 503, and nothing
  changed.

### 21.6 Devices

One token for everything becomes one for each device. Two tables in the ledger hold them:

```
devices(id PK, name, token_hash UNIQUE, may_change, created_at, last_seen_at)
pairings(code_hash PK, name, may_change, expires_at)
```

- A token is `pb_` and 32 random bytes. It is shown once and only its SHA-256 is kept. Removing a
  device closes it out at its next request. `last_seen_at` is written at most once an hour, and a
  request never fails because it could not be.
- The token from before, in the Keychain, goes on working as a read-only device with the id `first`
  and the name "First token". Removing it deletes it from the Keychain. `passbook expose token --new`
  still replaces it.
- With `funnel` and `cloudflare` every request needs the token of a device. With `tailscale` the login
  still decides who may read. A request there may carry a device's token too, and only that lets it
  change something. A token that is sent and not known is 401 in every mode.
- The remote listener opens whenever something is exposed. With no token at all it answers only
  `/healthz`, the icon and pairing.
- `may_change` is chosen when a device is added, and the user can change it later in the Mac app.

A device is added in one of two ways. `passbook device list` and `passbook device remove <id>` are the
rest of the command.

- **A token to paste**, for a client such as claude.ai, from the Mac app or `passbook device add
  <name> [--allow-changes]`.
- **A code to scan**, from the Mac app only. The QR code holds
  `passbook://pair?address=<https address>&code=<code>`. The code is 32 random bytes, works
  once, within five minutes, and only its hash is kept. `POST /api/v1/pair` with `{"code": …}` answers `{"token": …, "device": {"id", "name", "may_change"}}`. A
  wrong, used or expired code gets the same 401. A photo of the screen is worth nothing afterwards.
  The code never appears in a log. Pairing needs the server to be exposed, and the Mac app says so
  when it is not.

`passbook app` gets the methods `devices`, `device.add` (answers with the token), `device.pair`
(answers with the address to show as a QR code and when it ends), `device.allow` and `device.remove`.

### 21.7 Sync

`GET /api/v1/changes?since=<cursor>&limit=<1 to 1000, default 500>` returns `transactions` that are
new or different, the ids that are `gone`, the next `cursor`, and whether there is `more`. No cursor
means everything. It is needed because a row can change or go: a statement settles an amount, a late
text fills a gap, a rule moves a category. It has every status, declined too, and never the text of a
message. There is no tool for it.

A rebuild replaces every row, so it compares old with new and writes the differences to
`changes(seq PK AUTOINCREMENT, transaction_id UNIQUE, gone)`. A transaction is there once, with its
newest `seq`, so the table does not grow with each change. A rebuild that changes nothing writes
nothing. The order rows were derived in is no difference.

The cursor is opaque. It holds the last `seq`, the `ledger_id` of `meta`, the time zone the times were
written in, and the newest of `change_marks`: a random value that each rebuild with a change adds. A
ledger made anew, one put back from an older copy, or another time zone is therefore answered with
410, and the client starts over. A cursor that cannot be read is 400.

### 21.8 The contract

passbook works alone, and knows of no app. An app is an interface to it: it reads and changes the
ledger only through `/api/v1`, and decides no category, total or account itself.

`openapi.yaml` in the repository describes the API, with pairing, sync and how money and times are
written, so that someone who writes a client needs nothing else. A test checks the server's answers
against it. It fails when an answer has a field the file does not name or lacks one it requires, and
when the file and the code do not have the same addresses, methods and inputs.

Within `v1` a field is never removed, renamed or given another meaning. New fields may appear, and new
values where the file lists those of an answer, and a client accepts what it does not know.
`GET /api/v1/status` gives the `version` of passbook and whether this device `may_change`, so an
app can say that passbook needs an update.

## 22. Removing a bank or an account

The user can take a bank out of the ledger, or one account or credit card, in the Mac app or with
`passbook remove`. The API and MCP cannot. `removed` holds the ids: a pack id for a bank, and an
account id, with its colon, for an account.

**A bank** is deleted: its messages, its statements, and what the user said about its transactions.
Freed pages are overwritten and the write-ahead log is emptied. The collector stores nothing from
the bank while it is removed. Transfers to it from another bank count as spending from then on,
because the other side is gone.

**An account** is left out at the very end of a rebuild, with its cards and transactions, and so
is in no answer of the API, MCP or the app. Its messages and statements stay in the file. Without
them a card that shares its limit would show gaps, and a payment of a card would look like
spending. New messages are kept for the same reason.

A statement of something removed is refused. Putting an account back shows it again at once, with
its notes. Putting a bank back makes the next run read Messages from the start (section 9), so what
Messages no longer has stays gone, and statements have to be imported again. Settings in the
config are not touched by either.
