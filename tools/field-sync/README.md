# Trying field sync

A trial of another sync engine, off in every normal build. What it is and why:
[the plan](../../docs/plans/2026-12-26-field-sync-trial.md). It only talks to a server of
your own, keeps its data apart from the real app's, and is for **test accounts only**.

> **Tried it before?** Data from before the fixes to the review isn't read any more: create a
> new test account. The old data stays in the browser under another name.

## Two browsers

```bash
npm run field-sync:server -- start   # needs Node and Postgres 14 or newer, no Docker
npm run field-sync:web               # builds, then http://localhost:4343
npm run field-sync:account           # a test account, and what to enter in the app
```

Open the app in two browser profiles, or in one normal and one private window, and enter
the same account and the same password for the encryption in both.

## Desktop

```bash
npm run field-sync:desktop           # while field-sync:web is running
```

It has a data folder of its own: `~/.super-productivity-field-sync/desktop`.

## Phone

```bash
npm run field-sync:android           # needs the Android SDK (ANDROID_HOME) and Java 21
adb install -r android/app/build/outputs/apk/fdroid/debug/app-fdroid-debug.apk
adb reverse tcp:1901 tcp:1901        # the phone reaches the server over USB
```

"SP Field Test", with an orange icon, sits beside the real app and has its own data. It opens no
`com.super-productivity.app://` links, and Android makes no backup of it. Without a cable,
start the server with `FIELD_SYNC_HOST=0.0.0.0`, in a private network only, and enter this
computer's address in the app.

**Keep the signing key.** The first build makes it: `android.keystore` in
`~/.super-productivity-field-sync`. An update keeps the data only if it has the same key, so
copy the file to a safe place and to every other computer that builds. Never commit it, and
never uninstall the app to get past a failed update: that deletes its data.

## Did it come out right?

Every device can keep a diary of what was done on it. It stays on the device. In the
console (on a phone: `chrome://inspect`):

```js
await fieldSync.diary.start(); // before you begin, on every device
await fieldSync.diary.save(); // at the end, once everything has synced
await fieldSync.check(); // what the screen shows and the rows don't: should be []
```

On a phone, `copy(JSON.stringify(await fieldSync.diary.read()))` instead of `save()`. Then:

```bash
npm run field-sync:diary -- diary-a.json diary-b.json
```

It does everything again in the order of time, on one device without sync, and prints what
each device shows differently. Settings and the order of lists differ even without a fault.

## The move from today's sync, and back

A build with both engines (`fieldSyncMove`), on a server that lets accounts move. Off
everywhere else. The rehearsal runs released versions beside it:

```bash
bash scripts/fetch-released-client-assets.sh .tmp/rel v18.14.0 v19.1.0 v20.4.0
tools/field-sync/move/build.sh dev                 # .tmp/move-dev
tools/field-sync/move/test-server.sh               # SuperSync on port 1901
docker compose up -d --build webdav-e2e            # WebDAV on port 2345
npx playwright test --config e2e/field-sync/move/playwright.config.ts supersync
```

| Name          | What it plays                                                                      |
| ------------- | ---------------------------------------------------------------------------------- |
| `supersync`   | Three devices, one of them away for weeks. `MOVE_VERSIONS=v19.1.0,v18.14.0`        |
| `webdav`      | The same over files, with `build.sh prod` and `MOVE_BUILD=.tmp/move-prod/browser`  |
| `killed`      | The app is killed at each step. `MOVE_ONLY="B new:"`, `MOVE_GROUPS=2`              |
| `same-moment` | Two devices start at once. `MOVE_WAYS=SuperSync`, `MOVE_RESTORED=sent` or `unsent` |
| `way-back`    | There and back, and a released version afterwards                                  |
| `scenes`      | A lost note, a deleted database, typing, a restored backup, the server's stop      |
| `attack`      | Ways to lose something that a fresh reviewer thought of                            |
| `later`       | The last day, another place to sync, old servers, no password, data of version 16  |
| `start`       | Start times, with production builds: see the top of the file                       |
| `compare`     | The comparison itself: one change in each of the 19 parts                          |

`later` needs `tools/field-sync/move/more-servers.sh start` and the production build.
`MOVE_ACCOUNT=<backup.json>` plays with another account, such as those of
`own-test/accounts.mjs`. `MOVE_OUT=<folder>` is where the results go, one line of JSON per case. `MOVE_PLANT=noReplay`
(or `asOfNow`, `notNoted`, `forgotten`, `cannotMove`) plants a fault, to see a test turn red. `MOVE_BUILD=<folder>`
tests another build. `node tools/field-sync/move/rows.mjs [backup.json]` says in a second
whether the rows would show a backup as it is, `tools/field-sync/move/count.sh` counts
the lines, and `to-csv.py` beside it makes a table of the results.

**On the server,** as environment variables, so a restart is enough and no release:

- `FIELD_SYNC_ENABLED=true` must stay on for as long as anybody has moved.
- `FIELD_SYNC_MOVE_FROM=20.9.0`: the first version that can move.
- `FIELD_SYNC_MOVE_ACCOUNTS=12,57,10%,since:2027-02-01`: who may move. Numbers of accounts, a
  share, or accounts created since a day. Empty: nobody. Who has moved stays where they are.
- `FIELD_SYNC_MOVE_ALL=true`: the last day has come, and nobody waits for old devices.

What to look at, and how to send accounts back:

```sql
-- How far it is
SELECT count(*) FILTER (WHERE moved_seq IS NOT NULL) AS moved, count(*) FROM user_sync_state;
-- Which versions are in use, also after the move
SELECT app_version, count(*) FROM sync_devices
WHERE last_seen_at > (extract(epoch FROM now()) - 45 * 86400) * 1000 GROUP BY 1 ORDER BY 2 DESC;
-- Accounts without a password: they can't send anything today either, and move once they
-- have one. Only for information
SELECT count(*) FROM (SELECT DISTINCT ON (user_id) is_payload_encrypted FROM operations
  ORDER BY user_id, server_seq DESC) last WHERE NOT is_payload_encrypted;
-- Back to today's sync. To move again later: both columns to NULL and false
UPDATE user_sync_state SET is_going_back = true WHERE moved_seq IS NOT NULL;
```

## Measuring

```bash
npm run field-sync:bench-build                                    # both engines, a few minutes
node tools/field-sync/bench-days.mjs days.jsonl light:10+5 work:10+5
node tools/field-sync/bench-days.mjs faults.jsonl work:1-10 --fault=lost
node tools/field-sync/bench-scale.mjs scale.jsonl 300,1000,10000
```

`FIELD_SYNC_DIR` is where the server keeps its data, `npm run field-sync:server -- stop`
stops it.
