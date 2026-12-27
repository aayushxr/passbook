#!/bin/sh
# Builds dist/passbook.app, with the passbook program inside it (SPEC 19.6). macOS only.
#
# PASSBOOK_SIGN_IDENTITY names the identity to sign with, as for build.sh.
set -eu
cd "$(dirname "$0")/.."

identity=${PASSBOOK_SIGN_IDENTITY:-}
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json)

scripts/build.sh
swift build --package-path app --configuration release --product Passbook
built=$(swift build --package-path app --configuration release --show-bin-path)

# Put together beside the old one, so that a failed build leaves that working.
app=dist/new/passbook.app
rm -rf dist/new
mkdir -p "$app/Contents/MacOS" "$app/Contents/Helpers" "$app/Contents/Resources"
cp "$built/Passbook" "$app/Contents/MacOS/Passbook"
cp dist/passbook "$app/Contents/Helpers/passbook"
cp app/Resources/AppIcon.icns "$app/Contents/Resources/AppIcon.icns"
sed "s/VERSION/$version/" app/Resources/Info.plist >"$app/Contents/Info.plist"

# build.sh has signed the program inside. That one needs entitlements, and the app does not.
codesign --force --sign "${identity:--}" --options runtime "$app"
codesign --verify --strict --deep "$app"

rm -rf dist/passbook.app
mv "$app" dist/passbook.app
rmdir dist/new
echo "dist/passbook.app $version"
