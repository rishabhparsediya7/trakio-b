# Deploying to the Oracle VM

The API runs on an Oracle Cloud Always Free VM as a Docker Compose stack:
Postgres 17, the API, and Caddy for HTTPS. The public address is
`https://<server ip>.sslip.io`, which the app uses as its `BASE_URL`.

| File | What it is |
| --- | --- |
| `.github/workflows/deploy-production.yml` | Tests and publishes a labeled merge, then deploys it |
| `ship-release.sh`, `activate-release.sh` | Pull the approved image digests, back up and migrate Postgres, and replace the API |
| `deploy.sh` | Bootstraps an API on a new server |
| `Dockerfile` | Server image (runs the source with tsx, Chromium for PDFs) |
| `Dockerfile.dockerignore` | Build ignore list for that Dockerfile |
| `compose.yml` | The stack on the server, in `~/trakio` |
| `Caddyfile` | HTTPS reverse proxy to the API |
| `cloud-init.sh` | First-boot setup for a new VM (firewall, swap, Docker) |

## Releasing to production

Add the `deploy:production` label to a pull request targeting `main`. You can
add it before merging or to the merged PR. A direct push to `main` has no
deploy trigger. GitHub can show skipped runs for PR events that do not qualify.

The job tests the exact merge revision with a temporary Postgres and Mailpit,
then publishes the API and migration images to GHCR. A release includes all
changes already in that revision of `main`, including earlier unlabeled merges.
Before it contacts production, the deploy job checks that the PR still has the
label. Only one production job runs at a time. It skips releases older than the
recorded production revision.

### One-time GitHub setup

Create the `deploy:production` label and a GitHub Actions environment named
`production` in the backend repository. Add these environment settings:

| Name | Type | Value |
| --- | --- | --- |
| `PRODUCTION_SSH_TARGET` | Variable | SSH destination such as `ubuntu@130.210.66.235` |
| `PRODUCTION_URL` | Variable | Public HTTPS base URL |
| `PRODUCTION_BASELINE_REVISION` | Variable | Full backend commit SHA already running, required until the first Actions deploy records a revision |
| `PRODUCTION_SSH_KEY` | Secret | Dedicated non-interactive deploy key for a VM account that can run Docker and owns `~/trakio` |
| `PRODUCTION_KNOWN_HOSTS` | Secret | Verified OpenSSH known-hosts entry for the VM, including the host key type and public key |

Install the deploy key's public half on the VM and verify the host key against
the VM through a trusted channel before saving the known-hosts entry. The
workflow uses its short-lived GitHub token for GHCR pulls. If the GHCR package
already exists, give this repository Actions access to it.

### Migration and recovery

The deploy job saves a Postgres dump, its archive listing is checked, and the
previous API image is tagged before migrations. Drizzle applies pending
migrations, then Compose starts the API from the pinned digest. The job waits
for the database-backed readiness endpoint to report the expected revision.
Backups are saved under `~/trakio/backups/` on the VM.

The server records the release revision before migrating so an interrupted
deploy cannot be followed by an older commit. Re-run the same eligible PR if a
deploy fails. An API image rollback does not undo database migrations. Check
schema compatibility before starting an older image, and treat restoring the
database as a separate recovery operation. Compose keeps the active image
digests in `compose.override.yml`. A release replaces the API service. Changes
to the running Caddy or Postgres service require a separate infrastructure step.

## On the server

```bash
ssh -i ~/.ssh/oracle_trakio ubuntu@130.210.66.235
cd ~/trakio
docker compose ps                  # what is running
docker compose logs --tail 50 api  # API logs
docker compose restart api
```

`~/trakio` holds `compose.yml`, `Caddyfile`, `.env`, `serviceAccountKey.json`
and `uploads/`. An Actions release also writes `compose.override.yml` and
`.release-revision`. The database lives in the `trakio_pgdata` Docker volume.

## Setting up a new VM

1. Create an Ubuntu 24.04 instance in a public subnet that allows TCP 22, 80
   and 443. Paste `cloud-init.sh` as its user data (Advanced options →
   Management → cloud-init script) and add your SSH public key.
2. Run `DEPLOY_HOST=ubuntu@<new ip> deploy/deploy.sh --migrate`. The first run
   creates `~/trakio/.env` with a random database password and JWT secret,
   then stops and lists what it still needs.
3. Copy the Firebase key and fill in the email and Google values:
   ```bash
   scp -i ~/.ssh/oracle_trakio serviceAccountKey.json ubuntu@<new ip>:trakio/
   ssh -i ~/.ssh/oracle_trakio ubuntu@<new ip> nano trakio/.env
   ```
   Fill in `TRANSPORT_EMAIL`, `TRANSPORT_PASSWORD`, `GOOGLE_WEB_CLIENT_ID`
   and the Cloudflare R2 values for profile photos: `R2_ACCOUNT_ID`,
   `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET_NAME`.
4. Run the same deploy command again.
5. Set `BASE_URL=https://<new ip>.sslip.io` in the app's `.env.production`
   and rebuild the APK.

## Notes

- The free Micro VM has 1 GB of RAM plus 2 GB of swap, too little to build
  images on, so `deploy.sh` builds them on your Mac for the server's CPU.
- The VM uses a reserved public IP (`trakio-ip` in Oracle), so the address
  stays the same if the VM is stopped or rebuilt: attach it to the new VM.
- Oracle may reclaim Always Free VMs that stay idle for a long time.
- Account deletion for Google Play: in the app (Profile → Delete account) or
  on the web at `https://<site>/delete-account`.
