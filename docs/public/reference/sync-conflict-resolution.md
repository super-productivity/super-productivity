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

| Value | Default[^default] | Behavior                                                    |
| ----- | ----------------- | ----------------------------------------------------------- |
| On    | Yes               | Resolves conflicts when supported.[^auto]                   |
| Off   | No                | Opens a local or remote choice for every detected conflict. |

Some conflicts still need a choice when this preference is on.[^existing]

Each device has its own value. Other devices can still resolve the same conflict automatically.[^scope]

## Manual resolution

When this preference is off, the choice dialog opens for conflicts found by both manual and background sync.[^existing]
The conflicting operation batch is held until you choose.[^policy] Choosing either side resolves the conflict and allows sync to continue.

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

[^choices]: `src/app/imex/sync/sync-wrapper.service.ts:L1579-L1595` — the local and remote choices upload or download full state.

[^policy]: `src/app/op-log/sync/remote-ops-processing.service.ts:L503-L507` — a disabled preference stops processing before a conflicting batch is applied.

[^auto]: `src/app/op-log/sync/remote-ops-processing.service.ts:L518-L540` — supported conflicts use automatic last-write-wins resolution.
