#!/bin/sh
# Makes the download: dist/passbook-<version>.zip, signed and notarised, and the Homebrew cask
# that installs it. It publishes nothing. macOS only.
#
# PASSBOOK_SIGN_IDENTITY   a "Developer ID Application" identity
# PASSBOOK_NOTARY_KEY      path of an App Store Connect API key, AuthKey_<key id>.p8
# PASSBOOK_NOTARY_ISSUER   path of a file that holds the key's issuer id
set -eu
cd "$(dirname "$0")/.."

: "${PASSBOOK_SIGN_IDENTITY:?}" "${PASSBOOK_NOTARY_KEY:?}" "${PASSBOOK_NOTARY_ISSUER:?}"
case $PASSBOOK_SIGN_IDENTITY in
  "Developer ID Application"*) ;;
  *) echo "release.sh: Apple notarises only what a Developer ID signed" >&2; exit 1 ;;
esac
key_id=$(basename "$PASSBOOK_NOTARY_KEY" .p8)
key_id=${key_id#AuthKey_}
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)
zip=dist/passbook-$version.zip

scripts/build-app.sh

rm -f "$zip"
ditto -c -k --keepParent dist/passbook.app "$zip"
xcrun notarytool submit "$zip" --wait --timeout 30m \
  --key "$PASSBOOK_NOTARY_KEY" --key-id "$key_id" --issuer "$(cat "$PASSBOOK_NOTARY_ISSUER")"
# Fails when Apple did not accept it. The ticket inside lets the app open without a network.
xcrun stapler staple dist/passbook.app
spctl --assess --type execute dist/passbook.app

rm "$zip"
ditto -c -k --keepParent dist/passbook.app "$zip"
sha=$(shasum -a 256 "$zip" | cut -d' ' -f1)
sed -e "s/VERSION/$version/" -e "s/SHA256/$sha/" scripts/cask.rb >dist/passbook.rb
echo "$zip $sha"
