# Trakio API

The server behind [Trakio](https://github.com/rishabhparsediya7/trakio-rn), a split-expense app with a personal money tracker built in. It handles accounts, friends, groups, splits and payments, the activity feed, encrypted chat, push and email, and personal spending with reports.

The app's README explains the product and the screens. This one is about running and changing the server.

- [Run it locally](#run-it-locally)
- [Test the backend](#test-the-backend)
- [How it is built](#how-it-is-built)
- [The balance engine](#the-balance-engine)
- [Database and migrations](#database-and-migrations)
- [Working on it](#working-on-it)

Every endpoint, and what replaced the old ones, is listed in [docs/api.md](docs/api.md). Deploying to a server with Docker is in [docs/deploy.md](docs/deploy.md).

## Run it locally

You need Node 22, Yarn and Docker.

1. `yarn install`
2. Create `.env` (git-ignored, never commit it) with the values below.
3. `yarn db:up` starts Postgres 17 in Docker (container `trakio-db`, volume `trakio-pgdata`), using the `DB_*` values from `.env`.
4. `yarn db:migrate` creates the tables. It also seeds categories and payment methods into an empty database.
5. `yarn model:fetch` downloads the small model (34 MB) that guesses categories. Without it, guesses come from keywords only.
6. `yarn dev` starts Mailpit and runs the API with nodemon on `PORT`, reloading on change. Open [the local inbox](http://127.0.0.1:8025) for signup codes, invitations, and other email.
7. Optional: `yarn seed:demo` fills **your** account (the only real account in the database, or the one you name with `--email you@example.com`) with demo friends, groups, splits, payments, personal expenses and a budget. `yarn seed:demo --reset` removes it all again. Demo users can't sign in.

| Name | What it is |
| --- | --- |
| `PORT` | Port to listen on (the app expects `8000` locally) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Postgres connection |
| `DB_SSL` | `true` or `false`. Optional: without it, SSL is on for any host except localhost |
| `JWT_SECRET` | Signs access and refresh tokens; the server refuses to start without it |
| `JWT_ACCESS_EXPIRY_SECONDS`, `JWT_REFRESH_EXPIRY_DAYS` | Token lifetimes |
| `GOOGLE_WEB_CLIENT_ID` | Verifies Google sign-in tokens |
| `RESEND_FROM_EMAIL`, `RESEND_API_KEY` | Production Resend sender and credentials. Local Mailpit needs no credentials. |
| `SMTP_HOST`, `SMTP_PORT` | Optional SMTP address and port. Defaults to `127.0.0.1:1025`. |
| `OTP_EXPIRATION_MINUTES` | How long an OTP is valid |
| `APP_INVITE_URL` | Link put in invite emails |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | Cloudflare R2 for profile and group pictures |
| `APP_TIMEZONE` | Optional. Where days and months start, `Asia/Kolkata` by default |
| `CATEGORY_MODEL` | Optional. `off` guesses categories from keywords only, without the model |

Push notifications also need `serviceAccountKey.json` (a Firebase service account) in the project root. It is git-ignored.

| Script | What it does |
| --- | --- |
| `yarn dev` | Start Mailpit and run the API with reload |
| `yarn build`, `yarn start` | Compile to `dist/` and run it |
| `yarn db:up`, `yarn db:down` | Start or stop the Docker database |
| `yarn db:generate` | Make a migration from changes in `src/db/schema` |
| `yarn db:migrate` | Apply migrations |
| `yarn db:studio` | Drizzle Studio, to browse the data |
| `yarn seed:demo` | Demo data for one account (`--email`, `--reset`) |
| `yarn lint`, `yarn format` | Prettier check or fix |

`docker compose up -d --build app` builds the API from your checkout and runs it with Postgres and Mailpit. Both local startup paths capture email in Mailpit. If you tunnel the API through ngrok, the inbox stays at [http://127.0.0.1:8025](http://127.0.0.1:8025) on your computer. Run `docker compose stop mailpit` to stop the inbox.

The production Compose stack selects Resend and uses the production sender credentials. For direct API runs, `MAIL_TRANSPORT` can select `smtp` or `resend`. If unset, the API defaults to Resend when `NODE_ENV=production` and localhost SMTP otherwise.

## Test the backend

Run these commands from the backend root after `yarn install`.

| Command | What it runs |
| --- | --- |
| `yarn test` | Type-checks the app and tests, then runs unit and integration tests. |
| `yarn test:coverage` | Runs the full suite and reports coverage across the backend TypeScript source, including files the tests never load. |
| `yarn test:unit` | Runs unit tests without Docker. |
| `yarn test:integration` | Runs the API and database suites, including real Mailpit delivery. Requires Docker Compose. |
| `yarn test:typecheck` | Type-checks the app and tests without building them. |

The integration runner starts its own PostgreSQL and Mailpit project on free loopback ports, applies migrations to temporary databases, and removes its containers and data when the run ends. It can run alongside the local app and uses a temporary Firebase credential for SDK initialization. The signup test uses the delivered OTP to verify the account. The group test checks delivery both during creation and through Add Members.

Coverage prints a summary in the terminal and writes a file-by-file report to `coverage/index.html`.

On GitHub, use **Actions → Test backend → Run workflow** after the workflow lands on `main`, or run `gh workflow run test-backend.yml`. That workflow runs tests only. The production workflow runs the same test command for eligible merges before publishing images.

## How it is built

Express 4, TypeScript (ESM), Drizzle ORM on Postgres, Socket.IO, Firebase Admin for push, Nodemailer, Puppeteer for PDF reports, Cloudflare R2 for pictures.

```
src/
  index.ts        App setup, routes, JSON dates sent as ISO strings
  socket.ts       Socket.IO: token check, 1:1 and group messages
  routes/         One router per area: auth, users, friends, group, split, expense,
                  activity, notifications, chat
  controllers/    Thin: read the request, call a service, answer
  services/       The logic. balanceService is the money engine; splitService,
                  groupService, friendService, activityService, expenseService,
                  reportService, authService, usersService, peopleService, ...
  middlewares/    authenticate (JWT), rate limits for OTP and sign-in
  utils/          http (handle, HttpError, validate, paging), money (paise helpers),
                  jwt, access checks, the quick-add text parser
  db/             Drizzle schema and migrations
  templates/      The PDF report's HTML
  notifications/templates/  Pug email templates
  views/          Account deletion web page
scripts/          Demo seed and model downloader
tests/            Unit tests, integration tests and test fixtures
docs/             api.md, deploy.md
```

- **Answers** from routes built on the shared helper are `{ success: true, data }` or `{ success: false, message }` with a 4xx status. Older routes (auth, chat keys) still have their own shapes.
- **Auth:** email and password with OTP verification, Google sign-in, short-lived access tokens with refresh tokens, and password reset by OTP. The socket connects with the access token in `auth.token`.
- **Socket events:** `send-message` / `receive-message` for 1:1 chat, `join-group` / `leave-group` and `send-group-message` / `receive-group-message` for groups. One-to-one messages are encrypted on phones; the server stores ciphertext, nonces, metadata and encrypted key backups. New backups require a user-held recovery key; legacy backups remain server-recoverable until migrated. Users upload a public key to `/api/chat/upload-key`. Someone who has never signed in has no key, and `/api/chat/get-user-keys/:id` answers 404 for them.
- **Dates:** Drizzle returns timestamps as Postgres text, which Android can't parse, so a JSON replacer in `index.ts` turns them into ISO strings in every response.

## The balance engine

All money logic lives in `services/balanceService.ts`, and every screen reads from it.

- **Balances are never stored.** They are worked out from expense shares minus payments, every time. Nothing can drift out of sync.
- **All sums are in paise.** Amounts go in and out as rupees with two decimals, but every addition is done on integers (`utils/money.ts`). Splitting a total uses the same largest-remainder rounding as the app's preview.
- **Payments are their own records** (`settlements`), not flags on an expense. A payment has an optional group and a batch id, so a settle-up across several groups can be undone in one go.
- **Simplify debts** is a per-group setting. When it's on, a group's debts are reduced with a greedy match (biggest debtor pays biggest creditor), so it needs as few payments as possible.
- **Per friend,** your balance is broken into parts: one per group, plus "just you two" for splits outside groups. Settling with no group covers all of them.
- **Settle-up takes a Postgres advisory lock** on the pair of people, so a double tap can't record the same payment twice.
- **People who haven't joined** are kept as placeholder users found by email. Direct expenses with invited contacts are provisional. Signing up claims the identity, and accepting the invitation activates its previous expenses and payments. Declined records remain in the inviter’s history.

## Database and migrations

- The schema is in `src/db/schema`. Change it there, then `yarn db:generate` and commit the generated SQL in `src/db/migrations`. Don't use `db:push` on shared databases.
- `0008_split_first` is the big one: it made payments independent of expenses and added `groups.simplify_debts`, `splitExpenseParticipants.split_value`, `activityLogs.audience` and `users.activitySeenAt`. It kept every balance the same.
- Some old columns are still in the schema but no longer used (`userBalances`, `groupBalances`, `splitExpenseParticipants.amount_paid/status/settled_at`, and others listed in `docs/api.md`). Drop them in a later migration, once production has run on this version for a while. The participant `status` field may come back for "no surprise debts" (see the app's roadmap), so check that before dropping it.

## Working on it

- **Branches:** every feature or fix starts from an up-to-date `main` on its own branch (`feat/...`, `fix/...`, `docs/...`) and goes back through a pull request.
- **Commits:** `type(scope): summary`, at most four files per commit, one change per commit.
- **Before a PR:** Run `yarn test` from the backend root.
- **Keep [docs/api.md](docs/api.md) in step** with the routes when you add or change one.

### Chat recovery PIN

The private chat key is encrypted on the device using an OPAQUE export key. The
server stores the encrypted backup and OPAQUE registration record. PINs and
chat private keys are not sent to the server. Recovery attempts are counted in
PostgreSQL across server instances. After ten attempts without a successful
recovery, a device holding the chat key must change the PIN.

Before enabling this feature, apply the database migration and configure
`CHAT_OPAQUE_SERVER_SETUP` as a persistent secret on every backend instance.
Generate it once with `npx @serenity-kit/opaque@0.8.4 create-server-setup` and
store the result in the deployment secret manager. Back it up securely.
Changing or losing it invalidates existing PIN recovery records. A trusted
device with the chat key can set a new PIN.

This uses a software OPAQUE server. Compromise of both its setup secret and
the database can enable offline PIN guessing. A six-digit PIN has limited
entropy. An independently protected hardware-backed recovery service would
be needed for stronger protection against full server compromise. Review
this threat model before production deployment.
