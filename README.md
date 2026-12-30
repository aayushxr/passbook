<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo.svg" alt="passbook" height="56">
  </picture>
</h1>

passbook is an [MCP](https://modelcontextprotocol.io) server and a JSON API for your bank transactions. It reads the bank texts that arrive on your Mac and turns them into a ledger, which your AI assistant, scripts and apps can query. It is built for banks in Qatar.

Once it is connected, you can ask things like:

- "How much did I spend on groceries this month?"
- "What subscriptions am I still paying for?"
- "Where did my money go last week?"

An assistant or app can only read unless you [let it make changes](#let-something-make-changes).

You run your own copy on your own Mac. There is no hosted service and no account to create.

passbook is not affiliated with, endorsed by or supported by any bank.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-it-works-dark.svg">
  <img src="docs/images/how-it-works.svg" alt="Your bank sends a text. On your Mac, Messages receives it, passbook collect reads it in the background with the help of bank packs, and writes it to ledger.db, a SQLite file. Two programs serve the ledger: passbook mcp, which your assistant starts, and passbook serve, which answers your apps, scripts and other devices with MCP and a JSON API over HTTP.">
</picture>

A bank pack is a YAML file that describes the wording of one bank's texts. passbook only reads messages from senders that a pack lists.

## Supported banks

| Bank | Pack | Notes |
|---|---|---|
| QNB | [`packs/qnb`](packs/qnb/pack.yaml) | Card purchases, transfers, salary, and other account credits and debits. Also reads savings account statements |
| Commercial Bank | [`packs/cbq`](packs/cbq/pack.yaml) | Built from old texts. The bank may have changed its wording since, so expect some texts not to match |

Your bank is not here? You can add it with a pull request, without knowing TypeScript. [Writing a bank pack](docs/writing-a-pack.md) goes through it step by step.

## Before you install

You need:

- A Mac that receives your bank texts. On your iPhone, go to Settings, Apps, Messages, Text Message Forwarding and turn on this Mac. Texts then arrive within seconds. Messages in iCloud alone can bring them hours later. Check that a recent bank text shows up in Messages on the Mac.
- An MCP client that can start a local server, such as Claude Code, or something of your own that calls the API.

Read [Limits](#limits) and [Privacy](docs/privacy.md) first. In particular, whatever your MCP client reads from the ledger goes to that client's model provider.

## Install

With [Homebrew](https://brew.sh), on macOS 26 or later and Apple silicon:

```sh
brew install --cask aayushxr/tap/passbook
passbook setup
```

`setup` creates the data and config directories, installs a launchd agent and starts a first run. The agent runs the collector when Messages writes to its database, and every 15 minutes as a fallback.

The Messages database is protected by macOS, so the first run usually fails for lack of permission. `setup` then opens the Privacy pane of System Settings. Switch passbook on under Full Disk Access there and run `passbook setup` again.

You can also do all of this in the small [Mac app](docs/mac-app.md) that comes with the command. Without Homebrew, download it from [the latest release](https://github.com/aayushxr/passbook/releases/latest).

### Build from source

You need [Bun](https://bun.sh). The project is tested with version 1.4.5.

```sh
git clone https://github.com/aayushxr/passbook.git
cd passbook
bun install
bun run build
dist/passbook setup
```

This writes one executable, `dist/passbook`. Use its full path wherever this page says `passbook`, and give that file Full Disk Access. The agent runs the executable from where it was when you ran `setup`. If you move it, run `setup` again.

macOS ties Full Disk Access to the executable's signature. By default each build gets a new one, so you have to grant access again after every rebuild. To keep the grant, set `PASSBOOK_SIGN_IDENTITY` to the name of a code signing identity in your keychain when you run `bun run build`.

## Connect an MCP client

For Claude Code:

```sh
claude mcp add --scope user passbook -- "$(which passbook)" mcp
```

Other clients need the same two things: the full path to `passbook` as the command, which `which passbook` prints, and `mcp` as its only argument. Many use a JSON file like this:

```json
{
  "mcpServers": {
    "passbook": {
      "command": "/opt/homebrew/bin/passbook",
      "args": ["mcp"]
    }
  }
}
```

The server needs a ledger, so let the collector finish one run first. It does not need Full Disk Access.

Then ask something like "What did I spend last week, and where?"

## Use the API

`passbook mcp` works for assistants that run on your Mac and can start it. For scripts, apps and other devices there is a small web server with a JSON API. It is off until you turn it on:

```sh
passbook serve install
curl "http://127.0.0.1:7277/api/v1/spending?start_date=2026-12-01&group_by=merchant"
```

The same server speaks MCP at `http://127.0.0.1:7277/mcp`. Programs on this Mac need no token here, and can only read.

To build an app on passbook, read [openapi.yaml](openapi.yaml). It describes every request and answer, pairing a phone, and how to keep a copy in sync.

### From other devices

Pick one:

| Command | Who can reach it |
|---|---|
| `passbook expose tailscale` | Your own Tailscale devices. Other people on your tailnet are turned away |
| `passbook expose funnel` | Anyone on the internet who has the token of a device |
| `passbook expose cloudflare passbook.example.com` | The same, at a name on your own domain |
| `passbook expose off` | Only this Mac |

The first two need [Tailscale](https://tailscale.com). Only one is active at a time. Each prints the address to use. Your Mac has to be awake. Message texts are never sent to other devices.

### Devices

Each device or service has its own token:

```sh
passbook device add "Laptop"
passbook device add "Phone" --allow-changes
passbook device list
passbook device remove <id>
```

The laptop can only read. The phone can also [make changes](#let-something-make-changes). `list` shows when each was last here, and a device you removed is refused from its next request on.

`add` prints the token once. passbook keeps only a hash of it, so if you lose the token, remove the device and add it again. Treat a token like a password: whoever has it can read your balances and transactions.

With `funnel` and `cloudflare` every request needs a token. Send it as the header `Authorization: Bearer <token>`. With `tailscale` your own devices can read without one, and need one only to change something.

An app that supports it can pair with a QR code instead, which the [Mac app](docs/mac-app.md#share-with-other-devices) shows. The code works once, for five minutes.

If you used `passbook expose` before there were devices, the token from then keeps working, and can only read. `passbook device list` shows it as `First token`. `passbook expose token` prints it, `passbook expose token --new` replaces it and `passbook device remove first` ends it.

### Your own domain

The domain has to be on Cloudflare. Once:

```sh
brew install cloudflared
cloudflared tunnel login        # opens a browser, choose the domain
```

Then run `passbook expose cloudflare` with a name that has no DNS record yet. Use one level below the domain, because Cloudflare's free certificate covers no deeper. passbook makes a tunnel of its own and leaves any others alone.

Cloudflare decrypts the traffic on its way through, so it can see what is sent. With Tailscale, only your Mac and the device at the other end can.

If a client gets a Cloudflare page instead of an answer, a bot protection setting on the domain may be blocking it.

### claude.ai and the Claude mobile app

These connect from Anthropic's servers, so they need `passbook expose funnel` or `passbook expose cloudflare`.

1. Run one of those, then `passbook device add Claude`. Add `--allow-changes` if Claude may [make changes](#let-something-make-changes).
2. In Claude, add a custom connector named `passbook` with the address that ends in `/mcp`.
3. Choose a request header for authentication, pick `Authorization: Bearer`, and paste the token that `device add` printed.

To end its access, run `passbook device remove` with the id that `passbook device list` shows.

## Let something make changes

Nothing can change your ledger through MCP or the API until you allow it. Then it can change categories, rules for shops, notes and explanations of gaps. It can also exclude a transaction from spending and cash flow or undo the exclusion. It can never change an amount, a text, a statement, a setting or who has access.

- **An assistant on this Mac**, over `passbook mcp`: put `allow_changes = true` at the top of `~/.config/passbook/config.toml` and restart the assistant.
- **Another device or claude.ai:** give it a token with `passbook device add <name> --allow-changes`. In the Mac app you can change this later.

Programs that use the web server on this Mac without a token can only read.

passbook tells an assistant to change something only when you ask for it. That is an instruction, not a guarantee, so allow changes only for a client you trust.

## Import a bank statement

Texts miss things: interest, refunds, a final amount that differs. Your bank's statement has them all. For now passbook reads the PDF statement of a QNB savings account.

```sh
passbook import ~/Downloads/statement.pdf
```

It asks for the file's password if there is one, checks that the statement adds up, and works out which account it is for. Then it shows what would change and saves only if you say yes.

After that, for the days the statement covers:

- Each transaction has the bank's final amount, and the exact time from the text.
- Transactions no text told of are added.
- Gap rows disappear, because nothing is missing any more.
- A text the bank never charged stops counting as spending.

passbook does not keep the file or the password. `passbook import list` shows what you imported, and `passbook import undo <id>` takes one out and puts everything back.

## Tools

These seven tools only read:

| Tool | Returns |
|---|---|
| `list_accounts` | Accounts and credit cards, with the last balance a text reported |
| `list_transactions` | Transactions, filtered by date, account, bank, kind, status, category, amount or text |
| `get_transaction` | One transaction, including the original text message unless you turn that off |
| `get_spending_summary` | Spending per currency, grouped by merchant, shop, category, account, day, month or kind |
| `get_balance_history` | The balances that texts reported for one account over time |
| `list_categories` | The categories, with the names you gave them, and your rules for shops and people |
| `get_status` | When the collector last ran, how many texts matched, which packs are loaded and which were skipped |

These three are offered only to a client that [may make changes](#let-something-make-changes):

| Tool | Changes |
|---|---|
| `update_transaction` | A transaction's category, note or exclusion from spending and cash flow |
| `set_category_rule` | The category of everything from a shop or person, past and future |
| `explain_gap` | What a gap was, or which purchase it was part of |

Spending covers purchases, cash withdrawals, outgoing transfers, fees and other debits. It leaves out declined transactions, moves between your own accounts, credit card payments, gap rows and texts a statement shows were never charged. Refunds are not subtracted.

If you exclude a transaction, it stays in your history and drops out of spending and cash flow. This works for money in and money out. Balances and net worth stay the same. You can undo it at any time.

### Categories

passbook puts a transaction in a category by its kind, such as cash or bank fees, or by a [shared list of shops in Qatar](categories/qa.yaml). A shop it does not know has no category until you choose one. In the Mac app you can change the category of one transaction or of everything from that shop, rename, hide and add categories, and write notes. An assistant or app that [may make changes](#let-something-make-changes) can do the same when you ask, except that no MCP tool adds or renames categories. passbook looks nothing up online for this.

If a well-known shop is missing, [add it to the list](CONTRIBUTING.md#shops-and-categories).

## Commands

| Command | What it does |
|---|---|
| `passbook setup` | Installs the background collector and checks its permission |
| `passbook status` | Shows what the ledger holds and when the collector last ran |
| `passbook unmatched [--show]` | Counts texts that no template matched, by sender. `--show` prints them |
| `passbook collect [--rebuild]` | Runs the collector once. `--rebuild` parses every stored message again |
| `passbook import <file>` | Adds a bank statement, after showing what it changes |
| `passbook import list` | Lists the statements you added |
| `passbook import undo <id>` | Takes one out again |
| `passbook remove <bank or account>` | Takes a bank, account or credit card out of the ledger, after asking |
| `passbook remove list` | Lists the ids of your banks and accounts, and what you removed |
| `passbook remove undo <bank or account>` | Lets one in again |
| `passbook mcp` | Runs the MCP server on stdin and stdout |
| `passbook serve [install \| uninstall]` | Runs the web server, or installs it in the background |
| `passbook expose [tailscale \| funnel \| cloudflare <name> \| off]` | Shows or changes who can reach the web server |
| `passbook expose token [--new]` | Prints the token from before there were devices, or replaces it |
| `passbook device add <name> [--allow-changes]` | Makes a token for a device and prints it once |
| `passbook device list` | Lists the devices, and when each was last here |
| `passbook device remove <id>` | Ends the access of one |
| `passbook mask --sender <name> --out <file>` | Writes masked sample messages for a new pack. `--redact <word>` replaces a word everywhere, such as your name |
| `passbook pack test <dir>` | Checks a pack against its sample messages |
| `passbook uninstall` | Removes the background collector and the web server. Keeps the ledger and config |

`collect`, `mask` and `unmatched --show` open the Messages database. When you run them yourself, your terminal app needs Full Disk Access too.

## Configuration

Settings live in `~/.config/passbook/config.toml`. Every key is optional.

```toml
include_message_text = true     # false keeps the text of messages from the assistant
allow_changes = false           # true lets an assistant on this Mac make changes

[server]
port = 7277                     # for `passbook serve`, which also uses the next port up

[banks.qnb]
since = "2026-01-01"            # leave out older messages
default_account = "SAVPLUS1"    # used when a text names no account

[accounts."qnb:SAVPLUS1"]
nickname = "Savings"
currency = "QAR"                # only needed when the bank does not print it

[accounts."qnb:VISA2"]
credit_limit = 20000            # in the account's currency, lets passbook work out what you owe

[accounts."qnb:VISA1"]
shares_limit_with = "qnb:VISA2" # both cards draw on one limit, so set credit_limit on VISA2 only

[cards."qnb:MDEBIT2"]
account = "qnb:SAVPLUS1"        # the account this debit card draws on

[cards."cbq:1234"]
account = "cbq:CUR1"            # a card the bank names only by its last four digits
```

Account and card ids have the form `<pack id>:<label>`, where the label is the short name the bank prints in its texts. `list_accounts` shows the ids passbook has found. Changes apply on the next collector run.

passbook usually works out which account a debit card draws on by comparing balances. Set it under `[cards]` when it cannot. A card its texts call a credit card is not linked to a deposit account, even if you set it, because the limit it prints is not that account's balance.

## Limits

- passbook knows only what your texts and imported statements say. If a text does not reach the Mac, passbook does not see it until a statement shows it.
- Only QNB savings statements can be imported so far. Credit card statements cannot.
- A balance is the last one a text reported. It can be out of date.
- When two balances in a row do not add up, passbook adds a gap row for the difference. A gap row is an inference, not something the bank reported. When the same amount left your account and reached your credit card, passbook calls it a card payment. In the Mac app you can name any other gap, or add it to a purchase. So can a client that may make changes.
- Links between debit cards and accounts, and moves between your own accounts, are also inferred.
- Commercial Bank's card texts often give only the last four digits of the card. Debit card transactions are tied to an account once the balances show which one, or when you set it. Credit card transactions are listed, but not tied to an account.
- When passbook cannot tell which account a transaction is on, it leaves the account empty.
- The ledger is not encrypted. It holds the full text of every message that matched a transaction template.

Check anything that matters against your bank's app or statement.

## Uninstall

```sh
passbook uninstall
claude mcp remove --scope user passbook
brew uninstall --cask passbook
```

This leaves your ledger and config in place. [Privacy](docs/privacy.md#deleting-your-data) explains how to delete them.

## More

- [Privacy](docs/privacy.md)
- [Writing a bank pack](docs/writing-a-pack.md)
- [The Mac app](docs/mac-app.md)
- [Contributing](CONTRIBUTING.md)
- [Reporting a security problem](SECURITY.md)
- [The API, for building an app](openapi.yaml)
- [Design spec](SPEC.md)

passbook is released under the [MIT License](LICENSE).
