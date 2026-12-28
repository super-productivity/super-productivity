# Issue texts for the faults to park

> **Status: drafts, 2026-12-28.** For [the sorted list](2026-12-28-sync-faults-found.md). Nothing is filed yet. Each one gets the type Bug and the label `parked`.

Every issue ends with this:

> **Parked:** found by our own tests, and I found no user report. It waits until somebody notices it ([fix intake](https://github.com/super-productivity/super-productivity/blob/master/docs/sync-and-op-log/contributor-sync-model.md#fix-intake--evidence-before-a-fix)).

"Simulation" is the sync fuzz harness (`src/app/op-log/testing/integration/sync-fuzz/`) on `master` f75370e, with SuperSync and Dropbox. "In the app" is our own browser test, also with v20.4.0 on both devices. Its scenes are [here](https://github.com/super-productivity/super-productivity/blob/877a3917a1f120571e6d3f094c90e41d908acf05/tools/referee/attacks-a.mjs).

---

## 1. Sync: an edit is lost when another device changes the same task or project in a different way

Two devices change different things about the same task while they can't sync. One of the changes is lost, or stays on one device only. Nothing tells the user.

**Steps** (first row of the table)

1. Devices A and B have the same task and are synced. Both go offline.
2. A marks the task as done.
3. B, later, gives it a deadline.
4. A syncs, then B, then both until nothing is pending.

**Expected:** done, with the deadline, on both.
**Actual:** open on both.

| Earlier change                       | Later change on the other device                               | Result                                                 | When                                               |
| ------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------- |
| Finish a task                        | Give it a deadline                                             | Open again everywhere                                  | Earlier change syncs first                         |
| Finish a subtask                     | Move it to the top                                             | Open again everywhere                                  | Earlier change syncs first                         |
| Plan it for a time with a reminder   | Rename it                                                      | Plan and reminder on one device only                   | Later change syncs first                           |
| Attach a link                        | Rename it                                                      | Link on one device only, or gone everywhere            | Always                                             |
| Put it into the backlog              | Rename it                                                      | In the backlog on one device, in the list on the other | Always                                             |
| Set a deadline and plan it for today | Set another deadline                                           | Today's plan on one device only, or gone everywhere    | Always                                             |
| Rename a project                     | Sort its task list                                             | Old name everywhere                                    | Earlier change syncs first                         |
| Write a newer note                   | Start the timer on the task, after writing an older note there | Older note everywhere                                  | Newer note syncs first. Task not planned for today |

**Evidence:** all rows in the simulation, the same with SuperSync and Dropbox. All but the last also in the app, also with v20.4.0.

**Affected path:** some changes don't say which fields they write. Then the newer side wins the whole task or project (`planLwwConflictResolutions` in `packages/sync-core/src/conflict-resolution.ts`). The losing device sends its own fields again only if it can read them (`survivingLocalFields` in `conflict-field-patch.util.ts`), so a link or a plan stays on that device.

**Related:** #10379 and #10260 (same cause, other examples), #12050 (done against "Add to Today").

---

## 2. Sync: a new task is in no list after two devices sorted the same project

**Steps**

1. Devices A and B have the same project and are synced. Both go offline.
2. A adds a task to the project and drags another task to a new place.
3. B, later, drags a task in the same project.
4. A syncs, then B, then both until nothing is pending.

**Expected:** the new task is in the project's list on both.
**Actual:** the task exists everywhere, but it is missing from the project's list on at least one device, for good. In the app it was missing on all devices but one, in the simulation on A. If B syncs first, only the order differs.

**Evidence:** simulation (SuperSync and Dropbox), and in the app, also with v20.4.0.

**Affected path:** sorting (`moveTaskInTodayList` in `work-context-meta.actions.ts`) declares the project. If two sorts cross, the winner sends the whole project with its own `taskIds`, and the new task isn't in there. Adding a task declares only the task, so nothing compares the two. By reading, not traced.

---

## 3. Sync: a task is gone when it was put under a task that another device deleted

**Steps**

1. Devices A and B have the tasks "Fix bike" and "Paint fence" and are synced. Both go offline.
2. A deletes "Paint fence".
3. B, later, makes "Fix bike" a subtask of "Paint fence".
4. Both sync until nothing is pending.

**Expected:** "Fix bike" still exists somewhere. Nobody deleted it.
**Actual:** it is gone without a message. In the app everywhere, in the simulation on B and on some newly joined devices, while A keeps it.

**Evidence:** simulation (SuperSync and Dropbox, both sync orders), and in the app, also with v20.4.0.

**Affected path:** deleting a task takes the subtasks along that it has on the device where the delete arrives (`deleteTaskHelper`). "Fix bike" is one of them on B. Moving it declares only "Fix bike", not the new parent, so the two never meet as a conflict.

**Related:** #12924 (the same with archiving).

---

## 4. Sync: folders in the menu differ after one device renames or deletes one

**Steps**

1. The menu has the project folders "Private" and "Business". Devices A and B are synced. Both go offline.
2. A renames "Private" to "Family", or deletes it.
3. B, later, drags a project into "Business".
4. Both sync until nothing is pending.

**Expected:** the new name (or no folder), and the project in "Business".
**Actual:** the project is in "Business" everywhere. But A shows "Private" again, and B shows "Family" (or no folder). It stays that way.

**Evidence:** simulation (SuperSync and Dropbox, both sync orders), and in the app, also with v20.4.0.

**Affected path:** renaming and deleting declare the folder's id, dragging sends the whole tree under the id `projectTree` (`menu-tree.actions.ts`). So the two are never compared, and each device applies the other's change on top of its own.

---

## 5. Sync stops when two devices sort boards or sections, or one sorts and the other deletes

**Steps**

1. A project has three sections. Devices A and B are synced. Both go offline.
2. A drags a section to a new place.
3. B drags a section, too, or deletes one.
4. Both sync.

**Expected:** either order, without the deleted section.
**Actual:** sync stops on the second device with `SYNC_MULTI_ENTITY_UNSUPPORTED`, at every attempt. The only way on is to keep the data of one side.

|                 | Both sort | One sorts, the other deletes |
| --------------- | --------- | ---------------------------- |
| Sections        | Stops     | Stops                        |
| Boards          | Stops     | Stops                        |
| Habits          | Fine      | Stops                        |
| Issue providers | Stops ¹   | Stops ¹                      |

Sorting a project's notes while another device moves one of them to another project stops, too ¹.

**Evidence:** simulation (SuperSync and Dropbox, both sync orders). ¹ Only in another simulation of ours, not repeated. Not played in the app.

**Affected path:** `_assertMultiEntityPlansAreSafe` in `conflict-resolution-planner.service.ts`. #10407 let note and habit orders through and left these out on purpose.

**Related:** #10377, #10969 (moving a task between sections), #10342 (a milder way out).

---

## 6. Sync: a repeating task that one device deletes and another changes ends up different or invalid

**Steps**

1. Devices A and B have the same repeating task and are synced. Both go offline.
2. B deletes the repetition.
3. A, later, changes its title.
4. Both sync until nothing is pending.

**Expected:** gone everywhere, or there everywhere with the new title.
**Actual:** in the app, gone on one device and there on the others, for good. In the simulation it is back everywhere, but if A syncs first, the data on one device doesn't pass validation afterwards.

**Evidence:** simulation (SuperSync and Dropbox), and in the app, also with v20.4.0. Why the two differ isn't known.

**Affected path:** not traced. Start at `mergedSnapshotState` in `conflict-field-patch.util.ts` and at how `TASK_REPEAT_CFG` is recreated after a delete.

---

## 7. Sync: a finished repeating task is open again, or its note is gone, when another device adds and uses the same day's copy

**Steps**

1. A daily repeating task, synced to devices A and B.
2. The next day, A opens the app without a network, which adds today's copy. Finish it, or write a note on it.
3. B opens the app later, adds the same copy and tracks time on it.
4. Both sync until nothing is pending.

**Expected:** done, or with the note, and with B's time, on every device.
**Actual:** B's time is there, but A's change is lost:

| On A         | On B, later  | A syncs first          | B syncs first                                 |
| ------------ | ------------ | ---------------------- | --------------------------------------------- |
| Finished     | Time tracked | Open everywhere        | Done only on A. Open on B and on a new device |
| Note written | Time tracked | Note gone everywhere   | Note only on A                                |
| Note written | Finished     | Note gone everywhere ¹ | Note only on A                                |

¹ Kept if B synced between adding and finishing its copy.

If A writes the note only after B has added its copy, and B syncs first, the note is kept.

**Evidence:** simulation with a copy built as the app builds it (SuperSync, Dropbox, and WebDAV with one file and with split files, all the same). A finished copy that was open again also came up in our own test with an ordinary second device.

**Affected path:** both devices create the same task id. `editedSideOfDuplicateCreate` in `packages/sync-core/src/conflict-resolution.ts` prefers the copy that was edited (#11645). Here both were, so the newer copy wins, and its empty note and open state count as changes. By reading, not traced.

**Related:** #11645, #12926.

---

## 8. Today shows a subtask and its parent when the subtask is planned right after a sync

**Steps**

1. A task with a subtask. The task is in Today.
2. Within two seconds after a sync, plan the subtask for today.

**Expected:** only the parent stays in Today's list.
**Actual:** both are in the list until it changes again.

**Evidence:** played once, in our own test, where an AI assistant did the planning. That a click does the same is only read from the code.

**Affected path:** `preventParentAndSubTaskInTodayList$` in `tag.effects.ts` cleans up. `skipDuringSyncWindow()` drops everything within two seconds after a sync (`POST_SYNC_COOLDOWN_MS`), and nothing repeats it later.

---

## 9. Sync: work start and breaks of one device are lost when two devices track time on the same day

**Steps**

1. Devices A and B have the same project and are synced. Both go offline.
2. On A, track time on a task of the project from 8 to 10, with a break of 10 minutes.
3. On B, later, track time in the same project from 13 to 15, without a break.
4. Both sync until nothing is pending.

**Expected:** work from 8 to 15 on that day, with one break of 10 minutes.
**Actual:** 13 to 15 and no break, on every device. Nothing tells the user. This is about the day's start, end and breaks, not about the time on the tasks.

**Evidence:** simulation (SuperSync and Dropbox, both sync orders), with the two days' values written directly. Also seen in our own browser test with v20.4.0.

**Affected path:** `syncTimeTracking` in `time-tracking.actions.ts` sends start, end, number and length of breaks of a project or tag for one day as one value. The newer one wins, and the reducer replaces the whole day (`time-tracking.reducer.ts`).

**Related:** #10382 (lists differing start and end times as low severity).
