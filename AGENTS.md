# Working in this repository

The design is in [SPEC.md](SPEC.md). Read the section for the module you are changing
before you change it.

## Commands

```sh
bun install
bun test              # all tests, including every pack's fixtures
bun run typecheck
bun run lint          # bun run format fixes what it can
bun run passbook help # run the CLI from source
bun run build         # compile dist/passbook
```

All three checks pass before a commit.

## Rules

- `src/types.ts` is the contract between modules. Do not rename or reshape what it
  exports without saying so in the pull request.
- Logic takes its inputs as parameters. Only `src/cli.ts` and `src/paths.ts` read
  environment variables.
- Money is an integer count of minor units. No floating point arithmetic on money.
- Tests never read the real Messages database, the real ledger or the real config. They
  build their own in a temporary directory.
- Fixtures are masked. Never commit a real message, amount, balance, name or number.
- Log lines carry counts, ids and error names. Never message text, amounts or merchants.
- No new runtime dependency unless the task says so.
- Unit tests sit next to the code as `*.test.ts`. Tests that cross modules go in `test/`.
- Commit messages are one plain sentence in the imperative, like the existing history.
