# Privacy

passbook handles bank messages, so this page says what it reads, what it keeps and where the data can go.

## Your MCP client sends data to its model provider

passbook sends your data nowhere by itself. Your MCP client probably does. The Mac app can ask GitHub whether there is a newer version, when you tell it to, and sends nothing about you.

When an assistant calls a passbook tool, the result goes to the MCP client. The client normally sends it to the company that runs the model. That can include balances, amounts, merchants, the names of people you exchange money with, the notes you write, and, through `get_transaction`, the full text of a bank message.

To keep the text of messages out of this, put `include_message_text = false` at the top of `~/.config/passbook/config.toml` and restart the MCP client. `get_transaction` then returns the values passbook read, such as the amount and the merchant, without the message itself.

What happens to the data at the provider depends on that provider's terms and your settings. If you do not want your transactions to reach a model provider, do not connect a client that uses one.

## The web server

`passbook serve` is off until you install it. It answers only programs on this Mac, and any program or user account on the Mac can use it to read the ledger. None of them can change anything through it.

`passbook expose tailscale` also answers your own Tailscale devices. `passbook expose funnel` and `passbook expose cloudflare` answer anyone on the internet who has the token of a device. None of them ever sends the text of a message. With `funnel`, your Mac's Tailscale name becomes public. Tailscale carries the traffic encrypted, and your Mac decrypts it.

With `cloudflare`, Cloudflare decrypts the traffic on its way through. It can see the tokens and everything passbook sends, including balances and merchants.

`passbook expose` then loads its own address once to check that it works.

### What a device may do

Each device you add has a token of its own. With it, a device can read your accounts, balances, transactions, categories and notes, but never the text of a message.

Only a device you allowed to can change something, and only what you say yourself: categories, rules for shops, notes, and what a gap was. It cannot change what the bank reported, import a statement, change a setting, or add and remove devices. The same goes for an assistant on this Mac after you set `allow_changes = true`. Without that, it can only read.

A device that you remove is turned away from its next request on. What it already copied stays on it. An app may keep a copy of all your transactions so that it works offline, so remove the app or its data there too.

### What the server writes

- Changes that a device made go into the ledger, together with the ones you make on this Mac. passbook does not record which device made one.
- For each device, the ledger keeps its name, whether it may make changes, when you added it, and roughly when it was last here. Of the token it keeps only a hash, from which nobody can work out the token.
- For a QR code that was not used yet, it keeps a hash of the code, the name for the device and when the code ends.
- The server's log has a line for each request from another device: the time, the kind of address and the result. It never has a token, a code, an id, a name or what was asked for.

## What passbook reads

The collector opens the Messages database read-only. It loads messages only from the senders listed in your bank packs.

macOS has no permission for a single sender. Full Disk Access lets the `passbook` executable, or the Mac app that contains it, read any file your user account can read, including all of your messages. passbook does not use it for anything else, but you are trusting the code you built.

Another program could borrow that access. passbook is built with Bun, and an executable built that way runs other code when it is started with certain environment variables, `BUN_BE_BUN` and `BUN_OPTIONS`. The build has no switch to turn this off. A program that already runs as you could therefore start `passbook` in that way and read what passbook may read. If you do not accept that, do not give passbook Full Disk Access.

The MCP server does not need Full Disk Access. It reads the ledger and the config file, writes to the ledger only if you allow changes, and never opens the Messages database.

## What passbook keeps

Every message from a bank sender gets one of four outcomes:

| Outcome | Meaning | Text kept in the ledger |
|---|---|---|
| Matched | A transaction template fits it | Yes, the full text and the values read from it |
| Ignored | A template recognises it as something else, such as a login notice or a passcode | No |
| Unmatched | No template fits it | No |
| Rejected | It contains a web link, which bank alerts do not | No |

For messages without text, the ledger still records the sender, the time, the outcome, the message's id in Messages and a fingerprint of the wording. The fingerprint is a short hash, made after replacing every digit with `#`. It lets passbook count how many different unknown messages there are.

One-time passcodes and PINs stay out of the ledger because they arrive in messages that are ignored or unmatched. This depends on the packs. A badly written pack could treat a passcode message as a transaction, and its text would then be stored. `passbook pack test` fails when a sample message that should be a transaction mentions a passcode or PIN, but it sees only the samples. Check for this in any pack you write or install.

The ledger also keeps what you say yourself, or let an assistant or app say for you: what a gap was, categories and notes. The [list of shops](../categories/qa.yaml) that gives a category is part of passbook, so nothing is looked up online.

If a pack changes and a stored message is now ignored or rejected, passbook removes its text. If no template fits the message any more, passbook removes the text only while Messages still has the message. Once you have deleted it from Messages, the ledger holds the only copy, so passbook keeps the text and the transaction.

### Statements

`passbook import` reads the file you name and nothing else. From each line it keeps the date, the amount, the balance, the kind of transaction, the name of the shop or person, and the reference. From the file it keeps the name, a fingerprint, and the opening and closing balance.

It does not keep the file, its password, your IBAN, your card numbers or the rest of what the statement says about a line. It asks for the password each time and shows nothing while you type.

To recognise the account next time, it keeps the last four digits of the account number and a fingerprint of the whole number. An account number is short, so someone who has your ledger could work it out from the fingerprint.

An assistant sees imported transactions like any others, but no tool lets it import a file. Importing works only in a terminal or the passbook app on your Mac.

## Files on disk

| Path | Contents |
|---|---|
| `~/Library/Application Support/passbook/ledger.db` | Transactions, accounts, balances, imported statement lines, the text of matched messages, your categories and notes, the devices you added, and a history of collector runs |
| `ledger.db-wal` and `ledger.db-shm`, in the same directory | SQLite working files. They can hold the same data as the ledger |
| `collect.lock`, in the same directory | An empty file that stops two collector runs from overlapping |
| `~/.config/passbook/config.toml` | Your settings, including account nicknames and credit limits |
| `~/.config/passbook/packs/` | Bank packs you added |
| `~/Library/Logs/passbook/collect.log` | Times, message counts and errors. No message text, amounts, merchants or balances |
| `~/Library/Application Support/passbook/expose.json` | Whether the server is exposed, its address, and your Tailscale login |
| `~/Library/Application Support/passbook/cloudflared*` | The config and the secret of passbook's Cloudflare tunnel, if you made one |
| `~/Library/Logs/passbook/serve.log` | Which kinds of address other devices asked for, when, and the result. No tokens, filters, ids, amounts or merchants |
| `~/Library/LaunchAgents/io.github.aayushxr.passbook.serve.plist` | Keeps the web server running, once you install it |
| `~/Library/LaunchAgents/io.github.aayushxr.passbook.collect.plist` | Tells macOS when to run the collector |

The ledger is not encrypted. Its file permissions stop other user accounts on the Mac from reading it, but any program running as you can. Turn on FileVault to protect it when the Mac is off. Backups of your home folder, such as Time Machine, may include it.

## Commands that show message text

Two commands work with messages the ledger holds no text for. Both run only when you start them.

- `passbook unmatched --show` prints unmatched messages in your terminal. They may include passcodes or personal details, so take care before you paste the output anywhere.
- `passbook mask` writes masked messages to a file you name. Masking can miss things, so [read the file](writing-a-pack.md#read-the-masked-file) before you share it.

## Deleting your data

Deleting a text in Messages does not remove it from the ledger if it has already matched.

To delete one bank, remove it in the app under Settings, Accounts, or run `passbook remove <bank>`. That deletes its texts, statements, notes and transactions, and passbook keeps nothing more from it. The texts in Messages stay. Removing a single account or card only hides it: its texts stay in the ledger file, because the balances of your other accounts are worked out with them. An app that already copied the transactions drops them the next time it syncs.

To delete everything, close your MCP client, run `passbook uninstall`, then remove the files:

```sh
rm -r ~/Library/Application\ Support/passbook
rm -r ~/.config/passbook
rm -r ~/Library/Logs/passbook
```

The tokens of devices go with the ledger. The one token from before there were devices, which `passbook device list` shows as `First token`, is in your Keychain. If you have it, delete it too: `security delete-generic-password -s io.github.aayushxr.passbook -a remote-token`. For `cloudflare`, delete the tunnel and its DNS record in your Cloudflare account too.

This also deletes any packs you keep in `~/.config/passbook/packs`. Afterwards, remove passbook from Full Disk Access in System Settings and from your MCP client. Copies in your backups, and anything already sent to a model provider, are not affected.
