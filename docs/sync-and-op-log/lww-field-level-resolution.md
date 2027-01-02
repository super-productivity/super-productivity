# Design note: LWW resolutions that carry only the fields that must win

**Status:** decided 2026-09-30 (see [Outcome](#outcome)). Option A's PR 1 is
implemented (see [Implementation](#implementation-pr-1)); "How it works today"
below describes the code before it. Tracker: #10393, queue item 1. Findings:
#10382.

**Sections:** [Problem](#problem) · [How it works today](#how-it-works-today) · [Options](#options) · [Released clients and graceful degradation](#released-clients-and-graceful-degradation) · [Fuzz pins and E2E proof](#fuzz-pins-and-e2e-proof) · [Recommendation](#recommendation) · [Decisions for @johannesjo](#decisions-for-johannesjo) · [Outcome](#outcome) · [Implementation (PR 1)](#implementation-pr-1) · [Per-field winners (#10422)](#per-field-winners-10422) · [Merged snapshot types (#10958)](#merged-snapshot-types-10958)

Line numbers: `rg -n '^#{1,3} ' <this file>`, then read one section with `sed -n`.

## Problem

After a conflict, the resolving device uploads a replace-mode `[X] LWW Update`
that carries its whole entity. Receivers replace the entity with it, which
erases a concurrent edit of a field the winner never touched. When the remote
side wins, the local side's edits are dropped instead. The fuzz harness and
E2E reproductions trace these issues to this:

- **#10379** (`whole-entity-lww-drops-fields`): habit counts, note locks, done
  status and tracked time are erased everywhere.
- **#10260** (`remote-win-keeps-local-edit`): the losing device keeps its
  rejected edit, which never uploads.
- **#10385** (unreleased, since #10252): the snapshot is read before the same
  download's commuting ops apply, so it erases them on the other device.
- **Part of the tracked-time loss** (#10378, fixed for winners and sides that
  write no time, see decision 7): a delta was rejected together with the side
  that lost.

## How it works today

All of this is in
[`conflict-resolution.service.ts`](../../src/app/op-log/sync/conflict-resolution.service.ts)
unless noted.

1. `autoResolveConflictsLWW` calls `_resolveConflictsWithLWW` first, and that
   builds every resolution op from the store. Only afterwards are the batch's
   non-conflicting remote ops applied, so every store read is pre-batch
   (#10385).
2. `_resolveConflictsWithLWW` plans the winners with sync-core's
   `planLwwConflictResolutions`, which uses the max timestamp and then the
   clientId of that op. It then tries `_tryCreateDisjointMergeOp`, which
   refuses:
   - more than one conflict per entity in the batch;
   - any delete, archive or multi-entity op;
   - a type without a
     [`RECREATE_FALLBACK`](../../src/app/op-log/core/recreate-fallback.const.ts)
     entry (only TASK, PROJECT, TAG and SIMPLE_COUNTER have one);
   - an additive time op (`isAdditiveTimeOp`, #10147);
   - a failed `isDisjointMergeEligible` check
     ([`conflict-disjoint-merge.util.ts`](../../src/app/op-log/sync/conflict-disjoint-merge.util.ts)):
     an opaque op (habit count `setSimpleCounterCounterToday`,
     `planTasksForToday`), a noise-only side, or a field both sides wrote;
   - a whole-entity-win plan, or missing entity state or clientId.
3. A merge emits one `lwwUpdateMode: 'patch'` op whose delta comes only from
   the two sides' ops (`synthesizeMergedChanges`, removed by #10422). This is
   why both resolvers build the same bytes. Both originals are rejected; the patch is applied
   locally and uploaded.
4. Otherwise a local win runs `_createLocalWinUpdateOp`:
   - It reads the store and emits a `'replace'` op. SIMPLE_COUNTER goes out as
     `'patch'` with `clearedFields` instead (`asPatchSnapshotIfTypeShadowed`).
   - `buildTimeAwareResolutionBatches`
     ([`fold-sync-time-spent.util.ts`](../../src/app/op-log/sync/fold-sync-time-spent.util.ts))
     folds the batch's non-conflicting and winning remote time ops (deltas,
     rounding, absolute `timeSpentOnDay` edits) into TASK snapshots.
   - The deltas of a remote side that **lost** are rejected, and their time is
     gone.
5. A second producer is `SupersededOperationResolverService`
   ([`superseded-operation-resolver.service.ts`](../../src/app/op-log/sync/superseded-operation-resolver.service.ts)).
   It rebuilds every server-rejected field-update op, merged patches included,
   as a `'replace'` snapshot from the store. It rebases a commuting time delta
   in place instead (`rebasePendingLocalOps`). The pin "done status is lost when both
   devices also rename the task" runs through it.
6. Sync-core's `partitionLwwResolutions`
   ([`conflict-resolution.ts`](../../packages/sync-core/src/conflict-resolution.ts))
   rejects **every local op of every conflict, whoever wins**. A remote win
   applies the remote ops, which are usually partial. A local-only field edit
   therefore stays in local state and never uploads (#10260).
7. `isCommutingTimeDeltaCrossing` treats a time delta that crosses a disjoint
   edit as no conflict. That is how #10385's notes edit bypasses step 1.
8. Receivers apply the op in
   [`lwwUpdateMetaReducer`](../../src/app/root-store/meta/task-shared-meta-reducers/lww-update.meta-reducer.ts):
   - `'replace'` → `setOne`;
   - `'patch'` or any other mode, including none → `updateOne`;
   - an absent entity → `addOne` with the `RECREATE_FALLBACK` backfill. NOTE is
     added raw, and a marked `recreatesEntityAfterDelete` patch is ignored.
   - Tasks keep their project, tag and Today lists in step; notes keep
     `note.todayOrder` in step with `isPinnedToToday` (#10379).
9. The envelope is `LwwUpdatePayload`
   ([`operation.types.ts`](../../packages/sync-core/src/operation.types.ts)).
   Its flat `actionPayload` extracts as `{}`, so the merge sees a resolution op
   as opaque (the no-re-merge contract in
   [conflict-journal-and-review.md](./conflict-journal-and-review.md)).

## Options

### A. Field patch: generalize the disjoint merge to overlapping fields

- **Every update-vs-update resolution becomes a merge:** a `'patch'` that
  holds the union of both sides' fields as read from their ops.
- **A field both sides wrote** takes the value of `plan.winner` (sync-core's
  planner: max timestamp, then the clientId of that op). Today
  `synthesizeMergedChanges` lets the remote value win a shared key, and its
  noise tiebreak uses `localOps[0].clientId`; both must switch to the planner's
  rule so two resolvers agree on equal-timestamp ties.
- **The loser's other fields upload too,** so this covers both directions.

Its pieces:

1. **Allow overlap, and aggregate one entity's conflicts into one side each.**
   Two resolvers with staggered batches must provably build byte-identical
   patches, or equal-timestamp patches tie and diverge (why more than one
   conflict per entity is refused today). A both-devices-resolve test with a
   timestamp tie is required.
2. **Keep time out of the patch** (option C's patch rule).
3. **Route `SupersededOperationResolverService` through the same builder.**
   Otherwise a server-rejected patch comes back as a replace snapshot.

| Fixes                                                   | Does not fix                                                                                                                                                                  |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **#10385** for merge-eligible shapes: no store snapshot | Opaque, multi-entity and fallback-less types still use the pre-batch store read                                                                                               |
| **#10379** overlap cases: pin "done status…"            | Opaque ops: habit counts, `planTasksForToday`; delete and archive paths                                                                                                       |
| **#10379** time pin, through piece 2's rebased delta    | #10260's pins: habit (opaque count), task (opaque `planTasksForToday` on the winner), note (needs NOTE admission); the readable-field shape has no reproduction yet (rule 15) |
|                                                         | Regresses: a device that applied a concurrent delete recreates TASK, PROJECT or TAG from the patch with defaults for every other field                                        |

### B. Keep replace, but build the snapshot correctly

- Build the snapshot after the batch applies.
- Overlay the readable fields that only the remote side wrote.
- Fold in the losing remote deltas too.

| Fixes                                                                 | Does not fix                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **#10385**                                                            | **#10260**: nothing changes on the remote-win side                  |
| Local-win #10379 cases with readable remote fields, e.g. the done pin | A later resolver's snapshot that never saw the fields: the time pin |
|                                                                       | Staggered-sync divergence of untouched fields                       |

**Cost:** the local-win op is persisted today in one atomic append before the
apply. Building it afterwards needs a second write, and a crash window that
hydration must replay identically.

### C. Time: a delta travels once, as a delta or folded in, never twice

- **A replace snapshot:** carries absolute time with every surviving delta
  folded in, including a losing remote side's deltas, and re-emits nothing.
  Today the losing ones are missing.
- **A patch:**
  - omits the time fields;
  - applies the remote deltas;
  - keeps the local delta out of the rejected set with its original ID, clock
    and payload. Only a confirmed SuperSync conflict rejection permits an
    in-place clock rebase (`rebaseCommutingTimeDeltaRejections`); a lost
    response retries unchanged. File providers deduplicate the original ID.
- **Not a new op.** Restart replay is status-blind
  ([`operation-log-hydrator.service.ts`](../../src/app/op-log/persistence/operation-log-hydrator.service.ts)),
  so a rejected original plus a re-sent copy would add the time twice.
- **Open: a remote win by a replace snapshot.** A released client's winning
  snapshot wipes this device's time while the rebased delta still reaches the
  others. The delta must be re-applied after the winner, or the device
  diverges. The design has no rule for this yet.

| Fixes                                     | Does not fix                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------- |
| Time lost to a losing remote side         | Non-time fields                                                            |
| **#10378** time, local-win direction only | Per-day work start and end times on `TIME_TRACKING` (#10382, low severity) |

### Independent of A and B: admit NOTE

- **Today's merge would fix both note pins** once NOTE has a
  `RECREATE_FALLBACK` entry (lock vs pin, content vs pin): their fields are
  disjoint.
- **`todayOrder` upkeep in `lwwUpdateMetaReducer`**, which a clean regression
  pin also needs, landed in #10659 (#10379).

## Released clients and graceful degradation

Checked with `git show v18.15.0:` and `git show v19.1.0:`.

- **Both tags:** `'patch'` → `updateOne`, `'replace'` → `setOne`, remote
  `syncTimeSpent` is additive, and unknown envelope keys are dropped.
  v18.15.0 already emits `'patch'` for merges.
- **No new wire key, action type or persisted field, and no schema bump
  (rule 10).**

**The hazards of sending a `'patch'` where a `'replace'` went before:**

1. **Clears.** v18.15.0 ignores `clearedFields`, and v19.1.0 applies it. The
   LWW payload apply (`clearedFields` in `operation-converter.util.ts`) first
   shipped in v18.21.2 (`633a27b`, checked with
   `git tag --contains`); [contributor-sync-model.md](./contributor-sync-model.md)
   ("Clearing a field", #9776) rounds this to v18.22.0.
   - An older receiver keeps a stale value, e.g. a cleared `dueWithTime` or
     `reminderId`, where `setOne` cleared it.
   - This is the same documented residual as `asPatchSnapshotIfTypeShadowed`.
2. **Absent entity.** A receiver that applied a concurrent delete recreates
   the entity from the patch:
   - TASK becomes valid but content-less (defaults);
   - NOTE is added raw and invalid, so REPAIR runs (#10380 shape);
   - a replace would have recreated it fully.
   - Under A this widens from today's disjoint merges to every overlapping
     resolution. The resolving device usually cannot know about the delete.

   Recreate snapshots must stay `'replace'`, as `asPatchSnapshotIfTypeShadowed`
   already keeps them.

**The fix only acts where the resolving device runs it.**

- A v19.1.0 device that resolves a conflict still emits a replace snapshot.
- v18.15.0 and v19.1.0 lack the `isAdditiveTimeOp` refusal, so they can still
  merge a delta into a patch (#10147). C puts more standalone deltas on the
  wire at contention time, so this exposure grows on receivers with pending
  edits.
- A mixed fleet in which both devices resolve is unverified, because the
  harness can't run v19.1.0.

**Long-term cost (feature review guide):** persisted model, sync wire and
plugin API are unchanged. A extends the generic merge (rule 12). B adds
ordering machinery to a service grandfathered past the 1200-line cap.

## Fuzz pins and E2E proof

Expected outcomes are by code reading and have not been run. Each fix PR turns
its pins into regression pins and leaves all others unchanged, including those
of #10380 and #10381.

| Pin                                                         | A (pieces 1–3)               | B                             | C                         | NOTE admission                                 |
| ----------------------------------------------------------- | ---------------------------- | ----------------------------- | ------------------------- | ---------------------------------------------- |
| done status lost when both devices rename                   | fixed                        | — (superseded path unchanged) | —                         | —                                              |
| tracked time lost to a later concurrent rename              | fixed, via the rebased delta | —                             | with A                    | —                                              |
| note lock lost to an unpin; note content loses to an unpin  | —                            | lock only                     | —                         | fixed (`todayOrder` kept in step since #10659) |
| habit count lost to a rename; habit rename loses to a count | —                            | —                             | —                         | —                                              |
| two devices tracking one unscheduled task (#10378)          | —                            | —                             | time, local-win direction | —                                              |
| task rename loses to tracking (#10260)                      | —                            | —                             | —                         | —                                              |

**Start from an E2E** (rule 12: both conflict directions, both timestamp
winners):

- **#10385:** `e2e/tests/sync/supersync-commuting-edit-beside-local-win.spec.ts`
  on `ccr-211e334d-0r60po`. It is `test.fixme`, red 4 of 4 per the issue, and
  queue item 2 ports it.
- **New specs:** #10379's done and time pins (with a restart after the time
  case), a both-devices-resolve case, #10378, and the note pins if NOTE is
  admitted.
- **Must stay green:** `supersync.spec.ts` "3.1" and the `supersync-*` specs
  for `lww-conflict`, `time-delta-rename-crossing`, `time-tracking-advanced`,
  `round-time-conflict`, `simple-counter-lww-type` and `clear-field-9776`.

## Recommendation

**Option A with C's time rule, in steps.** It extends the existing generic
path (rule 12) and removes the store read behind #10385 instead of reordering
it for merge-eligible shapes. Every release applies its payload as a merge,
except for clears on v18.15.0–v18.21.x. B is the smaller change for
#10385 alone, but it leaves #10260, and a later resolver's snapshot still
erases. For #10260, A addresses only the readable-field shape, by construction;
no current pin shows it.

**Revert first?** #10385 is an unreleased regression from #10252, but
reverting #10252's crossing rule brings back #10214, which v19.1.0 has (per
#10385 and #10340). So it needs a fix forward (rule 15).

1. **PR 1:** pieces 1–3, including C's patch rule (the local delta rebased in
   place). Proof: #10385's E2E, a #10379 task E2E, and the restart after the
   time case. It covers #10385's reproduced shape (a readable done toggle).
   Queue item 3 still owns the fallback paths.
2. **PR 2:** the rest of C: fold losing deltas into replace snapshots, and the
   remote-win rule once designed (#10378).
3. **Separately, if decided:** admit NOTE, with `todayOrder` upkeep.

Opaque ops stay out of scope: each needs a per-action field contract, which
is rule 12's last resort. The remote-win half of #10260 for tasks waits for a
reproduction.

## Decisions for @johannesjo

1. **Direction:** A, B, or neither? If A, does #10385 ship as its PR 1?
2. **Recreate from a patch:** accept that a device which applied a concurrent
   delete recreates a TASK, PROJECT or TAG with defaults for the fields outside
   the patch, where today's replace recreates it fully?
3. **Clears on v18.15.0–v18.21.x:** accept that those receivers keep a stale
   optional value when a resolution becomes a patch? The alternative is to
   keep replace for resolutions that clear a field.
4. **NOTE:** admit it, accepting that a released device that applied a
   concurrent note delete recreates an invalid note that REPAIR must fix? Or
   keep notes on whole-entity LWW until v19.1.0 leaves the fleet?
5. **Resolution ops as input:** should a later conflict read a `'patch'`
   op's `actionPayload` as fields? That would end the no-re-merge contract.
6. **Opaque ops:** confirm that habit counts and `planTasksForToday` stay on
   whole-entity LWW for now.
7. **Time on a remote win:** re-apply the rebased local delta after a winning
   replace snapshot, or accept that #10378 is fixed only in the local-win
   direction?

## Outcome

Decided by @johannesjo on 2026-09-30 ([#10393](https://github.com/super-productivity/super-productivity/issues/10393)):

1. **A, later and separately.** #10385 does not wait for it: the local-win
   snapshot now carries the readable fields of the same batch's
   nonconflicting task updates (`buildTimeAwareResolutionBatches`), the way
   it already carried their time. Opaque ops still take the pre-batch read.
2. **Recreate from a patch:** accepted as a residual; the fuzz harness should
   count it.
3. **Clears:** accepted, with a sunset. When A starts, weigh keeping
   `'replace'` for resolutions that clear `reminderId` or `dueWithTime`.
4. **NOTE:** not admitted until v19.1.0 has left the fleet.
5. **Resolution ops as input:** no; the no-re-merge contract stays. Narrowed
   by decisions 5a and 5a extended below: a conflict may read a row's keys,
   never its values.
6. **Opaque ops:** stay on whole-entity LWW, with the narrow time-preserving
   exception below. Narrowed by #11184: when an opaque op wins remotely
   (also one planning several tasks), the losing device re-emits the local fields that survived it
   (see "A later round"). Narrowed by #11883 (2026-11-27): a single-task
   `planTasksForToday` and `updateTask` edits of fields it never writes
   (anything but `dueDay`, `remindAt`, `dueWithTime`) commute: conflict
   detection applies both as they are, in either order
   (`isPlanForTodayBesideDisjointUpdates`). #12050 adds the reminder clears a
   done emits beside it (`dismissReminderOnly`, `clearDeadlineReminder`).
   #12050 (2026-12-05) generalizes the check: each side may hold any ops
   whose task-field writes are known (plain edits, the auto-plan, those
   reminder clears, `syncTimeSpent` deltas), and the pair commutes when the
   only fields both sides write are clears of the same field or additive time
   deltas. So the timer's auto-plan beside its delta, and an auto-plan
   followed by a rename, commute with a done. SuperSync's delta rebase
   re-sends such a rejected group in place when every later op on the task
   commutes with it the same way, no later planner op could write its `dueDay`
   (some don't declare the task), no later full-state op may already hold its
   time, the local log has no gap after it, and its other ops write no field another
   entity type also writes. Otherwise it falls back to a replace snapshot,
   which a later concurrent edit can overwrite together with the tracked time.
   Before, a done that synced first was undone by the auto-plan's winning
   snapshot, or the losing auto-plan stayed on its own device.
   #12280 (2026-12-06) extends this (the `'patch'` row keys it reads are
   decision 5a for the auto-plan crossing, below):
   - `buildTimeAwareResolutionBatches` keeps any unfolded op that causally
     dominates an unmoved remote winner after that winner, and ignores
     `syncTimeSpent` deltas when overlaying plain fields onto a timeless task
     snapshot.
   - SuperSync's delta rebase (`acceptedTimelessSnapshotCoveringLoser`) also
     rebases a kept `syncTimeSpent` delta (and retires an earlier rejected own
     timeless snapshot) when its `existingClock` matches the rejected remote
     loser of this client's own accepted timeless task snapshot, with complete,
     commuting history after the oldest pending op.
   - On a remote win over a group holding a single-task auto-plan, the losing
     device re-sends the plan's `dueDay` from state when no remote op writes it
     (`survivingLocalFields`). Before, the opaque plan dropped the whole group,
     so only the planning device kept the due day.
     #12609 (2026-12-19): when a remote op does write it, e.g. because both
     devices track the same unplanned task, or the local plan covers several
     tasks, only the plan is dropped. The edits beside it that survived the
     winner still re-send; before, a rename stayed on the losing device.
     #12623 (2026-12-20) covers the same auto-plan against a planner op
     (`planTaskForDay`, `transferTask`). Both write `dueDay`, but the planner op
     declares `PLANNER`, so the two never conflict and each device keeps the day
     it received last. When an older one arrives, the device that made the newest
     plan writes it again (`task-day-crossing.util.ts`), so it comes last on every
     device and in the server's order. Until that device syncs, the others may show
     the older day. `reissueCrossedPendingReorders` does not cover this: it compares
     order arrays and only looks at pending ops, while the plan here may be
     uploaded already. Re-declaring the op would make released clients lose a
     rename beside it, and a conflict row carries the whole task. An appointment
     and a cleared plan also declare `TASK` and are written again the same way
     (#12634), the appointment with the reminder the task had before the
     download. These stay open there: two planner ops; short syntax with a day
     against a planner op, which also carries a title, a project and tags;
     `moveBeforeTask` (a drag in the week schedule), whose payload names a task
     instead of a day; a plan that a conflict row carries because two devices
     also edited the same field (e.g. both renamed the task, or one set a time
     and a third cleared it); a time the task got shortly before a plan for
     today, which the plan written again does not carry; and a row or a delete
     that leaves the task in an old day's `planner.days` list. The newest plan
     wins also when it is automatic, be it from tracking or from the start of a
     new day, or a snoozed reminder, which sends the time of the task again.
7. **Time on a remote win:** ~~local-win direction only, for now.~~ Replaced
   on 2026-10-01 ([#10393](https://github.com/super-productivity/super-productivity/issues/10393#issuecomment-5936659621)):
   a pending time delta survives a remote win whose winner writes no time
   (per-field winners rebase it unchanged, see below). Winners that write
   time, including a winning replace snapshot (open above), and #10378 stay
   open.
   **Extended by D10 for #10378** (2026-10-02,
   [#10393](https://github.com/super-productivity/super-productivity/issues/10393#issuecomment-5948107121)):
   a delta also commutes with ops that provably write no time field
   (`writesNoTaskTime` in `conflict-disjoint-merge.util.ts`): readable
   single-task edits without a time key, timeless patch rows checked only
   by their field keys, and the opaque actions admitted in
   `TIMELESS_OPAQUE_TASK_ACTIONS`: planning a task or its deadline for today,
   clearing its plan, its reminder or its deadline reminder, setting or
   removing its deadline, and the attachment actions
   (`tracked-time-beside-timeless-action.integration.spec.ts` runs each beside
   tracked time and proves that it writes none). Until 2026-12-24 only
   `planTasksForToday` was admitted, which tracking an unscheduled task emits.
   Completing a task with a reminder also dismisses the reminder, so the time
   of a device that tracked the task meanwhile was lost, or the done was undone.
   Scheduling a task for a time carries the task as it was before the edit. It
   reads as a write of only the fields it sets (`scheduleWrites`: `dueWithTime`,
   `remindAt`, `dueDay`). Until 2026-12-28 it read as a write of that old task,
   whose `isDone: false` undid another device's done (#11184).
   Still whole-entity LWW, so one side can be lost: beside an absolute time
   write, beside a done that also dismissed a reminder (a snooze on the other
   device), and when both sides also wrote one common field.
   Moving a subtask or a backlog task writes no time of that task either, but
   it writes the list of its parent or project and, for a new parent, the time
   totals of both parents. The whole-task row sent for a rejected op does not
   carry that list, so the moves are not admitted.
   So a remote delta beside a pending auto-plan applies without a
   conflict, and a local win's snapshot folds it in; on a remote win whose
   ops all write no time, the local deltas stay pending unchanged beside
   the winner (`timeDeltasSurvivingRemoteWins`). SuperSync refuses the
   pending edit, which does not know the delta, and it is sent again in place
   (`rebaseCommutingTimeDeltaRejections`). Scheduling and the admitted actions
   that may plan the task follow the rules of the auto-plan in decision 6
   (`isTimelessPlanOp`); the others write only their own task fields. An edit
   that these rules do not let move, e.g. because the server already has this
   device's later done, is still replaced by a row of the whole task, but one
   without its time (`preserveTaskSnapshotTime`), as in the exception below.
   Before, that row replaced what other devices had tracked. The same
   crossing with
   no pending side (#9073), where a device's own auto-plan and delta were
   already synced when the other device's accepted delta arrives, commutes
   too, including retained histories mixing those patch rows, readable
   timeless edits and deltas. One side must contain only deltas: a delta
   beside overlapping non-time writes on both sides does not admit them.
   There a local win emitted a snapshot whose merged clock claimed the
   remote delta without its time, so every device lost it (the 2000/5000
   history in the harness spec below; E2E in
   `supersync-time-delta-auto-plan-crossing.spec.ts`). A delta a remote op's
   clock covers loses: that device had seen it, so it was delivered and
   counts once. D10 refined (#10393) asks to
   keep a delta whose coverage is only inherited knowledge; the harness spec
   `time-delta-kept-beside-timeless-winner.integration.spec.ts` builds such a
   clock through the real paths, and a concurrent op of the same crossing
   keeps the delta, so no loss from the rule has been reproduced and it stays
   (decided 2026-10-02 after keeping was tried in 375b9d9). LWW rows, `removeTimeSpent`,
   rounding and any other opaque op keep whole-entity LWW, so a winner that
   writes time and the resolution-row case of D10 stay open. The rule runs on
   the device that resolves the crossing: a released (v19.1.0) device that
   downloads the other side while its own tick is pending lacks it and still
   resolves by whole-entity LWW, so the released E2E only covers a released
   tracker that uploads first.
   Two limits stay beside these actions. When such an edit conflicts with an
   edit of another device and no delta of that task is in that sync, the winner is
   still sent as the whole task with its time, which replaces what a third
   device tracked earlier and syncs later. And an absolute time write (the time
   dialog, the local REST API) that crosses tracked time can leave the devices
   with different totals, as it already could without such an edit.

**Decision 6, narrow time-preserving exception (2026-10-04, task 3).**
On the foundation of #10499, an existing TASK conflict containing only original
`syncTimeSpent` deltas and operations proven to write no task time may keep its
original deltas separate from its non-time winner. This includes the opaque
actions admitted for D10 above and single-task non-time patch rows inspected by keys
and `clearedFields` only. Overlapping scheduling writes still conflict normally.

A qualifying local winner uses the same current-state snapshot, per-operation
winner, timestamp, vector clock and batch position as before, but emits a patch
without `timeSpent` or `timeSpentOnDay`. Missing optional fields are explicit
clears. Eligibility covers every conflict and other incoming operation for that
task in the batch; an absolute time edit, deletion/recreation, multi-entity write,
or unproven opaque operation keeps the existing path. Original deltas travel
separately on either winner side; no second additive operation is synthesized.

After an explicit server rejection, a newer applied full non-time winner may
supersede this device's rejected non-time snapshot. Only after proving the
existing LWW winner, coverage of its write/clear keys, and complete commuting
history may retry handling retire that obsolete snapshot and rebase the
original delta. Unknown upload outcomes retain the original operation unchanged.
An intervening absolute time write or task reassignment does not satisfy this
proof. Retiring the snapshot does not remove it from durable replay.

This does not permit extracting per-action payloads, reading incoming resolution
values, merging resolution rows, or building a derived field index (decisions
3, 5 and 11). Existing time-bearing replacements and active older resolvers
remain capable of erasing time. Readers before v18.21.2 ignore patch clears
and may keep a stale optional value; decision 3 covers this as the same
residual with the same end date, the enforced version floor (#10397). A
`'replace'` here instead would lose tracked time (#10393 open question 6,
decided 2026-10-06).

**Decision 5a (2026-10-01, #10421).** Asked whether rule 1 below stays within
decision 5, @johannesjo answered: "Ponder in sub agent and act according to
recommendation". As recommended:

- A conflict may read **which** top-level keys a single-task LWW `'patch'`
  row writes or clears (`actionPayload`, `clearedFields`), and only to decide
  that a pending side of `syncTimeSpent` deltas commutes with it.
- The row's values are never read, no op is built from it, and rows never
  merge with each other. The no-re-merge contract of decision 5 stays.
- `'replace'`, unreadable, legacy, multi-entity and time-writing rows keep
  whole-entity LWW. Any other use of a row's keys needs a new decision.

**Decision 5a extended (2026-10-01, #10422).** @johannesjo: the per-field
rule may read which fields a remote `'patch'` row writes or clears (the keys
of `actionPayload` and `clearedFields`) to decide per-field winners. Never
values, never merge rows, never build an op from a row. Scope: every entity
type the rule handles (TASK, PROJECT, TAG, SIMPLE_COUNTER), on condition that
`sync-fuzz:compare` shows no newly failing non-task entry other than the
known habit trade (`noReorder:20725006`); otherwise TASK only.

**Decision 5a for the auto-plan crossing (2026-12-11,
[#12309](https://github.com/super-productivity/super-productivity/pull/12309#issuecomment-7622810834)).**
@johannesjo:
the auto-plan crossing (`isPlanForTodayBesideDisjointUpdates`, decision 6) may
read which top-level keys a single-task, non-recreation `'patch'` row writes or
clears (`knownTaskFieldWrites`), counting every key as `'set'`. Never values,
never merge rows, never build an op from a row. A waived row that a conflicting
whole-task resolution snapshot in the same download batch already causally
dominates stays a conflict (`reclassifyDominatedTaskPatches`). The read reaches
every caller of the check, not only conflict detection: the superseded-op
rebase checks (`rebaseCommutingTimeDeltaRejections`, for the ops after a
rejected auto-plan group and the row it crossed) and the remote-win re-send of
the plan's `dueDay` (`survivingLocalFields`). `'replace'`, recreation,
multi-entity and multi-task rows keep whole-entity LWW.

Known residual gaps:

- The re-send carries only the plan's `dueDay`. Its clears of `remindAt` and
  `dueWithTime` are not re-sent, so another device may keep a reminder the
  planning device cleared.
- `reclassifyDominatedTaskPatches` reads only this device's pending ops, so the
  no-pending crossing (#9073) is unchanged.
- Released clients without these checks still resolve these crossings by
  whole-entity LWW in a mixed fleet.
- A device whose own timeless task snapshot wins whole-entity LWW still carries
  its older note over a newer concurrent note edit (the #12280 time-loss trace
  with A's track newer and C syncing first; master does the same).

## Implementation (PR 1)

[`conflict-field-patch.util.ts`](../../src/app/op-log/sync/conflict-field-patch.util.ts)
holds the rules; `ConflictLocalWinOpsService._tryCreateFieldPatch` builds the op.

- **Overlap:** every update-vs-update conflict of a TASK, PROJECT, TAG or
  SIMPLE_COUNTER whose ops are readable resolves per field (#10422, see
  below). A field both sides wrote goes to the side whose latest write of it
  is newer (timestamp, then clientId), noise fields included; the old
  `(timestamp, localOps[0].clientId)` noise tiebreak is gone.
- **Flat snapshots:** an overlapping patch, and a superseded patch, admit
  only ops whose payload is an `{ id, changes }` update. `moveToOtherProject`
  carries the full pre-move task, which would write the old `projectId` back.
- **Aggregation:** an entity's conflicts (one per remote op) resolve together
  as one patch of both full sides (`aggregateEntityConflict`). When the patch
  is refused for any reason other than that no local field won (see "No
  echo"), they are still planned one remote op at a time, so a
  local side can beat an older opaque op with a snapshot and lose to a newer
  op of the same task, which applies after the snapshot. The snapshot carries
  that winner's plain fields (`title`, `notes`) and so the post-batch value
  (#10438, `buildTimeAwareResolutionBatches`). Any other winner leaves it
  unchanged, and so does a winner beside an incoming plain edit of the task:
  their order on this device is not fixed, so that crossing can still diverge
  (residual, as before #10438).
- **Time:** a local `syncTimeSpent` delta is neither in the patch nor
  rejected. File providers keep its original identity after a lost response.
  SuperSync rebases kept deltas for released-client compatibility, with
  [verified receipt recovery](time-delta-retry-recovery.md) if the original was
  already stored. The separate `rebaseCommutingTimeDeltaRejections` path requires
  an explicit conflict rejection and an applied, acknowledged timeless patch (including the
  same client's successor), only when all intervening task operations commute.
  It reads incoming patch keys, never their values (D5a). A rejected group of
  this client's deltas and replacement rows can also retry in its original
  order when every crossed content edit leaves each replacement unchanged.
  This narrow proof compares the author's own pending replacement values; it
  neither merges resolution rows nor emits new fields. Retained history must
  be complete through the state-cache frontier, so compaction cannot hide a
  scheduling or relationship change. An earlier stored row is skipped only
  when the pending operation's clock proves it was already observed; append
  order alone is insufficient. On that rejection path, every moved
  row must be explicitly rejected; an accepted or ambiguously uploaded
  companion prevents the move. Incoming replacements, absolute time writes
  and unproven crossings retain their fallback. File providers retry unchanged
  and deduplicate by operation ID. Ordinary field patches still refuse a
  remote delta, `removeTimeSpent`, or a delta beside an absolute time write.
  See the [regression tracker](./time-delta-retry-regressions.md) for the exact
  frozen traces and rejected alternatives.
- **Clock:** the patch also dominates the batch's commuting single-entity ops
  on its entity (e.g. a third client's delta), or the server rejects it as
  concurrent. It carries none of their fields.
- **Superseded ops:** `SupersededOperationResolverService` re-emits a rejected
  group of readable single-entity edits as a `'patch'` of the fields they
  wrote, read from current state, with `doneOn` beside `isDone`. LWW rows,
  deltas, opaque ops and reminder clears keep the whole-entity snapshot.
- **No echo:** a resolution emits no patch when no local field won (unless
  it keeps a delta), and a no-pending crossing
  (#9073) that the remote side won emits nothing; the winner's device
  patches. An echo is a new opaque row that can beat another device's pending
  edit. When no local field won, the entity (of any type, NOTE included)
  resolves by the one plan of all its conflicts, not by one plan per remote
  op (#12367): alone, a conflict whose remote op predated the local side kept
  the local side and re-sent a whole snapshot over that op's fields, e.g. a
  done toggle older than the local rename that a later remote rename beat.
  Residual: that plan is still a local win when the newest local op wrote no
  field that won (only noise fields, or a clock that went back); its snapshot
  then re-sends the local side whole, as before.
- **Done toggles:** a patch carries the `doneOn` the task reducer derives
  (the op's timestamp, or a clear when undone), as the op converter does for
  replay; otherwise live state and a restart differ.
- **A later round:** since #10422 a remote LWW row beside pending readable
  edits takes the per-field path. Where that path refuses (e.g. a local
  reminder clear, or a local time delta beside a row that writes time) and the
  row wins, the local fields that still hold their values after the row
  applied are re-emitted as a patch, in the same transaction as their
  rejection (`survivingLocalFields`). That path reads no part of the row (decision
  5); a replace row used to hide this case by overwriting the fields
  everywhere. Since #11184 the same applies when an opaque op (a habit
  count, `planTasksForToday` for one or several tasks, tracking) wins: a done lost to another
  device's add to Today never reached that device. A local time delta kept
  pending beside the winner (decision 7) does not block the re-send: it stays
  as it is and the patch never carries time. The device's own pending
  patch rows (a re-send whose upload failed or was killed) are read by key,
  like its edits; a replace row, a reminder clear or a remote delete keep the
  whole-entity path.
- **Content banner:** identical final writes to a task's title, notes, or
  ordered subtask IDs do not trigger a warning. A patch only reports
  differences in fields both sides wrote (`findPatchContentConflicts`).

**Residuals:**

- **Decision 2:** a device that applied a concurrent delete recreates the
  entity from the patch with defaults outside it. It now also covers
  overlapping resolutions.
- **Decision 3:** a v18.15.0–v18.21.x receiver ignores a patch's clears. An
  overlapping resolution whose patch would clear `reminderId`, `remindAt`,
  `dueWithTime` or `deadlineRemindAt` keeps the whole-entity path, so that
  shape keeps #10379's loss. Disjoint merges patched clears before and still
  do.
- **Derived fields:** apart from `doneOn`, a patch sets fields, not their
  reducer side effects. This predates PR 1 for disjoint merges and now covers
  overlapping ones. Since #12609 a subtask row, patch or replacement, also
  updates its parent's totals (`syncParentTotals`), for both parents when it
  moves the subtask. The parent's time follows the sum of its subtasks, per
  day. A total that was above that sum before the row is never lowered, for
  one of two reasons. Either it holds time tracked on the parent itself: a row
  can bring back a subtask that was deleted before. Or the parent's own row
  arrived first and already counts this one: rounding at the end of the day
  writes both. Limits:
  - A total that is already wrong, on a released client or after updating, is
    not repaired by itself, and later time deltas only add to it. If it is too
    low, the next row that writes the time of one of its subtasks corrects it
    (updated clients only). Rounding, adding, moving or deleting a subtask
    corrects it in either direction.
  - A parent with time of its own beside its subtasks does not get a row's
    difference added, while the device that tracked the time did add it.
  - A parent's own replacement row still writes the totals it carries, so a
    released client with a wrong total can hand it to updated ones.
  - Moving a subtask to or from a task with time of its own replaces that
    task's time with the sum of its subtasks on the device that moves it
    (`moveSubTask`), while a device that gets the move as a row keeps the old
    total. After a move away it still contains the moved subtask's time.
  - A parent's estimate can still differ, with or without a row: tracking time
    does not recalculate it, so it depends on the order in which time and
    estimate edits arrive.
- **A time delta beside a resolution row:** a pending side of only
  `syncTimeSpent` deltas does not conflict with a single-task LWW `'patch'`
  row whose payload and `clearedFields` hold no `timeSpent`/`timeSpentOnDay`
  key (`isCommutingTimeDeltaCrossing`, #10408, #10421). The delta stays
  pending and is rebased after one server rejection, like a delta beside a
  rename; no snapshot is built. Only the row's keys are read, never its
  values, and rows still never merge (decision 5a). A `'replace'` row, which
  `setOne` applies to every field, or a row that writes or clears a time
  field still wins whole-entity, as on master.
- **That rule is one-directional:** it covers a pending delta meeting an
  incoming row. A pending row meeting an incoming delta, and the no-pending
  path (`_buildNoPendingConcurrentConflict`, #9073), still resolve as before.
  The WebDAV E2E converges in both directions without it, so no guard is
  added (no evidence of harm).
- **NOTE, deletes and archives** keep whole-entity LWW, so the note pins of
  #10379 and #10260 stay. A remote opaque winner re-emits the surviving local fields (#11184); an opaque local side
  that wins still sends its snapshot.
- **Released resolvers:** a v19.1.0 device that resolves still emits replace
  snapshots; patches take over as clients update.
- **Asymmetric time rule:** a local delta admits the patch, a remote one
  refuses it. On SuperSync only the rejected uploader resolves; on a
  file-based provider two devices can resolve the same conflict, one with a
  patch and one on the whole-entity path. The rows then meet as opaque LWW
  rows and converge, but #10379's loss can return in that shape. The
  both-devices-resolve proof is unit-level only.
- **Surviving-field echoes:** a field the winning row wrote with the same
  value as the local op counts as surviving and is re-emitted.
- **Side-level winner (fixed by #10422):** a field both sides wrote used to
  take the winning side's value, and the patch carried the newest timestamp of
  both sides, so a resolver re-sent the other side's older fields at a time
  they were never written, and they beat a third device's newer edit, in both
  conflict directions. See "Per-field winners" below.
- **Stale local-win snapshot:** a local side that is not readable (an opaque
  op such as `planTasksForToday` from tracking or a habit count, a delete, a
  multi-entity op, or a delta beside a time write) still wins whole-entity
  with a snapshot read before the batch (#10421, open for those sides). A
  readable local side against a row resolves per field since #10422, which
  also fixes the accepted `tasks:20725028` trade (pinned as a regression).
  Fields that other ops of the batch wrote after the snapshot are sent again as
  a patch (`staleLocalWinRowPatches`). A snapshot that the device also applied
  itself, because it replaced the row of a third device, used to be left out:
  a done of another device then showed on the resolving device only.
- **Server order of remote winners (#10423):** an incoming nonconflicting op
  that a remote winner of the same entity causally dominates reached the
  server first, so it is persisted and applied before that winner
  (`orderIncomingPrefix`). A planner op counts as an op of its task there:
  otherwise a plan was applied after the same device's later clear or
  appointment when that one won a conflict, and the old day came back
  (#12634). A subtask that is deleted, moved or converted counts as a write of
  the parent it leaves: otherwise the delete of a parent's last subtask was
  applied before the ops that emptied the parent, and its time was lost
  (#12666). A winner also stays behind the earlier winners it dominates. A
  winner beside a local win that declares its entity keeps its place after the
  local win, which it must override on replay.
- **Order of re-sent deletes (#12668):** local deletes that win their conflicts
  are written again in the order the user deleted, not in the order of the
  remote edits they beat (`orderReplacementDeletes`). Limit: a pending delete
  without a conflict keeps its row, so a re-sent earlier delete still goes after
  it.
- **A delete between two remote edits (#10861):** a delete is judged once per
  remote op, so it beats the older edit and loses to the newer one, which brings
  the entity back. Its win is left out (`withoutLostDeletes`): sent again, the
  delete would remove the entity on the other devices. The re-created copy also
  takes the older edits that lost only to that delete, because the other devices
  kept them. Limits, as after a single newer edit (#11892): an edit that doesn't
  name its fields (a schedule, a move) stays out of the copy, and the deleting
  device's own unsent edits don't reach the others. The re-sent delete could even
  this out: a device answered it with its whole entity if it had another unsent
  edit, or, on a file provider, still had the newer edit in its log. A delete
  that carries only ids (a section, project or repeat config, or a board deleted
  by a released client) brings nothing back and is still sent.
- **An edit beside a remote edit and its delete (#10861):** the mirrored case. A
  local edit is judged once per remote op as well, so it beats the older edit
  and loses to the delete. Its win was sent as a row of the whole entity, which
  brought the entity back on devices whose saved state had the delete already.
  Where a remote delete wins one conflict of an entity, a local win of another
  one now sends no row (`_resolveConflictsWithLWW`). This covers a project or a
  tag as well, whose delete wins over newer edits. SuperSync refuses such a row,
  because the delete is concurrent with it, unless an earlier row of the same
  upload has the delete in its clock. Limits: a local delete is still sent again
  as a delete, which brings nothing back. The delete of a parent declares only
  the parent, so the row of an edited subtask still brings that subtask back as
  its own task (#12911).
- **A bulk op beside a local win without a row:** a remote rounding or bulk
  delete can lose to a newer local edit of a task that is gone here by now, e.g.
  a subtask whose parent this device deleted. No row can answer the op for that
  task, so this and every later sync failed. As with the Today-list ops (#9426),
  that task now counts as a remote win: the replay skips ids it doesn't know, and
  the op still reaches its other tasks.
- **A winner that also tracks time:** a remote `syncTimeSpent` refuses the
  patch only where it reaches the conflict. Beside a readable local side it is
  disjoint, so detection drops it (`isCommutingTimeDeltaCrossing`) and the
  remote rename resolves per field: a task renamed while another device times
  it keeps the newer title (fuzz trace, checked 2026-10-02, #10458).
- **Undone toggles:** the `doneOn` clear beside `isDone: false` travels in
  `clearedFields`, which v18.15.0–v18.21.x ignore (stale `doneOn` there).
- **Pinned:** the delta-versus-patch-row divergence and the stale-snapshot
  restart change are regression pins; since #10422 the latter's trace no
  longer shows `older-write-won:task.notes` either (a later time delta no
  longer makes an older notes edit win, #10437's class). A failing trace (ref
  #10421) pins a remote rename applied after a local-win snapshot of its task,
  which diverges the same way on master; it also guards the local-win
  exception of the server-order rule (without it, the title changes on
  restart).

**Residual decisions (2026-10-01).** @johannesjo, after the residuals were
put to him: "Double check decisions in sub agents then do everything as
recommended (and file the follow up of it makes sense)". So:

- the delta-versus-patch-row divergence and the stale-snapshot restart change
  are accepted as pinned residuals, with follow-ups #10408 and #10421;
- `survivingLocalFields` stays, since it reads no row payload (decision 5);
- the remote win's timestamp is accepted as pinned, with follow-up #10422,
  which waits on #10421.

## Per-field winners (#10422)

**The rule.** An update-vs-update conflict whose local side is readable
`{ id, changes }` field updates, and whose remote side is readable ops or LWW
rows of the same single entity, resolves per field:

1. The remote ops apply as themselves, in server order (like remote winners,
   #10423).
2. Each local field whose latest local write is newer than every remote write
   of the same field (timestamp, then clientId) is re-sent as a `'patch'`
   row, at the timestamp of the op that wrote it (`localWinningFieldGroups`,
   one row per such op, oldest first). The original local ops are rejected; a
   local time delta stays pending unchanged until a confirmed server rejection.
3. A remote readable op writes the fields of its change; a remote `'patch'`
   row writes its keys (`actionPayload`, `clearedFields`); a `'replace'` row
   writes every field.

So no field ever travels at a time it was not written, and every resolver,
from either side, assigns each field to the same side. It replaces the
side-level winner (`synthesizeMergedChanges`, `isRemoteWinEcho`) and covers
the readable half of #10421 (a readable local edit against a row no longer
builds a replace snapshot read before the batch). No per-action exception, no
new wire key, action type or schema bump.

**Reading row keys (decision 5a extended).** Step 3 reads which keys a
remote `'patch'` row writes, to decide which local fields it beats. Values are
never read, no op is built from a row, and rows never merge with each other: a
pending local row keeps whole-entity LWW. A `'replace'` row counts as writing
every field, and a row that writes time keeps whole-entity LWW beside a pending
local time delta.

What the key read buys (measured on the 120 compare seeds of master
`00a8aaf`, 2026-10-01): seeds with `older-write-won` drop from 18 to 5 with
it, and to 10 with every row counted as writing every field; without it, 5
more seeds also lose time and the pin "a done toggle beside a rename crossing
a device that also tracked the task" fails. #10422's own three-device shape
converges either way, so the read is justified by #10421's remaining class,
not by #10422.

**One transaction.** The re-sends are written in the atomic batch that holds
the remote winners (`buildTimeAwareResolutionBatches`, `resendOps`), after
every incoming op of the download, so a crash cannot persist the remote values
without the local fields that beat them, and hydration replays the live order.

**Released clients (v18.15.0, v19.1.0).** The rows are ordinary `'patch'`
rows that every released client applies via `updateOne`. A released client
reads them as opaque and resolves against them whole-entity, as it does
against any row; it now meets rows stamped at their fields' own, older times.

**What it leaves (residuals):**

- **Whole-entity snapshots of unreadable sides** (opaque, delete,
  multi-entity, or a delta beside a time write) still erase other devices'
  fields. A resolver re-sending its fields at the other side's newer time
  used to mask some of them; `sync-fuzz:compare` shows them in seeds where
  the old over-stamped re-send carried the erased value back by accident
  (`field-unwritten:task.title`, `field-reverted:task.notes`,
  `field-reverted:habit.countOnDay`), next to the known Today list-position
  divergence (#10381). Each was judged on its original seed: the shrunk
  traces fail the same way on master, and the full seeds trade those losses
  for kept done toggles, notes and time.
- **Superseded re-emits** (`SupersededOperationResolverService`) still stamp
  a group with the latest timestamp of its own ops, and surviving-field
  re-emits (`_reemitSurvivingLocalFields`) the latest local timestamp. The
  fuzz latest-write oracle, which decides each field by its own latest write
  on each side, reports an older value one of their rows carried as
  `older-write-won:`, like any other; no seed or pin shows one yet
  (decided on #10393: no separate signature until a real case exists).
  A hand-written trace for #12609 does, unflagged by the oracle: A renames a
  task, C renames it, A starts its timer, B tracks it too. Synced in the order
  B, A, C, A's older title wins on every device.
- **Pending local rows** keep whole-entity LWW, so a re-send that is still
  pending when another device's row arrives loses or wins as a whole.
- **Failed re-send fallback:** when a re-send's reducer fails, the remote
  side has already applied, so the whole-entity fallback re-resolves over
  that state; a local-win snapshot then carries the remote values of the
  shared fields. Before #10422 the remote ops stayed unapplied for it.

## Merged snapshot types (#10958)

**The report.** Enabling a repeat config's `skipOverdue` on one device was
reverted when another device's repeat generation wrote `lastTaskCreation*`
to the same config concurrently. TASK_REPEAT_CFG has no
`RECREATE_FALLBACK` entry, so the crossing took whole-entity LWW, and the
later generation's replace snapshot carried the stale `skipOverdue`.

**The rule.** A type in `MERGED_SNAPSHOT_TYPES`
([`conflict-field-patch.util.ts`](../../src/app/op-log/sync/conflict-field-patch.util.ts),
today only TASK_REPEAT_CFG) decides per field like the types above, but
re-sends ONE full `'replace'` snapshot instead of `'patch'` rows
(`mergedSnapshotState`): the resolving device's entity, then every remote
write, then the local fields that won, without cleared fields. It is stamped
at the newest local write that won. A remote LWW row on the remote side
keeps whole-entity LWW, since its values are never read (decision 5).

**Why not a `RECREATE_FALLBACK` entry.** Every released client lacks an
entry for this type. One that applied a concurrent `deleteTaskRepeatCfg` and
loses to a patch adds the partial config raw; it fails validation and data
repair has no rule for it. A replace snapshot is the shape every released
client already receives for this type, so it recreates the config whole
(`lww-update.meta-reducer.spec.ts`, "merged snapshot on a receiver").

**What it leaves (residuals):**

- The snapshot claims every field at its timestamp. A third device's
  concurrent edit of another field that is older than the snapshot loses to
  it, as it lost to the whole-entity snapshot before.
- Like every local-win snapshot, it is read before the batch's other ops
  apply (#10385 class), so a same-batch undeclared write to the config, such
  as a tag delete's `tagIds` cleanup, is overwritten. The only such writers
  are `deleteTag(s)` and `deleteProject`: the config keeps the deleted id or
  comes back, the same on every device. A task it generates then fails
  validation and data repair drops the id from that task; repair clears a
  stale `projectId` on the config but not stale `tagIds`. No data is lost.
  On master only the local-win direction had this.
- A released device that resolves the crossing still uses whole-entity LWW.
- A device that receives the snapshot while it holds its own pending edit of
  the config meets a row, so it resolves whole-entity (decision 5). If its
  edit is newer, its snapshot of its pre-batch config carries the old values
  again, as on master. Two devices suffice: when the editing device resolved,
  the other device's next-day generation reverts the edit if it runs before
  that device downloads the snapshot (offline, or a sync that fails or
  outlasts the 30s `waitForSyncWindow` wait). Reading the row's values would
  need a new decision (#11003).

Admitting another type needs a reported loss (fix intake), an adapter
entity, and no derived upkeep on LWW apply (NOTE stays out, decision 4).
