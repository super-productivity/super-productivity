---
title: Repeating task order
type: reference
domain: super-productivity
---

# Repeating task order

> **Reference**: How the repeat order number affects generated tasks.

A repeat config stores an order number that controls where its generated copies appear.

> [!NOTE]
> Not released yet: the default order setting ships in the first stable release after v20.4.0.

## Default order number

Settings → Tasks → **Default order number for repeating tasks** sets the value for new repeat series. It does not change existing series.

- `0` or less places generated copies at the top of normal tasks.
- A value above `0` places generated copies at the bottom of normal tasks.
- When multiple series create copies at the same time, a lower number places its copy higher in the task list.

[^order]: [`TaskRepeatCfg.order`](https://github.com/super-productivity/super-productivity/blob/master/src/app/features/task-repeat-cfg/task-repeat-cfg.model.ts)
documents the top/bottom threshold. The [repeat config sort](https://github.com/super-productivity/super-productivity/blob/master/src/app/features/task-repeat-cfg/sort-repeatable-task-cfg.ts)
and [task creation](https://github.com/super-productivity/super-productivity/blob/master/src/app/features/task-repeat-cfg/task-repeat-cfg.service.ts)
use this value.

## Related

- [Settings and Preferences](../../wiki/3.02-Settings-and-Preferences.md) — overview of app settings.
- [Public documentation index](../README.md) — all public documentation.