---
title: Task completion syntax
type: reference
domain: super-productivity
---

# Task completion syntax

Use the `^d` marker in the Add Task Bar to create a task as completed. The marker is removed from the title, and the task's completion time is recorded when you add it.[^implementation]

## Form

Write `^d` as a standalone token at the start of the title or after whitespace. It must be followed by whitespace or the end of the title. The marker is lowercase and case-sensitive.

For example, `Send receipt #home ^d` creates a completed task named **Send receipt** with the `home` tag.

The marker works only when creating a task in the Add Task Bar. Editing an existing title with `^d` does not complete that task. A title containing only `^d` does not create an empty task.

[^implementation]: The parser gates the marker to task creation in [`short-syntax.ts`](../../../src/app/features/tasks/short-syntax.ts) and [`add-task-bar-parser.service.ts`](../../../src/app/features/tasks/add-task-bar/add-task-bar-parser.service.ts); [`add-task-bar.component.ts`](../../../src/app/features/tasks/add-task-bar/add-task-bar.component.ts) records the completion time.

## Related

- [Short syntax](../../wiki/3.04-Short-Syntax.md) — other title shortcuts
- [Set up personal to-do lists](../how-to/set-up-personal-to-do-lists.md) — add tasks to a personal list
