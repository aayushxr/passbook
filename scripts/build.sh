#!/bin/sh
# Compiles dist/passbook. The setup ticket adds signing (SPEC section 15).
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist
bun build --compile --minify src/cli.ts --outfile dist/passbook
