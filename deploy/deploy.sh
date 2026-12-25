#!/usr/bin/env bash
# Bootstrap the API on a new VM. Updates to an existing stack go through Actions.
#
#   deploy/deploy.sh             ship the API image and restart it
#   deploy/deploy.sh --migrate   also ship the builder image and run migrations
#
# Settings (environment variables):
#   DEPLOY_HOST  ssh target            (default ubuntu@130.210.66.235)
#   DEPLOY_KEY   ssh private key       (default ~/.ssh/oracle_trakio)
#   SITE         public HTTPS hostname (default <server ip>.sslip.io)
#
# Images are built here because the free 1 GB VM is too small to build them.
set -euo pipefail

HOST=${DEPLOY_HOST:-ubuntu@130.210.66.235}
KEY=${DEPLOY_KEY:-$HOME/.ssh/oracle_trakio}
IP=${HOST#*@}
SITE=${SITE:-$IP.sslip.io}
MIGRATE=false
[ "${1:-}" = "--migrate" ] && MIGRATE=true

HERE=$(cd "$(dirname "$0")" && pwd)
BACKEND=$(dirname "$HERE")
remote() { ssh -i "$KEY" -o BatchMode=yes "$HOST" "$@"; }
step() { printf '\n==> %s\n' "$*"; }

step "Waiting for the server's first-boot setup"
until remote 'test -f /var/lib/trakio-ready'; do sleep 10; done

case $(remote uname -m) in
  x86_64) PLATFORM=linux/amd64 ;;
  aarch64) PLATFORM=linux/arm64 ;;
  *) echo "Unknown server architecture" >&2; exit 1 ;;
esac

remote 'if [ -f ~/trakio/.release-revision ] ||
    [ -n "$(docker ps -aq --filter label=com.docker.compose.project=trakio --filter label=com.docker.compose.service=api)" ]; then
  echo "The Trakio API already exists. Use the deploy:production PR label to release it." >&2
  exit 1
fi'

step "Copying compose.yml and Caddyfile"
remote 'mkdir -p ~/trakio/uploads'
scp -q -i "$KEY" "$HERE/compose.yml" "$HERE/Caddyfile" "$HOST:trakio/"

# First deploy only: random database password and JWT secret, made on the
# server so they never pass through this machine.
remote "cd ~/trakio && [ -f .env ] || { umask 077; {
  echo DB_USER=trakio; echo DB_NAME=trakio
  echo DB_PASSWORD=\$(openssl rand -hex 24); echo JWT_SECRET=\$(openssl rand -hex 48)
  echo SITE=$SITE
  echo TRANSPORT_EMAIL=; echo TRANSPORT_PASSWORD=; echo GOOGLE_WEB_CLIENT_ID=
  echo R2_ACCOUNT_ID=; echo R2_ACCESS_KEY_ID=; echo R2_SECRET_ACCESS_KEY=; echo R2_BUCKET_NAME=
} > .env; echo 'Created ~/trakio/.env'; }"

missing=$(remote 'cd ~/trakio
  [ -f serviceAccountKey.json ] || echo "  serviceAccountKey.json (scp it into ~/trakio)"
  for k in TRANSPORT_EMAIL TRANSPORT_PASSWORD GOOGLE_WEB_CLIENT_ID; do
    grep -q "^$k=." .env || echo "  $k in ~/trakio/.env"
  done')
if [ -n "$missing" ]; then
  printf '\nThe server still needs:\n%s\nAdd them, then run this script again.\n' "$missing" >&2
  exit 1
fi
# Without these the API still runs; only profile photo uploads fail.
no_r2=$(remote 'cd ~/trakio
  for k in R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET_NAME; do
    grep -q "^$k=." .env || printf " %s" "$k"
  done')
[ -z "$no_r2" ] || echo "Warning: profile photos won't upload until ~/trakio/.env has:$no_r2" >&2

images=(trakio-api:latest)
step "Building trakio-api:latest for $PLATFORM"
docker buildx build --platform "$PLATFORM" -f "$HERE/Dockerfile" \
  -t trakio-api:latest --load "$BACKEND"
if $MIGRATE; then
  step "Building trakio-api:builder for $PLATFORM"
  docker buildx build --platform "$PLATFORM" -f "$HERE/Dockerfile" --target builder \
    -t trakio-api:builder --load "$BACKEND"
  images+=(trakio-api:builder)
fi

step "Uploading ${images[*]}"
docker save "${images[@]}" | gzip -1 | remote 'gunzip | docker load'

if $MIGRATE; then
  step "Running migrations"
  remote 'cd ~/trakio && docker compose up -d db && docker compose run --rm migrate'
fi

step "Starting the stack"
remote 'cd ~/trakio && docker compose up -d && docker image prune -f >/dev/null'

step "Checking https://$SITE"
for _ in $(seq 1 12); do
  if curl -fsS --max-time 10 "https://$SITE/" >/dev/null 2>&1; then
    echo "Live: https://$SITE"
    exit 0
  fi
  sleep 5
done
echo "No answer from https://$SITE yet. Check: ssh -i $KEY $HOST 'cd ~/trakio && docker compose logs --tail 50 api'" >&2
exit 1
