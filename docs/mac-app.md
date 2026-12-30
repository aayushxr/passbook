# The Mac app

passbook is an MCP server and an API. This app is an optional companion for people who would rather not use the terminal. It sets up passbook, shows your accounts and transactions, imports statements and shares the ledger. It needs macOS 26 on a Mac with Apple silicon, and contains the whole program, so there is nothing else to install.

Get it with [Homebrew](https://brew.sh):

```sh
brew install --cask aayushxr/tap/passbook
```

Or download the zip from [the latest release](https://github.com/aayushxr/passbook/releases/latest) and open it. The download is signed and notarised by Apple. You can also [build it](#build-it) yourself.

## Set it up

1. On your iPhone, go to Settings, Apps, Messages, Text Message Forwarding and turn on this Mac. Your bank's texts then arrive within seconds. Messages in iCloud alone can bring them hours later.
2. Move passbook to Applications, unless Homebrew did, and open it.
3. Click **Open System Settings** and switch passbook on under Full Disk Access. macOS protects Messages, and has no permission for a single sender.
4. Go back to passbook. It reads your bank's texts and shows the ledger.

If passbook keeps waiting after you switched it on, click **I switched it on and nothing happens**. That opens it again, which some versions of macOS need.

The last step offers to connect Claude Code and to add the `passbook` command to `~/.local/bin`. Both are also in Settings, General.

passbook goes on reading new texts when the app is closed.

### If you already use passbook in the terminal

Open the app and click **Take over…**. The app's own passbook then does the background work. Your ledger, settings, address and token stay as they are. The app has a permission of its own, so you switch on Full Disk Access once more, for the app.

Then choose **Use this app** for Claude Code and for the `passbook` command, so that you have one version to update.

## Use it

| Page | What it is for |
|---|---|
| Overview | What you spent this month compared with the same days last month, your accounts, and the latest transactions |
| Transactions | Everything passbook knows, with search and a filter. Click a row for its details |
| Statements | Import a statement, undo an import, and see which months have gaps |
| Sharing | Connect Claude, choose who can reach the ledger, and add or remove devices |
| Health | Whether passbook works, and texts it did not recognise |

The menu bar icon says whether the API and MCP are active, and quits passbook. It gets a dot when something is wrong. If you closed the window, open passbook again from Applications or Spotlight. passbook also sends one notification when it stops being able to read your texts.

Settings (⌘,) has names for accounts, credit limits, cards that share a limit, categories, and the privacy switches.

### Categories and notes

Click a transaction to change its category. passbook then asks whether to change every transaction with that name, past and future, or just this one. You can shorten the name so that it fits all branches of a shop. The form shows how many transactions it reaches before you save.

There is also a field for a note. Search finds notes too.

Settings, Categories is where you rename, hide and add categories, and see the names you put in one. The filter on the Transactions page shows a single category, or everything that has none.

### Remove a bank or a card

Settings, Accounts is where you remove a bank, an account or a credit card, for example one you closed. It disappears from the app, the API and your assistant, and passbook leaves out new texts about it.

- **A bank:** passbook deletes its texts, statements, notes and transactions. You can add it back, but only texts that are still in Messages return.
- **An account or card:** its texts stay in the ledger file, because passbook works out your other balances with them. Adding it back restores everything.

### Import a statement

1. Drop the PDF on the Statements page, or click **Choose file…**.
2. Type its password, if it has one. passbook uses the password once and does not keep it.
3. The first time, say which account the statement is for.
4. Look at what would change. If a line could be more than one text, pick the right one.
5. Click **Save**. You can undo it later.

So far passbook reads savings account statements from QNB.

### Connect Claude

On the Sharing page, click **Connect** beside Claude Code. Sessions that are already open see passbook after you restart them.

For another app that can start an MCP server, click **Copy setup** and paste the result into that app's MCP settings.

What the assistant reads goes to the company that runs its model. See [Privacy](privacy.md).

### Share with other devices

First choose who can reach passbook on the Sharing page. There are three ways:

- Your own Tailscale devices. Only devices signed in to Tailscale as you can connect.
- Anyone who has the token of a device, at your own domain. This uses Cloudflare and needs a domain there.
- Anyone who has the token of a device, through Tailscale. This uses Tailscale Funnel.

The [README](../README.md#from-other-devices) says what each one needs.

Then add each device or service under **Added devices**, on the same page. Give it a name and choose whether it may change categories and notes. There are two ways to connect it:

- **Scan a QR code** with an app on your phone that supports it. The code works once and for five minutes. If it runs out, make a new one.
- **Paste a token** into a service such as claude.ai, together with the address. The app shows the token only once. If you lose it, remove the device and add it again.

The list shows each device and when it was last here. There you can change whether it may make changes, or remove it. A device you removed can no longer connect, but keeps what it already copied.

A device never gets the original texts, and it can never change what the bank reported. [Privacy](privacy.md#what-a-device-may-do) has the details.

If you shared passbook before there were devices, your token from then is in the list as `First token`. It keeps working and can only read. Remove it when nothing uses it any more.

## Keep it private

- **Hide amounts** covers every amount in the app.
- **Lock with Touch ID or password** locks the app when it opens, when the Mac sleeps and when the screen locks. It covers the app's windows. The ledger file is not encrypted.
- **Assistants can read original texts** decides whether an assistant on this Mac can see the wording of a message.

The app contacts the internet itself only to check for updates, when you click the button or turn on the daily check. It asks GitHub for the newest version.

## Update it

In Settings, click **Check for updates**. Then download the new version and replace the one in Applications, or run `brew upgrade --cask passbook` if you installed it with Homebrew.

## Fix a problem

| What you see | What to do |
|---|---|
| passbook may not read Messages | Switch passbook off and on again in System Settings, Privacy & Security, Full Disk Access |
| Messages is not set up on this Mac | Sign in to Messages and turn on Text Message Forwarding on your iPhone |
| passbook has not checked for new texts lately | In System Settings, General, Login Items, allow passbook in the background. Then click **Check now** |
| The last check failed | Click **Check now**. If it keeps failing, restart the Mac |
| A text is missing | Check that Messages on this Mac has it. Then look on the Health page under texts passbook did not recognise. The bank may have new wording, and [a pack fix](writing-a-pack.md) is welcome |
| A gap | Money moved and no text said why. Click it to say what it was or to add it to a purchase, or import that month's statement |

## Remove it

1. In Settings, General, click **Remove…** beside Background jobs. This also stops sharing.
2. Quit passbook and move it to the Trash, or run `brew uninstall --cask passbook`.

Your ledger and settings stay. [Privacy](privacy.md#deleting-your-data) says how to delete them.

## Build it

You need Xcode 27 and [Bun](https://bun.sh).

```sh
bun install
scripts/build-app.sh
```

This writes `dist/passbook.app`. macOS ties Full Disk Access to the app's signature, and by default each build gets a new one. To keep the permission, set `PASSBOOK_SIGN_IDENTITY` to the name of a code signing identity in your keychain.

[Contributing](../CONTRIBUTING.md#the-mac-app) explains how to work on the app with made-up data.
