# Desktop auto-update with electron-updater

- **Status:** In progress; privacy foundation and single-owner, default-off release checks are implemented. All distributions remain manual-update or externally managed. Engine downloads, self-install eligibility/artifacts, mutation fencing, native handoff, and signed upgrades are not implemented.
- **Owner:** Desktop/release maintainers; individual owner to be assigned.
- **Tracking:** Branch `docs/electron-updater-plan`; no issue or PR opened yet.
- **Last verified:** 2026-11-30 against repository code and published electron-updater 6.8.11 sources.
- **Completion/removal:** After signed Windows/macOS upgrades pass and the opt-in feature ships, move enduring contracts into maintained documentation and delete this plan. Defer AppImage to separate work.

## 1. Outcome and scope

Eligible direct-download desktop installations can check for a newer stable release, download it after permission, and install it only when the user chooses **Restart and update**. Offline operation, cancellation, invalid artifacts, or unavailable servers must not damage local data or prevent ordinary use.

Demand is supported by [#11932](https://github.com/super-productivity/super-productivity/issues/11932) and desktop feedback in [#8007](https://github.com/super-productivity/super-productivity/issues/8007), supplied during maintainer review. These replace the unresolved demand-research gate; do not infer unverified reaction counts or issue status. Do not expand this into an update dashboard or release-management platform.

### Supported installations

| Installation                                  | Initial behavior                                            |
| --------------------------------------------- | ----------------------------------------------------------- |
| Windows NSIS, direct download, per-user       | Supported after signed x64/ARM64 tests                      |
| macOS direct download, writable installed app | Supported after signed Intel/Apple Silicon tests            |
| Windows per-machine NSIS                      | Manual update; no new elevation helper in initial scope     |
| Windows portable                              | Manual update                                               |
| Mac App Store / Microsoft Store               | Store-owned; no self-update requests                        |
| Snap / Flatpak / DEB / RPM                    | Store/package-manager-owned; no self-update requests        |
| AppImage                                      | Deferred; do not enable just because the engine supports it |
| Development/unpacked/unknown distribution     | Disabled                                                    |
| Web/PWA, Android, iOS                         | Existing update mechanisms unchanged                        |

A supported binary may also be distributed by an external manager. Give managed deployments a documented local disable mechanism, and do not claim that the executable alone reliably identifies every package-manager owner.

## 2. Evidence and engine decision

Repository entry points:

- [Packaging](../../electron-builder.yaml): Windows NSIS/portable, macOS DMGs, Linux packages; macOS ZIP target is currently commented out; `packElevateHelper` is false.
- [Startup](../../electron/start-app.ts): ordinary quit interception and a two-second forced-exit fallback. The inactive, forced-restart updater example has been removed.
- [Window lifecycle](../../electron/main-window.ts): `closeWinAndQuit`, before-close registrations, and minimize-to-tray handling. The current function returns void, not an awaitable readiness result.
- [Renderer close bridge](../../src/app/core/electron/exec-before-close.service.ts): registered close work uses IPC acknowledgments.
- [Release-check facade](../../src/app/core/update-check/update-check.service.ts): now owns only renderer state/banner routing. Its former 30-second/daily renderer scheduler and synced-setting subscription have been removed; [the main coordinator](../../electron/desktop-update-coordinator.ts) owns checks and local consent.
- [Renderer channel policy](../../src/app/core/update-check/is-update-check-possible.util.ts): consumes main capability state, no longer a store denylist allowing unknown channels. [Main eligibility](../../electron/update-eligibility.ts) permits only manual release checks at this stage.
- [Settings configuration](../../src/app/features/config/form-cfgs/misc-settings-form.const.ts) now mounts a keyless local toggle; [the config-page action](../../src/app/pages/config-page/config-page.component.ts) still routes manual checks through `UpdateCheckService`.
- [Release workflow](../../.github/workflows/build.yml) and [Windows metadata finalization](../../tools/finalize-windows-release-metadata.js): metadata and blockmaps are regenerated after SignPath replaces executable bytes.
- [Release runbook](../release-and-publishing.md): draft publication boundary and immutable published assets.

Choose `electron-updater` because its NSIS/GitHub integration matches the existing artifact pipeline. Native Electron `autoUpdater` would require a different Windows packaging/update path and does not cover Linux. A custom updater would add security-sensitive installer maintenance. Stores alone leave direct-download installations uncovered.

The user authorized a narrow exception to the root dependency policy in [AGENTS.md](../../AGENTS.md). It permits this runtime dependency only, with engine usage restricted to the Electron main process. It does not authorize other new direct packages.

### Verified upstream behavior

Version 6.8.11 is pinned for the initial foundation. Its MIT license and production dependency audit were checked; the production audit reported no advisories on 2026-11-30. Recheck advisories and these behavior contracts on every engine upgrade:

- [AppUpdater declarations](https://unpkg.com/electron-updater@6.8.11/out/AppUpdater.d.ts): `autoDownload` and `autoInstallOnAppQuit` default to true. Setting channels can enable downgrades. `quitAndInstall` has different lifecycle semantics from ordinary quit.
- [AppUpdater implementation](https://unpkg.com/electron-updater@6.8.11/out/AppUpdater.js): checks create/load `.updaterId` and send `x-user-staging-id`, regardless of whether the release uses percentage staging.
- [BaseUpdater implementation](https://unpkg.com/electron-updater@6.8.11/out/BaseUpdater.js): Windows installer launch can precede `app.quit()`. Waiting for `before-quit` is therefore too late to guarantee persistence.
- [MacUpdater implementation](https://unpkg.com/electron-updater@6.8.11/out/MacUpdater.js): with install-on-quit disabled, the JavaScript download event means the ZIP is cached/proxied, not that Squirrel has prepared it. `quitAndInstall()` registers a native `update-downloaded` callback and starts native preparation; it returns no awaitable completion. Its callback can still quit after an error/timeout. The native error listener alone does not disarm that callback.
- [Engine documentation](https://www.electron.build/auto-update.html): packaging and platform prerequisites; recheck against the exact installed version during the packaging spike.

## 3. Product contract

### Permission and ownership

Use one installation-local boolean, default false. On eligible self-updating builds label it **Automatically check for and download updates**; on manual-download builds label the same preference **Automatically check for updates** and explain that installation remains manual. The owning control explains that it contacts GitHub and its download infrastructure. Store/managed/unknown builds expose no enabled background-update toggle. A user-triggered check is an explicit request; when automatic downloads are off, checking must not implicitly download.

The implemented intermediate milestone grants **release-check permission only**: its UI explicitly says it does not download or install updates. When self-install-capable builds gain automatic downloads, do not silently broaden that saved boolean. Add an optional installation-local consent scope (missing means checks-only), show the combined check/download toggle as off unless that broader scope was explicitly granted, and require a fresh opt-in. Keep a single visible toggle per capability; manual-only distributions retain their check-only permission. Cover existing true/missing scope values in upgrade tests. This local transition must not mutate the legacy synced setting.

Use existing settings/menu surfaces, without a new top-level page:

1. **Check for updates** runs a foreground check and reports its result.
2. A discovered release offers **Download update** when automatic downloads are off.
3. A completed download offers **Restart and update** or **Later**.
4. Later leaves the current app running. Ordinary quit must not silently install.
5. An existing menu/settings entry lets users return to the downloaded update without repeated alerts.

Background checks do not focus the window, interrupt a timer, or produce repeated failure notifications. Show download progress only in the owning surface while open. Use existing shared UI and translated English strings; do not introduce permanent badges/status lines.

Updater policy is not a task preference: it must not sync, appear in exported task data, modify `MODEL_CONFIGS`, bump schema versions, or extend plugin APIs. Missing local preferences default to false. A local policy override disables automation and self-installation for managed deployments.

### Replace the existing desktop checker; do not run two schedulers

The main-process update coordinator is the sole desktop owner of consent, scheduling, in-flight checks, release discovery, downloads, and eligibility. Convert `UpdateCheckService` into the renderer compatibility/UI facade: keep its existing callers but remove its RxJS timer, `HttpClient` release request, and subscription to `GlobalConfigService.misc$`. Its `init()` becomes an idempotent state subscription, not a network trigger. Do not retain a legacy fallback timer or fall back to renderer HTTP when the main bridge is unavailable; show an unavailable result only for explicit requests.

- Keep the config-page **Check for updates** action routed through `UpdateCheckService.checkForUpdate({ isUserTriggered: true })`; it delegates to the coordinator. Any desktop menu entry routes to the same command, not a second checker.
- Reuse `BannerId.UpdateAvailable` and the current dismiss-per-version behavior. The facade is the only renderer banner publisher for updates. Eligible builds route its action through download/ready/install states; manual-download builds retain the trusted download-page link. Do not publish both the old banner and a new engine notification (`checkForUpdatesAndNotify` is forbidden).
- Remove the desktop Formly checkbox bound to `misc.isCheckForUpdates` and replace it with a keyless main-owned local setting. Never seed local consent from the old value, including `true`, missing, imported, or remotely synced values. Existing true/false values both result in local default false until this installation opts in.
- Retain the optional persisted `MiscConfig.isCheckForUpdates` field and its old default for released-client compatibility; mark its desktop use deprecated in the model/default comments. Do not delete it from state, migrate it, emit a sync operation, or modify frozen fixtures. New desktop clients ignore it completely. Older released clients may continue honoring their own setting; this change cannot revoke requests on another device running an old binary.
- Leave mobile/PWA service-worker update ownership unchanged. The legacy release checker is desktop-only already; do not repurpose it to contact GitHub on the web.

The coordinator has distinct capabilities, not an OS-only eligible/ineligible boolean:

| Capability                                                    | Background behavior                                              | Explicit check and banner action                                                         |
| ------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Self-install eligible Windows/macOS                           | Local opt-in only; engine discovers/downloads                    | Engine check, Download, then Restart and update                                          |
| Manual-download portable/per-machine/AppImage/DEB/RPM/Flatpak | Local opt-in only; metadata check, never engine download/install | One metadata request through main; trusted download page or package-manager instructions |
| Store/Snap or administratively disabled                       | No update requests regardless of stored preferences              | Owning store/administrator instructions; no off-store link on Mac App Store              |
| Dev/unpackaged/unknown provenance or missing bridge           | No requests; no fallback                                         | Explain unavailable/manual route without contacting a provider                           |

For manual-download builds, move the existing strict-tag, unauthenticated latest-release request into the coordinator's main-owned metadata path. Reuse one schedule and in-flight gate; do not instantiate `electron-updater` there. Flatpak keeps the ability to request/opt into a release notice, but actions explain package-manager ownership rather than self-installing. Explicit manual checks never silently grant future background consent. Update `isUpdateCheckPossible` and settings visibility to consume capability results, not its current unknown-channel-allowed denylist.

**Coexistence release gate:** instantiate the real renderer facade/startup path and main coordinator together, retain a legacy `misc$` source, advance fake time beyond startup and multiple daily intervals, and intercept both renderer HTTP and main/provider traffic. For legacy true/false/missing values, hydration, remote/imported changes, absent/corrupt local preference, and excluded channels, assert zero background requests before local consent and no old banner. After opt-in assert exactly one check and at most one banner; after opt-out assert no later requests. Manual checks must produce exactly one correctly routed request (or none for store/managed/unknown) and must not opt in. Test repeated `init()` and renderer reload to exclude duplicate schedules/listeners.

This is primarily release infrastructure, not a new task interaction. A full competitor-interaction study is not a prerequisite; revisit the feature guide's Prior art requirement if implementation introduces a bespoke notification/settings flow instead of reusing existing surfaces.

## 4. Architecture

### Main-process modules

Add narrowly scoped modules rather than growing startup or IPC handlers:

- `electron/update-manager.ts`: engine setup, state transitions, checks/downloads, cancellation, event normalization, and install requests.
- `electron/update-eligibility.ts`: pure distribution/platform/policy capability decisions (`selfInstall`, `manualDownload`, `externallyManaged`, or `unavailable`) with reason codes.
- A small typed shared IPC contract under `electron/shared-with-frontend/`; engine classes and raw engine payloads remain private.
- A renderer facade under `src/app/core/electron/` exposes Signals and commands behind `IS_ELECTRON`.

Initialize the coordinator after app readiness and local policy loading, but do not initialize the engine on non-self-install channels. Manual-download checks use the main metadata path described above; excluded builds never make release requests. Use the existing [simple store](../../electron/simple-store.ts) for local preferences and last-check timestamps, with optional keys in its existing contract. Do not store executable paths or installer commands in renderer-controlled preferences.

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
preparingInstall(version, attemptId) // cancelable; native installer not invoked
nativeHandoffPending(version, attemptId) // not cancelable; durability fence stays held
nativeHandoffUncertain(version, attemptId, reason) // read-only recovery; no retry in this process
error(code, retryable)
```

Commands: `getState`, `check`, `download`, `cancelDownload`, `install`, and `setAutomaticUpdates`. Subscribe/unsubscribe through the existing preload bridge pattern. Rejoining renderers fetch a current snapshot before relying on events. Only failure before native handoff may return to ready/editable state. macOS error/timeout after native handoff transitions to nativeHandoffUncertain, never ready; recovery and retry require process restart as specified below.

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
2. Mark preparingInstall with a unique attempt ID and freeze new updater commands. This phase is cancelable and has not invoked the native installer.
3. Reuse before-close work, including existing finish-day and sync-on-close policy, but return an explicit ready/canceled/failed result without destroying the main window first.
4. After interactive close work completes, quiesce new edits/timer dispatch, flush tracked-time accumulation and await pending local operation writes. Verify there is no last-moment capture gap. Read the contributor sync model before touching this boundary. Keep the durability fence held through native preparation, not just until the JavaScript method returns.
5. Only after local durability is acknowledged, arm a one-shot install intent, transition to nativeHandoffPending, and invoke `quitAndInstall` exactly once. On macOS this starts asynchronous native preparation, not an immediately completed handoff. Set quit authorization for this attempt before a synchronous/fast native event can arrive, but never before interactive callbacks.
6. Make normal close, updater-driven close, `before-quit`, `window-all-closed`, widget destruction, and the existing forced-exit fallback agree on this intent. Prevent the ordinary two-second exit timer from racing installer handoff; do not weaken unrelated shutdown paths.
7. If cancelable preparation fails/cancels/times out **before** step 5, clear the intent and restore editing/timer behavior, leaving the main window open and the downloaded update available. Late IPC acknowledgments cannot revive the canceled attempt.
8. Once step 5 has started on macOS, errors/timeouts follow the native-handoff protocol below. They must never take step 7's editable recovery branch.

### macOS asynchronous native-handoff protocol

With 6.8.11, there is no supported cancel/await primitive for `MacUpdater.quitAndInstall()`. Its native completion callback remains registered even after a native error. An attempt ID in our controller alone cannot neutralize that engine callback. Do not simulate cancellation by clearing a timeout, resetting app quit flags, removing all native listeners, or resolving a controller Promise.

The initial implementation chooses **noncancelable handoff with restart-only recovery**, rather than adding a second invasive engine patch:

- **Cached ZIP / ready:** editing allowed; Squirrel may not yet have fetched or signature-checked the ZIP. Do not label this native verification complete.
- **preparingInstall:** cancelable interactive work and persistence barrier. Failures can restore editing because no native quit callback has been armed.
- **nativeHandoffPending:** Squirrel preparation is in flight after `quitAndInstall()`. Keep all task mutation sources and timer dispatch quiesced, including widget, shortcuts, local API/plugin entry points, and in-flight async writers. A renderer overlay alone is not a mutation fence. Do not offer Cancel or allow another install request. Explain that restart is in progress without promising a countdown.
- **Native completion:** the pinned engine callback may call native quit immediately. Because the fence is still held, this is safe even if completion is delayed. Keep cleanup/quit routing valid for this attempt and do not install a second competing completion callback.
- **Native error (including signature failure) or a 120-second watchdog:** transition to nativeHandoffUncertain. The watchdog is a UX/recovery deadline, **not** cancellation proof. Keep the fence and quit authorization held; do not return ready or resume tracking. Show actionable failure text and **Restart application to recover**. No in-process retry or overlapping native attempt is allowed, even after an error: a later native event may still invoke the engine's original quit callback.
- **Recovery:** explicit restart terminates the old process through the already-durable quit path and launches a fresh instance without install intent, native callback registrations, or an automatic retry. The user can edit again only in the new process. Preserve last durable task/time state; do not count the read-only wait as task work. An update may still finish during the old process's exit; report the running version on restart rather than claiming recovery means installation was canceled.
- **Retry:** only from a fresh instance and only after new explicit consent plus a fresh durability barrier. Never reuse an old process's native preparation state. A late event on the old process cannot authorize an install or quit in the recovered process. Do not persist automatic install intent across restart.

Attach sanitized native diagnostic codes to the uncertain state, not raw Squirrel messages/paths. If a full mutation fence and recovery restart cannot be demonstrated, keep macOS self-install disabled; do not substitute a timeout that restores editing. A future supported engine cancellation API could permit in-process recovery, but would require separate evidence that the engine-owned quit callback is disarmed.

**Pinned real-engine tests required before enabling macOS:** construct the actual installed `MacUpdater`, substituting only Electron's native event emitter/OS boundary (not `quitAndInstall` or the controller). Drive cached-download readiness and assert its real native callback behavior. Cover delayed native completion; signature-error then late completion; watchdog then late completion; duplicate install clicks; repeated native events; preparation cancellation with no native call; restart recovery creating a fresh controller/native emitter; and explicit retry in that new instance. Assert no edits/timer writes are accepted after the barrier in pending/uncertain states, no old-process event quits the new instance, and only the newly consented attempt may hand off. These are required controller-plus-engine tests, not mocked-controller event tests. Signed packaged macOS tests must additionally demonstrate actual Squirrel preparation, signature rejection, and durable data after recovery; emitter tests cannot prove OS signature behavior.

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

Keep each change reviewable. The engine foundation is not wired to startup; the main-owned metadata checker and facade replacement are wired together. The remaining engine/install milestones are proposals, not current behavior:

- Foundation evidence: actual NSIS provider/check/download/cache/hash pipeline exercised over local HTTP including redirects; unpatched engine fails privacy/percentage-rollout tests, patched engine passes; patch applied successfully to pristine engine code. Signature verification is substituted in this transport test and no installer is executed. Packaged ASAR resolution and real signed upgrades remain unverified.
- Check-ownership evidence: the real Angular facade and real main coordinator are exercised together with substituted IPC/HTTP/time. Tests cover legacy true/false/missing values, hydrated/remote changes, malformed local consent, repeated initialization, manual checks, foreground/background errors, dismissal, single-request/banner routing, and opt-out. Separate main IPC tests cover frame/window trust, fixed credential-free requests, readiness, excluded channels, and sanitized save errors. There is no old renderer scheduler left to compete with main.
- Local policy is stored under `simpleSettings.desktopUpdates`; the old synced flag remains optional/inert, with its old default unchanged for released clients. `SP_DISABLE_UPDATES=1` disables all release checks in main. Store/Snap/dev/unknown builds make no requests. Known direct-download builds offer only the manual download-page route; Linux native/Flatpak builds offer package-manager instructions. No engine is instantiated by this metadata path.
- Pinned MacUpdater characterization tests record delayed preparation, signature-error/late-event behavior, duplicate callbacks on in-process retry, and fresh-instance isolation. They explicitly do not establish a production mutation fence, timeout recovery, real process restart, or Squirrel signature validation. Controller-plus-engine and signed packaged tests described above are still required.
- Foundation validation (2026-11-30): Electron tests, TS file formatting/lint, full typechecking after generating/building prerequisites, and documentation links passed. The initial Angular affected run was not a pass: after setup repair it disconnected when Chrome crashed, executing 3,508 of 21,217 tests. A prior attempt timed out with missing TypeScript transformer setup. No signed upgrade or ASAR packaging test has run.
- Check-ownership milestone validation (2026-11-30): all Electron tests, 22 focused Angular coexistence/settings tests, full typechecking, all modified TS file checks, wiki Markdown lint, and documentation links passed. The broad affected selection contains 697 spec files; its run hit a Chrome crash and exceeded the 300-second command timeout, so it is not validated. Public-docs checks are unavailable because Vale, markdownlint-cli2, and lychee are absent; no `docs/public/` page changed. The legacy settings note is corrected in place; its intended future public owner is a desktop-update settings reference page. No signed install, mutation-fence E2E, build-provenance manifest, or packaged startup test is claimed.

1. **Dependency/privacy foundation:** add reviewed exact engine version and lockfile; public opt-out or versioned patch; tests proving no staging identity; packaged runtime dependency checks. No startup wiring yet.
2. **Check ownership, eligibility, and local policy:** replace the old renderer timer/HTTP path with the compatibility facade; remove the synced checkbox from desktop UI while retaining its inert persisted field; add capability metadata, local preference defaults, manual-download routing, and managed-disable behavior. Prove both services together make zero pre-consent background requests before proceeding.
3. **Update controller:** explicit flags, state machine, sole scheduling ownership, cancellation, normalized errors, fake-engine unit tests, and real engine/provider contract tests. Do not activate an independent new scheduler while the old one still runs.
4. **Release artifacts:** macOS ZIP/feed completion; Windows signed-feed verification; negative artifact tests and runbook changes. Validate signed A-to-B upgrades in isolated builds before public activation.
5. **IPC and existing UI:** typed trusted bridge, facade Signals, settings/menu controls, translation keys, foreground/background behavior, and consent tests. Automation remains opt-in.
6. **Safe install handoff:** awaitable/cancelable close preparation, full mutation/durability fence, explicit noncancelable macOS native-handoff states, restart-only error/timeout recovery, and data-preservation tests. Add actual pinned MacUpdater/controller tests for delay, signature error, retry after restart, and late completion after uncertain/recovery states. Do not enable install until these and signed packaged tests pass.
7. **Documentation and release readiness:** public user reference/how-to using the Diataxis workflow, release checklist, failure recovery, signed cross-platform test evidence, and independent review of material persistence/sync changes.

If a milestone cannot ship safely on its own, leave it unwired rather than exposing a partially working updater. Do not open more PRs than the sync rules permit when a milestone touches synced-state behavior.

## 9. Validation matrix

| Layer                          | Required evidence                                                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Main-process unit tests        | Eligibility, policy defaults, state transitions, deduplication, retry timing, cancellation, errors, listener/timer cleanup                                                             |
| Privacy/engine contract        | No persistent ID/header, no background requests before opt-in with both services present, no auto-install on ordinary quit, explicit no-downgrade policy                               |
| Legacy checker coexistence     | Old true/false/missing/imported/synced flag ignored, single scheduler/banner, no fallback requests, manual-only/store routes, repeated init/reload                                     |
| IPC/renderer tests             | Untrusted frames rejected, invalid inputs rejected, late subscribers get state, subscriptions cleaned up, unsupported platforms safe                                                   |
| Shutdown integration           | Cancel finish-day, pending writes, timer flush, offline sync, late ACK, renderer crash, widget open, tray behavior, duplicate restart clicks                                           |
| Actual MacUpdater + controller | Delayed native completion, signature error then late event, timeout then late event, no editable recovery in old process, fresh-process retry, old event cannot quit recovered process |
| Release tooling                | Signed-byte hashes, architecture matrix, missing/corrupt assets rejected, stable vs prerelease selection                                                                               |
| Packaged upgrades              | Signed A-to-B on Windows x64/ARM64 and macOS Intel/Apple Silicon; current data/profile retained; new version launches                                                                  |
| Adverse environment            | Interrupted download, rate limiting, corrupt cache, invalid signature, no disk space, unwritable install directory, read-only DMG                                                      |
| Excluded builds                | Store/package-managed/portable/dev builds make no updater requests and never self-install                                                                                              |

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
- Smallest cancellation-aware extension of the current close protocol, including durability, all mutation entry points, and restart-only macOS native-handoff recovery. The noncancelable state distinction itself is decided, not deferred.
- Exact integration seam replacing UpdateCheckService's HTTP/timer with the sole main coordinator; the legacy setting's inert treatment, local default-off consent, and manual-only routing are decided above.

Principal ongoing costs are one updater dependency tree, a possible privacy patch on upgrades, signed multi-architecture tests, extra macOS archive storage, and an expanded release-asset contract. These costs are intentional; adding a second updater, a new service, or synced update preferences is not.
