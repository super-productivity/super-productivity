---
title: Nest subtasks
type: how-to
domain: super-productivity
---

# Nest subtasks

> **How-to guide**: Shows how to put subtasks under another subtask, and how to move them out again.
> Use it when one step of a task has steps of its own.

You need a task with at least one subtask.
Tasks nest up to three levels: a task, its subtasks, and the subtasks nested under those.

> [!NOTE]
> Not released yet: nested subtasks ship in the first stable release after v20.4.0.

## Add a subtask under a subtask

1. Focus the subtask and press `Alt`+`A`, or right-click it and click **Add subtask**.
2. Type the title and press `Enter`.

The new task appears indented below the subtask.
The details of a subtask have the same **Add subtask** button.

The `A` key on a subtask still adds another task on the same level.
If the main task is collapsed and shows only the nested subtask you track, `A` adds an ordinary subtask.

## Nest a subtask you already have

1. Move the subtask below the one that should hold it.
2. Nest it:
   - Focus it and press `Alt`+`Shift`+`ArrowRight`.
   - Or right-click it and click **Nest under the task above**.

Both subtasks must be listed: on Today, for example, a subtask without the one above it has nothing to nest under.

If the subtask above already holds nested subtasks, you can also drag the subtask between them.
Dragging cannot create the first nested subtask.

A subtask that holds nested subtasks cannot be nested itself.
Move its nested subtasks out first.

## Move a nested subtask out

Focus it and press `Alt`+`Shift`+`ArrowLeft`, or right-click it and click **Move out of the nested group**.
Or drag it to the place you want: between the subtasks of any main task, or between main tasks to make it one.

To use other keys, open **Settings**, then the keyboard shortcuts.
Change **Add subtask under the focused task**, **Nest subtask under the one above** and **Move nested subtask out of its group**.

## Know what stays behind

Nested subtasks belong to the main task.

- **Moving** the subtask above them within the same main task moves the group together.
  If you drag it to another main task, its nested subtasks stay behind as ordinary subtasks.
- **Deleting or converting** the subtask above them also leaves them in place as ordinary subtasks.
  Dragging it between main tasks converts it to a main task.
- **Tracking time** on it tracks that subtask only.
  Its row shows its own time plus the time of its nested subtasks.
  Its details keep its own time and estimate editable.
- **Finishing** it leaves its nested subtasks open, and finishing them does not finish it.

Nesting is not copied when you duplicate the main task or when a repeating task creates its next instance.
The copies are ordinary subtasks.

## Use an older app version on another device

Devices on v20.4.0 or earlier show nested subtasks as ordinary subtasks.
You can edit, track and finish them there, and the nesting is back on the newer device.

## Check the result

The nested subtask is indented below the subtask that holds it.
The toggle button on the row that holds the group hides and shows it.
Each group has its own button: hiding finished subtasks on the main task leaves finished ones in a nested group visible.

In a board or view that lists subtasks without their main task, each one has its own row or card.

A filter on Today or on a tag checks the subtask above, not the nested ones shown under it.
If the filter hides that subtask, its nested subtasks are hidden too, even those that match.

## Related

- [Manage subtasks](https://super-productivity.com/docs/how-to/manage-subtasks/) — add, reorder, move and convert subtasks
- [Subtasks](https://super-productivity.com/docs/explanation/subtasks/) — how subtasks relate to their main task
- [Keyboard shortcuts](https://super-productivity.com/docs/reference/keyboard-shortcuts/) — every default key
- [Set up personal to-do lists](set-up-personal-to-do-lists.md) — lists that use subtasks
