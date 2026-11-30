# Desktop auto-update with electron-updater

- **Status:** Proposed; dependency exception authorized, implementation not started.
- **Owner:** Desktop/release maintainers; individual owner to be assigned.
- **Tracking:** Branch `docs/electron-updater-plan`; no issue or PR opened yet.
- **Last verified:** 2026-11-30 against repository code and published electron-updater 6.8.11 sources.
- **Completion/removal:** After signed Windows/macOS upgrades pass and the opt-in feature ships, move enduring contracts into maintained documentation and delete this plan. Defer AppImage to separate work.

## 1. Outcome and scope

Eligible direct-download desktop installations can check for a newer stable release, download it after permission, and install it only when the user chooses **Restart and update**. Offline operation, cancellation, invalid artifacts, or unavailable servers must not damage local data or prevent ordinary use.

The request establishes maintainer demand; wider user demand and previously declined approaches have not been independently verified. Before implementation, search open and closed issues for auto-update requests, prior decisions, and distribution-specific failures, and attach the relevant evidence to the implementation issue. Do not expand this into an update dashboard or release-management platform.

### Supported installations

| Installation | Initial behavior |
| --- | --- |
| Windows NSIS, direct download, per-user | Supported after signed x64/ARM64 tests |
| macOS direct download, writable installed app | Supported after signed Intel/Apple Silicon tests |
| Windows per-machine NSIS | Manual update; no new elevation helper in initial scope |
| Windows portable | Manual update |
| Mac App Store / Microsoft Store | Store-owned; no self-update requests |
| Snap / Flatpak / DEB / RPM | Store/package-manager-owned; no self-update requests |
| AppImage | Deferred; do not enable just because the engine supports it |
| Development/unpacked/unknown distribution | Disabled |
| Web/PWA, Android, iOS | Existing update mechanisms unchanged |

A supported binary may also be distributed by an external manager. Give managed deployments a documented local disable mechanism, and do not claim that the executable alone reliably identifies every package-manager owner.

## 2. Evidence and engine decision

Repository entry points:

- [Packaging](../../electron-builder.yaml): Windows NSIS/portable, macOS DMGs, Linux packages; macOS ZIP target is currently commented out; `packElevateHelper` is false.
- [Startup](../../electron/start-app.ts): inactive updater example, ordinary quit interception, and a two-second forced-exit fallback.
- [Window lifecycle](../../electron/main-window.ts): `closeWinAndQuit`, before-close registrations, and minimize-to-tray handling. The current function returns void, not an awaitable readiness result.
- [Renderer close bridge](../../src/app/core/electron/exec-before-close.service.ts): registered close work uses IPC acknowledgments.
- [Release workflow](../../.github/workflows/build.yml) and [Windows metadata finalization](../../tools/finalize-windows-release-metadata.js): metadata and blockmaps are regenerated after SignPath replaces executable bytes.
- [Release runbook](../release-and-publishing.md): draft publication boundary and immutable published assets.

Choose `electron-updater` because its NSIS/GitHub integration matches the existing artifact pipeline. Native Electron `autoUpdater` would require a different Windows packaging/update path and does not cover Linux. A custom updater would add security-sensitive installer maintenance. Stores alone leave direct-download installations uncovered.

The user authorized a narrow exception to the root dependency policy in [AGENTS.md](../../AGENTS.md). It permits this runtime dependency only, with engine usage restricted to the Electron main process. It does not authorize other new direct packages.

### Verified upstream behavior

Published 6.8.11 is the planning baseline, not an instruction to install an unreviewed version later:

- [AppUpdater declarations](https://unpkg.com/electron-updater@6.8.11/out/AppUpdater.d.ts): `autoDownload` and `autoInstallOnAppQuit` default to true. Setting channels can enable downgrades. `quitAndInstall` has different lifecycle semantics from ordinary quit.
- [AppUpdater implementation](https://unpkg.com/electron-updater@6.8.11/out/AppUpdater.js): checks create/load `.updaterId` and send `x-user-staging-id`, regardless of whether the release uses percentage staging.
- [BaseUpdater implementation](https://unpkg.com/electron-updater@6.8.11/out/BaseUpdater.js): Windows installer launch can precede `app.quit()`. Waiting for `before-quit` is therefore too late to guarantee persistence.
- [Engine documentation](https://www.electron.build/auto-update.html): packaging and platform prerequisites; recheck against the exact installed version during the packaging spike.

## 3. Product contract

### Permission and ownership

Use one installation-local boolean: **Automatically check for and download updates**, default false. The owning control explains that it contacts GitHub and its download infrastructure. A user-triggered check is an explicit request; when automatic downloads are off, checking must not implicitly download.

Use existing settings/menu surfaces, without a new top-level page:

1. **Check for updates** runs a foreground check and reports its result.
2. A discovered release offers **Download update** when automatic downloads are off.
3. A completed download offers **Restart and update** or **Later**.
4. Later leaves the current app running. Ordinary quit must not silently install.
5. An existing menu/settings entry lets users return to the downloaded update without repeated alerts.

Background checks do not focus the window, interrupt a timer, or produce repeated failure notifications. Show download progress only in the owning surface while open. Use existing shared UI and translated English strings; do not introduce permanent badges/status lines.

Updater policy is not a task preference: it must not sync, appear in exported task data, modify `MODEL_CONFIGS`, bump schema versions, or extend plugin APIs. Missing local preferences default to false. A local policy override disables automation and self-installation for managed deployments.

This is primarily release infrastructure, not a new task interaction. A full competitor-interaction study is not a prerequisite; revisit the feature guide's Prior art requirement if implementation introduces a bespoke notification/settings flow instead of reusing existing surfaces.

## 4. Architecture

### Main-process modules

Add narrowly scoped modules rather than growing startup or IPC handlers:

- `electron/update-manager.ts`: engine setup, state transitions, checks/downloads, cancellation, event normalization, and install requests.
- `electron/update-eligibility.ts`: pure distribution/platform/policy eligibility decisions with reason codes.
- A small typed shared IPC contract under `electron/shared-with-frontend/`; engine classes and raw engine payloads remain private.
- A renderer facade under `src/app/core/electron/` exposes Signals and commands behind `IS_ELECTRON`.

Initialize after app readiness and local policy loading. Do not initialize the engine on unsupported channels. Use the existing [simple store](../../electron/simple-store.ts) for local preferences and last-check timestamps, with optional keys in its existing contract. Do not store executable paths or installer commands in renderer-controlled preferences.

Add explicit build-time distribution metadata for each packaging configuration, including App Store variants. Runtime checks additionally reject portable/unpackaged/store builds and unwritable or unsupported installations. Missing or contradictory provenance disables self-installation. Prove the manifest is present and correct inside each packaged artifact.

### Explicit engine configuration

Set these before any check or download, never relying on defaults:

```typescript
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;
autoUpdater.allowPrerelease = false;
autoUpdater.allowDowngrade = false;
autoUpdater.disableWebInstaller = true;
autoUpdater.disableDifferentialDownload = true;
```

The controller, not the engine default, decides whether to invoke `downloadUpdate()` based on local consent. Full downloads are the initial reliability baseline; do not remove existing blockmap generation, but defer differential-download enablement until signed upgrade tests prove it works. Do not offer a channel picker. Explicitly reassert downgrade policy after any test-only channel configuration.

Use a fixed public GitHub release provider configured in the packaged `app-update.yml`. No private-release tokens, user-entered feed URLs, or renderer-selected providers. Test feeds belong to isolated test builds, not a production settings escape hatch.

### State and commands

State is a discriminated union with limited, serializable fields:

```text
disabled(reason)
idle
checking
upToDate
available(version)
downloading(version, percent)
ready(version)
preparingInstall(version)
error(code, retryable)
```

Commands: `getState`, `check`, `download`, `cancelDownload`, `install`, and `setAutomaticUpdates`. Subscribe/unsubscribe through the existing preload bridge pattern. Rejoining renderers fetch a current snapshot before relying on events. A failed install returns to ready or an actionable error without implying success.

Validate IPC sender/frame and argument shapes with existing trust-boundary conventions. Permit updater commands from the main application window only, not plugin windows or the task widget. No arbitrary URL, local path, shell command, or installer argument crosses this contract. Cap progress emissions to avoid unnecessary rendering.

Serialize checks/downloads/installation attempts. Capture engine error events before invoking it. Canceling a download returns to available; duplicate user actions reuse in-flight work. Test cancellation and partial-cache behavior against the selected engine, rather than assuming the event order.

### Scheduling

After consent and app initialization, wait approximately one minute before a background check. Check at most once per 24 hours, with jitter; persist the last attempt to avoid repeated requests on restart. Manual checking bypasses the interval but not an in-flight request or provider rate-limit backoff. Offline/network errors never block startup. Use bounded backoff and no retry loop while offline; later scheduled/manual attempts can recover. Do not add network-connectivity probes or telemetry.

On disabling automation, clear timers and cancel background work where supported. No further requests may be scheduled. Explain/test the treatment of a request already sent; an in-flight request cannot be unsent. Existing downloaded bytes do not authorize installation.

## 5. Privacy and supply-chain gates

### Remove the default persistent staging identity

This is a real observed conflict, not hypothetical hardening: 6.8.11 creates `.updaterId` and transmits it in `x-user-staging-id` for checks. Turning off staged rollouts is insufficient.

Preferred bounded solution: use the repository's existing `patch-package` mechanism to patch the exact selected engine version so it neither creates/reads the staging ID nor sends the header. We do not use percentage-based rollouts; a metadata entry requiring percentage staging should be rejected rather than silently implementing its identity-based behavior. First verify whether the version selected for implementation offers a supported public opt-out; use it instead if it satisfies both conditions.

Do not override private methods at runtime. Do not remove headers globally from Electron sessions or inject a reusable placeholder ID. A maintained package patch must have a focused regression test against the installed engine and clean-install validation. Submit an upstream opt-out if practical, without blocking the local testable solution.

Release gate: inspect real metadata and download requests, including redirects. Assert no persistent staging identifier/header is sent and no `.updaterId` is created. Check that disabling updates causes zero updater traffic. Avoid printing raw request headers, signed URLs, filesystem user names, or complete engine errors into exportable logs.

### Artifact trust

- Require Windows Authenticode validation against the expected publisher; verify exact publisher identity against actual SignPath output, including legacy installed versions.
- Require macOS signing continuity and notarized release artifacts; do not disable signature checks for development convenience.
- Verify engine hashes before install. A matching hash protects bytes against the feed, not against a compromised feed; retain platform signature verification.
- Keep GitHub provider credentials out of the binary. Release signing credentials stay in existing protected CI paths.
- Test malicious metadata, invalid signatures, corrupt downloads, and redirects through the actual pinned engine. Do not invent a second generic installer or unrelated allowlist framework.
- Review the selected dependency tree/license/advisories and packaged runtime resolution. Inspect the ASAR with the existing require-verification tool so packaging exclusions do not remove needed transitive dependencies.

## 6. Safe installation protocol

The current close helpers do not expose an awaitable success/cancel result. Add the smallest shared lifecycle extension necessary; do not copy a parallel set of sync/finish-day implementations into the updater.

1. User explicitly requests install while state is ready.
2. Mark preparingInstall and freeze new updater commands, not the entire application indefinitely.
3. Reuse before-close work, including existing finish-day and sync-on-close policy, but return an explicit ready/canceled/failed result without destroying the main window first.
4. After interactive close work completes, quiesce new edits/timer dispatch briefly, flush tracked-time accumulation and await pending local operation writes. Verify there is no last-moment capture gap. Read the contributor sync model before touching this boundary.
5. Only after local durability is acknowledged, arm a one-shot install intent and invoke `quitAndInstall` once. Set the existing quit state only at the final handoff, not before interactive callbacks.
6. Make normal close, updater-driven close, `before-quit`, `window-all-closed`, widget destruction, and the existing forced-exit fallback agree on this intent. Prevent the ordinary two-second exit timer from racing installer handoff; do not weaken unrelated shutdown paths.
7. If preparation is canceled, times out, or fails, clear the intent, restore editing/timer behavior, leave the main window open, and retain the downloaded update for retry. A late IPC acknowledgment must not revive a canceled install attempt; identify attempts explicitly.

Renderer crash/no renderer is not proof of durable state. Do not auto-install through the normal close handler's crash escape hatch. Recovery/manual installation remains available. Ordinary quit continues to work independently and must not install a cached update.

Do not require a successful cloud upload to establish durability. Preserve existing sync-on-close choices, but an offline user can safely update after local persistence. Avoid new op types, synchronized flags, per-action replay logic, schema changes, and automatic data downgrade/rollback.

**Release gate:** add a real-path test that edits a task and records time immediately before install, then confirms both survive restart. If changes enter sync/persistence logic, follow its reproduction, E2E, and review requirements rather than treating this as an Electron-only exemption.

## 7. Packaging and release assets

### Windows

Keep NSIS and existing universal installer names. Preserve post-SignPath metadata/blockmap regeneration and signature verification before publication. Verify the feed selects the NSIS setup, never a portable/legacy alias unintentionally. Test native x64 and ARM64; do not assume universal-installer selection proves updater selection.

Keep `packElevateHelper: false` initially. Detect all-users installs and deny self-install with a manual update explanation. Do not reintroduce the elevation helper or alter antivirus-sensitive packaging without a separate justified security review. Test custom per-user installation directories and unwritable destinations.

### macOS

Add signed ZIP targets required by MacUpdater alongside the existing DMGs. Choose the archive/metadata matrix in the packaging spike: prefer the simplest universal update payload if it preserves existing architecture behavior; otherwise prove the architecture-specific mapping. Do not let multiple parallel architecture jobs overwrite `latest-mac.yml` with an incomplete matrix.

Verify app identity/signing-team continuity, hardened runtime, notarization/stapling expectations, and both Intel and Apple Silicon upgrade paths. Preserve existing universal DMG download URLs. Reject or explain launches from mounted DMGs, read-only locations, and App Translocation; do not attempt privilege escalation or silently relocate the app.

### Publication contract

Before publishing the immutable draft, verify for every supported platform:

- Feed version equals the intended release; it is stable and strictly newer.
- Every advertised final asset exists, and size/hash match its final signed bytes.
- Platform/architecture mapping is complete and installable.
- `app-update.yml` points to the intended public repository and channel.
- Required signatures, archives, and existing blockmaps are present.
- The release is not discoverable by stable clients while draft/prerelease.

Extend existing artifact-contract tests and add missing macOS/feed validation. A validator must fail on a deliberate missing asset, wrong hash, and incomplete architecture matrix before trusting its green result. Run validation before the maintainer publishes, not only in a release-event workflow after clients can discover it.

## 8. Incremental implementation commits

Keep each change reviewable; the following are implementation milestones, not commits made by this plan:

1. **Dependency/privacy foundation:** add reviewed exact engine version and lockfile; public opt-out or versioned patch; tests proving no staging identity; packaged runtime dependency checks. No startup wiring yet.
2. **Eligibility and local policy:** distribution metadata across all desktop targets, pure decision tests, local preference defaults, and managed-disable behavior. No network initialization on excluded channels.
3. **Update controller:** explicit flags, state machine, scheduling, cancellation, normalized errors, fake-engine unit tests, and real engine/provider contract tests.
4. **Release artifacts:** macOS ZIP/feed completion; Windows signed-feed verification; negative artifact tests and runbook changes. Validate signed A-to-B upgrades in isolated builds before public activation.
5. **IPC and existing UI:** typed trusted bridge, facade Signals, settings/menu controls, translation keys, foreground/background behavior, and consent tests. Automation remains opt-in.
6. **Safe install handoff:** awaitable/cancelable close preparation, local durability barrier, installer lifecycle coordination, and data-preservation tests. Do not enable install until this passes.
7. **Documentation and release readiness:** public user reference/how-to using the Diataxis workflow, release checklist, failure recovery, signed cross-platform test evidence, and independent review of material persistence/sync changes.

If a milestone cannot ship safely on its own, leave it unwired rather than exposing a partially working updater. Do not open more PRs than the sync rules permit when a milestone touches synced-state behavior.

## 9. Validation matrix

| Layer | Required evidence |
| --- | --- |
| Main-process unit tests | Eligibility, policy defaults, state transitions, deduplication, retry timing, cancellation, errors, listener/timer cleanup |
| Privacy/engine contract | No persistent ID/header, no background requests before opt-in, no auto-install on ordinary quit, explicit no-downgrade policy |
| IPC/renderer tests | Untrusted frames rejected, invalid inputs rejected, late subscribers get state, subscriptions cleaned up, unsupported platforms safe |
| Shutdown integration | Cancel finish-day, pending writes, timer flush, offline sync, late ACK, renderer crash, widget open, tray behavior, duplicate restart clicks |
| Release tooling | Signed-byte hashes, architecture matrix, missing/corrupt assets rejected, stable vs prerelease selection |
| Packaged upgrades | Signed A-to-B on Windows x64/ARM64 and macOS Intel/Apple Silicon; current data/profile retained; new version launches |
| Adverse environment | Interrupted download, rate limiting, corrupt cache, invalid signature, no disk space, unwritable install directory, read-only DMG |
| Excluded builds | Store/package-managed/portable/dev builds make no updater requests and never self-install |

Use `electron/*.test.cjs` for main-process tests; Electron `.spec.ts` files do not run in the configured suite. Read `e2e/AGENTS.md` before implementing/running packaged E2E coverage. Use an isolated provider/repository for signed upgrade exercises; never publish a production draft just to test updates. Never trigger remote CI before opening the relevant PR.

During implementation, run `npm run checkFile` on every changed TS/SCSS file, wrapped in the quiet runner; run `test:electron`, `test:affected` for Angular changes, relevant release-tool tests, and typechecking. Run `npm test` before opening the implementation PR. Package checks, real signing tests, and skipped scenarios must be reported separately: mocked events are not proof of a working upgrade.

## 10. Rollout and recovery

1. Test two signed isolated builds, with synthetic and representative local data, across the required architecture matrix.
2. Ship updater capability with automation off by default. Existing versions require one manual upgrade to gain it.
3. Verify a subsequent published stable release can be discovered and installed by the updater-enabled build. Opt-in volunteers supply explicit feedback; do not add telemetry to measure adoption.
4. Expand eligibility only after evidence. AppImage, differential downloads, install-on-ordinary-quit, per-machine elevation, percentage staging, and beta-channel selection remain out of scope.

For a bad release, follow the existing release runbook and publish a corrected higher version. Do not automatically downgrade binaries against a potentially migrated database. Published assets are immutable; repair a missing/wrong feed with a new version, not an in-place replacement. Document manual installation and backup/recovery guidance. No remote kill-switch service is introduced; managed local policy and disabling automation are available, while manual updating stays possible.

## 11. Acceptance and unresolved decisions

Done means signed eligible installations update only after restart consent, preserve task/time data, send no persistent updater identity, and remain usable through all tested failures. Excluded builds never attempt self-update. No persisted application model, sync wire, or plugin API changes are needed by the intended architecture.

Resolve during the initial spike, not at rollout:

- Exact engine version and whether a supported privacy opt-out replaces the patch.
- Exact SignPath publisher identity and continuity with installed versions.
- macOS universal versus architecture-specific ZIP/feed layout.
- Reliable per-machine/managed installation exclusion and manifest ownership.
- Smallest cancellation-aware extension of the current close protocol, including durability and timer behavior.

Principal ongoing costs are one updater dependency tree, a possible privacy patch on upgrades, signed multi-architecture tests, extra macOS archive storage, and an expanded release-asset contract. These costs are intentional; adding a second updater, a new service, or synced update preferences is not.
