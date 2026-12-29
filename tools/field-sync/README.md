# Trying field sync

A trial of another sync engine, off in every normal build. What it is and why:
[the plan](../../docs/plans/2026-12-26-field-sync-trial.md). It only talks to a server of
your own, keeps its data apart from the real app's, and is for **test accounts only**.

> **Tried it before?** Data from before the fixes to the review isn't read any more: create a
> new test account. The old data stays in the browser under another name.

**For 30 days with a copy of your own data:** [the guide for the self-test](OWN-TEST.md).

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

## Measuring

```bash
npm run field-sync:bench-build                                    # both engines, a few minutes
node tools/field-sync/bench-days.mjs days.jsonl light:10+5 work:10+5
node tools/field-sync/bench-days.mjs faults.jsonl work:1-10 --fault=lost
node tools/field-sync/bench-scale.mjs scale.jsonl 300,1000,10000
```

`FIELD_SYNC_DIR` is where the server keeps its data, `npm run field-sync:server -- stop`
stops it.

## Faults that were repaired

```bash
node tools/field-sync/known-faults.mjs    # each one in the running app: all have to be GREEN
```

`two-versions/` plays an older and a newer version of the app in one account. See the top of
`play.mjs` for the builds it needs.
