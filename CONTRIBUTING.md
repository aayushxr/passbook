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

## Bank packs

[Writing a bank pack](docs/writing-a-pack.md) covers the whole process. To propose a pack:

1. Put `pack.yaml` and `fixtures.json` in `packs/<id>/`.
2. Add the pack to `src/packs/builtin.ts`: one import, and its name in the list.
3. Run `bun run passbook pack test packs/<id>` and the three checks above.
4. Read every fixture once more, looking for real data.
5. In the pull request, say roughly how recent the messages are and which kinds of message you could not cover.

Every fixture that describes a transaction must expect `matched`.

If your bank already has a pack but some texts do not match, add a template and a masked fixture for each new wording.

## Commits

Write one plain sentence in the imperative, such as "Add the declined purchase template to the QNB pack".
