---
title: Project search
type: reference
domain: super-productivity
---

# Project search

Project search limits the Search page to one project's tasks and notes.

> [!NOTE]
> Not released yet: project search ships in the first stable release after v20.3.2.

## Entry points

The project menu's **Search in project** item opens Search with that project selected.
The Inbox offers the same item.
The **Project** field on Search changes the scope; **All projects** is the default for a search opened from the navigation menu or keyboard shortcut.[^entry]

## Scope

The project filter applies to task titles, notes and attached link URLs, including subtasks.
Project notes and the project's own search result also remain in scope.
Tags and other projects' results are excluded.
The project choices include active and archived projects.
Projects with the same name remain separate choices.[^search]

**Include completed and archived tasks** keeps its existing behavior inside the selected project.
The message about hidden completed matches considers only that project.
Search limits the results after applying the project filter.[^search]

Changing the project keeps the current search text.
The selected project is part of the page URL, so browser Back restores the previous scope and a page reload retains it.
The search text resets on a page reload.
If the selected project no longer exists, the field displays **Unavailable project** and keeps that scope until another project is selected.[^search]

[^entry]: `src/app/core-ui/work-context-menu/work-context-menu.component.html` — project search menu entry.

[^search]: `src/app/pages/search-page/search-page.component.ts` — project scope, text matching and results.

## Related

- [Settings and preferences](../../wiki/3.02-Settings-and-Preferences.md#task-search) — search matching and completed tasks.
- [Project view](../../wiki/4.06-Project-View.md) — project navigation and task lists.
