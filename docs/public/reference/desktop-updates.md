---
title: Desktop updates
type: reference
domain: super-productivity
---

# Desktop updates

Desktop update controls cover release checks, downloads and explicit restart consent.
Stores and package managers update their own builds.

> [!NOTE]
> Not released yet: device-local release checks ship in the first stable release after v20.2.0.
>
> In-app installation remains disabled in the current production configuration pending signed platform acceptance.[^approval]

## Settings

The update control appears under Settings → Miscellaneous.
Only the control appropriate to the installation appears.[^settings]

| Control                                              | Type    | Default |
| ---------------------------------------------------- | ------- | ------- |
| Automatically check for new versions (desktop only)  | Boolean | Off     |
| Automatically check for and download desktop updates | Boolean | Off     |

The first control permits release checks, not downloads.
The second applies only to approved in-app installations and permits checks and downloads, not restarts.
Permission is local to this installation, outside task exports and sync.
Old synced settings do not enable it.
Existing checks-only permission does not become permission to download; an approved build requires fresh combined consent.[^consent]

With permission, background checking starts after about one minute and runs at most once per day, with jitter.
Manual checks bypass that interval, but not an in-flight request or rate-limit backoff.
Background failures do not produce error notifications.
Turning the control off cancels future scheduling and background work where cancellation is supported; a request already sent cannot be unsent.[^coordinator]

## Installation ownership

| Installation                                      | Update route                          |
| ------------------------------------------------- | ------------------------------------- |
| Approved writable per-user Windows NSIS install   | In-app download and confirmed restart |
| Approved writable macOS app in Applications       | In-app download and confirmed restart |
| Other direct installs, portable Windows, AppImage | Manual download                       |
| Flatpak and native Linux packages                 | Software center or package manager    |
| Microsoft Store, Mac App Store, Snap              | Owning store; no app release requests |
| Development, unknown or administrator-disabled    | No app release requests               |

Approval requires verified ownership of the installed application.
Per-machine Windows installations, mounted disk images and macOS apps running through App Translocation cannot self-install.[^ownership]
Unapproved direct builds use manual downloads.[^eligibility]

## Requests and installation

Checks contact GitHub; downloads also contact its download infrastructure.
The updater includes no task content and adds no persistent installation identifier.[^privacy]
It checks stable versions only, with no automatic downgrade or percentage rollout.[^engine]

A downloaded update does not authorize installation.
Ordinary quit never installs it.
The "Restart to update" action requires confirmation with "Save and restart".[^install]
Local task changes and tracked time must be saved before the installer starts; successful cloud sync is not required.
Pending or failed local consent saves also block installation.[^durability]

Cancellation before native handoff leaves the current application open.
Tracking can be paused by close preparation.
After native handoff, failure or timeout offers "Restart app" or "Exit"; editing cannot resume in that process.[^recovery]

## Administrator override

| Environment variable | Type   | Default | Disabling value |
| -------------------- | ------ | ------- | --------------- |
| `SP_DISABLE_UPDATES` | String | Unset   | `1`             |

The disabling value overrides stored permission for that app process and prevents manual checks, background checks, downloads and self-installation.[^policy]
It does not disable installation through the owning store, package manager or a manually obtained installer.

## Related

- [Update the desktop app](../how-to/update-the-desktop-app.md) — checking, installation and recovery steps

[^approval]: `electron-builder.yaml` — production build approval remains zero.

[^settings]: `src/app/ui/formly-desktop-update-settings/formly-desktop-update-settings.component.ts` — control labels, visibility and scope.

[^consent]: `electron/shared-with-frontend/desktop-update.model.ts` and `electron/desktop-update-coordinator.ts` — local defaults and scoped permission.

[^coordinator]: `electron/desktop-update-coordinator.ts` and `src/app/core/update-check/update-check.service.ts` — scheduling, cancellation and foreground/background results.

[^ownership]: `electron/update-install-ownership.ts` — approved metadata, registry/location, write access and macOS signing checks.

[^eligibility]: `electron/update-eligibility.ts` — distribution-specific routes.

[^privacy]: `patches/electron-updater+6.8.11.patch` and `electron/desktop-update-download.test.cjs` — identity removal and real provider request tests.

[^engine]: `electron/desktop-update-engine.ts` and `electron/update-engine.ts` — stable versions and explicit engine policy.

[^install]: `electron/desktop-update-ipc.ts` and `electron/update-engine.ts` — confirmation and disabled install-on-quit.

[^durability]: `src/app/core/update-check/desktop-update-shutdown.service.ts` and `electron/desktop-update-ipc.ts` — local persistence and synchronous consent admission.

[^recovery]: `electron/desktop-update-shutdown.ts` and `src/assets/i18n/en.json` — cancelable preparation and native recovery actions.

[^policy]: `electron/desktop-update-ipc.ts` — process-local environment override before engine/metadata requests.
