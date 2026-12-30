# Passbook for iPhone support

For help, email [a@aayu.sh](mailto:a@aayu.sh). Include your iOS version, the version of Passbook on your Mac and the steps that led to the problem. Please leave out bank messages, account details, transaction amounts, pairing codes, device tokens and server addresses. Use **Try demo** if you need to send a screenshot.

## Try it without a Mac

Open Passbook on iPhone and tap **Try demo**. The demo works offline with invented accounts and transactions. To leave, tap **Home**, the three dots beside the last update, then **Leave demo**. Demo edits disappear when the session ends.

## Connect your ledger

Passbook for iPhone requires iOS 18 or later. To view your own transactions you need [Passbook on a Mac](mac-app.md) with a supported bank and sharing set up. The Mac app requires Apple silicon and macOS 26 or later. [Check which banks in Qatar are supported](../README.md#supported-banks) before setting up.

1. On the Mac, check that your transactions appear in Passbook. Open **Sharing** and [choose how the iPhone will reach the Mac](mac-app.md#share-with-other-devices).
2. Add a device for your iPhone. Allow changes only if you want to edit notes, tags or report exclusions.
3. Show the QR code. On your iPhone, tap **Scan QR code**, check that the address belongs to your Mac, and confirm. A code works once and expires after five minutes.
4. To pair without the camera, choose **Enter details manually** on iPhone and use the HTTPS address and device token from your Mac.

## Common questions

**Why won't it refresh?** Keep the Mac awake and connected. Check Sharing on your Mac. If you use a private Tailscale connection, make sure the iPhone is signed in and connected. In the iPhone app, open **Home**, tap the three dots, then **Refresh**.

**Why is an edit unavailable?** Check the device's permissions in Sharing. Some reports and edits require an updated version of Passbook on the Mac.

**How do I disconnect?** In **Home**, tap the three dots and choose **Disconnect iPhone**. Also remove that device in Sharing on the Mac to revoke access. If you lose your phone, revoke access from the Mac immediately.

[Privacy policy for iPhone](iphone-privacy.md)
