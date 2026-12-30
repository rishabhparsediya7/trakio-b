#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
legacy=false
case "${1:-}" in
  "") test_files=(tests/integration/*.test.ts) ;;
  --legacy)
    legacy=true
    test_files=(scripts/*.test.ts)
    ;;
  *) echo "Usage: bash tests/run-integration.sh [--legacy]" >&2; exit 2 ;;
esac

project="trakio-test-$(openssl rand -hex 8)"
DB_PASSWORD=$(openssl rand -hex 24)
test_dir=$(mktemp -d "${TMPDIR:-/tmp}/trakio-test.XXXXXXXX")
compose=(docker compose --env-file /dev/null -f "$script_dir/compose.yml" --project-name "$project")

legacy_key=
cleanup() {
  local status=$?
  local cleanup_status=0
  "${compose[@]}" down --volumes --timeout 5 || cleanup_status=$?
  if [[ -n "$legacy_key" ]]; then rm -f "$legacy_key" || cleanup_status=$?; fi
  rm -rf "$test_dir" || cleanup_status=$?
  if (( status != 0 )); then exit "$status"; fi
  exit "$cleanup_status"
}

export DB_USER=trakio_test
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  printf '::add-mask::%s\n' "$DB_PASSWORD"
fi
export DB_PASSWORD
export NODE_ENV=test
export MAIL_TRANSPORT=smtp SMTP_HOST=127.0.0.1
export APP_INVITE_URL=https://trakio.example.invalid
export SMTP_PORT=0
export FIREBASE_SERVICE_ACCOUNT_PATH="$test_dir/serviceAccountKey.json"

if [[ "$legacy" == true ]]; then
  # Older approved revisions expect a root-level credential and SMTP port 1025.
  export SMTP_PORT=1025
  export FIREBASE_SERVICE_ACCOUNT_PATH="$PWD/serviceAccountKey.json"
fi

# Use an ephemeral credential for Firebase SDK initialization. The fixture
# databases have no device tokens, so no push delivery leaves the test run.
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
node --input-type=module <<'NODE'
import { generateKeyPairSync } from "node:crypto"
import { writeFileSync } from "node:fs"

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
})
writeFileSync(process.env.FIREBASE_SERVICE_ACCOUNT_PATH, JSON.stringify({
  project_id: "trakio-tests",
  client_email: "fixture@trakio-tests.iam.gserviceaccount.com",
  private_key: privateKey,
}), { mode: 0o600, flag: "wx" })
NODE
if [[ "$legacy" == true ]]; then legacy_key="$FIREBASE_SERVICE_ACCOUNT_PATH"; fi

"${compose[@]}" up -d --wait --wait-timeout 60
postgres_address=$("${compose[@]}" port postgres 5432)
smtp_address=$("${compose[@]}" port mailpit 1025)
mailpit_address=$("${compose[@]}" port mailpit 8025)
export DB_PORT="${postgres_address##*:}" SMTP_PORT="${smtp_address##*:}"
export MAILPIT_URL="http://$mailpit_address"

node --import tsx --import ./tests/helpers/route-console-to-stderr.mjs --test "${test_files[@]}"
