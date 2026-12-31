# Snap + Wayland GPU init failure — root cause and shipped fix

> **Status:** Workaround fixed and shipped (forced X11 on Snap+Wayland). Snap
> packaging migrates to **core24 + `gpu-2404`**; the argv wrapper stays until
> Wayland is field-verified on that stack. Three files cite this document for
> why their guards exist — `electron-builder.yaml`, `tools/afterPack.js` and
> `build/linux/snap-wrapper.sh` — so it is maintained rather than deleted. (The
> guards in `electron/start-app.ts` are covered here too but do not cite it.)
> Before deleting, re-derive the citer list with
> `grep -rn snap-wayland-gpu-fix-research`; do not trust this line.
>
> **Snapshot:** 2026-04-21 (workaround); core24 packaging 2026-11.
> The 2026-04 investigation log (18 sections of review passes, options analysis,
> field-data triage and multi-agent verification) was removed once its
> conclusions landed in code — recover it with
> `git show 07511ab45c:docs/research/snap-wayland-gpu-fix-research.md`.
>
> **Issues:** #5672, #7270, PR #7273. **Removal condition:** see
> [Removal conditions](#removal-conditions).

## Root cause

A subset of Snap users hit a GPU initialization failure at launch: a tray icon
with no window, a segfault, or a flood of GL errors.

The cause is **Mesa ABI drift**, not missing files. `libgl1-mesa-dri` is present
in the `gnome-42-2204` content snap, but the Mesa it ships (via the
`core22-mesa-backports` PPA) does not reliably match the Mesa/libgbm ABI that
recent Electron Chromium builds expect. The canonical signature is
`"DRI driver not from this Mesa build"`.

What changed in late 2025 was exposure, not the bug: **Chromium 140 (Aug 2025)
flipped `--ozone-platform-hint` to `auto`**, inherited by Electron ≥ 38. Electron
now runs as a native Wayland client in any Wayland session
(`XDG_SESSION_TYPE=wayland`), so users who had been silently running X11 — and
therefore silently avoiding the mismatch — were moved onto the failing path.

## The shipped fix: argv injection via an afterPack wrapper

`tools/afterPack.js` renames the main Electron binary to
`superproductivity-bin` at build time and installs `build/linux/snap-wrapper.sh`
under the original name. The wrapper decides at launch whether to inject
`--ozone-platform=x11` into argv:

```sh
if [ -n "$IS_OUR_SNAP" ] && [ -z "$HAS_OZONE_PLATFORM" ] && { [ "$XDG_SESSION_TYPE" = "wayland" ] || [ -n "$WAYLAND_DISPLAY" ]; }; then
  exec "$BIN" --ozone-platform=x11 "$@"
fi
exec "$BIN" "$@"
```

Four properties matter:

1. **Argv-level.** The flag is in `process.argv[1]` before Electron or Chromium
   starts — no ambiguity about when Ozone reads the command line.
2. **Gated on _our_ Snap plus Wayland.** The gate requires
   `$SNAP_NAME = "superproductivity"`, not merely `$SNAP` being set, so a
   `.deb`/`.rpm` install launched via `xdg-open` from a sibling snap (where
   `$SNAP` leaks into the child env) is untouched. X11 sessions and non-Snap
   Linux targets pass through unchanged.
3. **User override wins.** If argv already carries `--ozone-platform=...` the
   wrapper passes through. The scan stops at `--`.
4. **Survives `app.relaunch()`.** `IPC.RELAUNCH` points `execPath` at the sibling
   wrapper; otherwise Electron would relaunch the renamed ELF directly and lose
   the injection. See `electron/ipc-handlers/app-control.ts`.

Peer precedent: `snapcrafters/signal-desktop` and
`snapcrafters/mattermost-desktop` use the same shape as a command-chain script.
Ours lives in `afterPack` because electron-builder regenerates `snapcraft.yaml`
on every build.

### Why not `linux.executableArgs`

electron-builder ignores `snap.executableArgs`
([electron-builder#4587](https://github.com/electron-userland/electron-builder/issues/4587)),
and even if it worked it would bake the flag in for X11 sessions too. The
wrapper is runtime-conditional.

### Mechanism — why `appendSwitch` cannot work here

_(Cited elsewhere as §18.7 of the original report.)_

The CLI-flag-vs-`appendSwitch` divergence is **strict initialization order**, not
timing or env interaction. Traced against Electron and Chromium source at
2026-04-21:

1. Electron's C++ `ElectronBrowserMainParts::PreEarlyInitialization()` calls
   `SetOzonePlatformForLinuxIfNeeded(*base::CommandLine::ForCurrentProcess())`,
   then `ui::OzonePlatform::PreEarlyInitialization()`
   ([electron#48301](https://github.com/electron/electron/pull/48301/files)).
2. That reads `--ozone-platform` from the current command line, resolves the
   platform, and memoizes it in the static `g_selected_platform`
   ([ui/ozone/platform_selection.cc](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/ui/ozone/platform_selection.cc)).
3. V8 loads `main.js` later, during `PostEarlyInitialization()`.
4. `app.commandLine.appendSwitch('ozone-platform', 'x11')` then writes a value
   that only the **child processes** read. Measured on 2026-12-24 with Electron
   44.10.0: the window stays on Wayland, its content is drawn on X11
   (`XGetWindowAttributes failed for window 1`), and it never appears, not even
   after `show()`.

So no Electron main-process JS can affect Ozone platform selection. Injecting
argv from outside the binary is structurally the only fix.

Rejected alternatives:

- `ELECTRON_OZONE_PLATFORM_HINT` — removed as dead code in Electron 39
  ([electron#47983](https://github.com/electron/electron/pull/47983)).
- Setting that env var from `start-app.ts` before `require('electron')` — C++
  `main()` has already passed `PreEarlyInitialization` before any JS runs.
- `XDG_SESSION_TYPE=x11` in electron-builder's `snap.environment:` — would work,
  but `IdleTimeHandler` reads `XDG_SESSION_TYPE` to pick an idle-detection
  method, so this would silently break GNOME Wayland idle detection.

### Why nothing in `start-app.ts` sets the platform

On X11 an appended `--ozone-platform=x11` changes nothing. Where Electron runs on
Wayland it splits the app as described above, and the window never appears. The
app has appended it four times:

| Releases           | When                                                                | Reports      |
| ------------------ | ------------------------------------------------------------------- | ------------ |
| v13.1.1 to v15.1.x | every Wayland session; Electron ran on X11 there unless told not to | #4791        |
| v16.5.0            | every Linux start                                                   | #5663, #5710 |
| v18.2.0 to v20.4.0 | `$SNAP` is set, also when inherited from another Snap               | #7265, #7270 |
| v18.2.5 to v20.4.0 | `SP_DISABLE_GPU=1`, Flatpak recovery after a failed launch          | #7265        |

Since v18.2.6 the wrapper hides the third case in our own Snap. The GPU startup
guard now sets only `--disable-gpu` and `--disable-software-rasterizer`: the
window stays on Wayland and is rendered in software.

## Known gap: nothing verifies the wrapper is in the build

The `afterPack` hook can silently fail in CI and nobody notices until a user
reports a crash. `tools/verify-linux-wm-class.test.js` does not close this — it
only asserts that static strings agree (`BIN_NAME` matches `executableName`, the
wrapper references `RENAMED`); it never inspects a real build output.

The fix proposed in 2026-04 and **still unbuilt**: after `npm run dist -- -l`,
fail the build if `superproductivity-bin` is absent from the Linux `appOutDir`.

## Removal conditions

Retire the wrapper when either holds:

- **The Snap migrates to core24 + `gpu-2404` and Wayland is field-verified.**
  Packaging alone is not enough: after the Snap is on core24 with the GNOME
  extension (which wires `gnome-46-2404` + `gpu-2404` / `mesa-2404`), confirm on
  at least AMD (`radeonsi`), Intel, and NVIDIA that
  `snap run superproductivity --ozone-platform=wayland` shows a window without
  GPU-process death, then remove `build/linux/snap-wrapper.sh` / the afterPack
  rename and the Snap X11 wideners in `electron/start-app.ts`. Until that
  verification, keep the wrapper even on core24 — it only fires under our
  `$SNAP` on Wayland, so it is cheap insurance. Forcing Wayland on today's
  core22 + `gnome-42-2204` Snap is expected to fail (#5672).
- **Chromium's argv/`appendSwitch` divergence is fixed upstream.** Unlikely: the
  §18.7 trace shows the divergence is structural (a memoized read that precedes
  JS), not a bug awaiting a patch.
