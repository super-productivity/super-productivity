# SuperSync Server

A custom, high-performance synchronization server for Super Productivity.

> **Note:** This server implements a custom operation-based synchronization protocol (Event Sourcing), **not** WebDAV. It is designed specifically for the Super Productivity client's efficient sync requirements.

> **Related Documentation:**
>
> - [Authentication Architecture](./docs/authentication.md) - Auth design decisions and security features
> - [Sync Architecture Field Guide](../../docs/sync-and-op-log/sync-architecture.html) - Whole-system maintainer overview
> - [Server Architecture](./docs/architecture.md) - Server-only contracts and trust boundaries
> - [Backup & Disaster Recovery](./docs/backup-and-recovery.md) - Backup setup and recovery procedures
> - [Production Capacity](./docs/production-capacity.md) - Measured I/O limits of the hosted deployment and what they mean when you write a query

## Architecture

The server uses an **append-on-write retained operation log** backed by **PostgreSQL** (via Prisma):

1.  **Operations**: Clients upload atomic operations (Create, Update, Delete, Move).
2.  **Sequence Numbers**: The server assigns a strictly increasing per-user `server_seq` within the current sync dataset.
3.  **Synchronization**: Clients request "all operations since sequence `X`".
4.  **Full-state boundaries**: Clients can fast-forward from causal full-state operations; an optional plaintext cache supports server-side replay and restore.

### Key Design Principles

| Principle                      | Description                                                                                        |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| **Scoped server authority**    | Server owns per-user order and accepted upload results, not app-state semantics                    |
| **Two-part conflict handling** | Server detects upload conflicts; clients resolve rejections and download-side concurrency          |
| **E2E encryption support**     | Client-enforced payload encryption; routing and causal metadata stay plaintext                     |
| **Idempotent uploads**         | Durable operation-ID uniqueness is the backstop; request IDs add a five-minute process-local cache |

## Quick Start

SuperSync is in **beta**. Before choosing it, compare it with the other sync
providers in the
[sync provider comparison](https://super-productivity.com/docs/reference/sync-integration-comparison/);
Nextcloud remains a valid choice for new installs; generic WebDAV also works
but is experimental (the app lists it as "not recommended / no support").

### Prerequisites

Self-hosting is possible, but support for it is limited. There are two tested
Docker Compose stacks, each running SuperSync, PostgreSQL and Caddy: the
[single-file stack](#single-file-compose-stack) `self-host/compose.yaml`, and
`docker-compose.yml` with `deploy.sh` (below). The tested clients are the
desktop (Electron), Android and iOS apps. The `deploy.sh` stack needs:

- **An AMD64 (x86-64) Linux host.** The published image is also built for
  `linux/arm64`, but that build is not yet tested on real hardware.
- **A domain and ports 80/443.** A DNS record for your sync domain (e.g.
  `sync.example.com`) must point at the host, and ports 80 and 443 must be
  reachable from the internet and not used by another service: Caddy obtains
  and renews the TLS certificate for `DOMAIN` automatically. For a name on your
  home network or a proxy you already run, use the single-file stack: see
  [HTTPS certificates](#https-certificates) and
  [Behind your own reverse proxy](#behind-your-own-reverse-proxy).
- **An SMTP account, or none.** With `SMTP_HOST` set, sign-up is confirmed
  by an emailed verification link, and login and recovery links are emailed
  too. Without it the server is a private install: no email at all, accounts
  come from a one-time setup code and invite links (see
  [Running without SMTP](#running-without-smtp)). Never enable `TEST_MODE` to
  skip email: it exposes test routes and is rejected in production.
- Docker with the Compose plugin, `curl`, `git`, and `jq` on the deploy host.
  The image revision check requires Docker Compose support for
  `docker compose config --format json`.

### Docker (Recommended)

```bash
# 1. Clone the repo (deploy.sh runs from this checkout) and enter this directory
git clone https://github.com/super-productivity/super-productivity.git
cd super-productivity/packages/super-sync-server

# 2. Copy environment example
cp env.example .env

# 3. Configure .env — see "Required settings" below
nano .env

# 4. Deploy the stack and run database migrations
./scripts/deploy.sh
```

> **The default deploy tracks `master`.** `latest` and `master-<sha>` are built
> from `master`. Releases from `v19.2.0` on also publish `vX.Y.Z`; older
> releases have one only if it was backfilled, so check the tag exists before
> pinning. `stable` follows the newest release (from the first release after
> `v20.3.2` on) and is meant for installs that pull the image without this
> checkout; `deploy.sh` needs the checkout to match, so pin `vX.Y.Z`. `deploy.sh` runs
> `git pull --ff-only` on your checkout first and requires the image's revision
> label to match the latest commit that touched the server's image inputs there.
> To run a release, deploy from its tag:
>
> ```bash
> git fetch --tags && git checkout vX.Y.Z
> # in .env: SUPERSYNC_IMAGE=ghcr.io/super-productivity/supersync:vX.Y.Z
> ./scripts/deploy.sh
> ```
>
> Each release from the first one after `v20.3.2` on also publishes
> `supersync:vX.Y.Z-bundle` (older tags have none): the same server with the
> web app of that release at `https://<your-domain>/app/`, linked from the landing
> page. That app syncs with the server it is served from, so no server URL or CORS
> setting is needed for it. Open it via the server's public URL: the address it
> was opened from becomes the sync URL and is shared with your other devices. The
> server must be at the root of its domain, not behind a path prefix. Pin it the
> same way; there is no bundled `latest` or `stable`, so self-hosted clients only
> ever run released app code. The bundled app shares its origin with the server's
> sign-in pages, so an installed plugin can start a passkey sign-in for this server
> (your device still asks you to confirm). To keep them apart, serve the regular
> web image from another host.
>
> On a tag checkout `deploy.sh` warns that `git pull` failed; that is expected and
> leaves the checkout untouched. A `master-<sha>` pin works the same way with
> `git checkout <sha>`. The deploy scripts and compose file come from the
> checkout; migrations run from the image.
>
> Right after a push to `master` the image lags behind it: `latest` is published
> only after the server tests and the SuperSync E2E suite pass for that commit (about
> an hour), and not while they fail. `deploy.sh` then stops with "image
> revision does not match" before touching the running stack: wait for the
> [image build](https://github.com/super-productivity/super-productivity/actions/workflows/supersync-docker.yml)
> to finish and run it again.

#### Required settings

Set these in `.env` before the first deploy (`env.example` explains each one
and uses `sync.your-domain.com` as the placeholder domain):

| Setting                           | What to set                                                                                                                                                                                                                                                     |
| :-------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DOMAIN`                          | Your sync domain without protocol, e.g. `sync.example.com`. Caddy requests the certificate for it.                                                                                                                                                              |
| `PUBLIC_URL`                      | `https://` + your domain. Used in emailed links; the server refuses to start in production if it is not HTTPS.                                                                                                                                                  |
| `WEBAUTHN_RP_ID`                  | Your domain without protocol or port. Passkeys bind to it — changing it later invalidates every registered passkey.                                                                                                                                             |
| `WEBAUTHN_ORIGIN`                 | Normally the same as `PUBLIC_URL`.                                                                                                                                                                                                                              |
| `PLAINSPACE_URL`                  | Optional. Your own Plainspace as a bare `https://` origin; apps syncing with this server sign in there instead of plainspace.org.                                                                                                                               |
| `JWT_SECRET`, `POSTGRES_PASSWORD` | `openssl rand -base64 32` for `JWT_SECRET`, `openssl rand -hex 24` for `POSTGRES_PASSWORD` (it is embedded in `DATABASE_URL`, where a base64 `/` breaks parsing); both ship empty and the stack will not start without them. Keep `.env` private (`chmod 600`). |
| `SMTP_*`                          | Optional. Host, port, TLS mode, user, password and sender address of your mail provider. Leave `SMTP_HOST` unset to [run without SMTP](#running-without-smtp).                                                                                                  |
| `ALLOWED_EMAILS`                  | Only with SMTP: **set it to keep the server private**, e.g. `you@example.com` or `*@example.com`. Left empty, anyone who can reach the server may register. Without SMTP, registration is by invite only.                                                       |

Leave `CORS_ORIGINS` at its default unless you also host the web app yourself
(see [Configuration](#configuration)).

#### Running without SMTP

Leave `SMTP_HOST` unset on a new server and it sends no email: open
registration, the emailed verification, login and recovery links, and
`ALLOWED_EMAILS` are off. Instead:

1. **Owner setup.** While the server has no account, it prints a one-time setup
   code to its log at start (`docker compose logs supersync`, in the stack's
   directory), in a block headed
   `OWNER SETUP`. Open `PUBLIC_URL`, enter the code and a name, and create a
   passkey: that is the owner account. The code works once, expires after 60
   minutes and only while no account exists; restart the server for a new one.
   It is the one secret the server logs, so anyone who can read the log can
   claim an empty server. Wrong codes are logged as one summary line every 10
   minutes at most, so guessing cannot push the code out of a rotated log.
2. **Your devices.** In the app, choose **Sign in with SuperSync** with your server
   address: the server page opens in the browser, you log in with your passkey (or
   set up the owner, on the first visit) and approve the device after comparing the
   code. A token copied from the server page works as well.
3. **Other people.** In **Account Settings**, the owner creates invite links.
   Each one creates one account, expires after 7 days and can be revoked before it
   is used. The invited person picks a name and creates a passkey. Send each link
   only to its person: whoever opens it first gets the account.

Accounts on such a server have a name instead of an email address: 2–32
lowercase letters, digits, `.`, `_` or `-`, starting with a letter. It is stored
in the `email` column.

**Email accounts keep email mode.** A server with any verified email account
stays in email mode even without `SMTP_HOST`, and logs a warning at start that
emails fail until SMTP is configured again. So a lost SMTP setting never closes
your users' sign-in or hands anyone invite rights.
This is one-way: if a private install turns SMTP on for a while and someone
verifies an email account meanwhile, removing SMTP again leaves it in email mode.
Delete the email accounts (`node dist/scripts/delete-user.js <email>` in the
container) to return to a private install.

**Owner.** The account created with the setup code is the owner; only it can
create invites. Deleting it promotes nobody: the server then has no owner, logs
a warning at start, and the operator names a new one by account id:

```bash
docker compose exec supersync node dist/scripts/set-owner.js --id <account id>
```

Moving the owner ends the earlier owner's open invite links.

**Lost passkey.** There is no email to send a recovery link to, so the operator
creates one on the server and hands it over:

```bash
docker compose exec supersync node dist/scripts/passkey-recovery-link.js <name>
```

The script prints the account it matched. Check that it is the person asking.
The link opens the normal passkey recovery page, works once for 1 hour, replaces
the account's passkeys and signs out its devices. It goes to the terminal only,
never to the server log. If an account's data is lost as well, see
`scripts/recover-user.ts` in [Backup & Disaster Recovery](./docs/backup-and-recovery.md):
it rebuilds an account's data from the operation log; it does not restore access.

**Limits.** The setup code, the rate limits and passkey challenges live in one
process's memory, so run a single server instance. Rate limits count per client
IP: behind a reverse proxy other than the bundled Caddy, see **Client IP and
`TRUST_PROXY`** in [Behind your own reverse proxy](#behind-your-own-reverse-proxy).

Adding `SMTP_HOST` later switches the server to email sign-up. Set
`ALLOWED_EMAILS` too, or anyone who can reach the server may register. Name
accounts keep syncing on devices that are already signed in, but they cannot
sign in on a new device: in email mode, passkey login only accepts an email
address, and email login and recovery cannot reach them either. If people use
name accounts, stay without SMTP.

#### Deploying and upgrading

`./scripts/deploy.sh` is both the install and the upgrade command. Run it again
to update, or to apply a changed `.env` (a plain `docker compose up -d` does not
run migrations, see the upgrade note below). Your data volumes are kept. Besides
the stack above, it also starts the optional monitoring containers from
`docker-compose.monitoring.yml` whenever that file is in the checkout: Dozzle
(log viewer, read-only Docker socket) on `127.0.0.1:8080` and Uptime Kuma on
`127.0.0.1:3001`. Both listen on loopback only; reach them through an SSH
tunnel, or delete that file to skip them.

On a first install the output shows several `Error: P3018` blocks, each followed
by `Recovering ... outside Prisma migrate`. That is the automatic handling of
`CREATE INDEX CONCURRENTLY` migrations described below, not a failure; the
migration step is done when it prints `All migrations have been successfully
applied`.

After a successful deploy, `deploy.sh` prints a **Monitoring status** block.
Its warnings (for example that `health-alert.sh` is not in your crontab) are
advisory: they report on the optional alerting described in
[scripts/MONITORING-README.md](./scripts/MONITORING-README.md) and do not mean
the deploy failed.

`./scripts/deploy.sh --build` builds the image locally instead of pulling it.
That compiles the whole monorepo **on the deploy host**, beside the running
stack: expect several minutes and a peak above 1.5 GB of RAM on top of the
~2.5 GB the containers already reserve, plus a BuildKit cache that grows by
~1.4 GB per build and is never pruned for you. On a small VPS, prefer the pull,
or build elsewhere and set `SUPERSYNC_IMAGE` (passing the same `VCS_REF`, see
below). `--build` also refuses to run if the image inputs have uncommitted or
untracked changes; the error names the offending files.

`docker compose up` is not a deployment substitute: container startup migrations
are disabled by default so app restarts cannot race the deploy migrator.
`./scripts/deploy.sh` runs `prisma migrate deploy` once before replacing the app
container, then brings the stack up and verifies the health endpoint.

Leave `DATABASE_URL` unset when using the bundled Postgres service. The default
connection uses `postgres:5432`; existing installs that already set
`DATABASE_URL` with `db:5432` keep working because the Compose service exposes
`db` as a network alias.

> **Upgrade note:** because `RUN_MIGRATIONS_ON_STARTUP` defaults to `false`,
> `docker compose pull && docker compose up -d` can leave the app running
> against unapplied migrations. Use `./scripts/deploy.sh` for production
> updates, or `./scripts/deploy.sh --build` for local image builds. The server
> logs an error naming any missing migrations at startup, and logs the image
> revision in its `Server started on …` line.

`deploy.sh` verifies that the pulled/built `supersync` image has an
`org.opencontainers.image.revision` label matching the latest commit that
affects the SuperSync image inputs. This prevents host deploy scripts from
running migrations against a stale image, without requiring a new image for
unrelated repo commits. If you publish custom images, pass the same source
revision as `VCS_REF` during the Docker build or set
`SUPERSYNC_SKIP_IMAGE_REVISION_CHECK=true` only for a deliberate manual
override.

Some migrations use `CREATE INDEX CONCURRENTLY`, which can block on long-running
transactions on a busy database. Run deploys off-hours when applying schema
changes, and raise `MIGRATION_TIMEOUT` (seconds, default `900`) if a large
table requires more time. Exit code `124` from `deploy.sh` means the migration
timed out — re-run after the blocking transaction clears. A lock-bounded
reloption migration (one that sets its own short `lock_timeout`, such as the
`operations_entity_ids_gin` one) instead fails fast rather than queueing
traffic, and is retried natively a bounded number of times. If every
attempt times out it is left rolled back — clear the blocking transaction and
re-run the deploy.

If a deploy was interrupted after Prisma recorded a migration as failed, later
deploys can stop with `P3009`. Prisma can also stop migrations with `P3018`
when they contain `CREATE/DROP INDEX CONCURRENTLY` statements, which cannot run
in one transaction block. `scripts/migrate-deploy.sh` handles the safe
drop-then-create concurrent-index case generically: it resolves the failed row
when needed, applies the migration SQL outside Prisma migrate, marks the
migration applied, and retries `migrate deploy`. It also retries any
lock-bounded reloption migration natively — recognized by its shape, never by
name; all other failed migration shapes stop for manual review.

An application rollback does not require changing this index setting. If
measured insert latency regresses after this rollout, restore PostgreSQL's
default in a separately approved database change:

```bash
printf '%s\n' \
  'BEGIN;' \
  "SET LOCAL lock_timeout = '1s';" \
  'ALTER INDEX "operations_entity_ids_gin" RESET (fastupdate);' \
  'COMMIT;' | npx prisma db execute --schema prisma/schema.prisma --stdin
```

> **Existing databases created before the `0_init` baseline:** the migration
> chain now begins with a `0_init` baseline that creates the base tables, so a
> brand-new database can be initialized from migrations alone. A database whose
> schema predates this baseline must tell Prisma which migrations its schema
> already reflects **before the next deploy**, or `migrate deploy` tries to
> recreate existing objects and fails (`relation "users" already exists`, or
> `P3005 The database schema is not empty`). This also applies to the unattended
> deploy paths (the Helm `migrate-db` initContainer and the Docker
> `RUN_MIGRATIONS_ON_STARTUP=true` startup), which fail loudly until baselined.
>
> - **Database with prior Prisma migration history** (the pre-`0_init`
>   migrations are recorded in `_prisma_migrations`): mark only the baseline as
>   applied.
>
>   ```bash
>   npx prisma migrate resolve --applied 0_init
>   ```
>
> - **Database created with `prisma db push`** (no migration history): its
>   logical schema already matches the latest `schema.prisma`, but `db push`
>   cannot represent storage reloptions — neither the
>   `operations_entity_ids_gin` fastupdate setting nor the `operations`
>   autovacuum factors. Apply that database-only state and drain the old pending
>   list before baselining the whole chain, or the loop below marks those two
>   reloption migrations applied on a database that never received them. (This
>   closes the reloption gap only — the partial indexes in `20260512000000`,
>   `20260514000000` and `20260514000002` are equally unrepresentable in
>   `db push` and remain a known gap, tracked with `schema.prisma`'s partial
>   index notes.) Each explicit transaction keeps `SET LOCAL` scoped to its
>   statement; if a lock timeout fires, retry off-hours. The autovacuum `ALTER`
>   takes only `SHARE UPDATE EXCLUSIVE` so it never blocks app traffic, but SUE
>   does conflict with itself, so it is bounded too rather than left to wait
>   behind a running `VACUUM` with no feedback.
>
>   ```bash
>   (
>     set -e
>     printf '%s\n' \
>       'BEGIN;' \
>       "SET LOCAL lock_timeout = '1s';" \
>       'ALTER INDEX "operations_entity_ids_gin" SET (fastupdate = off);' \
>       'COMMIT;' | npx prisma db execute --schema prisma/schema.prisma --stdin
>     printf '%s\n' \
>       'BEGIN;' \
>       "SET LOCAL lock_timeout = '5s';" \
>       'ALTER TABLE "operations" SET (autovacuum_vacuum_insert_scale_factor = 0.02);' \
>       'COMMIT;' | npx prisma db execute --schema prisma/schema.prisma --stdin
>     printf '%s\n' \
>       'BEGIN;' \
>       "SET LOCAL statement_timeout = '300s';" \
>       "SELECT gin_clean_pending_list('operations_entity_ids_gin');" \
>       'COMMIT;' | npx prisma db execute --schema prisma/schema.prisma --stdin
>     for m in prisma/migrations/*/; do
>       npx prisma migrate resolve --applied "$(basename "$m")"
>     done
>   )
>   ```
>
> Fresh databases need none of this — `migrate deploy` applies `0_init` and the
> rest of the chain automatically.

For local `prisma migrate dev` shadow databases, apply migrations containing
`CREATE INDEX CONCURRENTLY` through `prisma db execute` outside the transaction
and then mark the migration applied, mirroring the production deploy workaround.

If `DATABASE_URL` points to an external PostgreSQL server, set
`POSTGRES_SERVICE=` to the empty value. `deploy.sh` then starts only the
app/proxy services with compose dependencies disabled so the bundled Postgres
container is not required. Prisma migrations still run against the configured
`DATABASE_URL`.

**PostgreSQL 16 or newer is the supported version**, and it is what CI and
production run (the bundled compose image is `postgres:16-alpine`). PostgreSQL
14 and 15 still work and still receive every migration — `migrate-deploy.sh`
warns and continues — they are simply not covered by the test suite.

**PostgreSQL 14 on a Linux host is the hard floor**, and it is enforced by the
connection rather than documented: the migration pipeline sets
`client_connection_check_interval` on its connections so an abandoned
`CREATE INDEX CONCURRENTLY` cancels itself instead of holding the table lock. An
older or non-Linux server rejects that startup option with a FATAL
`unrecognized configuration parameter` error on every migration connection, so
nothing is ever applied. That also covers the chain's own PG13 requirement —
migration `20260828000003` sets `autovacuum_vacuum_insert_scale_factor`, and on
an older server the resulting `22023` would match no recovery gate in the
script, leaving the migration failed and every later deploy dying on `P3009`.

### Payload byte backfill

Backfilling is optional for startup: the incremental storage counter keeps
working without it. But while a user still has legacy rows with
`payload_bytes = 0`, exact quota reconciles for that user are deferred (the
server refuses to overwrite the exact counter with an approximate sum), so run
the backfill if you want reconciliation to work for legacy accounts.

Run the backfill to completion:

```bash
npm run migrate-payload-bytes
```

In a source checkout before `npm run build`, use:

```bash
npm run migrate-payload-bytes:dev
```

### Single-file Compose stack

[`self-host/compose.yaml`](./self-host/compose.yaml) runs SuperSync, PostgreSQL
and Caddy from one file, without a checkout, `.env` or `deploy.sh`:

```bash
mkdir supersync && cd supersync
curl -fsSLO https://raw.githubusercontent.com/super-productivity/super-productivity/master/packages/super-sync-server/self-host/compose.yaml
SUPERSYNC_DOMAIN=sync.example.com docker compose up -d
```

Without `SUPERSYNC_DOMAIN` it answers on `https://localhost` only. It needs Docker
Compose v2 (tested with 5.7.1) and a 64-bit host (amd64 or arm64; 32-bit
Raspberry Pi OS is not supported). HTTPS is always on (see
[HTTPS certificates](#https-certificates)). Without `SMTP_*` it is a private
install: the log prints a one-time owner setup code and the owner invites
everyone else (see [Running without SMTP](#running-without-smtp)); set `SMTP_*`
for email sign-up instead, together with `ALLOWED_EMAILS`, or anyone who can
reach the server may register. Everything else has a default:

- **Secrets are generated on first start.** A one-shot `secrets` service writes
  the PostgreSQL password into the `db-secrets` volume (separate copies readable
  only by PostgreSQL and by SuperSync); the server reads it via
  `DATABASE_PASSWORD_FILE` and generates its JWT key into `supersync-data`
  (`jwt-secret`, mode 0600) because the stack sets `JWT_SECRET_AUTOGENERATE=true`.
  Both survive restarts and `docker compose down`/`up`; `down -v` deletes them
  with the data. Back up all volumes together: if `db-secrets` is lost while the
  database exists, the `secrets` service stops with an explanation instead of
  generating a password that would not match.
- **Passkeys follow the domain.** `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` default
  to the host and origin of `PUBLIC_URL` (`https://` + `SUPERSYNC_DOMAIN`).
- **Migrations run on start** (`RUN_MIGRATIONS_ON_STARTUP=true`).
- **No fixed names.** Containers, volumes and the network are prefixed with the
  Compose project (the directory name), so stacks in different directories do
  not collide. Change the published ports with `SUPERSYNC_HTTP_PORT` /
  `SUPERSYNC_HTTPS_PORT`; on a port other than 443 also set `PUBLIC_URL`
  (e.g. `https://sync.example.com:8443`).
- **Sized for a 2 GB host.** Memory limits: SuperSync 384m
  (`SUPERSYNC_MEM_LIMIT`, heap `SUPERSYNC_MAX_OLD_SPACE_MB`), PostgreSQL 256m
  (`POSTGRES_MEM_LIMIT`), Caddy 128m (`CADDY_MEM_LIMIT`).

`SMTP_*`, `ALLOWED_EMAILS`, `CORS_ORIGINS`, `TRUST_PROXY`, `JWT_SECRET` and the
`WEBAUTHN_*` settings are passed through when set (in the shell or a `.env` next
to the file). This stack is independent of `docker-compose.yml` above; it does
not adopt an existing deployment's volumes.

`SUPERSYNC_IMAGE` pins a release, set before the first start (never move an
existing install from `latest` to an older release). This file needs the first
release after `v20.3.2` or later: older `vX.Y.Z` images lack
`DATABASE_PASSWORD_FILE` and `JWT_SECRET_AUTOGENERATE` support and fail to start.

The database password is not in the container's environment, so wrap admin
commands (see [Scripts](#scripts)) in `scripts/with-db-password.sh`:

```bash
docker compose exec supersync sh scripts/with-db-password.sh npx prisma migrate status
```

#### Plainspace for collaboration

The same file can run [Plainspace](https://github.com/super-productivity/plainspace),
the shared task lists behind "Collaborate on Plainspace" in the app. It is off
by default. Add to the `.env` next to `compose.yaml` and run
`docker compose up -d` again:

```bash
COMPOSE_PROFILES=plainspace
PLAINSPACE_DOMAIN=team.example.com
PLAINSPACE_SMTP_HOST=mail.example.com
PLAINSPACE_SMTP_USER=noreply@example.com
PLAINSPACE_SMTP_PASS=...
PLAINSPACE_SMTP_FROM=noreply@example.com
```

- **A public name.** `PLAINSPACE_DOMAIN` must be lowercase, differ from `SUPERSYNC_DOMAIN`,
  resolve to this host and be reachable on ports 80 and 443: Plainspace always
  gets a Let's Encrypt certificate, because invitation links are opened from
  other networks. `tls-setup` stops with an explanation otherwise.
- **SMTP is required.** Plainspace sends invitations and sign-in links by email.
  Each `PLAINSPACE_SMTP_*` setting (`HOST`, `PORT`, `SECURE`, `USER`, `PASS`,
  `FROM`) falls back to the matching `SMTP_*`. Use the `PLAINSPACE_` names to
  keep SuperSync a private install: any `SMTP_HOST` switches SuperSync to email
  sign-up. `PLAINSPACE_CONTACT_EMAIL` defaults to the sender address.
- **Keys are generated on first start.** Plainspace creates the two keys that
  encrypt stored email addresses and its Web Push key pair in the
  `plainspace-keys` volume; its database password sits next to SuperSync's in
  `db-secrets`. Losing `plainspace-keys` makes every stored address unreadable;
  back up both volumes with the others. Missing settings stop
  `docker compose up` with an explanation from the `secrets` service. If the
  keys are missing while Plainspace's database exists, Plainspace refuses to
  start and restarts until they are restored; the reason is in
  `docker compose logs plainspace`.
- **The app finds it.** SuperSync advertises `https://PLAINSPACE_DOMAIN` at
  `GET /api/server-info`, so an app syncing with this server signs in to this
  Plainspace instead of plainspace.org when the user starts collaborating.
  The app also asks at startup and remembers the answer, so while the server
  can't be reached it uses the address it last received. The stack refuses to
  start when `PLAINSPACE_DOMAIN` is set without `COMPOSE_PROFILES=plainspace`
  (even with `--profile`), so to turn Plainspace off, clear both.
- **Own database and memory.** Plainspace gets its own PostgreSQL
  (`plainspace-postgres`, 192m, `PLAINSPACE_POSTGRES_MEM_LIMIT`); the app is
  limited to 512m (`PLAINSPACE_MEM_LIMIT`).
- **A pinned image.** The file pins a tested Plainspace release, so `docker
compose pull` only updates Plainspace when this file does. `PLAINSPACE_IMAGE`
  overrides it.

Behind your own reverse proxy, Plainspace listens on `127.0.0.1:3000`
(`PLAINSPACE_BIND`, `PLAINSPACE_PORT`); proxy `PLAINSPACE_DOMAIN` to it.

#### HTTPS certificates

The stack picks the certificate from `SUPERSYNC_DOMAIN` (the one-shot
`tls-setup` service) and Caddy logs the choice (`docker compose logs caddy`):

- **A public domain** (`sync.example.com`) gets a Let's Encrypt certificate. Point
  its DNS at the server and make ports 80 and 443 reachable from the internet.
  Nothing else to do on the clients.
- **A home-network name or an IP address** gets a certificate from the server's
  own certificate authority, created on first start. This applies
  to IPv4 addresses, names without a dot (`nas`), and names ending in `.local`,
  `.lan`, `.home`, `.home.arpa`, `.internal`, `.intranet`, `.private`, `.corp`,
  `.localdomain`, `.localhost`, `.alt`, `.test`, `.example` or `.invalid`, none
  of which can get a public certificate. Every device that syncs must trust the
  root certificate once. IPv6 addresses are not supported; use a name.

If a public-looking name is not reachable from the internet (split DNS, VPN-only
hosts such as Tailscale's `*.ts.net`, router names such as `fritz.box`), Let's
Encrypt cannot verify it. Set `SUPERSYNC_TLS=internal` to use the own
certificate authority instead.

**Trusting the root certificate.** Open `http://<SUPERSYNC_DOMAIN>/ca` on each
device. The page offers `supersync-ca.crt` and shows its SHA-256 fingerprint. It is served
over plain HTTP on purpose: until the root is trusted, HTTPS authenticates
nothing either, and HTTP lets a phone fetch the file without a certificate
warning. Because the page is unprotected, compare the fingerprint your device
shows with the one in `docker compose logs caddy` before you trust it. Then:

| Platform                         | Steps                                                                                                                                                                                                                             |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Android                          | Settings → Security → Encryption & credentials → Install a certificate → CA certificate, pick the file (names vary by vendor). The app trusts user-installed CAs (#2855).                                                         |
| iPhone, iPad                     | Open the page in Safari and allow the download → Settings → Profile Downloaded → Install → Settings → General → About → Certificate Trust Settings → turn it on.                                                                  |
| macOS                            | Open the file (Keychain Access adds it), double-click it, Trust → "When using this certificate" → Always Trust.                                                                                                                   |
| Windows                          | Open the file → Install Certificate → Current User → Place all certificates in "Trusted Root Certification Authorities".                                                                                                          |
| Linux: Chrome, Chromium, the app | `certutil -d sql:$HOME/.pki/nssdb -A -t C,, -n SuperSync -i supersync-ca.crt` (from `libnss3-tools`). These ignore the system store.                                                                                              |
| Linux: other programs            | Debian/Ubuntu: copy to `/usr/local/share/ca-certificates/supersync-ca.crt`, run `sudo update-ca-certificates`. Fedora: `/etc/pki/ca-trust/source/anchors/` and `sudo update-ca-trust`. Firefox: Settings → Certificates → Import. |

The desktop app also accepts a certificate error for the SuperSync URL saved in
its sync settings (#11097), so it syncs without this step, but the server's
sign-in pages open in your browser and still need it.

**Passkeys** need a trusted certificate: browsers do not offer them on a page
with a certificate warning. They also need a name, because browsers never accept
an IP address as a passkey domain. Use a hostname from your router's DNS: with an
IP address only email sign-in is left, which needs SMTP, and many Android versions
do not resolve `.local` names in apps. Passkeys are bound to `SUPERSYNC_DOMAIN`;
changing it later makes existing ones unusable.

**The root is valid only for `SUPERSYNC_DOMAIN`.** It carries X.509 name
constraints, so Chrome, Chromium, the desktop app and OpenSSL-based tools reject
any certificate it signs for another name. Some clients ignore such limits
(Java-based TLS does, and Android's is related), so still keep the `caddy-data`
volume and its backups private: they hold the root's key.

**The root stays the same** across restarts and `docker compose down`/`up`: it
lives in the `caddy-data` volume (valid 10 years; Caddy renews the server
certificates by itself). Changing `SUPERSYNC_DOMAIN` creates a new root, and
`down -v` deletes it; either way every device must trust the new one. A stack
that already uses a root Caddy created on its own (without name constraints)
keeps it, so trusted devices keep working.

On ports other than 80/443, add the port to the page's address
(`http://nas.lan:8080/ca`). After the first HTTPS visit, browsers switch that
address to HTTPS on the same port (the server sends HSTS), which fails; use `https://nas.lan:8443/ca`
then.

#### Behind your own reverse proxy

If ports 80/443 already belong to a proxy you run (nginx, Nginx Proxy Manager,
Traefik, Caddy, HAProxy), leave out the bundled Caddy with
[`self-host/compose.own-proxy.yaml`](./self-host/compose.own-proxy.yaml). Put
both files in one directory and add a `.env` next to them:

```bash
COMPOSE_FILE=compose.yaml:compose.own-proxy.yaml
PUBLIC_URL=https://sync.example.com
```

`PUBLIC_URL` is required: it is the address your proxy serves, and passkeys are
bound to its host name. SuperSync then listens in plain HTTP on
`127.0.0.1:1900` only (change the port with `SUPERSYNC_PORT`). Your proxy
handles HTTPS. If you used the bundled Caddy before, remove it once with
`docker compose rm -sf caddy`.

A proxy in a container reaches `127.0.0.1:1900` only with host networking.
Otherwise add SuperSync to the proxy's Docker network with one more file, e.g.
`proxy-network.yaml`, appended to `COMPOSE_FILE`:

```yaml
services:
  supersync:
    ports: !reset []
    networks: [internal, proxy]
networks:
  proxy:
    name: npm_default # your proxy's network (docker network ls)
    external: true
```

The upstream is then `<directory>-supersync-1:1900`, the container's name.
Don't use `supersync:1900`: on a shared network that name can belong to another
stack. The [Traefik recipe](./self-host/proxies/traefik.compose.yaml) does the
same and adds the labels.

**Your proxy must keep query strings and the `Referer` header out of its
logs.** Released apps open the live-update WebSocket as
`/api/sync/ws?token=<JWT>`, and that token gives full sync access until
it is revoked ("Sign out other devices" in the app). Until every app in use
sends a short-lived ticket there instead (#12471), these tokens keep arriving in
URLs. Most proxies log the full URL by default (nginx's
`combined` format, Nginx Proxy Manager, HAProxy's `httplog`, Traefik's access
log once turned on), so a default setup writes these tokens to disk. The
bundled Caddy has always replaced the query string in its logs (#8343).

Tested recipes, in [`self-host/proxies/`](./self-host/proxies/):

| Proxy                                                             | Keeps tokens out of logs with                                                                                                                                                                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [nginx](./self-host/proxies/nginx-supersync.conf) (1.18 or newer) | A `log_format` with `$uri` (path without query) instead of `$request`, and no `$http_referer`. `error_log … crit` on `location = /api/sync/ws`: otherwise nginx's error log quotes the whole URL when the server is down. |
| [Traefik](./self-host/proxies/traefik.compose.yaml) (labels)      | `--accesslog.fields.names.RequestPath=drop` and `--accesslog.fields.headers.defaultmode=drop`. Traefik has no field for the path without the query, so the path is dropped too.                                           |
| [Caddy](./self-host/proxies/Caddyfile)                            | `format filter` with `request>uri regexp "[?].*$" "?REDACTED"` and `request>headers>Referer delete`, in the site's `log` and in the global `log default` (proxy errors).                                                  |
| [HAProxy](./self-host/proxies/haproxy.cfg)                        | A `log-format` with `%HM %HPO %HV` (path without query) instead of `%r`, and no captured headers.                                                                                                                         |

Each recipe also:

- **proxies WebSocket upgrades** on `/api/sync/ws` (nginx needs the
  `Upgrade`/`Connection` headers; the others do it by themselves);
- **waits 85 seconds for a response**, as the bundled Caddy does: snapshots and
  large imports can take over a minute, and nginx's default of 60 seconds ends
  them in a 504. Open WebSockets get a ping every 30 seconds;
- **lets 20 MB requests through**, the server's limit (nginx:
  `client_max_body_size 20m`; Traefik stops reading a request after 60 seconds,
  see its recipe for slow upload links);
- **overwrites `X-Forwarded-For`** with the connecting address instead of
  appending to it. The server takes the client IP for its rate limits from this
  header.

The server sends its own security headers (Content-Security-Policy with
`frame-ancestors 'none'`, HSTS, `X-Content-Type-Options: nosniff`,
`Referrer-Policy: no-referrer`), so the proxy doesn't need to add any.

**Nginx Proxy Manager** (tested with 2.17) logs every proxy host with the full
URL and the `Referer`, and appends to `X-Forwarded-For`. Create the proxy host
with _Websockets Support_ on, and put this in its _Advanced_ tab. It replaces
the host's default `location /`, so an _Access List_ set on the host no longer
applies. NPM's own 90-second read timeout and 2000 MB body limit already fit.

```nginx
access_log off;
proxy_set_header Host $host;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto $scheme;

location / {
    proxy_pass $forward_scheme://$server:$port;
}

location = /api/sync/ws {
    proxy_pass $forward_scheme://$server:$port;
    error_log /data/logs/supersync-ws_error.log crit;
}
```

The `error_log` line keeps the WebSocket URL out of NPM's per-host error log,
which would otherwise record it whenever SuperSync is down.

**Client IP and `TRUST_PROXY`.** The server trusts `X-Forwarded-For` only
from loopback and private addresses by default (`TRUST_PROXY`). That covers a
proxy on the same host, which reaches SuperSync through Docker's bridge, and a
proxy container on a shared Docker network. Things to check:

- **Something in front of your proxy** (Cloudflare Tunnel, a CDN, a second
  proxy): your proxy then sees that hop's address for every request, and all
  users share one rate-limit budget, sign-in included. Tell your proxy to trust
  that hop, and only that hop: nginx `set_real_ip_from <hop>` with
  `real_ip_header X-Forwarded-For`, Caddy `trusted_proxies`, Traefik
  `forwardedHeaders.trustedIPs`. Caddy and Traefik then pass the hop's address
  on too, so add it to `TRUST_PROXY` if it isn't a private address. Trusting
  all private ranges in your proxy lets any device on your network choose its
  own address.
- **A shared Docker network:** every container on it can reach SuperSync
  directly and set `X-Forwarded-For`. If you run containers there that you
  don't trust, give the proxy a fixed address and set `TRUST_PROXY` to it.
- **A proxy on another machine:** set `SUPERSYNC_BIND` to this host's address
  on the link to it and `TRUST_PROXY` to the proxy's address. Otherwise any
  device on your network can reach SuperSync and choose its own IP. Plain HTTP,
  tokens included, crosses that link, and Docker's published ports bypass host
  firewalls such as ufw, so keep it to a network you trust. A proxy on a
  Tailscale (CGNAT `100.64.0.0/10`) address needs `TRUST_PROXY` set to it.
- **Docker Engine older than 28.0 on Linux:** a machine on the same network
  segment can route to the container's own address and reach port 1900
  directly, whatever `SUPERSYNC_BIND` says
  ([Docker's 28.0 networking changes](https://www.docker.com/blog/docker-engine-28-hardening-container-networking-by-default/)).
  Update Docker.

### Manual Setup (Development)

```bash
# Install dependencies
npm install

# Generate Prisma Client
npx prisma generate

# Set up .env
cp env.example .env
# Edit .env: point DATABASE_URL at your PostgreSQL instance and set JWT_SECRET —
# it ships empty and the server refuses to start without it (POSTGRES_PASSWORD
# is only read by the Docker Compose stack)

# Push schema to DB
npx prisma db push

# Start the server
npm run dev

# Or build and run
npm run build
npm start
```

## Configuration

All configuration is done via environment variables.

| Variable                                | Default                                              | Description                                                                                                                                                                                                                  |
| :-------------------------------------- | :--------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                                  | `1900`                                               | Server port                                                                                                                                                                                                                  |
| `HOST`                                  | `0.0.0.0`                                            | Server bind address. Use `::` for IPv6-only deployments.                                                                                                                                                                     |
| `DATABASE_URL`                          | -                                                    | PostgreSQL connection string (e.g. `postgresql://user:pass@localhost:5432/db`)                                                                                                                                               |
| `JWT_SECRET`                            | -                                                    | **Required** unless `JWT_SECRET_AUTOGENERATE=true`. Secret for signing JWTs (min 32 chars)                                                                                                                                   |
| `JWT_SECRET_AUTOGENERATE`               | `false`                                              | `true`: when `JWT_SECRET` is unset, use `$DATA_DIR/jwt-secret`, creating it (mode 0600) on first start. Needs a persistent `DATA_DIR`; single instance only (see [JWT secret](#jwt-secret)).                                 |
| `DATABASE_PASSWORD_FILE`                | -                                                    | File holding the database password, inserted into a `DATABASE_URL` that has none. A password already in `DATABASE_URL` wins.                                                                                                 |
| `PUBLIC_URL`                            | -                                                    | **Required.** Public URL used for email links (e.g. `https://sync.example.com`). Must be `https://` in production.                                                                                                           |
| `CORS_ORIGINS`                          | `https://app.super-productivity.com`                 | Allowed browser origins, comma-separated. The desktop and mobile apps need no entry. Add the exact origin (e.g. `https://sp.example.com`) only if you host the web app separately. `*` is rejected at startup in production. |
| `TRUST_PROXY`                           | `loopback,uniquelocal`                               | Peers whose `X-Forwarded-*` headers are trusted: proxy-addr keywords, IPs or CIDR ranges. Add e.g. `100.64.0.0/10` for a Tailscale proxy.                                                                                    |
| `SMTP_HOST`                             | -                                                    | SMTP server for verification, login and recovery emails. Unset: no email; owner setup code and invite links instead ([Running without SMTP](#running-without-smtp)).                                                         |
| `WEBAUTHN_RP_ID`                        | host of `PUBLIC_URL`, else `localhost`               | Your domain, without protocol or port. Passkeys bind to this — changing it invalidates every registered credential.                                                                                                          |
| `WEBAUTHN_ORIGIN`                       | origin of `PUBLIC_URL`, else `http://localhost:1900` | Where users reach the auth UI, with protocol.                                                                                                                                                                                |
| `WEBAUTHN_RP_NAME`                      | value of `WEBAUTHN_RP_ID`                            | Name shown in your users' OS passkey prompt.                                                                                                                                                                                 |
| `ALLOWED_EMAILS`                        | - (anyone may register)                              | With SMTP: comma-separated exact addresses and/or `*@domain` rules. **Set it for a private install**; empty means open public registration.                                                                                  |
| `UNDELIVERABLE_EMAIL_DOMAINS`           | -                                                    | With SMTP: comma-separated mail domains that reject this server's emails, e.g. `outlook.com`. New accounts there are refused with an explanation. Unset it once delivery works again.                                        |
| `SUPERSYNC_DEFAULT_STORAGE_QUOTA_BYTES` | `104857600` (100 MB)                                 | Quota for accounts created from now on. Existing accounts keep the value stored on their row.                                                                                                                                |
| `SUPERSYNC_PUBLIC_DIR`                  | the package's `public/` directory                    | Writable directory served at `/` instead of the package's `public/` (relative paths resolve against cwd, created if missing). Must contain a copy of the shipped `public/` contents, refreshed on every start or upgrade.    |
| `CAPTURE_OAUTH_CLIENTS`                 | Claude and Claude Code                               | JSON array of `{ "clientId": "https://…", "name": "…", "redirectUris": ["https://…"] }`; replaces the pinned OAuth client allowlist. No dynamic registration or URL fetching.                                                |
| `CAPTURE_CONNECTOR_ENABLED`             | `false`                                              | Agent task capture: the `/mcp` endpoint and `/api/capture`. Single instance only (in-process retry window and per-grant limit).                                                                                              |
| `CAPTURE_REVIEW_EMAIL`                  | -                                                    | With `CAPTURE_REVIEW_CODE`: the one verified account the reviewer code connects to. Set both or neither. See [Capture OAuth](#capture-oauth).                                                                                |
| `CAPTURE_REVIEW_CODE`                   | -                                                    | Reusable consent-page code for connector directory reviewers: 20–32 letters, digits or dashes. Only for `CAPTURE_REVIEW_EMAIL`, only while that account has capture switched on. Unset it after review.                      |

`SUPERSYNC_PUBLIC_DIR` replaces the whole directory served at `/`, not only the place
generated pages are written. It must hold a copy of the shipped `public/` contents
(styles, scripts, and `app/` when bundled), refreshed on every start or upgrade — the way
the Helm chart's `copy-public` init container does it. Generated legal pages are written
there too. The natural `<DATA_DIR>/public` layout works; startup refuses if the directory
is `DATA_DIR` itself or a parent of it, because `DATA_DIR` can contain `jwt-secret` and is
served unauthenticated at `/`.

### Legal pages

**The image ships no Terms of Service, and serves no privacy policy until you identify
yourself as the data controller.** This is deliberate: our own documents name German law,
a Leipzig venue and our contact address, and publishing them under your domain would be a
false legal statement made in your name.

Set **all five** of these to publish `/privacy.html` and show the registration consent
notice. Set none and the legal pages are simply not served. A partial set is a startup
error, not a silent fallback.

| Variable                  | Description                                  |
| :------------------------ | :------------------------------------------- |
| `PRIVACY_CONTACT_NAME`    | Controller name (person or company)          |
| `PRIVACY_ADDRESS_STREET`  | Street address                               |
| `PRIVACY_ADDRESS_CITY`    | Postcode and city                            |
| `PRIVACY_ADDRESS_COUNTRY` | Country                                      |
| `PRIVACY_CONTACT_EMAIL`   | Contact address for data-protection requests |

`PRIVACY_DATA_REGION` is separate from the five: set it to `EU` (or `EEA`) to show the
"Data hosted in EU" badge on the landing page. Any other value shows no badge, because an
EU flag above "hosted in the US" is the kind of false claim these pages exist to avoid.

Two optional sections are omitted from the policy entirely when unset:
`PRIVACY_HOSTING_PROVIDER` (your hosting provider, if a third party processes data on your
behalf) and `PRIVACY_SUPERVISORY_AUTHORITY` (the authority competent for you — without it
the policy points users to the authority for their own residence).

To publish your own Terms of Service, put the HTML at `<DATA_DIR>/legal/terms.html`; it is
copied to `/terms.html` at startup and linked from the consent notice. With the bundled
compose file that means bind-mounting it — see the commented example in
`docker-compose.yml`. Deployments driven by `scripts/deploy.sh` can instead set
`SUPERSYNC_INSTALL_REPO_TERMS=true` in `.env` to sync `legal/terms.html` from the git
checkout into the data volume on every deploy — do that only if the file in your checkout
is genuinely yours. The shipped template is a starting point, not legal advice: review
every section against how you actually operate before publishing it.

## API Endpoints

### Authentication

Production account creation and login use passkeys or emailed magic links; there
is no production password-based `/api/register` or `/api/login` endpoint. Without
SMTP, the registration, magic-link and recovery-request endpoints answer 403 and
accounts come from `/api/setup/*` and `/api/invites*`.

| Endpoint group             | Purpose                                                           |
| -------------------------- | ----------------------------------------------------------------- |
| `/api/register/passkey/*`  | Start and verify passkey registration                             |
| `/api/register/magic-link` | Register an email-only account                                    |
| `/api/verify-email`        | Activate an account and, for passkey signup, its bound credential |
| `/api/login/passkey/*`     | Start and verify passkey authentication                           |
| `/api/login/magic-link*`   | Request and consume a one-time login link                         |
| `/api/recover/passkey*`    | Replace a passkey after email-token recovery                      |
| `/api/replace-token`       | Revoke all earlier JWTs and return a replacement                  |
| `/api/connect/requests*`   | Sign in a new device through the browser                          |
| `/api/setup/*`             | Without SMTP: create the owner account with the setup code        |
| `/api/invites*`            | Without SMTP: owner's invite links, and sign-up with one          |

See [Authentication Architecture](./docs/authentication.md) for lifecycle and
security boundaries. Executable routes and schemas live in
[`src/api.ts`](./src/api.ts), with token behavior in
[`src/auth.ts`](./src/auth.ts) and WebAuthn behavior in
[`src/passkey.ts`](./src/passkey.ts).

### Synchronization

All HTTP sync endpoints require bearer authentication:
`Authorization: Bearer <jwt-token>`. The WebSocket endpoint takes a 30-second,
single-use ticket from `POST /api/sync/ws-ticket` as its `ticket` query
parameter, so current clients never put the JWT in a URL. Released clients send
the JWT itself as `token`, which is still accepted; keep query strings out of
your proxy's logs for them ([details](./docs/authentication.md#websocket-token-transport)).

#### 1. Upload Operations

Send new changes to the server.

```http
POST /api/sync/ops
```

#### 2. Download Operations

Get changes from other devices.

```http
GET /api/sync/ops?sinceSeq=123
```

#### 3. Sync Status (diagnostic)

Check sync status and storage info. Not used by the production client — intended for operator/debugging use.

```http
GET /api/sync/status
```

## Capture OAuth

When `CAPTURE_CONNECTOR_ENABLED=true`, `/mcp` advertises OAuth discovery. Set
`PUBLIC_URL` to the externally reachable server origin (HTTPS in production).
The pinned clients are Claude (`https://claude.ai/oauth/mcp-oauth-client-metadata`)
and Claude Code (`https://claude.ai/oauth/claude-code-client-metadata`), verified
against Anthropic's public metadata on 2026-10-12, and ChatGPT
(`https://chatgpt.com/oauth/client.json`), taken from OpenAI's connector auth
docs. The Claude web callback is exactly `https://claude.ai/api/mcp/auth_callback`;
Code uses `/callback` on HTTP `localhost` or `127.0.0.1`, with any port.
ChatGPT's callback is exactly `https://chatgpt.com/connector_platform_oauth_redirect`,
which ChatGPT uses because authorization responses carry `iss` (RFC 9207);
per-connection `chatgpt.com/connector/oauth/…` callbacks are rejected.
`CAPTURE_OAUTH_CLIENTS` replaces this list for operators who need another
client. Redirects require HTTPS except loopback callbacks; unknown clients and
redirects are rejected without a redirect.

Users enable capture in the app, create a connection code in AI assistants
settings, and enter it on the consent page their assistant opens. Access is
limited to `tasks:capture`; `offline_access` enables refresh. Access lasts an
hour, refresh credentials expire after 90 days unused, and each refresh rotates
them. A retry with the preceding refresh token within two minutes returns the
same successor; older issued tokens revoke that connection. A forged token
cannot revoke a grant. Keep `JWT_SECRET` stable: domain-separated HMACs use it
for refresh authenticity and retry derivation. Rotating it requires OAuth
clients to reconnect. Only hashes of codes and bearer secrets are stored.

Discovery and token requests bypass the shared-IP request quota. Failed token
requests use the MCP authentication limiter; authorization pages allow 20 per
hour per IP, and code approvals allow 10 per minute per IP. There is no global
approval quota: invalid guesses must not block other users from connecting.
This remains a single-instance feature. Sign-out everywhere
and switching capture off revoke grants and invalidate unconsumed codes in one
transaction. Apply the Prisma migration before starting the updated server.

Connector directories (Claude, ChatGPT) review a connector days after
submission, from their own infrastructure, so a 10-minute connection code from
a running app cannot reach their reviewers. For that, set `CAPTURE_REVIEW_EMAIL`
to a demo account with capture switched on and `CAPTURE_REVIEW_CODE` to a
random code, and give reviewers that code. It approves only that account, can
be reused (each approval is its own connection), is rate-limited like a
connection code, and is never stored, only its hash. The server logs a warning
while it is set and each approval it makes. Unset both once the review is done;
existing connections stay until revoked in the demo account's app.

The local browser test covers app code → consent → token → refresh → Inbox
and a second device. Real Claude web reconnection must also be checked after
deployment; local tests do not validate Anthropic's hosted connector UI.

## Client Configuration

These steps use the desktop or mobile app.

**First device**

1. Open **Settings** → **Sync & Backup**, click **Set up sync** (or **Configure**),
   and in the **Configure Sync** dialog choose **SuperSync (Beta)** as the
   **Sync provider**.
2. Open **Advanced Config** and set **Server URL** to your `PUBLIC_URL`
   (e.g. `https://sync.example.com`). Do this first, or the next button opens
   the official hosted server instead of yours.
3. Click **Open Server & Get Token**. In the browser, sign up with your email,
   then open the verification link from the email to activate the account. The
   page does not sign you in: choose **Return to Login** and sign in with your
   passkey or an emailed login link.
4. Copy the token shown after signing in, paste it into **Access Token**, and
   click **Save & Enable Sync** (**Save** if sync was already enabled).
5. SuperSync requires end-to-end encryption. Follow the **SuperSync: Set
   Password** dialog to choose an encryption password. It is separate from your
   login and cannot be recovered — store it somewhere safe.

**Each additional device**

Repeat steps 1–4 with the same Server URL and account: either paste the same
token or sign in again on the server page to get another one. When the app asks
for the encryption password, enter the one you set on the first device. Do
**not** use **Revoke & Replace Token** on the server page when adding a device —
it invalidates every existing token and disconnects all your other devices. Use
it when a device is lost or a token has leaked.

## Maintenance

### Scripts

The server includes scripts for administrative tasks. These use the configured database.
The `npm run` forms below need a source checkout (they use `ts-node`, which the
Docker image does not contain). In the container, run the compiled script with
the same arguments, e.g.
`docker compose exec supersync node dist/scripts/delete-user.js user@example.com`.

```bash
# Delete a user account
npm run delete-user -- user@example.com

# Print a one-time passkey recovery link (servers without SMTP)
npm run passkey-recovery-link -- <name|email>   # or: --id <id>

# Make an account the owner of a server without SMTP
npm run set-owner -- --id <account id>

# Clear sync data (preserves account)
npm run clear-data -- user@example.com

# Clear ALL sync data (dangerous)
npm run clear-data -- --all
```

## API Details

The stable endpoint purposes and server invariants are documented in
[Server Architecture](./docs/architecture.md). Request and response shapes are
owned by the executable routes: sync wire shapes live in
[`packages/shared-schema/src/supersync-http-contract.ts`](../shared-schema/src/supersync-http-contract.ts),
while authentication schemas live beside the routes in
[`src/api.ts`](./src/api.ts).

## Security Features

| Feature                          | Implementation                                                 |
| -------------------------------- | -------------------------------------------------------------- |
| **Authentication**               | Passkey or magic-link login issuing JWT bearer tokens          |
| **Enumeration Resistance**       | Neutral email-flow responses and dummy passkey options         |
| **Input Validation**             | Operation ID, entity ID, schema version validated              |
| **Rate Limiting**                | Route-specific authentication and per-user sync limits         |
| **Vector Clock Sanitization**    | Shared-schema limits; prune only after conflict detection      |
| **Entity Type Allowlist**        | Prevents injection of invalid entity types                     |
| **Request Deduplication**        | Five-minute process cache plus durable operation-ID uniqueness |
| **Whole-Account JWT Revocation** | Token versioning with a 30-second process-local auth cache     |

## Multi-Instance Deployment Considerations

The bundled Helm chart deliberately caps SuperSync at one replica. A custom
multi-instance deployment must address the following process-local state before
it can provide the same guarantees.

### Authentication Cache and Revocation

**Issue**: Successful JWT verification caches the account's verification and
token-version state for 30 seconds in each process. A token-version write
invalidates only the process performing that write.

**Impact**: After token replacement, passkey recovery, or account deletion, a
different replica can accept a previously cached JWT for at most the remaining
cache TTL. Token replacement and passkey recovery also force-close the
account's WebSocket connections, but only those held by the instance handling
the request — on other replicas a revoked device's socket keeps receiving op
notifications (metadata only, no op data) until its next reconnect attempt
fails.

**Solution for multi-instance**: Use shared invalidation or centralized
verification. Consistent per-account routing can reduce exposure, but is not a
general replacement for shared invalidation.

### WebSocket Ticket Reuse

**Issue**: WebSocket tickets verify on any replica with the same `JWT_SECRET`,
but the record of used tickets is per process.

**Impact**: Within a ticket's 30-second lifetime, a ticket copied from an access
log could be used once more on a different replica (the client ID it is bound to
is in the same logged URL). The legitimate client spends its ticket within
milliseconds of receiving it.

### Passkey Challenge Storage

**Issue**: WebAuthn challenges are stored in an in-memory Map, which doesn't work across instances.

**Symptom**: Passkey registration/login fails if the challenge generation request hits instance A but verification hits instance B.

**Solution for multi-instance**:

- Implement shared challenge storage
- Or use sticky sessions for the complete WebAuthn ceremony

**Current status**: A warning is logged at startup in production if in-memory storage is used.

### Snapshot Generation Locks

**Issue**: Concurrent snapshot generation prevention uses an in-memory Map.

**Symptom**: Same user may trigger duplicate snapshot computations across different instances.

**Impact**: Performance only (no data corruption) - snapshots are deterministic.

**Solution for multi-instance**:

- Implement Redis distributed lock (optional, only for performance)

### Request and Quota Coordination

**Issue**: Request-result deduplication, in-flight storage reconciles, and forced
storage-reconcile markers are process-local.

**Impact**: A retry routed to another instance can be recomputed, although
durable operation-ID uniqueness still prevents the same operation from being
inserted twice. A forced storage-counter reconcile signal does not survive a
process restart or move to another instance, so later exact reconciliation must
self-heal any drift.

### JWT Secret

**Issue**: With `JWT_SECRET_AUTOGENERATE=true` and no `JWT_SECRET`, each
instance generates its own key into its own `DATA_DIR`.

**Symptom**: A token issued by one instance is rejected by another, and an
instance without a persistent `DATA_DIR` signs everyone out on every restart.

**Solution for multi-instance**: Set the same `JWT_SECRET` on every instance
(the Helm chart requires it). The single-file Compose stack is single-instance.

### Single-Instance Deployment

For single-instance deployments, the cross-instance portions of these
limitations do not apply. Process restarts still clear in-memory coordination.

## Security Notes

- **Set JWT_SECRET** to a secure random value in production (min 32 characters).
- **If you deployed before env.example stopped shipping a placeholder, check your
  `.env` now.** Earlier versions shipped
  `JWT_SECRET=your-secure-jwt-secret-minimum-32-characters`, which is 32+ chars and
  so passed validation. If your `.env` still contains it, your token signing key is
  public: anyone can mint a token for any user. Replace it
  (`openssl rand -base64 32`) and restart. Rotating invalidates every issued token,
  so all users must log in again.
- **Treat email verification, login, and recovery links as credentials.** Their
  tokens are currently stored in plaintext. Expiry prevents use but is not a
  general automatic-deletion boundary: records are cleared when their flow
  consumes or explicitly rejects them, or when a later request overwrites them;
  an expired verification token can remain stored. See
  [Authentication Architecture](./docs/authentication.md#email-tokens-are-bearer-secrets).
- **Use HTTPS and WSS in production.** Every reverse-proxy logging setup must
  omit sensitive query values and token-bearing `Referer` headers from both
  access logs and request failure/error logs.
  Login and recovery pages must also emit `Referrer-Policy: no-referrer` so
  same-origin subrequests do not copy their credential-bearing URL. The
  [bundled Caddy configuration](./Caddyfile) replaces the complete logged query
  suffix, drops `Referer` from both Caddy log paths, and provides the response
  policy. The application error logger likewise replaces its complete query
  suffix. Custom setups must provide equivalent protection. See
  [Authentication Architecture](./docs/authentication.md) for why this is a
  full-access credential without an end date.
- **Keep `CORS_ORIGINS` to the exact origins you use.**
- **Back up the database.** See
  [Backup & Disaster Recovery](./docs/backup-and-recovery.md) for the backup
  script, retention and restore procedures. The stack's data lives in the named
  Docker volumes `postgres-data` (database), `supersync-data` (app data such as
  your Terms of Service file), and `caddy-data` / `caddy-config` (TLS
  certificates and Caddy state); Compose prefixes them with the project name,
  e.g. `super-sync-server_postgres-data`. Treat backups as credentials: the
  database holds account emails, sync metadata and email/login tokens, and
  `caddy-data` holds the TLS private key. `.env` (`JWT_SECRET`, `SMTP_PASS`,
  `POSTGRES_PASSWORD`) is in no volume; back it up separately and keep it
  private.
- **Keep the encryption password separately.** Synced data is end-to-end
  encrypted with the password your users chose in the app; it is not stored on
  the server, so the task data in a server backup is unreadable without it.
  Each user must keep that password outside the server backups.
