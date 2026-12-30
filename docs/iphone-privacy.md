# Passbook for iPhone privacy policy

Effective December 30, 2026

Passbook for iPhone lets you view a ledger on your own Mac. The developer does not collect your ledger, run a hosted account service, sell your information or track you across apps. The app has no advertising or analytics SDKs.

## What the app uses

- **Demo.** The offline demo uses invented data. Changes last only for the demo session.
- **Camera.** If you choose to scan a pairing code, iOS processes it on your device. Passbook does not save or upload camera images. You can deny camera access and pair manually.
- **Pairing.** After you confirm the address, the app exchanges the code with your Mac or uses a device token you enter. The app stores the address and token in the iPhone Keychain, accessible while that device is unlocked. They do not sync to other devices.
- **Ledger.** The app requests balances, transactions, reports, categories, notes and connection status over HTTPS from the server you choose. It uses these responses in memory while running. With edit access, your changes are sent back to your Mac, where they remain until changed or removed. The iPhone app does not read your Messages database or ask for your bank login.

## Who can see the data

Your Mac controls access. Only pair with an address you trust. Other clients you authorize on your Mac can read the same ledger, including your edits. Your choice of network service matters. For example, if you choose Cloudflare Tunnel, Cloudflare can see the traffic it decrypts, including credentials and ledger contents. See [privacy on the Mac](privacy.md) for details about network services, storage, logs and optional assistant connections.

## Your choices

To remove the saved connection, open **Home**, tap the three dots and choose **Disconnect iPhone**. Remove the device in **Sharing** on the Mac to revoke its access. Disconnecting leaves the ledger on your Mac intact. You control its retention and backups. You can withdraw camera permission in iOS Settings.

If you contact support, the developer uses your email address and the information you send to answer your request and deletes the correspondence when no longer needed to resolve it. Please omit account details, financial information, tokens and pairing codes.

For privacy questions or to request deletion of support correspondence, email [a@aayu.sh](mailto:a@aayu.sh).

[Passbook for iPhone support](iphone.md)
