#!/usr/bin/env bash
# Run on the production VM with a short-lived GHCR token on stdin.
set -euo pipefail
umask 077

stage=$1
revision=$2
expected=$3
api_image=$4
migrate_image=$5
registry_user=$6
cd "$HOME/trakio"

[[ "$revision" =~ ^[a-f0-9]{40}$ ]]
image_pattern='^ghcr\.io/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$'
[[ "$api_image" =~ $image_pattern && "$migrate_image" =~ $image_pattern ]]
test -s .env
test -s serviceAccountKey.json
IFS= read -r token

exec 9>.release-lock
flock -w 60 9
current=
if [[ -f .release-revision ]]; then
  current=$(cat .release-revision)
fi
if [[ "$current" != "$expected" ]]; then
  echo "Production changed since this release was checked. Re-run from GitHub." >&2
  exit 1
fi

compose=(docker compose --project-directory "$PWD")
if [[ "$current" == "$revision" ]] && "${compose[@]}" exec -T api node -e '
  fetch("http://127.0.0.1:8000/readyz", { signal: AbortSignal.timeout(3000) })
    .then(async response => {
      const state = await response.json()
      if (!response.ok || state.revision !== process.argv[1]) process.exitCode = 1
    })
    .catch(() => { process.exitCode = 1 })
' "$revision" </dev/null; then
  echo "$revision is already deployed and healthy."
  exit 0
fi

# The registry credential lives only in this release's temporary directory.
export DOCKER_CONFIG="$stage/docker-config"
mkdir "$DOCKER_CONFIG"
trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
printf '%s\n' "$token" | docker login ghcr.io --username "$registry_user" --password-stdin
unset token

cat > "$stage/compose.override.yml" <<EOF
services:
  api:
    image: $api_image
  migrate:
    image: $migrate_image
EOF
candidate=("${compose[@]}" -f "$stage/compose.yml" -f "$stage/compose.override.yml")
"${candidate[@]}" pull api migrate </dev/null

mkdir -p backups
backup=$(mktemp -d "backups/pre-${revision:0:12}.XXXXXXXX")
cp compose.yml "$backup/"
if [[ -f compose.override.yml ]]; then
  cp compose.override.yml "$backup/"
fi
old_container=$("${compose[@]}" ps -q api </dev/null)
if [[ -n "$old_container" ]]; then
  old_image=$(docker inspect -f '{{.Image}}' "$old_container")
  rollback="trakio-api:rollback-${backup##*.}"
  docker image tag "$old_image" "$rollback"
  printf '%s\n' "$rollback" > "$backup/api-image"
fi
"${compose[@]}" exec -T db sh -ec 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  </dev/null > "$backup/postgres.dump"
test -s "$backup/postgres.dump"
"${compose[@]}" exec -T db pg_restore --list < "$backup/postgres.dump" >/dev/null
echo "Database backup verified at $backup/postgres.dump."

# Record the revision before schema changes so even an interrupted release
# cannot be followed by an older commit. The same revision can be retried.
printf '%s\n' "$revision" > "$stage/revision"
mv "$stage/revision" .release-revision
"${candidate[@]}" run --rm --no-deps migrate </dev/null

# Persist the exact image references for subsequent Compose operations.
mv "$stage/compose.yml" compose.yml
mv "$stage/compose.override.yml" compose.override.yml
"${compose[@]}" up -d --no-deps --pull never --wait --wait-timeout 90 api </dev/null
