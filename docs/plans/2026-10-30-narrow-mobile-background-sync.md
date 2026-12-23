# Narrow mobile background sync: push on pause and on notification actions

> **Status: Step 0 shipped in v20.0.0** (#11330, § 5); step 1 does not work
> on a frozen app as designed (emulator, § 17), so only its ack-after-persist
> part shipped, for the widget queue (#12069); step 2 and § 14 stay parked (§ 16).
>
> **Owner / tracking:** Unassigned; #11365.
> Each implementation step is a sync PR (AGENTS.md sync rules 15–16).
>
> **Last verified against the code:** 2026-12-15 (`63f778da81`)
>
> **Removal condition:** delete once the steps in § 5 are shipped or declined
> in an issue; move anything that still matters into
> [android-background-sync-improvements.md](../long-term-plans/android-background-sync-improvements.md).

This note narrows [the survey background-sync note](2026-10-28-survey-mobile-background-sync.md)
(read that first: options A/B/C and the 2026-10-28 decisions still hold) to
the **outbound** half. A change made on the phone should leave the phone
while the OS still lets the app run. It does not try to sync while the app is
dead.

**Sections:** [1. Problem and scope](#1-problem-and-scope) ·
[2. What already exists](#2-what-already-exists) ·
[3. What runs where](#3-what-runs-where) ·
[4. Minimal alternative first](#4-minimal-alternative-first) ·
[5. Proposal](#5-proposal) ·
[6. Getting a tap into the op-log](#6-getting-a-tap-into-the-op-log) ·
[7. Vector clocks and conflicts](#7-vector-clocks-and-conflicts) ·
[8. Per provider](#8-per-provider) ·
[9. Failure modes](#9-failure-modes) ·
[10. Data-loss risks](#10-data-loss-risks) ·
[11. Test strategy](#11-test-strategy) ·
[12. Does it earn its place?](#12-does-it-earn-its-place) ·
[13. Android WorkManager periodic sync: later step?](#13-android-workmanager-periodic-sync-later-step) ·
[14. Open questions](#14-open-questions) ·
[15. Recommendation](#15-recommendation)

## 1. Problem and scope

**Survey (2026 export, 141 responses; `#N` = 0-based CSV row, as in the
sibling note. Answers are paraphrased, never quoted.)** "Mobile apps" is the
most-picked focus area (50), and "Sync reliability" got 32 votes. 123
responses use a phone: SuperSync 60, Dropbox 30, Nextcloud 10, other WebDAV
8, local file 7.

| #   | Platform / provider    | Paraphrase                                                                      |
| --- | ---------------------- | ------------------------------------------------------------------------------- |
| #25 | Android, WebDAV        | A notification "done" does not reach the server until the app is opened.        |
| #88 | Android + Windows, SS  | A reminder dismissed on the phone is still open on the desktop.                 |
| #89 | Nextcloud (mobile)     | After adding a task on mobile, has to press sync by hand.                       |
| #96 | Android + Windows, SS  | Having to open the app for it to sync is discouraging.                          |
| #36 | Android + desktop, DBX | Conflicts appear when one device did not get time to sync before using another. |
| #13 | Android, local file    | The rare conflict comes from not giving the devices time to sync.               |
| #26 | Android, SS            | The widget is behind and cannot refresh without opening the app.                |
| #72 | iOS, WebDAV            | No background sync on iOS.                                                      |
| #83 | iOS, Dropbox           | No background sync while the app is closed on iOS.                              |

The running timer following the user between devices is handled in
[the cross-device time-tracking note](2026-10-28-survey-cross-device-time-tracking.md).
This design only makes sure the tracking ops that already exist leave the
phone on pause.

**In scope**

1. A notification action (done, snooze) taken while the app is in the
   background becomes an op and is pushed. If the app is dead, it is pushed
   on the next launch. See § 3 for why "killed" cannot mean "pushed now".
2. Going to the background flushes pending ops and pushes them.
3. The widget is refreshed after any sync that runs while the app is in the
   background.

**Out of scope:** periodic sync while the app is dead (iOS largely forbids
it; Android is discussed in § 13), inbound freshness while the app is dead
(the widget overlay A.1 is already decided in the sibling note), and native
op-log writers (option C, declined).

## 2. What already exists

Most of items 2 and 3 already exist. The gaps are timing and delivery. The
table shows the code before step 0 (`ed27bd1e95`); § 5 "As implemented"
covers what step 0 changed.

| Need                          | Current code                                                                                                                                                                                                                                                                                                                                  | Gap                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flush on background           | `appStateChange` → `BackgroundTask.beforeExit` → `OperationWriteFlushService.flushPendingWrites()` (`src/main.ts:614-643` Android, `:646-667` iOS; flush service `src/app/op-log/sync/operation-write-flush.service.ts:71`). iOS first dispatches accumulated tracked time (`main.ts:659`).                                                   | Flushes to IndexedDB only, with no push. On Android, `BackgroundTask` does not extend execution (the plugin README says there is no Android implementation).                                                                                                                                                                                                                        |
| Push on background (Android)  | `onPause$` → `I_PAUSE_APP`, throttled to 10 s (`src/app/imex/sync/sync-trigger.service.ts:255`). While the app is backgrounded and JS is alive, `I_MOBILE_ONLY_BACKGROUND_TIMER` fires every `syncInterval` (`:243-251`; default 1 min, `default-global-config.const.ts:251`).                                                                | Goes through the fire-and-forget `BackgroundSyncSchedulerService.request()` (`sync.effects.ts:194-235`, `background-sync-scheduler.service.ts:177`). The 5 s duty-cycle floor (`background-sync-scheduler.service.ts:213-218`, `SYNC_MIN_INTERVAL` `sync.const.ts:25`) defers a pause that comes within 5 s of the previous sync, and the 10 s pause throttle can drop it entirely. |
| Push on background (iOS)      | `visibilitychange: hidden` → `I_VISIBILITY_HIDDEN`, not throttled (`sync-trigger.service.ts:157-162`).                                                                                                                                                                                                                                        | Same scheduler path. It is not awaited inside the `beforeExit` budget, so iOS can suspend the WebView mid-request.                                                                                                                                                                                                                                                                  |
| Sync on resume                | Android: `I_RESUME_APP` (`sync-trigger.service.ts:254`), throttled to 10 s. SuperSync also downloads when the WebSocket triggers it (`op-log/sync/ws-triggered-download.service.ts`).                                                                                                                                                         | **iOS has no resume trigger.** It only opens the sync window (`:76-78`). The next sync is the first `touchstart`, throttled to 15 min (`:111-115`, `:42`), the file-provider interval timer, or a SuperSync WebSocket download (not verified on iOS resume).                                                                                                                        |
| Widget refresh after sync     | `pushOnSyncWindowEnd$` (`src/app/features/android/store/android-widget.effects.ts:104-113`) plus `pushOnPause$` (`:118-124`).                                                                                                                                                                                                                 | None while JS runs. **Item 3 needs no new code**; it follows from item 2.                                                                                                                                                                                                                                                                                                           |
| Android notification done     | The receiver cancels the notification, removes the alarm and queues the task id (`receiver/ReminderActionReceiver.kt:72-87`; `ReminderDoneQueue.addTaskId` `widget/ReminderDoneQueue.kt:20`). The queue is drained on cold start (`src/app/features/android/android-interface.ts:313-353`) and on resume (`store/android.effects.ts:81-123`). | **No drain signal.** A paused but live app does not apply the tap until the next `onResume`. Compare the tracking/focus actions, which send `ACTION_DRAIN` (`receiver/NotificationActionReceiver.kt:33,71`; `CapacitorMainActivity.kt:100`).                                                                                                                                        |
| Android notification snooze   | Native reschedules the alarm, then `ReminderSnoozeQueue.addSnoozeEvent` (`ReminderActionReceiver.kt:107`).                                                                                                                                                                                                                                    | Same: no drain signal.                                                                                                                                                                                                                                                                                                                                                              |
| Applying a queued done/snooze | `ReminderModule._handleAfterDataLoaded` waits for the initial sync and data load (`src/app/features/reminder/reminder.module.ts:300`, #8551). `_handleDoneAction` (`:426`) runs `sync()`, then skips a missing or done task, else `TaskService.setDone`. `_handleSnoozeAction` (`:496`) works the same way.                                   | The queue is read **and cleared** (`ReminderDoneQueue.getAndClear` `:29`) before the op is persisted (§ 10, risk R1).                                                                                                                                                                                                                                                               |
| iOS notification actions      | `LocalNotifications.registerActionTypes` without `foreground` (`src/app/core/platform/capacitor-notification.service.ts:97`). Listeners at `:122` and `:335`; handled in `reminder.module.ts:265-359`. The plugin holds the event until a listener registers (`retainUntilConsumed`).                                                         | No native queue. The retained event is held only in the plugin's memory (§ 10, risk R2). `ios/App/App/AppDelegate.swift` has no notification code.                                                                                                                                                                                                                                  |

Path prefix for Kotlin files:
`android/app/src/main/java/com/superproductivity/superproductivity/`.

## 3. What runs where

All op-log writes and all sync I/O run in the WebView (Angular, IndexedDB
`SUP_OPS`). Native code only queues intents and touches notifications and
alarms. There is no headless JS path on either platform.

| App state                             | Android                                                                                                                                                                                                | iOS                                                                                                                                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Foreground                            | Everything runs.                                                                                                                                                                                       | Everything runs.                                                                                                                                                                              |
| Just backgrounded                     | JS keeps running. Capacitor's `KeepRunning` defaults to true (`@capacitor/android` `Bridge.java:463-464`), so the WebView does not pause its timers. A broadcast receiver can reach the live Activity. | About 30 s of `beginBackgroundTask` time, via `BackgroundTask.beforeExit`. After `finish()`, or when the budget runs out, the WKWebView is suspended.                                         |
| Backgrounded a while (process cached) | The process may be frozen by the cached-app freezer (Android 14+). A broadcast delivery thaws it for 10 s; **the drain then runs, but no op is written until the next resume** (emulator, § 17).       | Suspended: no JS. A non-foreground notification action may wake the app briefly, but the plugin forwards the event and finishes at once, so a WebView sync is not expected to fit (§ 14, Q2). |
| Killed                                | No WebView. The receiver writes the SharedPreferences queue; the next launch drains it. Nothing can record an op until then.                                                                           | The action may relaunch the app in the background, but no JS work can be counted on. Today the tap survives only as the plugin's in-memory retained event.                                    |

Consequence: "record the op and push it while killed" is impossible without
a second op-log writer (option C, declined) or a server-side intent queue
(option A.2, parked until share capture M2 has been in a release). This design
does the reachable part. A tap made while the process is alive is pushed at
once. A tap made while it is dead is durable and pushed first thing on the
next launch.

## 4. Minimal alternative first

**Step 0 alone may resolve most reports.** It needs no native code and no
change to any persisted format.

1. **Awaited push on background.** In the existing `beforeExit` callbacks
   (`main.ts:626-667`), after `flushPendingWrites()`, call
   `SyncWrapperService.sync()` directly (`sync-wrapper.service.ts:313`), the
   same awaited path the scheduler contract reserves for initial and
   before-close syncs (`background-sync-scheduler.service.ts:31-34`). Race it
   against a budget (about 20 s on iOS, below the 30 s expiry so `finish()`
   is called by us; the plugin's expiration handler would end the task
   anyway, `BackgroundTask.swift:14-18`, but mid-push). Drop
   `I_PAUSE_APP`, and on iOS `I_VISIBILITY_HIDDEN`, so the same event does
   not cause two syncs. Skip the call if a sync is already running (the
   cycle guard already does this) or if offline.
2. **Immediate sync on iOS resume.** Add `iosInterface.onResume$`
   (`src/app/features/ios/ios-interface.ts:17-22`) to the iOS trigger set,
   matching Android's `I_RESUME_APP`. This is the sibling note's decision
   ("measure the first sync after resume and fix it if slow"); § 2 shows why
   it is slow.
3. **Widget:** nothing to add. `pushOnSyncWindowEnd$` refreshes the widget
   when the step-1 sync settles.

What step 0 does not fix: a notification "done" tapped while the app is
paused waits for the next resume (Android) or for JS to run at all (iOS).
#25 and #88 are exactly that case if the phone app was in the background,
not killed. So step 0 is necessary, but it does not cover item 1 of the scope.

Ship step 0, then re-check #25/#88/#89 style reports for one release before
doing step 1.

## 5. Proposal

### Step 0: KISS (§ 4)

The cost is two small app-side changes plus E2E tests. It touches the sync
trigger path, so it is a sync PR.

As implemented:

- `BackgroundExitSyncService.flushAndPush()` (`src/app/imex/sync/`) persists
  pending ops, then calls `sync()`; both race a 20 s budget, so a hung write
  still lets iOS reach `finish()`. It skips the
  push when offline, without a ready provider, before the initial sync, with
  "only sync manually" on, for a file provider with its sync interval off
  (the same gate SyncEffects applies to the triggers this replaces), with no
  unsynced op, or under `__SP_E2E_BLOCK_AUTO_SYNC`. While another
  sync is running it waits for it to settle, inside the same budget, because
  a scheduler rerun would hit the floor again. It yields a
  microtask before `sync()` so a finishing sync unwinds first, and waits
  again if a side channel claims the cycle during that hop.
- **Android** calls it at the end of
  `AndroidForegroundTrackingEffects.flushOnPause$` on the native `onPause$`,
  after the tracked time is dispatched, so the push includes that op. It
  replaces `I_PAUSE_APP`, and runs even when a flush step fails. It does not
  use `beforeExit`: the plugin's Android `beforeExit` runs its callback at once
  but grants no extra time (`BackgroundTaskPlugin.java`, "No-op for now"), and
  it would not order the push after the time flush. The Android flush in
  `main.ts` stays: it is a second, harmless flush.
- **iOS** calls it from the existing `beforeExit` callback on
  `appStateChange` (inactive) in `main.ts`, after the tracked-time dispatch,
  replacing that callback's flush-only body and `I_VISIBILITY_HIDDEN` on iOS
  native (web keeps it). Not on `pause` (didEnterBackground): that arrives
  later, possibly after the earlier task finished and iOS suspended the
  WebView. `appStateChange` also fires on willResignActive (Control Center,
  notification shade); the unsynced-op gate makes those usually cost no sync.
  `I_RESUME_APP` now fires on `iosInterface.onWillEnterForeground$`
  (`resume`), not on didBecomeActive, so closing Control Center does not sync.
- E2E 1 is `e2e/tests/sync/supersync-android-pause-push.spec.ts`. iOS has no
  E2E harness: the background body is unit-tested (`handleIosBackground`, in
  `src/app/features/ios/`), but not its event wiring in `main.ts` or the
  `SyncTriggerService` resume trigger.

### Step 1: Android, push notification actions taken while the app is alive

1. **Drain signal.** After queuing, `ReminderActionReceiver` sends a
   contentless LocalBroadcast, the same pattern as `ACTION_DRAIN`. The live
   Activity forwards it to JS, which drains the done/snooze queues through
   the same `onReminderDone$` / `onReminderSnooze$` subjects the resume
   drain uses (`android.effects.ts:81-123`). No new action types: the drain
   still ends in `TaskService.setDone` or the existing snooze dispatch.
2. **Ack after persist (prerequisite for 1).** Replace read-and-clear with
   peek plus acknowledge, as `CaptureInbox.acknowledge` already does
   (`widget/CaptureInbox.kt:192`, `webview/JavaScriptInterface.kt:526`).
   Each queue entry gets a native-generated `id`. JS acknowledges the id
   only after the resulting op is durable (`flushPendingWrites()`), or after
   it decided to skip the entry (task gone or already done). Section 10 (R1)
   explains why this must come with the drain signal and not after it.
3. **Push.** The resulting op takes the normal path. SuperSync uploads
   immediately (`immediate-upload.service.ts:120`, 2 s debounce). File
   providers get a direct `sync()` after the drained ops are flushed,
   because their periodic path is not guaranteed to run before the freezer
   (`immediate-upload.service.ts:163` excludes file providers on purpose to
   save API calls; one sync per user tap does not undo that).
4. **Order inside the drain.** Keep the current `sync()` → check → dispatch
   order of `_handleDoneAction`. Downloading first lets "already done
   elsewhere" be detected instead of creating a conflict (§ 7).

### Step 2: iOS (only after measurement, § 14 Q2)

If a device test shows that the JS listener does not reliably receive
actions taken while the app is suspended or killed, add a native queue: an
`UNUserNotificationCenterDelegate` wrapper, or a Capacitor plugin hook that
writes `{id, type, taskId, at}` to `UserDefaults` before the plugin
completes. It mirrors the Android queue and uses the same ack contract.
Otherwise the iOS work is step 0 only. Do not add `foreground: true` to the
actions: opening the app on "done" is what the non-foreground action exists
to avoid.

### Not proposed

A native "done" that writes to the server while the app is dead. That is
option A.2. Its preconditions (share capture M2 in a release, a capability
gate for released clients) are unchanged.

## 6. Getting a tap into the op-log

- **Native stores intents, never ops.** A queue entry is `{id, taskId,
[newRemindAt, reminderType], at}`. The op is created in the WebView, by a
  normal persistent action dispatched from local code, and captured by the
  op-log meta-reducer and `persistOperation$`
  (`src/app/op-log/capture/operation-log.effects.ts:123`). One tap leads to
  one dispatch, which leads to one op. The client id, vector clock and
  schema are exactly those of a UI tap.
- **No re-trigger on replay.** The drain is fed from the native queue, not
  from an action stream, so a remote `setDone` arriving through
  `bulkApplyOperations` never reaches it. Effects that react to the local
  `setDone` keep using `LOCAL_ACTIONS` (rule 1).
- **Duplicates.** At-least-once delivery (peek plus ack) with idempotent
  apply:
  - Done skips a task that is missing or already done (`reminder.module.ts:426-445`).
  - Snooze should skip when the task's reminder already equals `newRemindAt`.
    Without that check, a redelivered snooze writes a second, value-equal op:
    harmless, but noise.
  - The id makes a double drain in one session (cold-start ReplaySubject
    plus resume drain plus drain signal) a no-op. JS keeps a set of
    in-flight ids until it acknowledges them.
- **Nothing else from native writes synced state.** The receiver's
  notification/alarm changes are device-local (`ReminderAlarmStore`). The
  synced reminder change comes only from the WebView op.

## 7. Vector clocks and conflicts

- **No new clock semantics.** The op carries the device's own clock,
  incremented at dispatch time in the WebView. No native code touches a
  clock, so `MAX_VECTOR_CLOCK_SIZE` and pruning are unaffected.
- **Concurrency is the same as a UI tap made at drain time.** If the drain
  syncs first (§ 5, step 1.4), the op happens-after every remote op already
  on the server, so there is usually no CONCURRENT conflict. Without the
  download first, a concurrent edit to the same task resolves through the
  existing field-level LWW. Both are existing paths; no new action reaches
  `UnsupportedMultiEntityConflictError` (rule 14).
- **Stale intent.** The downside of "sync first, then apply": a tap made
  while the app was dead is applied at drain time and happens-after a later
  edit made elsewhere. Example: done at 09:00 on the phone (app killed),
  un-done on the desktop at 10:00, phone opened at 11:00 → done wins. This
  is **today's behavior** and not made worse here. Step 1 makes the window
  shorter for the alive case. A guard (skip if `task.modified`,
  `task.model.ts:154`, is newer than the entry's `at`) would need evidence
  of harm first (rule 15). Record it as an issue, not part of this work.
- **`SYNC_IMPORT` / `BACKUP_IMPORT`** received during the pause sync drops
  concurrent pending ops by design (rule 7). Pushing earlier shrinks that
  window; it does not change the semantics.

## 8. Per provider

| Provider                | Pause push (step 0)                                                                                                                                                                      | Drained tap (step 1)                             | Fits iOS ~20 s budget?                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| SuperSync               | Upload of pending ops, plus download. Small requests; ops are deduplicated server-side by op id, so a cut-off upload is retried safely.                                                  | Immediate upload (2 s debounce) already applies. | Usually. E2EE: the key is persisted (below), but a cold Argon2id derivation costs time; measure (§ 14 Q3). |
| Dropbox / OneDrive      | Full file cycle: download, merge, upload with API compare-and-swap. Token refresh via refresh token works in the background if online (`dropbox-api.ts:293`, `onedrive.ts:445`).         | Direct `sync()` after flush.                     | Often. A cut-off upload loses nothing: ops are acknowledged only after upload.                             |
| WebDAV / Nextcloud      | Full file cycle. `getFileRev` is a full GET, and 90 s syncs are ordinary (`background-sync-scheduler.service.ts:203-204`). Strong ETags give CAS; weak or missing ETags are best-effort. | Direct `sync()` after flush.                     | **Often not.** A cut-off cycle is crash-equivalent (epoch fence / deferred acks), so the ops go next time. |
| LocalFile (Android SAF) | Local write; fast. Single-writer, backup-only; the transport (e.g. Syncthing) runs outside the app, so pushing on pause mainly gives that tool fresher data.                             | Direct `sync()` after flush.                     | n/a on iOS.                                                                                                |

**Encryption keys while backgrounded:** the key is in provider private
config in IndexedDB (`src/app/op-log/sync-providers/credential-store.service.ts:13-14`,
written at `:329`), not memory-only. A running WebView therefore has it. Only
a missing key is a failure, and the upload then fails closed and keeps the
ops pending
([encryption architecture § Upload](../sync-and-op-log/supersync-encryption-architecture.md#3-upload-integration)).

## 9. Failure modes

| Failure                                            | Behavior (must hold)                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Offline at pause or tap                            | No sync attempt (the exit path's own `IS_ONLINE$` gate in `BackgroundExitSyncService._canPush`). The op stays durable and pending; resume or `I_IS_ONLINE` pushes it.                                                                                                                                                                                        |
| Auth expired (`AuthFailSPError`, 401/403)          | Pending ops are kept. No dialog while backgrounded: the error surfaces on the next foreground sync, as it does today. Do not retry in the background.                                                                                                                                                                                                        |
| Key missing or wrong password                      | Fail closed; no plaintext upload; ops stay pending. The recovery dialog appears in the foreground only.                                                                                                                                                                                                                                                      |
| OS suspends or kills mid-sync                      | Crash-equivalent, as the [epoch fence](../sync-and-op-log/contributor-sync-model.md#the-sync-epoch-fence-9074) already requires: deferred acks re-upload, a behind cursor re-downloads with dedup. On iOS the budget race calls `finish()` before expiry; past it, the plugin ends the task and the app is suspended mid-push.                               |
| Suspended with the sync window open                | `sync()` opens it with the failsafe off (`openSyncWindow(0)`, `sync-wrapper.service.ts:346-349`), so it stays open until the in-flight request settles after resume, as on the scheduler path; check that day-change and `TODAY_TAG` repair effects run after that (`skipDuringSyncWindow()`).                                                               |
| Tap drained before the initial sync gate           | Stays queued (`_handleAfterDataLoaded`, #8551); not acknowledged until applied.                                                                                                                                                                                                                                                                              |
| Provider or account switched between tap and drain | The cycle's epoch fence aborts the stale sync. The intent applies to whatever state is local, like a UI tap.                                                                                                                                                                                                                                                 |
| Battery                                            | At most one sync per pause, replacing `I_PAUSE_APP` and `I_VISIBILITY_HIDDEN`, and only when an op is unsynced. The Android path drops their 10 s throttle, but a pause with nothing to push (file picker, permission dialog after a sync) costs no sync. A pause during a running sync waits for it, then syncs. One per notification tap. No timers added. |

## 10. Data-loss risks

- **R1 (Android, exists today): the queue is cleared before the op is
  durable.** `getAndClear` empties SharedPreferences when JS reads it. If
  the process dies before capture writes the op, the tap is lost: the
  notification is already gone and the task is still open. Today this
  window opens only at launch or resume. A drain while backgrounded (step 1)
  moves it to exactly the moment the OS likes to kill processes. That is why
  ack-after-persist is part of step 1, not separate hardening. For the
  widget queue the loss was reproduced on an emulator and is closed by
  ack-after-persist (§ 17); the reminder queues have no observed instance.
- **R2 (iOS, unverified): the retained action event lives only in the
  plugin's memory.** If iOS evicts the process before JS registers its
  listener, the tap is lost. Reproduce it on a device before building
  step 2.
- **R3: a pause sync cut off mid-upload on a file provider without strong
  ETags.** This is the existing best-effort race, not a new one, but step 0
  makes it more frequent (WebDAV on iOS rarely fits the budget). Check the
  Nextcloud/WebDAV E2E for the interruption case before shipping step 0 for
  file providers. If it is not clean, run step 0 as flush-only for them.
  Checked for WebDAV with strong ETags:
  `e2e/tests/sync/webdav-android-pause-push-interrupted.spec.ts` converges
  for both outcomes (upload never arrived; stored but response lost). Weak or
  missing ETags keep the existing best-effort race.
- **R4: stale intent** (§ 7). This is a content override, not loss, and it
  already exists.
- **Persisted formats.** No persisted model, sync wire, schema version or
  plugin API changes. The only format change is the device-local Android
  queue (JSON array of ids → entries with `id` and `at`). APK and WebView
  update together, but entries queued before the update must still be read.
  The JS drain accepts both shapes for one release. This is a local
  persisted format, so it is the allowed compatibility exception.

## 11. Test strategy

Each sync step starts with a failing reproduction (sync-correctness rules,
"Reproduce first").

**E2E (Playwright, two clients, real providers).** Use the fake
`window.SUPAndroid` bridge (`e2e/tests/focus-mode/android-timer-bridge.ts`;
`IS_ANDROID_WEB_VIEW` is `!!window.SUPAndroid`,
`src/app/util/is-android-web-view.ts:3`). Simulate suspension with Chromium's
CDP `Debugger.pause`; a fixed delay would not model it. Not
`Page.setWebLifecycleState({ state: 'frozen' })`: on a visible page it lets
timers run (measured 2026-10, local headless Chromium).

1. **Pause push within the floor (step 0)** — `@supersync` written; `@webdav` parked (§ 16).
   Client A syncs, adds a task within 3.5 s, then pauses. A is frozen 4.7 s
   after its last sync response, before the floor's deferred run. Client B
   syncs and must see the task. Without the fix it fails: the floor defers the
   request past the freeze.
2. **iOS resume sync (step 0)**: not written. `IS_IOS_NATIVE` checks the
   Capacitor platform, so the `mobile-webkit` project never takes the iOS
   path; it needs a device check (§ 16). The plan was: make a change on B,
   then hide and show A, and A must show it without a touch.
3. **Done while paused (step 1)** — A is paused (fake bridge `onPause$`).
   The fake queue receives a done entry and the drain signal fires. B sees
   the task as done without A resuming. Today it fails: no drain signal.
4. **Kill between drain and persist (step 1, R1)** — the fake bridge
   implements peek and ack. Close A's page right after the drain, before the
   flush, then reopen it with the same storage. The task is done exactly
   once, the queue is empty, and B sees one done op. Today it fails: the
   entry is cleared on read.
5. **Conflict, both directions** (rule 12 spirit) — B edits the same task
   concurrently before and after A's drained done. Both converge, and the
   task title and notes are preserved.

Run them through the scheduled E2E workflow (provider servers are not
reachable from a sandboxed session; `e2e/AGENTS.md`).

**Unit:** drain dedup by id, ack only after `flushPendingWrites()`, the
legacy queue shape, budget race calling `finish()`, no double sync on pause.

**Native:** a Kotlin instrumented test (beside
`TrackingNotificationActionInstrumentedTest`) checks that the receiver
writes an id'd entry and sends the drain broadcast. A `ReminderDoneQueue`
unit test checks that peek and ack preserve un-acknowledged entries.

**Device measurement (not automatable):** Android 14+ freezer timing after
pause, iOS background-action wake (Q1–Q3). Record the results in the issue
and extend the [Android verification harness](../../tools/android-verify/README.md)
checklist.

## 12. Does it earn its place?

- **Demand:** outbound complaints from distinct users across providers
  (#25, #88, #89, #96) plus timing conflicts (#13, #36). Step 0 also helps
  inbound on iOS (#72, #83) at the cost of one trigger.
- **Leanest fix first:** step 0 is a few lines on existing paths and
  replaces two triggers instead of adding a mechanism. Step 1 reuses an
  existing native pattern (`ACTION_DRAIN`, `CaptureInbox` ack). Step 2 is
  conditional.
- **Principles:** no setting, no new alerts; offline-first is unchanged.
  Sync stays optional, and failures are silent until the foreground.
- **Long-term cost:** no persisted model, wire or plugin-API change. The
  native↔JS queue contract grows by `id`/`at` and an ack call; that is
  device-local and versioned with the APK.

## 13. Android WorkManager periodic sync: later step?

**Not worth it now.** A WorkManager job cannot run the sync stack: there is
no headless WebView or JS engine, and the op-log lives in the WebView's
IndexedDB. The only ways to get one are option C (a second runtime writing
the op-log, with a cross-process lock and durable clock increments) or a
native sync-core. Both are declined in the sibling note. What WorkManager
can do without them already exists (`SyncReminderWorker`, read-only,
SuperSync, every 15 min) or is planned (widget overlay A.1, reusing that
worker). Periodic work is also floored at 15 min and deferred by Doze and
standby buckets, so it would not have fixed #25/#88 in the minutes after a
tap.

Revisit only if (a) step 0 + step 1 ship and reports of "done on the phone
but not on the desktop" continue with the app killed, **and** (b) option
A.2 is still blocked. Even then, the better use of WorkManager is a
one-time expedited job that uploads a sealed done intent (A.2's transport,
like `ShareUploadWorker`), not periodic full sync.

## 14. Open questions

1. **Q1 (Android):** after how long in the background does the freezer stop
   WebView JS on current devices, and does a LocalBroadcast-driven drain get
   enough CPU to finish `flush` + `sync`? If not, should step 1 hold a
   short `goAsync()` window (as `ReminderAlarmReceiver` does with its 8 s
   budget) while JS works? **Measured on an emulator (§ 17):** frozen about
   10 s after another app comes to the front; the drain runs, the write does
   not, and a longer awake window does not help.
2. **Q2 (iOS):** for a non-foreground action on a suspended or killed app,
   does the WebView boot and the listener fire before suspension? This
   decides whether step 2 is needed (R2).
3. **Q3:** how long does a cold E2EE key derivation take on a mid-range
   phone? Does it fit the iOS budget, or should the pause push skip it when
   no key is cached?
4. **Q4:** should a WebDAV pause sync that cannot finish in the budget be
   flush-only for file providers on iOS (R3)?
5. **Q5:** is the stale-intent guard (§ 7) wanted once any report shows a
   later desktop edit being overridden?
6. **Q6:** with step 0 in place, are `I_MOBILE_ONLY_BACKGROUND_TIMER`
   ticks while backgrounded still needed? They keep a warm process syncing
   every minute, which feeds the widget but costs battery.

## 15. Recommendation

Build step 0 first, as one sync PR with E2E 1 (E2E 2 became a device check,
§ 11). Build step 1 only if
reports persist after a release, with ack-after-persist in the same PR (E2Es
3–5). Build step 2 only if a device test shows R2. Keep WorkManager periodic
sync and A.2 parked as in § 13. Document the remaining limit in the wiki:
an action taken while the app is closed reaches other devices on the next
launch.

## 16. Investigate later

Parked while step 0 ships. Revisit after one release with step 0:

- [x] Re-check new reports shaped like #25/#88/#89: done 2026-11-27 (§ 17).
- [ ] Step 1: Android notification actions while the app is alive, with
      ack-after-persist (R1, E2Es 3–5).
- [ ] Step 2: iOS non-foreground actions, only if a device test shows R2.
- [x] R3 (§ 10): the WebDAV interruption case is clean
      (`webdav-android-pause-push-interrupted.spec.ts`). Still open: the
      `@webdav` variant of E2E 1 (§ 11) and the iOS budget (Q4).
- [ ] Q1–Q6 (§ 14), in particular Q3 (cold E2EE key derivation inside the
      iOS budget) and Q4 (WebDAV inside the budget).
- [ ] Device-check step 0 on Android: does the push finish before the
      freezer stops JS (Q1)? On iOS: does `finish()` always come before
      expiry?

## 17. Re-check after step 0 (2026-11-27)

**Survey export of 2026-11-27 (284 responses, last one 2026-11-24).** Twelve
answers describe this problem: the nine in § 1 minus the two timing-conflict
rows, plus #204, #215, #216, #218 and #234. All are dated 2026-10-27 to
11-08. v20.0.0, the first release with step 0, was tagged 2026-11-06, so none
of them can be read as "still broken after step 0". Of the 18 phone users who
answered the sync question from 2026-11-09 on, one may describe it (#235,
Dropbox: tasks completed on the desktop sometimes stay open on the phone;
it does not say whether the app was opened). That is weak evidence (store
rollout lags the tag), not proof.

| What the twelve describe                                    | Rows                      | After step 0                                          |
| ----------------------------------------------------------- | ------------------------- | ----------------------------------------------------- |
| A phone change needs a manual sync, or the app closes first | #89, #204, #234           | Pushed on pause; a cut-off push retries safely (§ 9). |
| Notification or widget "done" does not reach other devices  | #25, #88, #218            | **Open**: see below.                                  |
| Nothing arrives while the app is closed                     | #26, #72, #83, #215, #216 | Open by design (sibling note: A.1, iOS limit).        |
| Opening the app just to sync is discouraging                | #96                       | Partly: outbound only.                                |

**Reproduced (2026-11-27, single client, fake Android bridge, throwaway
spec).** With the app alive in the background for 8 s, a queued reminder
"done" is never read: the task stays open and no op exists until `onResume$`.
The same tap from the widget is applied at once, because the widget sends a
drain signal and the reminder receiver does not (§ 2). Not reproduced here:
the two-client variant (provider servers are unreachable from a sandboxed
session, `e2e/AGENTS.md`), and anything that depends on the real Android
freezer or on iOS suspension (§ 14 Q1–Q2).

**What a tap needs today to reach other devices:**

| Phone app state         | Reminder "done"/snooze    | Widget checkbox                                                          |
| ----------------------- | ------------------------- | ------------------------------------------------------------------------ |
| Alive in the background | Waits for the next resume | Applied at once; SuperSync uploads, file providers wait for a timer tick |
| Frozen (cached)         | Waits for the next resume | Applied in memory only; written and sent at the next resume (see below)  |
| Killed                  | Waits for the next launch | Waits for the next launch                                                |

**Measured on an emulator (2026-11-27; Android 15 `AE3A.240806.036`, WebView
156.0.8078.47, fdroid debug build of `9896fd9fe1`, no sync provider).** The
widget tap was simulated with the broadcast the widget sends
(`am broadcast -n …/.widget.TaskListWidgetProvider -a …WIDGET_CLICK --es
WIDGET_TASK_ID <id> --ez WIDGET_SET_DONE <bool>`); the op write was read from
the `[ol] incrementVectorClock` and `Processed action` log lines.

| App state at the tap                                                | Drain and reducer | Op written                               |
| ------------------------------------------------------------------- | ----------------- | ---------------------------------------- |
| Background 4 s and 60 s, still the "previous app" (never frozen)    | Within 0.1 s      | Within 0.3 s                             |
| Frozen for about 20 s (two taps, 2026-11-27 re-check)               | Within 0.1 s      | Within 0.2 s                             |
| Frozen for 1 min (four runs)                                        | Within 0.1 s      | Not until the Activity resumed           |
| Frozen for 10 min, screen off, on battery (main process kept awake) | Within 0.1 s      | Not until the Activity resumed           |
| The first of those, then `am kill` before a resume                  | Within 0.1 s      | Never: the task is unchanged on relaunch |

- The freezer acts about 10 s after the process becomes cached, which
  happens once another app is in front. With only the launcher in front it
  stayed the "previous app" and was not frozen for minutes.
- A broadcast thaws the app and the WebView renderer for 10 s. In that window
  the injected drain call and the synchronous reducer run, but nothing
  asynchronous completes: no op write, and not the 500 ms widget snapshot
  push either. A second wake-up 20 s later does not complete them, nor does
  `am unfreeze --sticky` on the app process before the tap. They complete
  within 0.3 s of the Activity resuming. The cause is not identified (the
  stall follows the renderer process having been frozen). It needs more than
  about 20 s of freezing: two taps that soon after the freeze were written
  and pushed to the widget snapshot at once.
- So R1 is real for the widget queue on a path released since v18.14.0: the
  queue is cleared, the change exists only in memory, and a process killed
  before the next resume loses the tap. The widget's overlay and its
  snapshot are both stale in that window, so the checkbox probably falls
  back as well (not observed: no widget was placed on the launcher).
- Not run: 1 h (the result was already negative), a real device, and a tap
  with a sync provider configured.

**Consequence for step 1.** As designed it cannot work on a frozen app: the
push would wait behind the same stalled write, and a `goAsync()` hold does
not help. It would only cover taps in the first seconds after leaving the
app. Step 1 stays undecided until the stall is understood.

**Done instead: ack-after-persist alone, for the widget queue.** The tap
stays in the native queue (and the widget overlay) until JS reports the op
written (`peekWidgetDoneQueue` / `ackWidgetDoneQueue`); a drain that finds it
again applies it once (the drain already skips tasks in the target state). No
drain signal for the reminder queues, no push, no `goAsync()`.

- Reproduction: `e2e/tests/mobile/android-widget-done-tap-killed.spec.ts`
  holds a write transaction over the op-log database (the stall as JS sees
  it), sends the tap and reloads. A browser cannot freeze a real WebView, so
  the native side is the fake bridge the Android timer specs use.
- Emulator, same setup with the fix: frozen 1 min, tap, `am kill`, relaunch.
  The queue kept the tap through the kill, the relaunch applied and wrote it
  and then emptied the queue. Frozen 1 min, tap, resume: written and
  acknowledged within 0.4 s of the resume.
- Not covered: a legacy online-mode shell older than this change keeps
  get-and-clear, and the reminder queues are unchanged.
- Accepted: a tap stays queued while its write is stuck or failed, or when it
  landed while remote ops were being applied (the ack is then left to the
  next drain). If the user sets the same task the other way in the app before
  that drain, the drain applies the widget's target again. The emulator runs
  predate the buffered-action condition and had no sync provider.

Still not safe: a drain signal for the reminder queues without
ack-after-persist.
`_handleDoneAction` awaits a full `sync()` before it marks the task done, and
the queue is already empty by then. A process killed in that wait loses the
tap for good, while its notification and alarm are gone.

It still does not cover a killed app. Only A.2 does (SuperSync only), and its
preconditions are unchanged (§ 5 "Not proposed").
