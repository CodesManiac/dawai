#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="${TMPDIR:-/tmp}/dawai-tap-fixtures-$$"
mkdir -p "$TMP"
cat > "$TMP/pass.tap" <<'TAP'
1..2
ok 1 - passes
ok 2 - passes
TAP
cat > "$TMP/fail.tap" <<'TAP'
1..2
ok 1 - passes
not ok 2 - fails
TAP
cat > "$TMP/mismatch.tap" <<'TAP'
1..3
ok 1 - passes
ok 2 - passes
TAP

node "$ROOT/scripts/validate-tap.mjs" "$TMP/pass.tap"
if node "$ROOT/scripts/validate-tap.mjs" "$TMP/fail.tap"; then echo "expected failure fixture to fail"; exit 1; fi
if node "$ROOT/scripts/validate-tap.mjs" "$TMP/mismatch.tap"; then echo "expected mismatch fixture to fail"; exit 1; fi
echo "TAP_VALIDATOR_FIXTURES:OK"
