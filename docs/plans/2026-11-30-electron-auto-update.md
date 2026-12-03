# Desktop auto-update with electron-updater

- **Status:** Local implementation, validation and fresh review complete; signed/ownership acceptance blocked, not release-approved. Scoped engine downloads, direct-install ownership checks, durable shutdown, noncancelable native handoff/recovery, and release-asset gates are implemented. `desktopUpdateBuild: 0` keeps every production build manual-update or externally managed. Real signed Windows/macOS A→B upgrades and multiple-process ownership acceptance remain required.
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

Use one installation-local boolean, default false. On eligible self-updating builds label it **Automatically check for and download desktop updates**; on manual-download builds label the same preference **Automatically check for new versions (desktop only)** and explain that installation remains manual. The owning control explains that it contacts GitHub and its download infrastructure. Store/managed/unknown builds expose no enabled background-update toggle. A user-triggered check is an explicit request; when automatic downloads are off, checking must not implicitly download.

Default builds still grant **release-check permission only**, because self-install build approval remains off. The gated runtime now stores optional local `isAutomaticDownloadEnabled` consent alongside the check boolean. Missing/false/malformed scope never authorizes downloads. When a build gains self-install capability, an old checks-only opt-in shows the combined toggle as off and schedules nothing until fresh scoped consent is granted. Manual-only distributions retain their check-only permission. There is one visible toggle per capability; no synced setting is migrated. Coordinator and facade tests cover the transition.

Use existing settings/menu surfaces, without a new top-level page:

1. **Check for updates** runs a foreground check and reports its result.
2. A discovered release offers **Download** when automatic downloads are off.
3. A completed download offers **Restart to update**; dismissing the notice postpones installation.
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

- `electron/desktop-update-coordinator.ts`: local policy, scheduling, state transitions, deduplicated checks/downloads, cancellation and install admission.
- `electron/desktop-update-engine.ts` and `electron/update-engine.ts`: pinned engine policy, checked-version admission, event normalization and native handoff.
- `electron/update-eligibility.ts` and `electron/update-install-ownership.ts`: distribution/policy capability plus approved direct-install provenance, registry/location, write access and macOS signature checks.
- `electron/desktop-update-shutdown.ts` and `electron/desktop-update-ipc.ts`: cancelable close preparation, native confirmation, synchronous commit and noncancelable native recovery.
- Typed shared contracts under `electron/shared-with-frontend/`; engine classes and raw payloads remain private.
- Renderer services under `src/app/core/update-check/` expose Signals and retain authority in a private startup-claimed bridge behind `IS_ELECTRON`.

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

State exposes limited serializable fields: capability, status, version/progress, local consent, revision and result ID. Disabled/external/unavailable are capabilities, not install statuses. Attempt tokens stay private to the prepare/commit bridge. Statuses include:

```text
idle
checking
upToDate
available(version)
downloading(version, percent)
ready(version)
preparingInstall(version) // cancelable; native installer not invoked
nativeHandoffPending(version) // not cancelable; durability fence stays held
nativeHandoffUncertain(version) // read-only recovery; no retry in this process
error // normalized foreground/background result, no raw engine error
```

Commands: `getState`, `check`, `download`, `cancelDownload`, `install`, and `setAutomaticUpdates`. Subscribe/unsubscribe through the existing preload bridge pattern. Rejoining renderers fetch a current snapshot before relying on events. Only failure before native handoff may return to ready/editable state. macOS error/timeout after native handoff transitions to nativeHandoffUncertain, never ready; recovery and retry require process restart as specified below.

Validate IPC sender/frame and argument shapes with existing trust-boundary conventions. Frame identity alone is insufficient because installed plugins share the renderer: startup synchronously consumes a one-shot preload capability before plugin loading, and `DesktopUpdateBridgeService` retains it in private `#api`. Privileged commands, prepare tokens and commit/failure methods are absent from public `window.ea`; generic event subscriptions reject both the private channel and non-string event names. Actual installed-plugin testing reproduced Node EventEmitter coercing arrays/objects into that channel and leaking tokens before the type guard. The startup capability is not a sandbox for same-frame plugin DOM/UI code: native install confirmation and the actual durability barrier remain mandatory regardless of who triggers an app UI action. Missing authority fails closed and is not reclaimed after plugins load. Other windows/widget cannot command the updater. No arbitrary URL, local path, shell command, or installer argument crosses this contract. Cap progress emissions to avoid unnecessary rendering.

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

The implementation reuses the existing close holds instead of creating a parallel sync/finish-day pipeline. Main retains registered holds separately from the pending holds of one close attempt, identified by a UUID. Async close effects return their captured attempt identity; an acknowledgment from canceled attempt A cannot release a real pending write in ordinary quit B. Real-app cancellation/late-ACK regressions failed before the fixes and pass afterward. Canceled renderer preparation also retires its token so an immediate retry cannot be discarded or cleared by old async work.

**Cutoff decision:** an ordinary asynchronous renderer ACK leaves an interval in which timers, plugin/API callbacks or replay can mutate state again. A broad action-blocking meta-reducer would add a second state-admission mechanism and still require auditing non-store writers. Instead, the final renderer handler flushes task/counter accumulation, runs `flushThenRunExclusive()`, checks the existing phantom-change guard and remote-apply flag, and sends **synchronous** commit IPC with a main-generated one-shot token. Main validates the top frame and token and checks that device-local consent has no pending or failed save, never replies on success, destroys the widget and every application window, then invokes the installer. The document cannot execute another callback between its durability check and destruction. Rejected tokens return without installing. This intentionally tiny synchronous IPC is not a pattern for ordinary requests: it must never await renderer work or a persistence lock in main.

The destroyed renderer is the irreversible mutation fence. Main suppresses window recreation, ordinary pending-handoff quit and the old two-second forced-exit timer. This proves an in-process cutoff, not ownership of other application processes; that remains a signed acceptance gate.

1. User explicitly requests install while state is ready and confirms **Save and restart**. Reject pending/failed device-local permission saves after confirmation and again at the synchronous cutoff; restarting must not restore a previous opt-in. Successful saves are tracked against desired preference revisions so an earlier save cannot clear a newer opt-out.
2. Mark preparingInstall with a unique attempt ID and freeze new updater commands. This phase is cancelable and has not invoked the native installer.
3. Reuse before-close work, including existing finish-day and sync-on-close policy. Once the holds complete, request the token-bound final cutoff without destroying the window yet.
4. Pause/flush task tracking and drain pending local operation writes. Editing remains possible during that await, so the exclusive cutoff pauses/flushes task time again and synchronously flushes counter accumulation; if either captures another write, release the lock and drain again, with a bounded retry count. Reject failed writes, deferred actions and remote application rather than claiming that a zero pending count means durable state.
5. Commit synchronously as described above, destroy all in-process writers, transition to nativeHandoffPending, and invoke `quitAndInstall` exactly once. On macOS this starts asynchronous native preparation, not an immediately completed handoff. Accept native `before-quit-for-update` authorization, but do not let an ordinary quit terminate preparation.
6. Make normal close, updater-driven close, `before-quit`, `window-all-closed`, widget destruction, and the existing forced-exit fallback agree on this intent. Prevent the ordinary two-second exit timer from racing installer handoff; do not weaken unrelated shutdown paths.
7. If cancelable preparation fails/cancels/times out **before** step 5, clear the intent and leave the document open and the downloaded update available. Time tracking may have paused during normal close preparation; explain this rather than blindly restarting an old task. Close registrations remain available for the next quit. Late IPC acknowledgments cannot revive the canceled attempt.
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

Expose the bounded uncertain state and actionable recovery, not raw Squirrel messages, URLs or paths. If a full mutation fence and recovery restart cannot be demonstrated, keep macOS self-install disabled; do not substitute a timeout that restores editing. A future supported engine cancellation API could permit in-process recovery, but would require separate evidence that the engine-owned quit callback is disarmed.

**Controller/engine boundary coverage:** use the actual installed `MacUpdater` with the native OS boundary substituted to verify our irreversible handoff policy on delayed completion, error and watchdog expiry. Assert our writer fence remains held and our controller cannot initiate another handoff; do not require an upstream error to retain callbacks forever, assert private readiness flags, or freeze internal callback counts. Preparation cancellation and duplicate commands belong to the controller tests. Two independent in-memory emitters do not establish process-restart isolation. Actual fresh-process recovery, native signature rejection and durable data after recovery remain signed acceptance gates; emitter tests cannot prove OS trust or other-process safety.

Renderer crash/no renderer is not proof of durable state. Do not auto-install through the normal close handler's crash escape hatch. Recovery/manual installation remains available. Ordinary quit continues to work independently and must not install a cached update.

Do not require a successful cloud upload to establish durability. Preserve existing sync-on-close choices, but an offline user can safely update after local persistence. Avoid new op types, synchronized flags, per-action replay logic, schema changes, and automatic data downgrade/rollback.

**Release gate:** add a real-path test that edits a task and records time immediately before install, then confirms both survive restart. If changes enter sync/persistence logic, follow its reproduction, E2E, and review requirements rather than treating this as an Electron-only exemption.

## 7. Packaging and release assets

### Windows

Keep NSIS and existing universal installer names. Preserve post-SignPath metadata/blockmap regeneration and signature verification before publication. Verify the feed selects the NSIS setup, never a portable/legacy alias unintentionally. Test native x64 and ARM64; do not assume universal-installer selection proves updater selection.

Keep `packElevateHelper: false` initially. Detect all-users installs and deny self-install with a manual update explanation. Do not reintroduce the elevation helper or alter antivirus-sensitive packaging without a separate justified security review. Test custom per-user installation directories and unwritable destinations.

### macOS

ZIP targets now mirror the existing ARM64, x64 and universal DMGs. A universal-only ZIP is insufficient with the pinned engine: the presence of any ARM64 file, including a DMG, makes Apple Silicon/Rosetta filter out the universal ZIP. The new validator uses actual `MacUpdater.filterFilesForArch()`/provider selection and has a negative test for that incomplete matrix. Preserve existing universal DMG names and assemble all architectures in the existing single macOS job.

Verify app identity/signing-team continuity, hardened runtime, notarization/stapling expectations, and both Intel and Apple Silicon upgrade paths. Preserve existing universal DMG download URLs. Reject or explain launches from mounted DMGs, read-only locations, and App Translocation; do not attempt privilege escalation or silently relocate the app.

### Publication contract

Before publishing the immutable draft, verify for every supported platform:

- Feed version equals the intended release; it is stable and strictly newer.
- Every advertised final asset exists, and size/hash match its final signed bytes.
- Platform/architecture mapping is complete and installable.
- `app-update.yml` points to the intended public repository and channel.
- Required signatures, archives, and existing blockmaps are present.
- The release is not discoverable by stable clients while draft/prerelease.

`tools/verify-desktop-update-release.js` now checks stable tag/version, final signed-byte size/SHA-512, legacy metadata, Windows blockmap sizes, excluded web/staged metadata, and actual MacUpdater architecture selection. Its CLI always requires platform OS verification: Windows Authenticode plus pinned `SignPath Foundation` publisher; macOS signing-team continuity, notarization/stapling, app identity/version and executable architectures for both ZIPs and mounted DMGs. Builder staples the app, not the signed DMG container: verify the outer image signature, mount read-only, validate its contained app and detach even on rejection. Cleanup never recursively deletes a mount point. Actual CLI command-contract tests accept outer images without a stapled ticket when contained-app validation passes, and reject stale contained apps; they do not establish OS trust. The Windows publisher name was read from the v20.2.0 setup's embedded public certificate on 2026-11-30; that inspection is not an Authenticode trust test. Wrong hashes, missing/duplicate assets, invalid signature results and incomplete architecture feeds fail in tests. Stable tag workflows run the validator before draft publication. A tested draft-only lookup refuses to rerun publication over an already published release; GitHub release immutability also prevents post-publication uploads.

## 8. Incremental implementation commits

**Documentation work plan, completed (2026-11-30):** existing desktop-check facts move from the settings wiki into `docs/public/reference/desktop-updates.md` (Reference: defaults, local consent, distribution ownership, managed disable, and the approval gate). `docs/public/how-to/update-the-desktop-app.md` owns checking, manual/in-app updating, cancellation and recovery steps. Both pages link each other and the public index; the existing wiki heading/route stays, with a pointer instead of duplicate facts. In-app actions must be described as approval-gated, not available in current production builds. Maintainer acceptance evidence stays in this plan/runbook. Baseline public QC and wiki lint passed using pinned tools isolated under `.tmp/updater-doc-tools/`; no root or global dependency was added. Final `npm run quiet -- docs:public:check` passed over the full public tree, including live external URLs; wiki lint and `docs:check-links` passed. Verification corrected the draft download link to the actual `/download/` route. Style review kept two readability suggestions in the reference: the exact administrator override scope and the technical source citation are clearer than replacing their terms. Ten pre-existing suggestions elsewhere remain outside scope; there are zero errors or warnings.

Keep each change reviewable. Runtime wiring is complete behind **unapproved build metadata** (`desktopUpdateBuild: 0`), not a new user setting or consent bypass. Do not flip this value because synthetic tests pass.

- **Engine/privacy:** actual NSIS provider/check/download/cache/hash transport tests pass with substituted OS signature verification. The pristine engine fails privacy/rollout tests; the versioned patch passes and is present in the built ASAR. No updater identity file/header remains in packaged engine code.
- **Single owner and consent:** main owns scheduling, checks, downloads and install admission. The facade has no HTTP/timer fallback. Fresh optional local download scope, cancellation and exclusion tests pass. Legacy synced settings remain inert and unmigrated; local policy remains under `simpleSettings.desktopUpdates`.
- **Native controller:** actual pinned MacUpdater plus the shutdown controller cover delay, native error and watchdog followed by late completion, with no editable writer or in-process retry. These integration cases live with the owned shutdown tests, without a separate upstream-characterization suite. They do not prove Squirrel OS trust.
- **Real-app persistence/privacy:** six production-frontend Electron E2Es pass: task/time preservation, ordinary quit without installing, cancellation and a later quit/flush, actual IndexedDB failure blocking handoff, late native error with all windows destroyed and no forced exit, and an uploaded/enabled installed-plugin probe unable to invoke privileged bridge commands, recover prepare tokens (including coerced event names), or bypass the failed write. Seven separate development scheduling regressions pass for late task/stopwatch capture, cancel/retry, stale close ACKs, and pending/failed/post-confirmation local consent saves. Each new interleaving failed without its fix; removing just the final consent guard again reproduced premature exit. Release/provenance/native installer boundaries are substituted; the real services/reducers/effects/storage and restart path are not.
- **Packaging:** a production frontend and unsigned x64 macOS app were built locally. The real packaged app passed task-persistence and special-character-path/overlay smoke checks. ASAR require verification passed after a reproduced symlink-root false positive in the verifier was fixed; a negative missing-module test still fails correctly. Packaged updater patch and build approval `0` were inspected. This is not a signed install test.
- **Latest checks (2026-11-30):** 33 focused Angular tests and the latest affected run passed **21,243 Berlin + 7,357 LA = 28,600 tests, zero failed**, using standalone Chrome Headless. Earlier full `npm test` also passed 28,596 Angular tests plus package/release suites (before the final cutoff/origin regressions). Latest full typecheck, Electron and release/tool suites, modified-file checks, production build and six production Electron E2Es passed; the separate seven-case durability suite passed with its matching dev frontend. Earlier installed-Chrome crashes and a timeout were not passes. Full TypeScript lint also passed. Public QC and wiki lint tooling was installed only under `.tmp/` at repository-pinned versions, with upstream archive checksums verified: full public QC, wiki lint and link checks now run rather than remaining unavailable.
- **Blocking acceptance (updated 2026-12-03):** this host now has the test owner's valid Developer ID Application identity. The isolated, non-notarized Intel macOS A→B exercise below passed. It does not prove production signer continuity or notarized/Gatekeeper distribution. Windows x64/ARM64 and Apple Silicon native installs, native signature rejection/recovery, actively running timers in a signed native handoff, and general other-process/profile ownership remain unverified. In particular, destroying this process's windows is not proof that another macOS application process cannot still write or be terminated by native updating. Keep production self-install disabled until the remaining gates pass.
- **Independent review:** two fresh read-only reviews found actionable defects (plugin authority, accumulator timing, stale close ACKs, OS support admission, complete release matrix, macOS validation contract and background-origin handling). They were reproduced and fixed. A third fresh read-only review after the final task and consent cutoffs found **no material actionable source findings**; it explicitly did not approve native/signing/multi-process acceptance. A subsequent adversarial input-shape check reproduced and fixed generic preload event-name coercion in both the real-preload test and installed-plugin E2E; the six production scenarios, Electron suite and typecheck passed again afterward. A fresh focused review of that fix (`9f16b34b55`) also found no actionable source findings, without claiming broader or native acceptance. No persisted application model, sync wire or public plugin API was added. The ongoing local-consent format, pinned patch, shutdown protocol and signed matrix remain maintenance costs.
- **Before readiness:** only signed/native/privacy transport and other-process/profile acceptance remain unresolved. Public reference/recovery/managed-disable guidance now has canonical owners, with gated behavior explicitly marked; the wiki retains its route and points to them. The stable-release maintainer owns patch revalidation and signed matrix evidence. No upstream PR, remote CI dispatch, upstream publication or production approval has occurred.

### Signed fork follow-up (2026-12-03)

The fork-only branch `test/fork-macos-updater` built A **20.2.0** and B **20.2.1** from the same updater implementation with the owner's Developer ID Application certificate. Test configuration used a distinct bundle ID, product name and default profile, routed every updater/fallback endpoint to `chrisirhc/super-productivity`, omitted the normal URL-protocol registration, and set experimental approval only on that isolated app. Production approval remains **0**. No app was submitted for notarization and no OS trust settings were changed.

Real launch exposed a packaging failure: using another checkout's `node_modules` symlink caused transitive runtime dependencies to be omitted. The previous ASAR check passed because it checked relative imports/exclusions, not package dependency closure. Three new negative fixtures reproduced false passes for missing direct/transitive dependencies and host fallback. The verifier now audits required package closure, permits genuinely optional dependencies, handles cycles, and prunes the build-time bundler instead of exempting its dev-only `esbuild` import. Tool tests/checkFile pass; the corrected signed archive passes with **39 runtime package manifests**. The fork's after-pack hook runs this before signing. Rebuilding with a physical dependency tree fixed the actual launch.

Both ZIP apps, signed DMGs and their read-only-mounted apps passed real signatures, certificate/team, bundle/version, x64 architecture, final size/SHA-512, runtime closure and fork-feed checks. All five uploaded asset sizes and GitHub SHA-256 digests matched before publishing the fork's [B release](https://github.com/chrisirhc/super-productivity/releases/tag/v20.2.1). Fork Actions were disabled before pushing/publishing; zero workflows ran.

A launched normally from its distinct writable Applications path and verified its separate profile and default-off check/download consent. A disposable task was created, tracked briefly, then paused. A real BackupService UI export recorded **121,999 ms** spent (including per-day time) and **300,000 ms** estimate. After opting in through the owning setting, A downloaded B and waited for the user's native **Save and restart** approval. Squirrel replaced the installed app and launched B under a new process. Actual installed version/signature and byte-for-byte ASAR equality with B were verified. After a normal quit and cold relaunch, a second real UI backup export preserved the **entire task object**, including ID, exact time and estimate; local check/download consent also survived.

Native relaunch did not retain the debugging port; verification re-opened B with diagnostics after a normal quit. Custom-profile/launch-argument continuity still needs its own native acceptance. This paused-task test does not establish signed active-timer cutoffs, native signature rejection/recovery, destination-without-updater behavior, production signing continuity, notarized distribution or the remaining architecture/multiple-process gates. [Native evidence](https://static.slt.b65.dev/super-productivity-updater-native-acceptance.json) and the [fork checklist](https://static.slt.b65.dev/super-productivity-updater-fork-test.md) are kept outside Git; full fixture backups remain local.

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
| Excluded builds                | Store/Snap/dev/disabled/unknown builds make no requests; eligible manual/package routes retain metadata checks but never self-install                                                  |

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

Resolved implementation decisions and remaining evidence:

- **Resolved:** exact `electron-updater@6.8.11` with a pinned privacy/rollout patch; no supported opt-out replaces that patch.
- **Identity pinned, acceptance open:** Windows publisher `SignPath Foundation` and the configured Apple team; signed installed-version continuity still needs real platform proof.
- **Resolved:** complete ARM64/x64/universal ZIP and DMG matrix with actual MacUpdater selection.
- **Partly proven:** approval metadata, per-user registry/location/write/signature checks and managed exclusion; other-process/profile sole installation ownership remains a blocking gap.
- **Resolved locally:** cancellation-aware UUID close holds, token-retiring renderer preparation, final task/counter and consent cutoff, private startup authority, and restart-only native recovery. Signed Intel paused-task durability passed in the isolated fork; signed active-timer cutoffs and native signature rejection/recovery remain unproven.
- **Resolved:** sole main coordinator replacing renderer HTTP/timers, inert compatible synced setting, fresh default-off local scope and manual/external routes.

Principal ongoing costs are one updater dependency tree, a possible privacy patch on upgrades, signed multi-architecture tests, extra macOS archive storage, and an expanded release-asset contract. These costs are intentional; adding a second updater, a new service, or synced update preferences is not.

**Test-scope review (2026-12-03):** removed the standalone MacUpdater characterization file and consolidated the duplicate download suite into the coordinator tests. Retained controller cases do not require upstream bugs to persist; they assert our handoff/fence contract. Direct library-filter assertions, UUID recomputation, exact English-copy checks and an incidental handler count were pruned. The seven real-service development durability regressions remain because they reproduced application failures, and are now selected by the Electron CI workflow after a separate frontend build. [Review decisions and validation limits](https://static.slt.b65.dev/super-productivity-updater-test-scope-review.md). No shipped runtime behavior or production approval changed.
