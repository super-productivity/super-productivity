# Android home-screen widget

> **Status:** Maintained
>
> **Last verified:** 2026-12-29

The widget displays up to 20 tasks from the app's last snapshot of Today,
Overdue, Inbox, one selected active project, or one tag and lets the user
toggle completion.
It is a native projection of Angular state, not an independent task or calendar
engine.

Android's configuration screen opens when adding a widget. It can select Today
(the default), Overdue, Inbox, an unarchived, visible project, or a tag
(shown as `#title`) for each widget. On
launchers that support reconfiguration, the selection can be changed later
from the launcher's widget settings. These selections do not change the app's
default start page. The other choices come from the most recent Angular
snapshot, so the picker can show only Today until the app has been opened once.
A selection is one string per widget (`WidgetSource`): a bare id is a project,
as stored before tags existed, `tag:<id>` a tag, `view:overdue` Overdue.

Selections are device-local and excluded from Android backup and device
transfer because launcher widget IDs are not stable across restoration. A
widget whose selected project is deleted, archived, or hidden falls back to
Today; so does a deleted tag, or a tag or Overdue selection on a snapshot
pushed before those lists existed. The stored selection is retained, so making an archived or hidden
project available again restores it.

A screen reader announces each row's checkbox with the task title and what a
tap does (mark done, mark not done, or, for a pending quick add, open the app),
decided by `WidgetData.checkboxActionFor`, which also picks the tap's intent.
The checkbox and the header's "+" are 48dp wide; rows keep their compact height.

Tapping a widget's header or a row opens its list in the app: the project or
tag, or Today. An Overdue widget opens Today, whose overdue panel lists the same
tasks (plus missed deadlines). A Today widget opens Today through the `com.super-productivity.app://today`
URL, like the launcher shortcut, so it does not depend on the configured start
page. A pending quick add's checkbox opens the same list, where the app imports
the task.

Project widgets list open tasks: the project list followed by the backlog, up
to the 20-row limit. Tag widgets list the tag's open tasks in its order. Overdue
widgets list open tasks whose `dueDay`/`dueWithTime` is before the logical today
(`selectOverdueTasks`, start-of-next-day offset included), oldest first. Like
everything else in the snapshot it is computed at push time: a task that becomes
overdue while the app does not run is listed after its next push. Tag and
Overdue widgets follow the project rules below. A task checked on the widget stays listed, checked, for
five seconds, so the tap is confirmed and a second tap undoes it; then the row
goes, whether or not the app is running. The five seconds count from the local
tap time in `WidgetDoneQueue`, never from a synced `doneOn`, which carries
another device's clock. Tasks completed elsewhere are not listed. Angular adds
each project's five most recently done tasks to its list for this, and they do
not count against the open rows; an alarm (or, without exact-alarm access, an
in-process timer backed by an inexact alarm) re-renders the widget when the
five seconds end. Today widgets keep listing completed tasks.

A project or tag tap (a tag as `tag:<id>`) is handed to Angular through a pending entry in
`task_list_widget`. It expires after a minute, because Android can block a row
tap's background activity launch without reporting it; the entry must not make
a much later app start jump into the project. Reopening the app from recents, or
the relaunch after a package update, does not repeat the navigation.

## Contract and ownership

- Angular's `WidgetDataService` is the only writer of the `widget_data` JSON
  snapshot, including the projected task lists for selectable projects. The
  TypeScript contract is
  `src/app/features/widget/widget-data.model.ts`.
- Kotlin parses the versioned `v: 1` shape in
  `android/app/src/main/java/com/superproductivity/superproductivity/widget/WidgetData.kt`.
  Unknown versions fail closed to an empty list.
- Native checkbox taps write only to `WidgetDoneQueue`. The renderer overlays
  queued target states immediately; Angular later drains, deduplicates, and
  applies those intents. Native code must never rewrite the snapshot.
- Changes from other devices are a second overlay (see
  [Changes from other devices](#changes-from-other-devices)). They too never
  touch the snapshot, the op log, or app state.
- Per-widget project selections and pending project navigation live in
  `task_list_widget` SharedPreferences. This file must remain excluded from
  Android backup and device transfer unless widget-ID remapping is implemented.
- Keep the explicit-component PendingIntents and the receiver's
  `BIND_APPWIDGET` permission; external apps must not be able to complete
  tasks. Leaving the click actions out of the intent filter is not enough: a
  filter does not stop an explicit intent.
- The header's "+" opens `QuickAddActivity`, a dialog over the home screen
  that writes the typed title to `CaptureInbox` (like a share) and finishes.
  Angular imports it on its next start or resume as one `addTask` with short
  syntax applied: into the widget's project when the "+" belongs to a project
  widget (the capture carries `projectId`), otherwise into Today, also from
  a tag or Overdue widget (a capture carries no tag; those widgets list no
  pending captures). A project
  deleted or archived before the import falls back to Today. Like checkbox
  taps, it never touches the snapshot: the renderer lists not-yet-imported
  title captures above the snapshot rows (`WidgetData.withPendingCaptures`,
  raw title, checkbox opens the app), each only on widgets showing its target.
  This is a fact of the capture contract, not membership computed natively.

The serializer and Kotlin parser are locked to the same golden shape by
`widget.selectors.spec.ts` and `WidgetDataTest.kt`. Update both ends and
both tests when the contract changes.

## Day and freshness semantics

Angular supplies `dayStr` and `validUntil`. Native code judges staleness only as
`now >= validUntil`; it must not reproduce logical-day offsets, recurring-task
materialization, overdue carry-over, or virtual `TODAY_TAG` membership.

So that a Today widget survives a day change without the app (#11944), Angular
also supplies `nextDays`: the Today list of each of the next seven days as far as
the device knows it at push time, each with its own `dayStr` and `validUntil`
(`selectAndroidWidgetNextDayPlans`). A day holds the tasks already due then
(Today's own membership rule, in the planner's order, timed tasks after them by
start time) and one row per recurring task due that day whose task is not among
them (the planner's rule for its projections). Such a row carries
`isPending` and the id the task will get; it does not exist yet, so its checkbox
opens the app, which creates it. Once the snapshot's `validUntil` has passed,
`WidgetData.activeDay` picks the first entry that has not ended, and header and
rows come from it; the header says "Today". Native still only compares `now`
with boundaries Angular wrote. Past the last entry the widget shows the
snapshot's own list again, labelled outdated. Project and Inbox widgets do not
depend on the day and ignore `nextDays`; neither do tag widgets. An Overdue
widget keeps its pushed list across a day change: a task due on the day that
ended joins it only after the app's next push.

The next days are a forecast of each day's first run, not a replay of it:
recurring tasks set to wait for completion are left out, a recurring task missed
on a day the app did not run is not carried to the next, and the order can
differ from what the app settles on. The app's next push replaces it.

The widget reflects the last state produced while the app was able to run. When
the process is dead it cannot create a new day's recurring tasks. Its 30-minute platform refresh is inexact and may be
deferred by Doze, so the move to a new day can lag its boundary by that much. A
pre-`validUntil` snapshot cannot be classified as stale until the widget
re-renders.

## Changes from other devices

With SuperSync, `SyncReminderWorker` downloads new ops about every 15 minutes
while the app is closed, to keep reminders right. It also keeps what those ops
mean for the widget (`RemoteTaskChangeFold`), stores it in
`RemoteTaskChangeStore` in the same step as its server cursor, and redraws the
widget. `WidgetData.parse` lays it over the snapshot:

- done and not done, in every list; a done task moves to the end of Today and
  leaves every other list
- deleted and archived: the row goes
- a new due date: the row leaves Today or Overdue when it no longer belongs
  there, judged by the `dayStr` and `validUntil` Angular wrote for that list
- a new title, in every list; the title in the copy of the task that other ops
  carry may be outdated, so it only names a task the snapshot lacks
- new tasks and tasks planned for the listed day, on Today only: open ones on top,
  newest first, done ones at the end

A pending tap on the widget wins over the done state. A row whose done state or
whole task comes from another device opens the app instead of taking a tap: the
app applies queued taps before it syncs, finds the task missing or already in the
tapped state and would drop the tap.

The worker's cursor is not the app's: it says nothing about what the snapshot
contains. So Angular writes its own position into each snapshot as `syncedSeq`,
read before the state, and native applies only ops after it. An app opened
offline therefore does not make the widget forget what the worker found, and the
overlay goes by itself once the app has synced. Without the field (no SuperSync,
or a snapshot from before it existed) nothing is laid over. A server reset and a
new login clear the store.

The fold reads only facts an op states outright. It never replays reducers, so
these wait for the app: deadlines that plan a task for today, a task dropped before
one of another day (`moveBeforeTask` names only the two tasks), archived projects,
batch changes by plugins, and full-state imports. An action type missing in
`RemoteTaskChangeFold` is ignored in the same way. `background-widget-ops.spec.ts`
pins the payloads it reads to the ones the app produces.

`planTasksForToday` carries ids only, so a planned task is left out when neither
an op nor any list of the snapshot has its title. Project and tag lists do not
get new tasks, and keep one that moved to another project or lost the tag. The app's own order returns with its next snapshot.

## Deliberate limitations

- No undo or per-task deep link. Quick add takes a title only (short syntax
  covers project, tags and dates).
- A project widget lists open tasks; a task checked there disappears after five
  seconds. Undo it later from the app's done list.
- Archived projects and projects hidden from the menu are not selectable.
- Native widget chrome is English-only and uses fixed styling.
- At most 20 tasks are rendered.
- After more than seven days without the app running, a Today widget shows the
  last snapshot's list labelled outdated.
- A reminder notification's "Done" (`ReminderDoneQueue`) is not shown on the
  widget until the app has applied it.
- Changes from other devices reach a closed app's widget with SuperSync only, and
  as late as Android runs the worker (at best every 15 minutes, less often in
  Doze). See [Android background sync improvements](long-term-plans/android-background-sync-improvements.md).

Changes should preserve the single-writer snapshot, queued-intent delivery,
logical-day boundary, and post-sync refresh invariants.
