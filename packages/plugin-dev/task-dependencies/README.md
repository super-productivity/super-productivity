# Task Dependencies & Gantt (bundled plugin, off by default)

Mark a task as **blocked by** other tasks and see open work on a read-only
Gantt timeline with dependency arrows. Everything stays local and syncs with
the rest of your data; the plugin makes no network requests.

## Using it

- **Blocked by…**: in the task context menu, or through the plugin shortcut
  (Settings → Keyboard shortcuts) for the focused/selected task. Uncheck a
  blocker to remove it; pick a task to add one. Links that would make tasks
  wait on each other (cycles) are refused.
- **Dependencies** block in the task detail panel: shows blockers and the
  tasks this one blocks; click a task to open it, × to remove, or add a blocker.
- **Gantt & Dependencies** in the side nav: tasks of one project (or all), with
  bars, today line and arrows from blocker to blocked task. A red arrow means
  the blocked task is planned to start before or on the last day of its open blocker. Click or
  press Enter on a task name to open it.
- When you complete a task, one calm notice tells you which tasks it unblocked
  (with a **Show** action), or warns if the task itself was still blocked.

## Gantt rules

- Start: the day of `dueWithTime`, else `dueDay`. A done task without a date
  starts on the day it was completed.
- Length: time estimate ÷ 8h, rounded up, at least one day. Done tasks end on
  the later of start and completion day.
- Undated open tasks that are part of a dependency chain get a lighter, dashed
  **projected** bar: they start today, or the day after their latest open
  blocker ends. Chains are not levelled against each other, so independent
  chains overlap as if you worked on them in parallel.
- Other tasks without a planned day are listed under **Unscheduled** (no bar).
- A task's deadline is marked with a flag on its row. When an open task is
  planned or projected to end after it, or is still open past it, the flag and
  bar turn red and the row shows "late".
- The axis spans today, every bar and every deadline, padded by a day, at
  least 14 days.
- Blockers that are archived or deleted count as resolved.

## Data model

One synced plugin key per blocked task: `deps:<taskId>` →
`{"v":1,"blockedBy":["<taskId>", …]}`. Concurrent edits to different tasks
never conflict; edits to the same task's blockers resolve last-write-wins.
Deleting a task removes it from every list about 10 seconds after the last
delete, once the undo snack is gone, so an undone delete keeps its links
(local deletes only; remote deletes are cleaned up by the device that
deleted). The plugin API has no delete, so a cleared list stays as an empty
record.

## Known limits

- No "blocked" badge in task lists, and completing a blocked task can't be
  prevented — the plugin can only warn afterwards (plugin API limits).
- No drag-to-reschedule in the Gantt (v1 is read-only).
- Restoring a task from "Recently deleted" does not restore its links (undo
  right after deleting does). Links are also kept if the app closes or the
  plugin is turned off within those 10 seconds; they count as resolved. Subtasks deleted with their
  parent keep their links; they count as resolved and show as "Archived or
  deleted task" until removed. Archived tasks keep their stored links too.
- Menu and panel labels follow the app language as it was when the plugin
  loaded; reload after switching language.

## Development

```bash
npm run build      # dist/ (plugin.js, index.html with inlined UI, manifest, i18n)
npm test           # node:test specs for graph, store, layout and dialog logic
npm run typecheck
```
