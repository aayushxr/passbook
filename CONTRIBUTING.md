# Contributing

Bug reports, fixes and new bank packs are welcome. For a larger change, open an issue first so we can agree on the approach.

Report security problems [privately](SECURITY.md), not in an issue.

## Never post real bank data

This applies to issues, pull requests, commits, tests and screenshots. Do not include a real message, amount, balance, card or account number, phone number, reference, merchant or person's name. Use invented values, or mask your messages with `passbook mask` and read the result yourself.

Git keeps history. If you commit real data by mistake, a second commit does not remove it. Do not push the branch. If you already have, report it [privately](SECURITY.md).

## Set up

You need [Bun](https://bun.sh). The checks run on version 1.4.5.

```sh
bun install
bun run passbook help
```

`bun run passbook` runs the command line from source.

## Checks

All three must pass before you commit:

```sh
bun test
bun run typecheck
bun run lint
```

`bun run format` fixes most lint errors. `bun test` also runs the fixtures of every pack in `packs/`.

Tests build their own databases in temporary directories and never touch your real messages. To run commands by hand on test data, set `PASSBOOK_MESSAGES_DB` to a test database, and `PASSBOOK_DATA_DIR` and `PASSBOOK_CONFIG_DIR` to temporary directories.

## Code

[SPEC.md](SPEC.md) describes the design. Read the section for the part you are changing. [AGENTS.md](AGENTS.md) lists the rules for the code. The main ones:

- Money is a whole number of minor units. Never use floating point arithmetic on it.
- Logs hold counts, ids and error names. They never hold message text, amounts or merchants.
- Do not add a runtime dependency without agreeing on it first.
- Say so in the pull request if you change `src/types.ts`, because every module depends on it.

If your change makes the spec or the docs wrong, update them in the same pull request.

[openapi.yaml](openapi.yaml) describes the JSON API for people who build apps on it. A new address, input or field goes in there too, and `bun test` fails until it does. Never remove or rename a field, or give one another meaning, because apps that people have installed depend on it.

## The Mac app

The app is in `app/`, a Swift package that needs macOS 26 and Xcode 27. It asks the `passbook` program for everything, so a new figure starts in `src/app/`. [SPEC.md](SPEC.md) section 19 describes both.

Work on it with made-up data:

```sh
bun scripts/demo.ts /tmp/passbook-demo
cd app
PASSBOOK_BINARY=/tmp/passbook-demo/passbook swift run Passbook
```

The demo cannot reach your real ledger or background jobs. The exception is **Open at login**, which belongs to macOS.

Run the tests with `swift test` in `app/`. CI runs them too. To draw every window to a file, in light and dark:

```sh
PASSBOOK_PICTURES=/tmp/pictures swift test --filter Pictures
```

Those pictures leave the sidebar blank, because macOS does not draw it off screen.

## Bank packs

A new bank is the most useful thing you can add. You need an account at the bank, because the pack is built from its texts. You do not need to know TypeScript.

- **Your bank is not listed:** follow [Writing a bank pack](docs/writing-a-pack.md) from the start. It goes from your texts to an open pull request.
- **Your bank has a pack but misses some texts:** see [Fix or extend an existing pack](docs/writing-a-pack.md#fix-or-extend-an-existing-pack).

A pull request for a new pack changes four files:

| File | What goes in it |
|---|---|
| `packs/<id>/pack.yaml` | The templates |
| `packs/<id>/fixtures.json` | Masked or invented messages, and what each should give |
| `src/packs/builtin.ts` | One import, and its name in the list |
| `README.md` | A row in the table of supported banks |

Before you open it, check that:

- no fixture holds a real name, number, amount or merchant
- every template has a fixture, and every fixture that describes a transaction expects `matched`
- passcode, PIN and activation code texts have an `ignore` template
- `bun run passbook pack test packs/<id>` and the three checks above pass

## Shops and categories

[categories/qa.yaml](categories/qa.yaml) says which category a well-known shop belongs to. To add one:

```yaml
- match: sample market      # the start of the name as banks print it, in small letters
  name: Sample Market       # what to show
  category: groceries       # an id from src/categories/builtin.ts
```

Write `match` with a space for every sign that is not a letter or number, so `MCDONALD'S` is `mcdonald s`. `bun test` says so if an entry is wrong.

Add only shops that anyone can walk into or order from. Never add a person, a landlord or an employer. Do not paste a list from your own transactions, because that shows where you shop. Add a chain because it is well known.

## Commits

Write one plain sentence in the imperative, such as "Add the declined purchase template to the QNB pack".

## The drawing in the README

Open `docs/images/how-it-works.excalidraw` at [excalidraw.com](https://excalidraw.com) and change it there. Save that file, and export the drawing as SVG without a background twice: `how-it-works.svg`, and `how-it-works-dark.svg` in dark mode.
