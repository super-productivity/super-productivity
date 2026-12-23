---
title: Sync conflict resolution
type: reference
domain: super-productivity
---

# Sync conflict resolution

> **Reference**: Settings and outcomes for automatic or manual sync conflict resolution.

The **Automatically resolve sync conflicts** preference controls how this device responds to a sync conflict.[^scope]

> [!NOTE]
> Not released yet: this preference ships in the first stable release after v20.4.0.

## Preference

**Location:** Advanced section of Configure Sync.[^location]

| Value | Default[^default] | Behavior                                           |
| ----- | ----------------- | -------------------------------------------------- |
| On    | Yes               | Resolves conflicts when supported.[^auto]          |
| Off   | No                | Pauses sync for a local or remote choice.[^policy] |

Some conflicts still need a choice when this preference is on.[^existing]

Each device has its own value. Other devices can still resolve the same conflict automatically.[^scope]

## Manual resolution

When a conflict stops automatic resolution, a manual sync opens the choice dialog.[^existing]
A background sync shows a **Resolve…** action.[^background]

| Choice      | Result                                        |
| ----------- | --------------------------------------------- |
| Keep local  | Uploads this device's data to the server.     |
| Keep remote | Replaces this device's data with server data. |

Either choice replaces all app data on one side.[^choices]
Neither choice merges only the item that caused the conflict.

## Related

- [Self-host SuperSync in five minutes](../how-to/self-host-supersync-in-five-minutes.md) — connect devices to SuperSync

[^default]: `src/app/features/config/default-global-config.const.ts:L258` — automatic conflict resolution is enabled by default.

[^scope]: `src/app/features/config/local-only-sync-settings.util.ts:L3-L36` — the preference is a local-only sync setting.

[^location]: `src/app/features/config/form-cfgs/sync-form.const.ts:L564-L601` — declares the preference in the Advanced sync form.

[^existing]: `src/app/imex/sync/sync-wrapper.service.ts:L1093-L1111` — local-data and unsupported conflicts still use the choice dialog.

[^background]: `src/app/imex/sync/sync-conflict-recovery.util.ts:L10-L35` — background sync offers a Resolve action.

[^choices]: `src/app/imex/sync/sync-wrapper.service.ts:L1579-L1595` — the local and remote choices upload or download full state.

[^policy]: `src/app/op-log/sync/remote-ops-processing.service.ts:L503-L507` — a disabled preference stops processing before a conflicting batch is applied.

[^auto]: `src/app/op-log/sync/remote-ops-processing.service.ts:L518-L540` — supported conflicts use automatic last-write-wins resolution.
