# SuperSync background sync on mobile: overall shape and a preload step

> **Status: Proposed; nothing built. Recommendation: do not build the preload
> step now.** Step 0 (a measurement, § 7) decides whether step 1 (§ 8) is ever
> built. Adversarially reviewed 2026-11-30 (§ 17).
>
> **Owner / tracking:** Unassigned; #11365 (mobile background sync). Step 1
> would be a sync PR (AGENTS.md sync rules 15–16).
>
> **Last verified against the code:** 2026-11-30 (`f496672cc7`).
>
> **Removal condition:** delete once step 0 is measured and step 1 is shipped
> or declined in an issue; move anything that still matters into
> [android-background-sync-improvements.md](../long-term-plans/android-background-sync-improvements.md).

This note answers "what is a good shape for background sync with SuperSync on
Android, and possibly iOS?". It builds on
[the survey note](2026-10-28-survey-mobile-background-sync.md) (options A/B/C
and the 2026-10-28 decisions) and
[the narrow outbound note](2026-10-30-narrow-mobile-background-sync.md) (push
on pause, shipped in v20.0.0). It adds one piece neither note designs:
**preloading remote changes** while the app is closed.

**Sections:** [1. Short answer](#1-short-answer) ·
[2. What exists](#2-what-exists) ·
[3. The shape](#3-the-shape) ·
[4. Preload in one paragraph](#4-preload-in-one-paragraph) ·
[5. Does it earn its place?](#5-does-it-earn-its-place) ·
[6. Minimal alternatives first](#6-minimal-alternatives-first) ·
[7. Step 0: measure](#7-step-0-measure) ·
[8. Step 1: design](#8-step-1-design) ·
[9. Sync correctness](#9-sync-correctness) ·
[10. Failure modes](#10-failure-modes) ·
[11. Costs](#11-costs) ·
[12. Test strategy](#12-test-strategy) ·
[13. iOS](#13-ios) ·
[14. Not proposed](#14-not-proposed) ·
[15. Open questions](#15-open-questions) ·
[16. Recommendation](#16-recommendation) ·
[17. Review](#17-review)

Path prefix for Kotlin files:
`android/app/src/main/java/com/superproductivity/superproductivity/`.

## 1. Short answer

Keep the WebView app as the only writer of the op-log. Around it, native code
may do three things, none of which writes sync state:

1. **Read** remote changes for display (reminders today, the widget next).
2. **Hold** a downloaded server response until the app is open (this note).
3. **Send** a sealed tap to the server for another device to apply (parked).

A second sync runtime that applies or uploads ops while the app is closed
(option C in the survey note) stays declined.

Of the three, only "read" has a user report behind it. "Hold" is designed
here so that it can be judged; the judgement is "not now" (§ 5, § 16).

## 2. What exists

- **Reminder worker.** Every 15 minutes at the earliest, `SyncReminderWorker`
  downloads SuperSync ops with its own cursor, decrypts them and cancels or
  schedules reminders. It applies no state (`service/SyncReminderWorker.kt:8-19`).
  It sends no `excludeClient` (`service/SuperSyncBackgroundProvider.kt:129`)
  and uses a page size of 100 (`service/BackgroundSyncProvider.kt:185`).
- **Its cursor is display-only.** It must never seed the app's download
  ([safety fence](../long-term-plans/android-background-sync-improvements.md#rejected-using-the-reminder-cursor-for-foreground-sync)).
  The same section says what a shared cache would need: the actual operations,
  passed through the app's normal durable apply and checkpoint path.
- **Push on pause, sync on resume** (v20.0.0, narrow note § 5).
- **A frozen app cannot write.** An app frozen for a minute or more runs
  JavaScript when woken but completes no IndexedDB write until its Activity
  resumes (emulator, narrow note § 17). So nothing can be applied before the
  user opens the app. Preloading can only shorten what happens after that.
- **The app's download.** One sync cycle calls `downloadRemoteOps` once
  (`src/app/imex/sync/sync-wrapper.service.ts:619`). The download service
  reads a trusted cursor
  (`src/app/op-log/sync/operation-log-download.service.ts:339`), requests
  pages of 500 with `excludeClient=<own client id>` (`:444-451`,
  `src/app/op-log/core/operation-log.const.ts:207`) until `hasMore` is false
  (`:714`), and returns all ops at once. The caller stores and applies them
  and only then persists the cursor
  (`src/app/op-log/sync/operation-log-sync.service.ts:1275`).
- **A pass may stop short of the server head** (#8763). When the in-memory cap
  is reached, the pass hands over the complete prefix it has, with the cursor
  at the last page (`operation-log-download.service.ts:745-763`). Such a pass
  does not count as "remote checked", defers local conflict resolution of
  rejected uploads, and announces a follow-up sync (`:875-889`,
  `src/app/op-log/sync/rejected-ops-handler.service.ts:413-423`,
  `src/app/imex/sync/sync.effects.ts:270-276`). § 8 builds on this path.
- **Sync does not start offline.** Triggers are dropped while offline
  (`src/app/imex/sync/sync.effects.ts:256-259`, `:328-331`).
- **iOS.** `Info.plist:54-57` declares the `fetch` background mode; no Swift
  code registers a task. Nothing runs in the background.

## 3. The shape

| #   | Piece                                         | Direction | Status                                                              | Note                 |
| --- | --------------------------------------------- | --------- | ------------------------------------------------------------------- | -------------------- |
| 1   | Reminders follow remote changes               | Read      | Shipped (v18.0.0)                                                   | survey note § 2      |
| 2   | Widget follows remote changes (overlay)       | Read      | Decided 2026-10-28, not built                                       | survey note § 3, A.1 |
| 3   | Preload one download for the next app open    | Hold      | **This note**; not recommended now, gated on § 7                    | § 8                  |
| 4   | Done and snooze taps uploaded as sealed items | Send      | Parked; share capture is in releases since v20.0.0, field data open | survey note § 3, A.2 |
| 5   | Push wake-up below 15 minutes                 | Trigger   | Not approved (privacy decision)                                     | long-term plan       |
| 6   | Headless sync runtime                         | Write     | Declined                                                            | survey note § 3, C   |

Pieces 2, 3 and 4 are independent. Piece 2 has a direct user report (#26) and
no sync surface, so it goes first whatever this note decides.

## 4. Preload in one paragraph

After its reminder scan, the worker makes the **same download request the app
would make next** and keeps the server's answer on the phone, still
encrypted. When the app next syncs, it applies that answer first, through the
normal validation, store, apply and cursor path, and fetches the rest with a
live follow-up sync. Changes that were on the server when the worker last ran
appear without waiting for the network. Changes newer than that arrive
**later than today** (§ 8.3). The app is not up to date before it is opened,
and v1 changes nothing when the phone is offline (§ 2).

## 5. Does it earn its place?

- **Demand is weak.** Survey rows that describe "nothing arrives while the
  app is closed" are #26 (widget), #72 and #83 (iOS, file providers), #215 and
  #216 (narrow note § 17). None names a slow first sync on Android with
  SuperSync. #96 ("having to open the app to sync is discouraging") is not
  fixed by preloading: the app still has to be opened. No issue asks for it.
- **The gain is unmeasured, in two ways.** The time saved is one HTTP round
  trip per app open, possibly plus the radio and TLS wake-up. And it is saved
  only on opens where a matching entry exists: the worker must have run, the
  response must have been eligible (§ 8.4), and nothing may have moved the
  app's cursor since. That hit rate is unknown.
- **It trades one delay for another.** The preloaded changes come sooner; the
  newest ones come about 5 seconds later than today (§ 8.3).
- **It touches the riskiest area.** The download and cursor path is where a
  mistake silently omits remote changes.
- **Principles.** No setting, no new UI, no new network destination, no
  analytics. Offline-first is unchanged. But principle 2 asks to decline a
  correct feature whose complexity is not justified, and nothing above
  justifies it yet.

So this note does not recommend building step 1. It recommends step 0, and
records the design so that a later "yes" starts from a reviewed shape.

## 6. Minimal alternatives first

1. **Do nothing.** Push on pause and sync on resume already shipped. If § 7
   shows the round trip is small or the hit rate low, this is the answer.
2. **Start the download earlier on cold start.** If § 7 shows the wait is
   boot and hydration, not network, reorder startup work; no native code and
   no cache.
3. **Preload (§ 8).** Only if the network share and the hit rate are both
   large.

Rejected as too large: an append-only chain of responses (less mobile data,
but multi-entry bookkeeping); a headless WebView (option C).

## 7. Step 0: measure

About two days, no code that ships. Two numbers are needed; the first draft
of this note measured neither correctly.

**A. Time saved per hit.** Existing log lines cannot produce it:
`Downloading remote operations via API...`
(`operation-log-download.service.ts:293`) is written before the key
derivation, the cursor read and the read of all applied op ids (`:320-344`),
and no line marks "remote ops applied". Add a temporary timing log in a local
build:

- **N_net** = duration of the `syncProvider.downloadOps` await for the first
  page (`:444-451`)
- **Total** = resume (or process start) → remote ops applied

Read it from the app's exported log, not `adb logcat`: whether a release
build prints console output there was not verified.

- **Device:** one mid-range Android phone, SuperSync with encryption, an
  account with realistic history.
- **Runs:** 20 resumes and 5 cold starts, each on Wi-Fi, on mobile data and
  once with poor signal; with about 10 and about 200 remote ops waiting.

**B. Hit rate.** The share of app opens for which the worker would have had
an eligible, matching entry. Cheapest honest source: the maintainer's own
phone for one to two weeks with a local build that logs, at each app open,
the worker's last run time, the server head it saw and the app's cursor. No
entry is stored or read.

**Gate (proposal, maintainer's call):** build step 1 only if the median N_net
on mobile data is at least 500 ms **and** at least 40% of Total **and** the
hit rate is at least 50%. Otherwise close this note as "declined: not the
bottleneck", or follow alternative 2 if cold start dominates.

## 8. Step 1: design

### 8.1 Contract

**A preloaded response is a complete prefix of the remote history as of the
moment the worker fetched it (time T). The app treats it as a download pass
that stopped short of the server head.**

That is an existing situation with existing rules (#8763, § 2): the prefix is
stored and applied through the normal path, the cursor moves to its last op,
the remote does not count as checked, and a live follow-up sync is owed.

The first draft claimed more: "as if the app had synced at T and again now".
That is wrong. A sync at T would also have uploaded local changes at T, and a
finished sync marks the remote as checked. The claim here is only "no worse
than a device that received part of a backlog".

What cannot meet the contract is not cached (§ 8.4).

### 8.2 Native side

At the end of `SyncReminderWorker.doWork()`, for SuperSync only:

1. **Target.** The app mirrors `{clientId, sinceSeq, appVersion}` to native
   from the one place every cursor write passes,
   `SuperSyncProvider.setLastServerSeq`
   (`packages/sync-providers/src/super-sync/super-sync.ts:347`; the cursor is
   written from more than ten call sites). No target, no preload.
   `appVersion` comes from JavaScript, because a legacy online-mode shell runs
   a web bundle of a different version than the APK.
2. **Skip when it cannot help.** Fetch only if the server head is above the
   target's `sinceSeq` and differs from the stored entry's `latestSeq`. The
   reminder scan sees `latestSeq` per page (`service/SyncReminderWorker.kt:114-119`)
   but does not return it; that is a small refactor. Skip also while the app
   is in the foreground or was within the last few minutes: its own sync has
   moved the cursor or is about to.
3. **Request.** `GET /api/sync/ops?sinceSeq=<target>&excludeClient=<clientId>&limit=500&appVersion=<v>`,
   the parameters the provider builds (`super-sync.ts:305-330`, `:788-798`).
   `excludeClient` is required: without it the server returns the phone's own
   ops, applies a different gap rule and builds a different snapshot clock
   (`packages/super-sync-server/src/sync/services/operation-download.service.ts:273`,
   `:333-339`, `:378`).
4. **Store or delete.** If the response is eligible (§ 8.4), write it
   atomically (temp file, then rename) to `cacheDir`, replacing any previous
   entry. Otherwise delete the entry. Metadata stored beside the body:
   `{v, baseUrlHash, clientId, sinceSeq, limit, appVersion, credentialGeneration, latestSeq, fetchedAt}`.
5. **Same lock as the reminder writes.** Store under
   `synchronized(BackgroundSyncCredentialStore)` after a `credentialsChanged()`
   check, as the worker does for its own writes (`service/SyncReminderWorker.kt:76-78`).

`cacheDir` is not included in Android backup and may be evicted by the OS at
any time. Both are wanted: the entry is disposable.

`// shortcut: one entry, re-downloaded from the app's cursor whenever the
server head moves, capped at one page — append-only chain if mobile data
matters (§ 11).`

### 8.3 App side

Android native, SuperSync, plain incremental download only. Not for
`forceFromSeq0`, `includeOwnAndAppliedOps` or `isReDeliveryRetry`
(`operation-log-download.service.ts:104-106`, `:381-384`).

**Where the body enters.** In the SuperSync provider's `downloadOps`
(`packages/sync-providers`), through a new optional dependency in its deps
object. Only there does the body pass the same validator as a network body
(`super-sync.ts:331`). `WrappedProviderService` is an epoch-checking proxy and
is the wrong place. The provider must **not** set its server-capability flag
from a preloaded body (`:332-334`); see Q6.

**How the pass ends.** This needs one new branch in the download loop; the
first draft's "the loop is not changed" was wrong. The cycle calls the
download once, and a page with `hasMore: false` ends it as a finished sync
with no live request. Two ways to add the live part:

- **A (proposed): end the pass as a checkpoint.** After a preloaded page the
  loop stops and reports the page's last `serverSeq` as a checkpoint, the
  path a capped backlog takes today (§ 2). The remote is not marked as
  checked, rejected uploads are not resolved locally in this cycle, and the
  existing follow-up request brings the live sync. It reuses a generic path
  (sync rule 12).
- **B: a second download call in the same cycle.** No extra delay, but the
  cycle orchestrator branches on the download outcome in several places
  (`sync-wrapper.service.ts:639`, `:648`, `:744`, `:869-871`) and would have
  to handle every first-pass outcome (cancelled dialog, incompatible op,
  server migration, local-win counts) before a second pass. Larger and
  riskier.

**Cost of A.** The follow-up runs through the scheduler, which waits 5
seconds after any sync settles so that day-change effects get an idle window
(`background-sync-scheduler.service.ts:200-219`, `SYNC_MIN_INTERVAL`). So
changes made after T reach the user about 5 seconds plus one upload later
than today. Skipping the floor for this follow-up is what the scheduler's own
comment warns against; see Q2.

**Steps.**

1. At the start of an eligible download, read the entry through the bridge
   (`peek`, not take).
2. Use it only if `clientId`, `sinceSeq` (the trusted cursor the loop is about
   to send), `limit`, `appVersion` and the base URL equal the request, and
   native reports the current credential generation. Otherwise ignore it.
3. Run the pass as in A. Clear the entry afterwards in every case.

A body that does not parse or validate is dropped without a user-visible
error and the same call goes on live. After validation, an error is handled
as for a live download: the same ops would arrive live and fail the same way.

### 8.4 What is never cached

Fail-closed, checked in Kotlin before storing. The check works on the wire
format: only `payload` is encrypted; op type, ids and clocks are plaintext
(`operation-download.service.ts:75-94`).

- HTTP status other than 200, or a body that is not a JSON object.
- Any top-level key outside `ops`, `hasMore`, `latestSeq`, `serverTime`,
  `capabilities`. This excludes `gapDetected` and `snapshotVectorClock`,
  which the server omits unless set (`sync.routes.ts:196-204`), and any field
  a future server adds.
- `hasMore: true` (backlog above one page).
- An empty `ops` list.
- Any op whose `opType` is not `CRT`, `UPD`, `DEL`, `MOV` or `BATCH`
  (`packages/sync-core/src/operation.types.ts:5-10`). This excludes full-state
  ops and any future type.
- Any op with a key outside the known per-op set, or with `syncImportReason`
  or `repairBaseServerSeq` set. Both are plaintext markers for ops that need
  special handling.
- A body above 1 MB.

For `hasMore: true` and for an oversized body, remember the target as "over
cap" and do not fetch again until the target changes. Without that memo the
worker would download the same megabyte every 15 minutes.

`serverTime` is **removed** before storing. The app compares it with the
device clock (`operation-log-download.service.ts:564-567`); a value that is
hours old would raise a false clock-drift warning. The field is optional
(`packages/sync-providers/src/provider-types.ts:141`). This is the only edit
to the body.

### 8.5 Invalidation

- **Cursor moved.** The mirror call carries the new `sinceSeq`; native deletes
  an entry fetched for another one. A stale entry that survives cannot match
  in § 8.3 step 2. An upload also moves the cursor
  (`operation-log-upload.service.ts:341`, `:693`); the entry then simply no
  longer matches.
- **Credentials or password really changed.** A native generation counter is
  bumped and the entry deleted, **only when the stored value differs**. The
  app re-sends unchanged credentials and password on every launch
  (`src/app/features/android/store/android-sync-bridge.effects.ts:196-240`),
  so an unconditional bump would delete every entry just before it is read.
  The store already has the comparisons to hang this on
  (`service/BackgroundSyncCredentialStore.kt:131`, `:247`).
  `clearSuperSyncCredentials` always deletes.
- **Crash between apply and clear.** If the cursor was persisted, the entry no
  longer matches. If not, the pass runs again; ops already stored are skipped
  (`operation-log-download.service.ts:344`,
  `operation-log-store.service.ts:829`).
- **Old shell or old APK.** The bridge methods are optional (`?.`); a side
  that lacks them never mirrors or never reads, and nothing is preloaded.

## 9. Sync correctness

| Concern                         | Assessment                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cursor safety fence             | Kept. The worker's own cursor is untouched and still display-only. The app's cursor advances only in the app, after store and apply, as today.                                                                                                                                                                                 |
| Replay determinism              | No new action, op or apply path. Remote ops are applied by the existing remote-apply path, so effects are not re-triggered.                                                                                                                                                                                                    |
| Sync status                     | A preloaded pass must not show "in sync". Design A inherits this from the checkpoint path, which skips `markRemoteChecked` (`operation-log-download.service.ts:875-882`). Design B would need its own guard.                                                                                                                   |
| Conflicts resolved in two steps | Remote ops up to T are resolved first, the rest in the follow-up. A capped backlog does the same today. Local-win ops keep their original timestamp, so the obvious last-writer-wins skew does not occur (reviewer-checked, § 17). Other staged-versus-batched differences are **not** ruled out; § 12 test 3 exists for this. |
| Rejected uploads                | The first cycle uploads with remote ops still unseen. The rejection handler already defers local resolution in that state (`rejected-ops-handler.service.ts:413-423`).                                                                                                                                                         |
| Vector clocks                   | Native reads and writes no clock. Responses with `snapshotVectorClock` are not cached.                                                                                                                                                                                                                                         |
| Server history changed after T  | The pass applies ops that were valid at T; the follow-up then sees the gap or snapshot and takes the existing path.                                                                                                                                                                                                            |
| `SYNC_IMPORT` / `BACKUP_IMPORT` | Remote ones are never cached (§ 8.4). A local import after T filters the preloaded ops as it would filter live ones (`SyncImportFilterService`).                                                                                                                                                                               |
| Released clients                | No wire, schema or persisted-model change. Other devices cannot tell that a preload happened.                                                                                                                                                                                                                                  |
| Fail-closed stop                | No new multi-entity crossing; no action type added.                                                                                                                                                                                                                                                                            |
| Server-side effect              | A request with `excludeClient` records the device as seen and stores its app version (`sync.routes.ts:153-163`). A phone that is never opened would stay "recently seen" in the Devices dialog for as long as the worker runs, instead of ageing out. Diagnostics only; see Q3.                                                |

## 10. Failure modes

| #   | Failure                                                             | Result                                                                                                                                                                    |
| --- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Kotlin builds a different request than the provider                 | Entry never matches; no preload, no harm. A shared fixture test pins both builders (§ 12).                                                                                |
| F2  | The eligibility check misses a response that needs special handling | **The data-loss case.** Mitigated by the three allowlists (top-level keys, op types, per-op keys); the residual risk is a future semantic change inside an allowed field. |
| F3  | Entry outlives a password change                                    | Prevented by the generation counter. If it failed, the pass would report a decrypt error a live sync would not.                                                           |
| F4  | Worker and app run at the same time                                 | The worker writes a file; the app reads it. The atomic rename prevents a half-written read; a mismatch is ignored.                                                        |
| F5  | Worker never runs (battery restrictions, Doze, standby bucket)      | No entry; today's behaviour.                                                                                                                                              |
| F6  | Entries are deleted or never match in practice                      | The feature silently does nothing while still costing data. Needs a debug-log line per open ("preload used / none / mismatch") to notice.                                 |
| F7  | Two update waves on open (preloaded, then live about 5 s later)     | Accepted in design A; this is the trade-off of § 5.                                                                                                                       |

## 11. Costs

- **Mobile data.** One extra request per worker run in which the server head
  moved, each re-downloading the whole backlog since the app's cursor, up to
  one page. The worker's reminder download stays as it is, so the worker
  roughly doubles its traffic, and more while a backlog grows on a rarely
  opened phone. Bounded by the one-page and 1 MB caps and the "over cap"
  memo. Step 0 B should also report expected megabytes per month.
- **Battery.** One more request on a connection the worker already opened.
- **Privacy.** The entry holds what the server sent: encrypted payloads plus
  plaintext envelope fields (action types, entity ids, clocks). It stays in
  app-private storage outside backups, and the same device already holds the
  decrypted state. Nothing new leaves the phone.
- **Long-term cost.** Kotlin gains a dependency on the download request
  parameters, five response field names and the per-op key set. A change to
  any of them needs the Kotlin side updated, or preloading silently stops
  (F1, F6) rather than breaks. Three new bridge methods, a new dependency in
  the shared provider package, one new branch in the download loop.
- **Effort.** About 2.5 to 3 weeks: Kotlin 3–4 days, provider and app 4–5
  days, tests 4–5 days, plus the sync PR review flow. (First draft: 1.5 to 2
  weeks, before the review showed the loop and the provider package change.)

## 12. Test strategy

Written before the implementation. Two layers, and they do not overlap.

**App behaviour: SuperSync E2E with the fake Android bridge**
(`e2e/tests/sync/supersync-android-pause-push.spec.ts` is the model). The fake
bridge is a JavaScript stub that is loaded with a body captured from the real
test server for client A's cursor. It proves nothing about Kotlin.

1. **Preloaded ops arrive before the network.** B edits; A's live
   `/api/sync/ops` response is delayed by the test; A resumes; B's edit is
   visible on A before the delayed response is released. Then both clients
   converge. (Blocking the network instead would prove nothing: sync does not
   start offline, and without the delay the test passes with the feature
   removed.)
2. **Status.** After the preloaded pass and before the follow-up, A does not
   show "in sync". If the follow-up fails, A shows the error.
3. **Same result as without it.** A has an unsynced local edit to the task B
   edited at T, and B edits it again after T. Run once with a preload and
   once without; final state on both clients is identical, in both conflict
   directions.
4. **Stale entry.** Cursor moved, other client id: ignored, live sync is
   correct.
5. **Replay.** The entry is offered twice: no duplicate ops, no error.
6. **Bad body.** Truncated JSON: no user-visible error, live sync is correct.
7. **Old `serverTime`.** No clock-drift warning.

**Native behaviour: JVM unit tests** (none exist yet for a cache or for
request parity). Each rule of § 8.4; the over-cap memo for both caps; deletion
on a real credential or password change; **an identical re-send keeps the
entry**; request parity with the TypeScript provider from a shared fixture
(as `tools/generate-android-crypto-fixtures.mjs` does for crypto).

Not testable in either layer: the real worker schedule, Doze and the freezer.
One device check before release.

## 13. iOS

Preloading is the cheapest possible iOS background piece, because the body
stays encrypted and native code needs no crypto: a `BGAppRefreshTask` that
makes one request and writes one file. It still needs the token, client id and
cursor mirrored through a new small plugin, and has no E2E harness. iOS runs
such tasks when it chooses, for about 30 seconds, and never after a
force-quit, so the hit rate would be lower than on Android. Consider it only
after step 1 has shown a measured gain on Android in a release. The
2026-10-28 decision "no native background work on iOS" stands until then.

## 14. Not proposed

- Applying or uploading ops while the app is closed (option C).
- Using or sharing the reminder worker's cursor.
- Serving the reminder scan from the preload request. It would remove the
  double download, but changes the reminder path (own ops excluded). Follow-up
  at the earliest.
- Running the preloaded pass while offline. It needs a sync entry point that
  works without a network; a separate step once step 1 has proven itself.
- A setting.

## 15. Open questions

1. **Q1:** does the measurement pass the gate (§ 7), including the hit rate?
2. **Q2:** is "newest changes about 5 seconds later" acceptable (design A)?
   If not, the choice is design B or an exemption from the scheduler floor,
   both of which need their own review.
3. **Q3:** is a permanently "recently seen" closed phone acceptable in the
   Devices dialog? The alternative is a server parameter that skips the
   device record, which self-hosted servers must pick up.
4. **Q4:** is the one-page, 1 MB cap right, or should preload require an
   unmetered network?
5. **Q5:** on a cold start the first sync is the awaited initial sync that
   opens the gate for background work. Does ending it as a checkpoint change
   what that gate assumes?
6. **Q6:** the first cycle uploads without a fresh server-capability flag
   (`operation-log-upload.service.ts:894`, `:1033`). Confirm that the "not
   supported" branch only postpones work and loses nothing.

## 16. Recommendation

1. Do not build the preload step now. Demand is unproven, the gain is
   unmeasured, and it delays the newest changes.
2. Build the widget overlay (piece 2) first; it has a user report and no sync
   surface.
3. Run step 0 (§ 7) only if slow first sync on Android is actually reported
   or felt. It costs about two days and decides the rest.
4. Build step 1 only if the gate passes and Q2 is answered, as one sync PR
   with the tests of § 12 written first.
5. Keep pieces 4 to 6 as they are.

## 17. Review

Adversarial review by a fresh-context sub-agent, 2026-11-30. Each finding was
re-checked against the code before it was applied.

| #   | Finding                                                                                                   | Result                                                                                                     |
| --- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | One download call per cycle; a `hasMore: false` page ends it with no live request. "Loop unchanged" false | Fixed: § 8.3 redesigned on the checkpoint path                                                             |
| 2   | A preloaded pass would mark the remote as checked ("in sync") from stale data                             | Fixed: § 8.1, § 9, § 12 test 2                                                                             |
| 3   | Bumping the generation on every credential call deletes the entry at each launch                          | Fixed: § 8.5, native test added                                                                            |
| 4   | "As if synced at T" overstated; staged conflict resolution not proven equal                               | Fixed: § 8.1 weakened; § 12 test 3 extended. Residual risk in § 9                                          |
| 5   | E2E test 1 contradicted the offline scope and passed without the feature                                  | Fixed: § 12 rewritten; Kotlin coverage stated                                                              |
| 6   | Oversized bodies re-downloaded every run; useless fetches while the app is open                           | Fixed: § 8.2 step 2, § 8.4                                                                                 |
| 7   | Gate ignored the hit rate                                                                                 | Fixed: § 7 B                                                                                               |
| 8   | Gate measured boot and key derivation as "network"; cited log lines cannot produce the numbers            | Fixed: § 7 A                                                                                               |
| 9   | Per-op markers (`syncImportReason`, `repairBaseServerSeq`) not covered by the allowlists                  | Fixed: § 8.4                                                                                               |
| 10  | Injection above the provider bypasses the validator and capability flag                                   | Fixed: § 8.3; Q6 opened                                                                                    |
| 11  | Cursor mirror needs the single choke point; worker does not return `latestSeq`                            | Fixed: § 8.2                                                                                               |
| 12  | Device record: a closed phone never ages out                                                              | Stated in § 9; Q3 stays open                                                                               |
| 13  | Six wrong or imprecise line references                                                                    | Fixed                                                                                                      |
| —   | "Trigger an earlier foreground sync from the worker's knowledge"                                          | Not applied: resume already triggers a sync                                                                |
| —   | "Cut the note to a short declined note"                                                                   | Not applied: the design is kept so a later decision starts reviewed; the recommendation now says "not now" |
