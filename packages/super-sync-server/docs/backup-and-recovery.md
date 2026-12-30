# Backup & Disaster Recovery

## Architecture Context

Super Productivity uses an append-only operation log for sync. Every client (desktop, mobile, web) keeps a full copy of its data in local IndexedDB. The server is a relay — **clients are the source of truth**, not the server.

This means disaster recovery is simpler than in a traditional server-authoritative system: as long as one client device survives, all data can be recovered.

## What the Backup Protects

| Data                                 | Where it lives             | Why back it up                             |
| ------------------------------------ | -------------------------- | ------------------------------------------ |
| User accounts (email, password hash) | Server only                | Users can't authenticate without this      |
| Passkeys (WebAuthn credentials)      | Server only                | Can't be regenerated                       |
| Operation log                        | Server + all clients       | Last resort if all client devices are lost |
| Task/project/tag data                | Derived from operation log | Clients reconstruct from ops               |

## Backup Setup

### Daily Automated Backup

The backup script creates two dumps:

- **Full dump** (`supersync_*.sql.gz`) — complete database including all operations (~300MB+ for active instances)
- **Accounts-only dump** (`supersync_accounts_*.sql.gz`) — just `users` and `passkeys` tables (tiny, <1MB)

```bash
# Run manually
./scripts/backup.sh

# Set up daily cron at 3 AM with 3-day retention. flock keeps a slow dump from
# overlapping the next night's run. The lock must live in a root-owned dir like /run —
# in world-writable /tmp any local user could squat the path and silently block every
# nightly run.
(crontab -l 2>/dev/null; echo "0 3 * * * RETENTION_DAYS=3 flock -n /run/supersync-backup.lock /path/to/scripts/backup.sh >> /var/log/supersync-backup.log 2>&1") | crontab -
```

Backups are saved to `backups/` next to the scripts directory.

### Configuration

| Variable         | Default              | Description                                |
| ---------------- | -------------------- | ------------------------------------------ |
| `BACKUP_DIR`     | `../backups`         | Where to store backup files                |
| `RETENTION_DAYS` | `14`                 | Delete backups older than this             |
| `DB_CONTAINER`   | `supersync-postgres` | Docker container name                      |
| `POSTGRES_USER`  | `supersync`          | Database user                              |
| `POSTGRES_DB`    | `supersync`          | Database name                              |
| `RCLONE_REMOTE`  | (empty)              | Optional rclone remote for off-site upload |

### Off-site Backup (Optional)

```bash
# Install rclone
curl https://rclone.org/install.sh | sudo bash

# Configure a remote (e.g., Backblaze B2)
rclone config

# Run backup with upload
RCLONE_REMOTE=b2:my-bucket/supersync ./scripts/backup.sh --upload
```

## Disaster Recovery

### Before replacing the database

Stop all writers. Keep the highest change number ever allocated across the
accounts you are restoring **outside the database**. Use the query below only
if the current database still has the counters for every returning account.
Deleting an account also deletes its counter. Keep accounts deleted since the
backup out of the restored service. Capture the maximum before truncating
tables or dropping the schema.

```bash
docker compose stop supersync && \
  LAST_SEQ=$(docker exec supersync-postgres psql -U supersync supersync -Atc \
    'SELECT MAX(last_seq) FROM user_sync_state')
echo "LAST_SEQ=$LAST_SEQ"
```

Write the number down and keep it for the counter step in the same shell. If a
restore fails halfway, set `LAST_SEQ` to it again. Don't repeat the query: the
emptied or restored tables no longer have the number. Before every later
restore, capture it again. A backup can predate allocations. A clock-based
estimate can also reuse numbers when a device uploads many changes between two
restores.

If the database or a required counter was lost, use a number that no account can
have reached:

- `LAST_SEQ=1000000000`: an account would need a billion changes to get there,
  and more than a billion numbers stay free below the 32-bit limit. Write it
  down too. If an earlier restore already used it, go higher by more than the
  changes any account made since, for example `1100000000`.
- `LAST_SEQ=0`: only if all client devices are lost, so none returns with an old
  sync position. The counter step keeps higher values from a full backup.

### Recommended: Accounts-Only Restore

Use the accounts-only dump when a client still has the data. Get `LAST_SEQ` from
[Before replacing the database](#before-replacing-the-database) first.

**How automatic recovery works**

1. Restore the accounts-only dump (users + passkeys)
2. Sync data (operations, snapshots) starts empty
3. Set the change counter before restarting the server
4. The first client to reconnect uploads its full state
5. Returning clients can see the new changes

**Steps:**

```bash
(
  set -eo pipefail
  BACKUP=backups/supersync_accounts_YYYYMMDD_HHMMSS.sql.gz

  # Nothing is deleted unless the counter is saved and the backup is readable
  : "${LAST_SEQ:?Save the previous counter before truncating tables}"
  gunzip -t "$BACKUP"
  docker compose stop supersync

  # Empty the accounts tables (and the sync data that references them). A
  # deployed database already has these tables, and the dump contains
  # CREATE TABLE statements.
  docker exec supersync-postgres psql -U supersync supersync \
    -c 'TRUNCATE users, passkeys CASCADE'

  # Restore accounts from backup. psql prints about a dozen "already exists" /
  # "multiple primary keys" errors for the CREATE TABLE and constraint
  # statements. They are harmless. The rows themselves are loaded by COPY.
  gunzip -c "$BACKUP" | \
    docker exec -i supersync-postgres psql -U supersync supersync

  # Check the accounts are back
  docker exec supersync-postgres psql -U supersync supersync -c 'SELECT count(*) FROM users'
)
```

Continue with [Change counter after either restore](#change-counter-after-either-restore)
before restarting.

On a new host, run `./scripts/deploy.sh` first so the database schema exists,
then follow the same steps.

**Why this is preferred:**

- Avoids the silent data gap of a full restore (see the known limitation below)
- Clients hold the complete data — they are the authoritative source
- Produces a clean, consistent server state
- Verified by e2e tests (`supersync-server-backup-revert.spec.ts`)

### Fallback: Full Database Restore

Use this only if **all client devices are lost** (no client can re-upload data).

```bash
(
  set -eo pipefail
  BACKUP=backups/supersync_YYYYMMDD_HHMMSS.sql.gz

  # Nothing is deleted unless the counter is saved and the backup is readable
  : "${LAST_SEQ:?Save the previous counter before dropping the schema}"
  gunzip -t "$BACKUP"
  docker compose stop supersync

  # Drop existing data and restore the full dump
  docker exec -i supersync-postgres psql -U supersync supersync \
    -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
  gunzip -c "$BACKUP" | \
    docker exec -i supersync-postgres psql -U supersync supersync

  # Empty the capture tables. Restored rows would re-import tasks users
  # already have and revive revoked assistant connections. Devices register
  # their key again on the next sync. Assistants need a new token.
  docker exec -i supersync-postgres psql -U supersync supersync \
    -c 'TRUNCATE capture_items, capture_grants, capture_keys, capture_auth, capture_connect_codes'
)
```

Continue with [Change counter after either restore](#change-counter-after-either-restore)
before restarting.

> **Note:** The database name (`supersync` above) must match your deployment's
> `POSTGRES_DB` setting. Check your `.env` or `docker-compose.yml` for the actual value.

**Known limitation:** After a full restore, changes made after the backup are not sent to the server again. They stay only on the devices that already had them, and the app shows no error. To resolve this, use the "Reset Account" feature on a device that has the complete data, then re-sync: that device then uploads its full state.

### Change counter after either restore

The server numbers each account's changes. A device asks only for numbers
above the last one it saw. If a restore sets the counter back, new changes
can reuse numbers a returning device counts as seen. That device would skip
them without a message.
Before you start the server, set every counter to at least the saved maximum.
The next change gets the next number. Leave room for new changes within the
signed 32-bit counter range.

```bash
docker exec -i supersync-postgres psql -U supersync supersync \
  -v ON_ERROR_STOP=1 -v last_seq="${LAST_SEQ:?Set LAST_SEQ to the verified maximum}" <<'SQL'
INSERT INTO user_sync_state (user_id, last_seq)
SELECT id, :'last_seq'::int FROM users
ON CONFLICT (user_id) DO UPDATE
SET last_seq = GREATEST(user_sync_state.last_seq, EXCLUDED.last_seq);
SQL
```

- Use a server newer than v20.4.0. With an older one, the daily cleanup of old
  changes gets very slow and "Restore from History" fails.
- Run it before any device syncs. It does not help a device that already skipped
  changes; "Reset Account", used on a device that has the complete data, does.
- A server rebuilt without any backup needs it too if accounts get their old IDs
  again: run it once they have registered, before their devices sync.
- App versions without the fix for #12710 may show a far too high number of
  changes in the "Loading your sync history" dialog. After a full restore, newer
  versions can too. The download itself is normal.
- After a **full** restore, while changes from before it are still stored:
  "Restore from History" (unencrypted accounts only) and `recover-user` fail for
  points after the restore, and `monitor.ts quota` overestimates growth.
- If a device repairs the account's data after a **full** restore, a device that
  returns later gets the repaired state instead of the single changes. If it has
  unsynced changes of its own, it may not take that state over. "Reset Account"
  solves this too.

#### Sign-ins after either restore

Account tokens have no end date, and the
server checks only the account ID and its `token_version`.

- An account created after the backup is gone, and the next person to register
  could get its ID, which the lost account's token would then open. Before you
  start the server, move the ID sequence past every ID handed out since the
  backup:

  ```bash
  docker exec supersync-postgres psql -U supersync supersync -c \
    "SELECT setval(pg_get_serial_sequence('users', 'id'), (SELECT max(id) FROM users) + 100000)"
  ```

- A "Sign out other devices" made after the backup is undone. If that matters,
  change `JWT_SECRET`, which signs out every device of every account.

#### Restart after either restore

Start the server only after the counter step succeeds and you have checked
sign-ins. Devices can then reconnect.

```bash
docker compose start supersync
```

### Recovery Decision Tree

```
Server is down / data lost
Get LAST_SEQ (see "Before replacing the database")
Do any client devices still have data?
├── YES → Use accounts-only restore (recommended)
│         Clients will re-upload automatically
└── NO  → Use full database restore (fallback)
          Accept data loss since last backup
Set the change counter, then restart the server
```

## Per-User Recovery (single account wiped)

The procedures above recover the **whole server**. A different situation: one
user's account is wiped — usually because a bad `SYNC_IMPORT` propagated an
empty or stale snapshot across their devices — and you need to roll _that one
user_ back to a point in time.

**Check the affected devices first.** Every client keeps local recovery
points: right before it applies a remote full-state op (`SYNC_IMPORT`,
`BACKUP_IMPORT`, `REPAIR`), before "Use server data", and before an import,
it snapshots its complete state into a ring of three. The user opens
**Settings → Sync & Backup → Import/Export → Browse backups** on the device
that held the data when the wipe arrived, picks the entry labelled "before
sync replaced local data", and restores it. That restore is a normal local
import, so it uploads as a new full-state op and repairs the other devices
on their next sync. This works for encrypted accounts and needs nothing from
the server. See `docs/sync-and-op-log/local-recovery-points.md`.

Only if no device has a usable recovery point, fall back to the server-side
options below.

The in-app **Restore from History** handles this for unencrypted accounts. It
does **not** work for E2E-encrypted accounts: the server cannot decrypt the op
payloads, so `generateSnapshotAtSeq` throws `EncryptedOpsNotSupportedError`.

### Diagnosing an encrypted download failure

When an encrypted account fails to sync with a decryption error, do not assume
the passphrase is globally wrong: one corrupt operation rejects its whole
download batch with the same user-facing error. The client classifies the
failing batch itself — ask the affected user for the
`Encrypted operation batch could not be processed` entry from the exported
Logs (**Settings → Logs**, an ordinary build). It contains only safe metadata:
the failing operations' `serverSeq`/`opId`/failure stage/`errorName`,
decrypted and parsed counts, and `passwordEvidence`. It never contains the
passphrase, token, ciphertext, or decrypted content.

Interpret `passwordEvidence` conservatively. `confirmed-for-some-operations`
means the key decrypted at least one operation in that run, which rules out a
globally wrong passphrase and points at the listed operations.
`no-operation-decrypted` is **inconclusive**: a wrong passphrase, a wholly
corrupt or differently keyed range, and a device that could not run
decryption at all produce the same shape — read each failure's `errorName`
case by case. `OperationError` is an AES-GCM authentication failure (wrong
key or corrupt data), and devices without WebCrypto report the same
authentication failure as a bare `Error` (fallback crypto).
`InvalidCiphertextError`/`InvalidCharacterError` mean truncated or mangled
ciphertext, and `WebCryptoNotAvailableError` is an environment failure —
neither is password evidence.

### Recovering a mixed encrypted/plaintext history

An encryption-enabled client that logs
`received a plaintext op while encryption is mandatory` is not reporting a
wrong passphrase. It has found a plaintext row in an account that is expected
to contain only encrypted payloads. The client rejects the complete download
without applying its valid prefix or advancing its durable cursor.

If an **updated** client still has a verified complete, current copy of the
account, use the supported client recovery:

1. Keep every other client offline and preserve the complete client unchanged.
2. Export a full backup from that client and protect it as plaintext user data.
3. In its sync settings, open **Advanced** and choose **Force Overwrite**.
4. Wait for the encrypted clean-slate upload to finish before updating and
   reconnecting the other clients one at a time.
5. Verify the reconstructed data on a fresh client before deleting the backup.

Force Overwrite deletes the mixed operation dataset and uploads the selected
client's state as an encrypted full-state operation while preserving server
sequence monotonicity. Do not run it from a fresh, incomplete, stale, or
pre-fix client.

Do **not** recover by changing `isPayloadEncrypted`, applying or skipping the
plaintext row, deleting that row alone, or advancing a client cursor past it.
The flag and surrounding envelope are unauthenticated, so those shortcuts can
apply forged data or silently construct an incomplete state. If no client has
a verified complete copy, preserve the clients and database, inspect only safe
row metadata first, and treat any server-side reconstruction as an incident
recovery against an isolated database restore rather than a normal sync path.

The real-shape recovery regression is
`e2e/tests/sync/supersync-plaintext-history-recovery-9439.spec.ts`.

`scripts/recover-user.ts` fills the encrypted-recovery gap. It replays the user's operation log up
to a chosen `serverSeq`, decrypting encrypted payloads with the user's
passphrase, and writes an importable `AppDataComplete` JSON file. It is
**read-only** on the database.

> **Status: unverified against real encrypted data.** The script lints, builds,
> and its module graph loads, but it has not been run end-to-end against an
> actual encrypted account. Before relying on it in an incident, verify it
> against a known account (e.g. your own): recover at the latest seq and confirm
> the entity counts match the live app.

**1. Inspect** — find the cutoff sequence (no encryption key needed):

```bash
DATABASE_URL=... npm run recover-user -- --user <email|id> --inspect
```

This lists every full-state op (`SYNC_IMPORT` / `BACKUP_IMPORT` / `REPAIR`) with
timestamps. Identify the bad import; the cutoff is its `serverSeq` minus 1.

**2. Recover** — replay up to the cutoff and write the importable file:

```bash
DATABASE_URL=... RECOVER_ENCRYPT_KEY='<the user's passphrase>' \
  npm run recover-user -- --user <email|id> --target-seq <N> --out ./recovered.json
```

Add `--dry-run` to preview entity counts without writing. The user imports the
resulting file via **Settings → Import/Export → Import from File**.

**Notes:**

- The encryption key is read only from `RECOVER_ENCRYPT_KEY` or `--key-file` —
  never a CLI argument (process lists / shell history).
- Run it from a dev checkout — it needs `ts-node` and the Prisma client, which
  the production image does not include. Pointing `DATABASE_URL` at a restored
  dump keeps the run fully isolated from production.
- The output file holds the user's complete **plaintext** data — transmit it
  over a secure channel and delete every copy once recovery is confirmed.

## Hoster Backups

If your VPS hoster provides incremental backups (e.g., daily snapshots), these serve as an additional safety net. However:

- **Not a substitute for pg_dump** — filesystem-level backups of a running PostgreSQL database may not be crash-consistent
- **Good complement** — they capture config files, TLS certs, Docker setup, and other server state that pg_dump doesn't cover

The combination of `pg_dump` cron + hoster backups covers both scenarios well.

## Verifying Backups

```bash
# Check backup exists and has reasonable size
ls -lh backups/

# Verify the dump contains valid SQL
gunzip -c backups/supersync_YYYYMMDD_HHMMSS.sql.gz | head -5

# Check cron is running
cat /var/log/supersync-backup.log
```

## E2E Test Coverage

The backup recovery scenarios are covered by automated tests in `e2e/tests/sync/supersync-server-backup-revert.spec.ts`:

1. **Complete data loss** — server wiped, single client recovers all data
2. **Partial revert** — server reverted to older state, client preserves local data
3. **Accounts-only restore** — recommended recovery path with multi-client convergence
4. **Device that returns later** — after either restore and the change-counter step, it receives every new change
5. **Mixed encrypted/plaintext history** — fail closed, then recover through an encrypted trusted-client Force Overwrite
