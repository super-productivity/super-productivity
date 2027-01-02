---
title: Import GitHub sub-issues
type: how-to
domain: super-productivity
---

# Import GitHub sub-issues

> **How-to guide**: Shows how to add a GitHub parent issue with its direct sub-issues as subtasks.
> Use it when you already organize work with GitHub sub-issues.

You need a GitHub issue provider for the parent issue's repository.
See [Manage task integrations](https://super-productivity.com/docs/how-to/manage-task-integrations/) for setup.

> [!NOTE]
> Not released yet: importing GitHub sub-issues ships in the first stable release after v20.4.0.

## Add the parent issue

1. Open the **issue provider panel** and select the **GitHub** tab.
2. In **Search**, find the parent issue and click the **add (+)** button.

The parent task shows its direct sub-issues from the same repository as subtasks.
For auto-import, add the parent to the backlog query.
Its sub-issues are added underneath it.

If you add a sub-issue before its parent, the app does not move it later.
Add the parent first to import new sub-issues as subtasks.

The parent and its sub-issues must be in the same repo.

## Related

- [Manage task integrations](https://super-productivity.com/docs/how-to/manage-task-integrations/) — configure providers and add linked issues
- [Nest subtasks](nest-subtasks.md) — place subtasks under other subtasks
- [Your first week with Super Productivity](../explanation/your-first-week.md) — tasks and subtasks basics
