# Security

## Report a problem

Report security problems through GitHub's private vulnerability reporting:

1. Open the [Security tab](https://github.com/aayushxr/passbook/security) of this repository.
2. Choose "Report a vulnerability".

Please do not open a public issue for a security problem.

Say what goes wrong, how to reproduce it, and which commit and macOS version you used. Do not send your ledger, real bank messages or real account details. Use invented messages instead.

## What counts

Any break of the rules in [section 2 of the spec](SPEC.md#2-privacy-rules) is a security problem. Examples:

- A passcode or PIN reaches the ledger or the log.
- The ledger keeps the text of a message that did not match a transaction template.
- The collector or the MCP server makes a network connection, or `passbook serve` listens on anything but 127.0.0.1.
- Someone reads the ledger through `passbook expose` without being let in: another person on the tailnet, or anyone without the token of a device.
- The text of a message reaches another device through `passbook serve`.
- The ledger or a log holds a statement's password, an IBAN, or a full account or card number.
- The MCP server opens the Messages database.
- Something changes the ledger through MCP or `passbook serve` without your permission, or changes more than categories, rules, notes and what a gap was.
- A device that was removed can still connect, or a pairing code works twice or after five minutes.
- A crafted text message or statement file makes passbook run code, or read or write files it should not.
- A real name, number or amount appears in a committed fixture.

## Known limits

These are how passbook works today, not vulnerabilities:

- The ledger is not encrypted. Any program running as your user can read it.
- A program already running as your user can borrow passbook's Full Disk Access. The executable is built with Bun, which runs other code when it is started with the environment variables `BUN_BE_BUN=1` or `BUN_OPTIONS`. Bun has no build option that turns this off.
- While `passbook serve` runs, any program or user account on this Mac can read the ledger through it, without a password. It is off until you install it.
- `passbook serve` is the same executable as the collector, so it holds Full Disk Access too, though it never uses it. A flaw that let someone run code in it would reach further than the ledger.
- Any program running as your user can add a device, read the first token from the Keychain if there is one, and read the credentials of the Cloudflare tunnel from the data directory.
- With `passbook expose cloudflare`, Cloudflare decrypts the traffic on its way through and can see it.
- MCP clients can read the original text of a matched message unless `include_message_text` is false in the config, and normally send what they read to their model provider.
- passbook trusts the sender name on a text. Sender names can be faked, so a fake text that copies the bank's exact wording is recorded as a transaction.

[Privacy](docs/privacy.md) has the details.

passbook is not affiliated with any bank. Report problems with a bank's own service to the bank.
