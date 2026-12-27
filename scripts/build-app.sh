#!/bin/sh
# Builds dist/passbook.app, with the passbook program inside it (SPEC 19.6). macOS only.
#
# PASSBOOK_SIGN_IDENTITY names the identity to sign with, as for build.sh.
set -eu
cd "$(dirname "$0")/.."

identity=${PASSBOOK_SIGN_IDENTITY:-}
# Apple notarises only signatures with a time from its server. An ad hoc one cannot have that.
timestamp=--timestamp=none
case $identity in "Developer ID"*) timestamp=--timestamp ;; esac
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
# Writes Assets.car, and AppIcon.icns for the places that still want one.
xcrun actool app/Resources/AppIcon.icon --compile "$app/Contents/Resources" --app-icon AppIcon \
  --platform macosx --minimum-deployment-target 26.0 \
  --output-partial-info-plist dist/new/icon.plist >/dev/null
rm dist/new/icon.plist
sed "s/VERSION/$version/" app/Resources/Info.plist >"$app/Contents/Info.plist"

# build.sh has signed the program inside. That one needs entitlements, and the app does not.
codesign --force --sign "${identity:--}" --options runtime "$timestamp" "$app"
codesign --verify --strict --deep "$app"

rm -rf dist/passbook.app
mv "$app" dist/passbook.app
rmdir dist/new
echo "dist/passbook.app $version"
