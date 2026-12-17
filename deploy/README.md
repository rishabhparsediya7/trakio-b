# Deploying to the Oracle VM

The API runs on an Oracle Cloud Always Free VM as a Docker Compose stack:
Postgres 17, the API, and Caddy for HTTPS. The public address is
`https://<server ip>.sslip.io`, which the app uses as its `BASE_URL`.

| File | What it is |
| --- | --- |
| `deploy.sh` | Builds the image on your Mac, uploads it, restarts the stack |
| `Dockerfile` | Server image (runs the source with tsx, Chromium for PDFs) |
| `Dockerfile.dockerignore` | Build ignore list for that Dockerfile |
| `compose.yml` | The stack on the server, in `~/trakio` |
| `Caddyfile` | HTTPS reverse proxy to the API |
| `cloud-init.sh` | First-boot setup for a new VM (firewall, swap, Docker) |

## Everyday deploy

From the backend folder, with Docker running on your Mac:

```bash
deploy/deploy.sh
```

When the change adds a database migration, run it with `--migrate` instead.
That also uploads the larger builder image, which holds drizzle-kit:

```bash
deploy/deploy.sh --migrate
```

The script ends by checking that the HTTPS address answers.

## On the server

```bash
ssh -i ~/.ssh/oracle_trakio ubuntu@130.210.66.235
cd ~/trakio
docker compose ps                  # what is running
docker compose logs --tail 50 api  # API logs
docker compose restart api
```

`~/trakio` holds `compose.yml`, `Caddyfile`, `.env`, `serviceAccountKey.json`
and `uploads/`. The database lives in the `trakio_pgdata` Docker volume.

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
