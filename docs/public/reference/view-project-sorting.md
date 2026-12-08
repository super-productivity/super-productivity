---
title: View project sorting
type: reference
domain: super-productivity
---

# View project sorting

> **Reference**: Project sorting orders tasks by their project names within a view column or section.

## Sort option

**Project** is an option in each column or section's **Sort by** menu in the view editor.
It is available in both Board and List layouts, including the Eisenhower Matrix.[^menu]

> [!NOTE]
> Not released yet: Project sorting ships in the first stable release after v20.3.2.

| Setting             | Order                                    |
| ------------------- | ---------------------------------------- |
| Project, Ascending  | Project names from A to Z                |
| Project, Descending | Project names from Z to A                |
| Manual              | The column or section's saved task order |

Project names follow the app's language, ignore case, and use natural number order: `Project 2` precedes `Project 10` when ascending.
Tasks with equal project names keep their manual order in either direction.
Renaming a project updates the order.[^order]

## Saved views

Saving the view keeps each column or section's sort choice and direction across reloads.
Sorting changes task order within the view; it does not move tasks to another project.[^saved]

Version v20.3.2 displays a column or section with Project sorting in manual order.
An unchanged save in its view editor retains the Project sort choice.[^compat]

[^menu]: `src/app/features/boards/view-editor/view-editor.util.ts` — options in the shared view editor.

[^order]: `src/app/features/boards/board-panel/board-panel.component.ts` and `src/app/features/tasks/task-criteria/task-criteria.ts` — project names, language and direction; `src/app/features/boards/board-panel/panel-rules.ts` — manual tie order.

[^saved]: `src/app/features/boards/boards.util.ts` — stored sort keys and view order.

[^compat]: `src/app/features/boards/boards.util.ts` at v20.3.2 — unknown sort keys use manual order and survive an untouched editor save.

## Related

- [Board View](../../wiki/4.05-Board-View.md) — view columns, task membership and other sort options
- [Set up personal to-do lists](../how-to/set-up-personal-to-do-lists.md) — creating lists for everyday tasks
