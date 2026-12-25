---
title: Time-block your day
type: how-to
domain: super-productivity
---

# Time-block your day

> **How-to guide**: Shows how to give each of today's tasks a slot on a time grid in Super Productivity.
> Use it when a list alone does not tell you whether the day's work fits into your hours.

The Schedule is off on a new install, so the first step switches it on.

## Turn on the Schedule

1. Open **Settings → General**.
2. Under **App Features**, switch on **Schedule**.

**Schedule** appears in the side menu, and a **Schedule** button appears in the header, or in the bottom bar on a phone.

## Estimate the tasks

The Schedule sizes each task by its estimate.

- For a new task, end the title with the estimate, such as `Write report 1h` or `Reply to emails 30m`,
  or click **Estimate** in the add-task bar.
- For an existing task, open its details and set the estimate there.

## Place the tasks on the grid

1. Open **Today**.
2. Click the **Schedule** button.
   The time grid of today opens next to your task list.
3. Drag a task from the list onto the hour where you want to start it.

The task now has a start time, and the app reminds you when it starts.
A task without an estimate takes 15 minutes on the grid.
To pick a time while you type, add it to the title with `@`, such as `Call the bank @16:00`.
On a phone, the grid opens over the list, so pick the time in the task's details with **Schedule Task** instead.

## Add a task at a free time

> [!NOTE]
> Not released yet: drawing a task's length by dragging ships in the first stable release after v20.4.0.

1. On the time grid, press on the free time where the task should start.
2. Drag down or up over the time the task should take.
   The block follows in 15-minute steps and shows its start and end.
   Press `Esc` to drop it.
3. Release the mouse, then type the title and press `Enter`, or pick an existing task.

The task starts at the top of the block, and the drawn length becomes the time it has left: a new task gets it as its estimate, and a task with tracked time gets it on top of that time.
A task with subtasks keeps the sum of their estimates.
A click instead of a drag adds a 30-minute block.
On a touch device, dragging scrolls the grid, so tap a free time instead.

## Let the app place the rest

The app places today's tasks without a start time into the free time of the grid.
It keeps them inside your work hours, 9:00 to 17:00 unless you change them.

To change this, open **Settings → Time & Tracking** and go to **Schedule**:

- Set **Work Day Start** and **Work Day End** to your hours.
- Set **Tasks without a time** to **Kept in a tray** to place each task by hand instead.

## See the week

Open **Schedule** in the side menu, and switch between the day, week, and month views to see the coming days.

## Move a task to another day in Month view

> [!NOTE]
> Not released yet: dragging tasks between dates in Month view ships in the first stable release after v20.3.2.

With a mouse, including on a touchscreen computer, drag an unfinished, non-repeating task to another day in **Month**.
Drag works for standalone tasks, not subtasks or tasks linked to an external issue.
A task with a time keeps that time and its reminder lead time. If the new reminder time has already passed, the reminder can fire right away. If you snoozed the reminder past the original start time, it moves to the new start time.
The deadline and time estimate do not change. Moves into the past or to a time skipped by daylight saving are not applied.
On a touchscreen, tap the task and edit its **Planned for** row to change its date.

## Check the result

The time grid shows each of today's tasks as a block as long as its estimate.

## Related

- [Your first week with Super Productivity](../explanation/your-first-week.md) — planned days, times, and deadlines
- [Schedule view](https://super-productivity.com/docs/explanation/schedule-view/) — how the Schedule lays out tasks
- [Time estimates](https://super-productivity.com/docs/explanation/time-estimates/) — what an estimate changes
- [Manage scheduled tasks](https://super-productivity.com/docs/how-to/manage-scheduled-tasks/) — move or clear a start time
