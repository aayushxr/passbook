#!/bin/sh
# Compiles dist/passbook, and on macOS signs it (SPEC section 15).
#
# PASSBOOK_SIGN_IDENTITY names the identity to sign with. Without it the build is signed ad
# hoc, and macOS forgets a Full Disk Access grant on each rebuild.
set -eu
cd "$(dirname "$0")/.."

identifier=io.github.aayushxr.passbook # CODE_SIGN_IDENTIFIER in src/paths.ts
identity=${PASSBOOK_SIGN_IDENTITY:-}
# Apple notarises only signatures with a time from its server. An ad hoc one cannot have that.
timestamp=--timestamp=none
case $identity in "Developer ID"*) timestamp=--timestamp ;; esac

# Build beside the old binary and move it into place at the end. macOS kills a program
# whose signed file is overwritten, and a failed build leaves the old one working.
mkdir -p dist
built=dist/passbook.new
trap 'rm -f "$built"' EXIT

# The binary holds Full Disk Access, so it must not load a .env or bunfig.toml from
# whatever directory it is started in.
bun build --compile --minify --no-compile-autoload-dotenv --no-compile-autoload-bunfig \
  src/cli.ts --outfile "$built"

if [ "$(uname)" = Darwin ]; then
  codesign --force --sign "${identity:--}" --identifier "$identifier" "$timestamp" \
    --options runtime --entitlements scripts/entitlements.plist "$built"
  codesign --verify --strict "$built"
  echo "signed ${identity:+as }${identity:-ad hoc}"
elif [ -n "$identity" ]; then
  echo "build.sh: PASSBOOK_SIGN_IDENTITY is set, and signing needs macOS" >&2
  exit 1
fi

"$built" help >/dev/null
mv -f "$built" dist/passbook
