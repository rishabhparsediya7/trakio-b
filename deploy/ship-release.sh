#!/usr/bin/env bash
# Run from the trusted checkout on the Actions runner.
set -euo pipefail

: "${GITHUB_ACTOR:?}" "${GH_TOKEN:?}" "${REVISION:?}" "${API_IMAGE:?}" "${MIGRATE_IMAGE:?}"
: "${PRODUCTION_SSH_TARGET:?Set the production environment variable}"
: "${PRODUCTION_URL:?Set the production environment variable}"
: "${PRODUCTION_SSH_KEY:?Set a dedicated production Actions SSH key}"
: "${PRODUCTION_KNOWN_HOSTS:?Set the verified production SSH host key}"
[[ "$PRODUCTION_SSH_TARGET" =~ ^[a-zA-Z0-9_-]+@[a-zA-Z0-9.-]+$ ]]
[[ "$PRODUCTION_URL" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/?$ ]]
[[ "$REVISION" =~ ^[0-9a-f]{40}$ ]]

umask 077
ssh_files=$(mktemp -d)
remote_dir=
ssh_options=(-F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes
  -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=15
  -o "UserKnownHostsFile=$ssh_files/known_hosts" -i "$ssh_files/key")
remote() { ssh "${ssh_options[@]}" "$PRODUCTION_SSH_TARGET" "$@"; }
cleanup() {
  if [[ -n "$remote_dir" ]]; then
    remote "rm -rf -- '$remote_dir'" </dev/null || true
  fi
  rm -rf -- "$ssh_files"
}
trap cleanup EXIT
printf '%s\n' "$PRODUCTION_SSH_KEY" > "$ssh_files/key"
printf '%s\n' "$PRODUCTION_KNOWN_HOSTS" > "$ssh_files/known_hosts"
unset PRODUCTION_SSH_KEY

recorded=$(remote 'cd ~/trakio && if [ -f .release-revision ]; then cat .release-revision; fi')
previous=${recorded:-${PRODUCTION_BASELINE_REVISION:-}}
if [[ ! "$previous" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Set PRODUCTION_BASELINE_REVISION to the commit currently deployed on the first run." >&2
  exit 1
fi
git cat-file -e "$previous^{commit}"
if ! git merge-base --is-ancestor "$previous" "$REVISION"; then
  echo "Skipping $REVISION because production has already advanced to $previous."
  exit 0
fi

incoming=$(remote 'cd ~/trakio && mktemp -d "$PWD/.incoming.XXXXXXXX"')
[[ "$incoming" =~ ^/[a-zA-Z0-9_./-]+/trakio/\.incoming\.[a-zA-Z0-9]+$ ]]
remote_dir=$incoming
scp "${ssh_options[@]}" deploy/activate-release.sh deploy/compose.yml "$PRODUCTION_SSH_TARGET:$remote_dir/"

printf -v activate 'bash %q %q %q %q %q %q %q' \
  "$remote_dir/activate-release.sh" "$remote_dir" "$REVISION" "$recorded" \
  "$API_IMAGE" "$MIGRATE_IMAGE" "$GITHUB_ACTOR"
printf '%s\n' "$GH_TOKEN" | remote "$activate"

# Check through the public proxy as well as the container's health check.
for attempt in {1..12}; do
  if curl -fsS --max-time 8 "${PRODUCTION_URL%/}/readyz" |
    jq -e --arg revision "$REVISION" '.status == "ready" and .revision == $revision' >/dev/null; then
    echo "Production is serving $REVISION."
    exit 0
  fi
  sleep 5
done
echo "The public API did not report ready on revision $REVISION." >&2
exit 1
