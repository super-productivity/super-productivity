# Review of the field sync trial

> **Status: Done.** 1 to 7 and 9 to 11 are fixed, 8 waits for #12927. What was changed and
> measured again: [the results](2026-12-26-field-sync-trial-results.md#after-the-review).
> The line numbers below are those of the commit that was reviewed.

**What:** [the trial](https://github.com/super-productivity/super-productivity/tree/claude/field-sync-trial)
at commit `5096569b83`, 2026-12-26. An agent that hadn't built it looked for lost and wrong data.
**Result:** 11 faults. The idea, newest per field wins, held. The faults are in what surrounds
it: what belongs to an archived task, tasks in a circle, and replacing a whole account.
Fix 1 to 7 before anybody uses it daily.

## Checked in the running app

Findings 1 to 7 were done again in real browsers with the real server
(`e2e/field-sync/review.spec.ts`), and 1, 2, 3 and 7 also with today's sync.
8 to 11 were only seen in the reviewer's harness.

| Scene                                                                              | Field sync                                                                                       | Today's sync                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------- |
| 1. A task with a subtask is restored from the archive                              | The subtask vanishes on the other device after its next start                                    | Right                               |
| 2. Two devices put two tasks into each other                                       | Sync fails on both, one device no longer starts, a new one loads nothing                         | The devices stay different for good |
| 3. A subtask is added while another device archives the task                       | It is kept, but can't be archived                                                                | It is lost on every device (#12924) |
| 4. `fieldSync.check()`, then a restored task                                       | It and everything written later is gone after a reload                                           | No such command                     |
| 5. One device's data replaces an account of 2,500 tasks while another device syncs | The discarded tasks come back on both                                                            | Not tested                          |
| 6. A password change is cut off by a longer outage, same account                   | A new device can't open the account with either password. A short outage is retried and harmless | Not tested                          |
| 7. A habit to avoid                                                                | Its start is lost on both devices, so the streak stays at 0                                      | Right                               |

**Why the scripted days didn't show them:** nobody in them restores a task, turns a task
into a subtask, archives a task that lost its parent, or has a habit to avoid. On the days
themselves the result stands: 70 days that the engine had never seen gave no wrong
content, beside one reminder on a finished task that today's sync leaves too.

## How the reviewer tested

- The real engine, reducers, archive services and `_exchange` in Node, on an IndexedDB in memory.
- The server was a model in memory, written step by step after `exchangeFieldRows`. Screens,
  dialogs and most effects were stand-ins.
- The scripts are in `tools/field-sync/review`, see the README there.

A and B are two devices of one account, C is one that signs in at the end. "News" is any
change that arrives from another device.

## 1. Subtasks of a restored task vanish on a device after its next start

**Where:** `src/app/field-sync/field-sync-rows.ts`

- Lines 125-134 and 196-203 store the rows of archived subtasks separately. Nothing moves them back when the parent is restored.
- Lines 62-70 only load the parents of live rows at the start, not the subtasks of live parents.

**Steps**

1. B is closed. On A, tick "Parent" and its subtask "Sub", archive them and sync.
2. Open B and sync.
3. Restore "Parent" on A or B, and sync both.
4. Close and start B. It still looks right.
5. Any change arrives on B, for example a new task from A.

**Result**

- B shows "Parent" without its subtasks and without their tracked time, also after more restarts. A and C still show them.
- They come back when another device edits "Parent", and vanish again after B's next start.
- If "Parent" is then archived or deleted on B, its subtasks become main tasks in the list on A and C. B stays different.
- The device that did everything itself is hit too, if ticking and archiving go out in the same sync (offline, or within the two-second pause before sending).

**Variant without a restart** (rows.ts:114-122 and core/project.ts:114-123 disagree about what is archived):

1. A, offline, makes T8 a subtask of T3.
2. B, offline, adds an open subtask to T8 and archives T8.
3. After the sync, that subtask is in neither the list nor the archive on A and B. C shows it.

**How sure:** Proven by running: `p1x.txt`, `p1self.txt`, `p1heal.txt`, `p1a.txt`, `p1b.txt`. The variant came from a random run (`log101.txt`).

**Two browsers:** The steps as written, with B's window closed in step 1.

## 2. Two tasks put into each other break sync on every device, and the app may no longer start

**Where:** `src/app/field-sync/core/project.ts:61-75`. `isGoneTask` calls itself for the parent and never stops in a circle. Rule 9 of the plan covers this for folders only.

**Steps**

1. "Kitchen" and "Move house" are on both devices, and both go offline.
2. A makes "Kitchen" a subtask of "Move house". B makes "Move house" a subtask of "Kitchen".
3. Both sync.

It also happens on one device: after finding 3, restore "Trip" and drag it under "Tickets" (`cyc1.txt`).

**Result**

- Every sync that brings news fails with "RangeError: Maximum call stack size exceeded". The next one says "in sync", but the news never appear.
- If the app is closed right after a failed sync, or killed within about four seconds of a change, it no longer starts, on any attempt.
- C can't load the account (0 tasks).
- If a running device takes the task out again, the running devices and C recover and nothing is lost. A device that can't start never gets to sync, so by reading only clearing its browser data helps.

**How sure:** Proven by running: `h-cycle.mjs`, `h-cycle2.mjs`, `l-cycle-kill.mjs`, `q-cycle-heal.mjs`.

**Two browsers:** The steps as written, using offline mode in the developer tools.

## 3. A subtask added while its parent was archived elsewhere can never be archived

**Where:** `src/app/field-sync/core/project.ts:114-123`. While the parent exists, only the parent's marks count, and the task's own `archived` cell is ignored. `core/capture.ts:237-245` clears `parentId` only when the project changes.

**Steps**

1. "Trip" is on both. B, offline, adds the subtask "Tickets". A archives "Trip". Both sync.
2. "Tickets" is now a main task on both, as intended.
3. B finishes and archives "Tickets", and syncs.

**Result**

- "Tickets" is back in the list on A and C, and with the next news on B too. There it is in the list and in the archive.
- Archiving it again doesn't help: the parent's marks still decide.

**Variant:** A makes T1 a subtask of T2 and archives T2, while B, offline, adds a subtask to T1. T1 ends up in the list and in the archive on A and B, but only in the archive on C (`s189.txt`).

**How sure:** Proven by running: `g-late-sub.mjs`, `s189.txt`.

**Two browsers:** The steps as written.

**How often 1 and 3 happen:** I simulated 30 periods of 25 days, with both devices offline during the day and more crossing than in real life. 8 ended with lasting differences. With 1 and 3 patched in my own copy, 1 did, and that one is finding 11.

## 4. `fieldSync.check()` can silently stop the engine until the next reload

**Where:** `src/app/field-sync/field-sync-engine.service.ts:782-796`, with `field-sync-rows.ts:159-181` and `85-103`. `check()` drops rows from memory that `load()` then looks for in the wrong store. Line 46 of `tools/field-sync/README.md` asks testers to call it.

**Steps (one device)**

1. Sync a task with a finished subtask, archive it and sync again.
2. Call `await fieldSync.check()`. It returns `[]`.
3. Restore the task and go on working. By reading, editing the archived subtask does the same.

**Result**

- The engine tries to load the row forever (17,711 attempts in 1.5 seconds).
- From then on nothing is recorded, saved or synced. No message was seen, but dialogs were stand-ins.
- After a reload, everything since then is gone. The restored task is in neither the list nor the archive.

**How sure:** Proven by running: `a-check.mjs`, `a-check3.mjs`. Without `check()`, the same steps are fine.

**Two browsers:** One is enough, with the console open.

## 5. "Use this device's data" with more than 1,000 rows brings back what was discarded

**Where:** `src/app/field-sync/field-sync-op-log-sync.service.ts:227-235`, `core/kernel.ts:295-303` and `417-426`, `field-sync-engine.service.ts:344` and `496-512`. The upload goes out in batches of 1,000 rows, and the mark "everything was replaced" is only in the last one.

**Steps**

1. The account has more than 1,000 rows. Archived tasks count, and so does one row per day and project or tag with work times.
2. B is open. On A, choose "Use this device's data".
3. B is told after the first batch and syncs. It sees a new account life without the mark and uploads everything it has.

**Result**

- With 1,500 tasks, 5 discarded tasks and an old title came back on both devices.
- With 2,500 tasks, the devices stayed different for good (2,513 and 2,500 tasks), also after a restart.
- This contradicts added rule 6 in the results document. If B only syncs after the upload, all is well.

**How sure:** Proven by running, with B syncing between the batches: `c-force.mjs`, `c-force4.mjs`.

**Two browsers:** Restore a large backup into the account and keep B open. Sign in on A, which has data of its own, and choose to keep A's.

## 6. A password change that breaks off after the first 1,000 rows locks out all other devices

**Where:** `src/app/field-sync/field-sync-password.services.ts:34-42` and `field-sync-op-log-sync.service.ts:140-151`

**Steps**

1. A has more than 1,000 rows and changes the encryption password.
2. The connection breaks after the first batch. By reading, closing the tab there does the same.

**Result**

- A reports that the change failed and keeps the old password. Its next automatic sync sends the rest under the old password and succeeds.
- The account now has rows under two passwords. B and new devices can't read it with either.
- A loses nothing, but only another complete password change on A repairs it, and nothing says so.

**How sure:** Proven by running: `d-password.mjs`. With up to 1,000 rows it is one request, and a lost answer is handled.

**Two browsers:** On A, block `/api/field-sync` after its first request during the password change.

## 7. The start of an "avoid" habit is lost, so the streak stays at 0

**Where:** `src/app/field-sync/core/flatten.ts:173` and `core/capture.ts:362-370`. A stored 0 is dropped, but the app uses the first 0 as the start (`src/app/features/simple-counter/simple-counter.service.ts:261-266`).

**Steps:** On A, add a habit to avoid, such as "No smoking". Never slip. Sync.

**Result:** B never gets the start and shows a streak of 0. On A the start disappears with the next news, even if that is only a new task. A streak of 5 days became 0 and stayed there after a restart.

**How sure:** Proven by running: `e-avoid.mjs`.

**Two browsers:** Add the habit on A and any task on B, and compare the streak from the next day on.

## 8. Taps on the habits page count only once if both devices tap

**Where:** `src/app/features/simple-counter/habit-tracker/habit-tracker.component.ts:186-188` and `src/app/field-sync/meaning-of-actions.ts:60-61`. A tap counts as a typed-in number.

**Steps:** "Water" is at 3 on both. Offline, A taps twice and B once. Both sync.

**Result:** Both show 4 instead of 6. The button in the header adds up correctly. Today's sync has the same problem (#12927), but the results document names it only for today's sync.

**How sure:** Proven by running: `j-habits.mjs`.

**Two browsers:** The steps as written.

## 9. After a second tab, a device can start with an old state

**Where:** `src/app/core/startup/startup.service.ts:125-132` and `398-412`, `src/app/field-sync/field-sync-engine.service.ts:411-429`. The page "App is already open" only replaces what is visible. By reading, the engine behind it keeps running, syncing and saving.

**Steps**

1. The app is open in tab 1. Open it in tab 2, which gets news from B.
2. In tab 1, add three tasks offline.
3. Close tab 1, then reload tab 2 before it has saved its state (about four seconds after its last news).

**Result:** The three tasks are missing on A. They are still on disk and reach B, but A only shows them after the next news. Somebody who types them in again has them twice.

**How sure:** Proven with two engines on one disk: `i-tabs.mjs`. The window is narrow.

**Two browsers:** Two tabs in A, plus B for the news.

## 10. Editing the work times of an earlier day deletes its break time

**Where:** `src/app/field-sync/core/capture.ts:349-384`, `core/project.ts:403-414`, `field-sync-engine.service.ts:726-771`

**Steps:** B has finished yesterday, so its work times are in B's archive. They are still in the store on A. Change yesterday's start on B.

**Result:** On A, the number and length of breaks become 0 (from 1 and 10 minutes), and the new start shows. B keeps the old values and loses the edit.

**How sure:** Proven by running: `f-yesterday.mjs`. It is hard to reach: no link leads to `daily-summary/<day>`, only the address itself or a summary left open past midnight.

**Two browsers:** Open that address on B.

## 11. An archived task keeps the time of a subtask that was moved out elsewhere

**Where:** `src/app/field-sync/field-sync-engine.service.ts:525-530`

**Steps:** "Trip" has "Pack" (10 minutes) and "Tickets" (30 minutes). B makes "Tickets" a main task. A doesn't know that and archives "Trip". Both sync.

**Result:** "Tickets" correctly stays in the list. In A's archive, "Trip" keeps 40 minutes and names a subtask that isn't there. B has 10 minutes. This was still so after news and a restart. It is minor.

**How sure:** Proven by running: `n-moved-out.mjs`.

**Two browsers:** The steps as written, with A offline.

---

## What helped in my own copy

These were rough patches to look for further faults. The fixes in the branch are different.

- **1:** Load all rows at the start and keep them in memory.
- **2:** Don't look further up in `isGoneTask` if the parent has a parent itself.
- **3:** A task with its own `archived` mark counts as archived.

With them, 2,700 random short sequences showed nothing else.

## Checked, fine

**Local races**

- Changes during a sync, save or start, 8% lost answers and 525 closings or kills at random moments: 60 of 60 runs clean with 1 to 3 patched. Untouched code: 29 of 30, the other one was finding 1.
- Ordinary uploads in many batches (limit set to 3 rows), with kills and lost answers: 40 of 40, also patched.
- A failed write to IndexedDB: the rows go along with the next write. By reading, the app's usual error message appears.

**Everyday use**

- Using two devices in turn, compared with one device without the engine: 12 runs of 30 days with finished days, archive flushes and restarts were the same, except once the order of today's list.
- Both devices offline, with projects, tags, notes, sections, counters, repeating tasks, settings, menu, planner, attachments, short syntax and backlog: 30 of 30, patched.
- Undoing a deletion, deleting projects with their content, restoring within one session.
- Two folders put into each other, also three in a ring.
- The diary switched on: 3 runs, no effect.

**Protocol**

- Lost and repeated answers, answers out of order, a server that went back to an older copy.
- By reading: clocks that jump back, and switching accounts.
- By reading: a second device can't empty the account through the encryption setup, because the sync before it fails without the password.
- "Use this device's data" when the other device syncs only afterwards.

**Server (by reading)**

- Every query filters by the user of the token, and requests of one account run one after the other.
- A device can't miss rows because of the order in which versions appear.
- 400 characters are enough for the IDs of imported calendar events.

**Meaning of actions (by reading)**

- The new marks for automatic changes look right.
- Duplicating a project also syncs its repeating tasks.
- Settings that belong to one device stay there.
- Resetting a counter on two devices would give a negative number, but nothing in the interface calls it.
- Rounding times of archived tasks doesn't sync, the same as today.

## Not covered

- Real browsers, a real server, the WebSocket and the phone.
- Most effects of the running app.
- Boards, plugin data and issue providers: I only read their code.
- Requests of more than 10 MB, for example with many large plugin documents.
