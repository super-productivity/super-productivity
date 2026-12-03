# Release and publishing runbook

> **Status:** Maintained
>
> **Last verified against workflows:** 2026-09-12

The GitHub Actions workflows are the executable source of truth. Update this
runbook in the same change whenever their triggers, channels, artifacts, or secret
names change.

## Release boundaries

Releasing has two distinct boundaries:

1. **Push a `v*` tag:** builds artifacts and creates a draft GitHub release. A
   final tag (`vX.Y.Z`, with no `-`) also uploads and submits the iOS and Mac App
   Store builds for review with automatic release after Apple approval. Treat a
   final tag as production-affecting even while the GitHub release remains a draft.
2. **Publish the GitHub release:** triggers the release-event workflows that
   deploy the web app and publish or promote other distribution channels.

Do not publish the draft merely to test a build. Use a pre-release tag or a
workflow's manual dispatch where supported.

## Prepare a version

Before a final release, find the docs notes for unreleased features
(see [the documentation guide](documentation-guide.md#features-not-in-a-release-yet)):

```bash
grep -rni "not released yet" docs/wiki docs/public
```

Remove each note whose feature is in this release. For a feature that stays out (behind a flag, or
reverted), bump `vX.Y.Z` in its note to the version being released; for a
reverted feature, remove its documentation too. Commit this on `master` before
`npm version` and push it together with the version commit, so the daily docs deploy does not present a
feature as shipped long before the release is published.

Start from a clean, current release commit and choose the appropriate semantic
version:

```bash
npm version patch
```

Use `minor`, `major`, or an explicit pre-release version when appropriate.
The `version` lifecycle updates the Android version, generates
`build/release-notes.md`, writes the versioned Google Play changelog, stages the
changes, and creates the npm version commit and tag.

### The release-notes base

Notes span from the **last published GitHub release** to `HEAD`, not from the
newest tag: a version whose draft release was abandoned, deleted, or left
unpublished still leaves its tag behind, and basing the notes on that tag drops
everything the unpublished versions contained. A final version bases on the last
published non-prerelease, a pre-release on the last published release of either
kind. The resolved base is written to `build/release-notes-base.txt` and
committed with the notes; `.github/workflows/build.yml` reads that file rather
than resolving again, so the release body's Full Changelog link and contributor
list cannot span a different range than the notes above them.

Resolution needs the GitHub releases API. When it is unreachable the generator
warns and falls back to the newest matching tag, which is the case that produces
short notes - if you see that warning, or `build/release-notes-base.txt` names a
version that never shipped, check the notes against the release users actually
received before pushing.

Before pushing anything:

1. Review the version commit and tag.
2. Read `build/release-notes.md` for accuracy and user-data/privacy leaks, and
   confirm the base in the `npm version` output is the version users last
   received.
3. For a final release, confirm the generated Android changelog exists under
   `android/fastlane/metadata/android/en-US/changelogs/`.
4. Run the relevant release-note tests:

   ```bash
   npm run release-notes:test
   ```

5. Confirm the working tree is clean.

If generated files are wrong, stop and repair the local version commit and tag
before pushing. Never move a release tag that has reached the remote.

Push the reviewed version commit and exactly the intended tag together. Replace
the placeholder with the tag created by `npm version`; do not use
`--follow-tags`, which can include other reachable annotated tags.

```bash
git push --atomic origin HEAD "vX.Y.Z"
```

## What the tag triggers

| Output                                                      | Workflow                                                      | Final tag                                       | Tag containing `-` |
| ----------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------- | ------------------ |
| Draft GitHub release and Linux/macOS/Windows desktop assets | `.github/workflows/build.yml`                                 | Build                                           | Build              |
| Android APK and GitHub release asset                        | `.github/workflows/build-android.yml`                         | Upload to Play `internal` and attach APK        | Build/attach only  |
| iOS App Store                                               | `.github/workflows/build-ios.yml`                             | Upload and submit for review                    | Upload only        |
| Mac App Store                                               | `.github/workflows/build-publish-to-mac-store-on-release.yml` | Upload and submit for review                    | Upload only        |
| Microsoft Store `.appx`                                     | `.github/workflows/build-create-windows-store-on-release.yml` | Build artifact for manual Partner Center upload | Build artifact     |

Apple's detailed submission behavior, API-key requirements, and recovery cases
are in [Apple release automation](apple-release-automation.md).

Feature-branch builds for outside testers are separate from releases: applying
the `ios-test-flight` label to a same-repo PR creates an unsigned archive; a
protected publisher then signs and uploads it to the public TestFlight group
(`build-ios-testflight.yml` → `publish-ios-testflight.yml`). See
[Apple release automation](apple-release-automation.md#public-testflight-builds-label-triggered).

The desktop workflow's draft/prerelease flag detection does not use exactly the
same rule as the Apple workflows. Before publishing a pre-release, explicitly
confirm that GitHub marks the draft as a pre-release.

## Verify before publishing the draft

Wait for every tag workflow to reach a terminal state. At minimum verify:

- the draft release body contains the intended notes;
- the expected Linux, macOS, signed Windows, Android, and Snap assets are present,
  including `superProductivity-{arm64,x64,universal}.dmg`, matching `.zip` archives,
  and `latest-mac.yml` advertising the ZIP payloads;
- Windows signatures passed verification;
- the Android final build reached the Play `internal` track;
- Apple upload/submission has the expected final-versus-pre-release behavior; and
- the Microsoft Store artifact and `WinStoreReleaseNotes` artifact exist if that
  channel is being updated.

macOS ZIPs contain the signed/notarized application used by Squirrel.Mac;
DMGs remain the manual-install downloads. Both targets cover ARM64, x64 and
universal builds. Keep the existing DMG filenames and verify the ZIP hashes
against the final archives referenced by `latest-mac.yml`. Adding these assets
does not itself enable in-app updating in the application.

Do not publish around a red required workflow. Diagnose or deliberately remove the
affected channel from the release scope first.

Releases are immutable once published: GitHub rejects later asset uploads, so a
missing asset can only ship in a new version (v19.3.1 lost its universal DMG and
`latest-mac.yml` this way, leaving DMG users on 19.3.0).

### Desktop updater artifact and acceptance gates

Stable tag builds now verify updater metadata before the draft can be published:

```sh
# Run on Windows after SignPath, alias creation, and metadata/blockmap regeneration.
npm run verify:desktop-update-release -- windows .tmp/app-builds vX.Y.Z

# Run on macOS after all signed DMGs and ZIPs containing notarized apps finish.
# APPLE_TEAM_ID identifies the expected signing team; it is not a private key.
npm run verify:desktop-update-release -- mac .tmp/app-builds vX.Y.Z
```

The CLI has no unsigned bypass. It checks final signed-byte size/SHA-512 and
legacy metadata, Windows Authenticode/publisher and blockmap sizes, and macOS
signing team and contained application identity/version, notarization/stapling and
binary architectures. The builder staples the app, not its signed DMG container:
the verifier checks each outer DMG signature, mounts it read-only, verifies its
contained app, and detaches even on rejection. A failed detach fails validation;
cleanup never recursively deletes a mount point. It uses the pinned MacUpdater's actual Intel/ARM64/Rosetta file
selection: an ARM64 DMG can cause a universal-only ZIP to be filtered out, so
publish all three ZIP architectures with the existing DMGs. Do not overwrite a
published feed or binary; the build refuses an already published tag and GitHub
release immutability remains the final enforcement.

**Artifact validation is not signed-upgrade acceptance.**
`extraMetadata.desktopUpdateBuild` remains `0`: production builds do not
self-install. Do not approve `1` until signed Windows x64/ARM64 and macOS
Intel/Apple Silicon A→B tests prove installation, signature rejection, task/time
preservation, and sole installation ownership across other processes/profiles.
Synthetic installer tests and an unsigned packaged smoke pass do not meet this
gate. Current evidence and open acceptance gaps are tracked in the
[desktop updater plan](plans/2026-11-30-electron-auto-update.md).
The maintainer promoting the stable draft owns this evidence, the pinned updater
privacy patch and the signed architecture matrix. Revalidate the patch and its
negative privacy tests whenever the engine changes; do not treat a dependency
version bump as maintenance-free. Record platform/build/profile details and the
acceptance result with the release before approving self-install metadata.

Approved direct builds still require fresh installation-local check/download
consent; older checks-only consent must not become permission to download.
Restart always requires an explicit action. Per-machine Windows, portable,
AppImage and store/package-managed installations retain manual/external ownership.
`SP_DISABLE_UPDATES=1` disables all updater requests. After irreversible native
handoff, errors/timeouts require a fresh-process restart, not resumed editing or
an in-process retry. Pending or failed device-local permission saves block both
confirmed installation and the synchronous final commit; restarting must not
restore an earlier opt-in. No task schema, sync wire or plugin API migration is involved.
User-facing controls and recovery steps live in the [desktop update reference](public/reference/desktop-updates.md)
and [update guide](public/how-to/update-the-desktop-app.md).

## What publishing the GitHub release triggers

For a non-prerelease release, publishing the draft starts:

| Channel     | Workflow                                                    | Result                                                          |
| ----------- | ----------------------------------------------------------- | --------------------------------------------------------------- |
| Google Play | `.github/workflows/auto-publish-google-play-on-release.yml` | Promote `internal` to `production`                              |
| Snap Store  | `.github/workflows/build-publish-to-snap-on-release.yml`    | Publish the release Snap to `edge` and `stable`                 |
| Web app     | `.github/workflows/build-update-web-app-on-release.yml`     | Build and deploy production web assets                          |
| Docker Hub  | `.github/workflows/publish-to-hub-docker.yml`               | Build and publish the application image                         |
| SuperSync   | `.github/workflows/supersync-docker.yml` (`release-image`)  | Build and publish `ghcr.io/super-productivity/supersync:vX.Y.Z` |

The Docker Hub workflow runs for any published GitHub release and does not contain
the prerelease guard used by the web, Play, and Snap workflows. Account for
that before publishing a pre-release.

The SuperSync release image skips pre-releases and never moves `latest`. Its tag
must look like `vX.Y.Z`; anything else fails the run. A release event runs the
workflow file at the tag, so a release tagged before `release-image` existed, or a
pre-release later promoted to a release (which fires `released`, not `published`),
gets no image automatically. Publish it by dispatching
`.github/workflows/supersync-docker.yml` from `master` with `release_tag: vX.Y.Z`.
Re-dispatching rebuilds and overwrites that tag.

The Microsoft Store upload remains manual: download the `WinStoreRelease` artifact
and use the generated release notes from the workflow summary/artifact in Partner
Center.

## Continuous channels

- A plain `master` push builds desktop artifacts, uploads a development Android
  build to the Play `internal` track, and publishes the branch Snap to `edge`.
- A `master` push that changes SuperSync server inputs publishes
  `ghcr.io/super-productivity/supersync:latest` and `master-<sha>` once the SuperSync
  server tests and the SuperSync E2E shards have passed for that commit in the same
  run (about an hour; a newer image push cancels the run and starts over). The
  released-client and WebDAV E2E jobs do not gate the image. A failed
  or cancelled suite publishes nothing until the run's failed jobs are re-run and
  pass. Re-run only the newest image run: an older one would move `latest` back to
  its commit. Dispatching `.github/workflows/supersync-docker.yml` from
  `master` without a `release_tag` builds the master image without the suites. The
  prune keeps the 15 newest master images and excludes `v*`, so release tags stay
  available.
- Pre-release and manual Apple workflows upload builds without submitting them for
  App Review. Public TestFlight builds come only from the PR label workflow, see
  [Apple release automation](apple-release-automation.md#public-testflight-builds-label-triggered);
  `master` pushes do not build for TestFlight.

## Reproducible Android builds

The Angular service-worker builder emits `ngsw.json` (stamped with `Date.now()`,
plus a `hashTable` of per-file content hashes) and its worker scripts, and
`npx cap sync` copies them into the APK at `assets/public/`. That made the
Android build unverifiable against
[F-Droid's reproducible-build checks](https://verification.f-droid.org/) (#4155).

None of it is used on Android. `src/main.ts` gates both service-worker
registration paths on `!IS_NATIVE_PLATFORM && !IS_ELECTRON` and actively
_unregisters_ any existing worker on those platforms, so the files are dead
weight. `sync:android` therefore deletes them after `cap sync`, via
`tools/strip-service-worker-assets.js`. That retires the service worker as a
source of difference rather than pinning one field of it, and drops the bytes
from the APK. The Lighthouse CI job uses the same script on `dist/browser`, so
the file list lives in one place.

The hook point matters: F-Droid's recipe runs `buildFrontend:prodWeb` and
`sync:android` directly and never invokes `dist:android:prod`, so a step added
to the latter would not reach their build.

No failure to delete is fatal. Finding no files is legitimate — the service
worker can simply be disabled for a build — and an unlink that fails is reported
and skipped, because breaking the Android build (and with it F-Droid's prebuild)
over a cleanup would be the worse trade. (The script does exit non-zero if given
no target directory at all, but `strip:sw:android` hardcodes the path, so that
cannot fire from a build.)

A warning is not a safety net, though, so the outcome is asserted where it can be
checked: `build-android.yml` verifies on the packaged APK that no
`assets/public/` service-worker entry survived. That covers build, `cap sync`,
strip and package together rather than any single step. It never runs on a pull
request — push (`master`, `release/*`, `test/git-actions`, `v*` tags) and
`workflow_dispatch` only — so it gates the publish rather than the merge. No PR
workflow could host it: `android-tests.yml` does assemble an APK, but it
substitutes a stand-in smoke page for the Angular bundle, so the assertion would
be vacuous there.

Two things this deliberately does not do:

- **The web PWA and iOS are untouched.** The web app genuinely uses the service
  worker. `sync:ios` is a bare `npx cap sync ios` over the same `webDir`, so the
  iOS bundle receives the same dead files — but iOS is not a reproducibility
  target, so there is no benefit to buy by changing App Store bundle contents.
  If it is ever unified, `sync:ios` needs `ios/App/App/public`.
- **It does not prove the APK reproduces.** The Gradle/AAPT layer and toolchain
  pinning are untouched, so confirming byte-identity needs a diffoscope run
  against an F-Droid build. This removes the one _reported_ blocker — the
  diffoscope report in #4155 anchors on `assets-public-ngsw.json` — not
  necessarily the last.

## Credentials and signing

Never put secret values in documentation. The workflow reference is authoritative
for secret names. The main operational groups are:

- Android signing and Play:
  `DROID_KEYSTORE_PASSWORD`, `DROID_KEYSTORE_ALIAS`,
  `DROID_KEY_PASSWORD`, `DROID_KEYSTORE_BASE_64`, and
  `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`.
- Apple signing and App Store Connect: see
  [Apple release automation](apple-release-automation.md),
  [Mac App Store signing](mac-app-store-code-signing-guide.md), and
  [certificate renewal](update-mac-certificates.md).
- Windows signing: `SIGNPATH_API_TOKEN` and `SIGNPATH_ORGANIZATION_ID`; the
  project, signing-policy, and artifact-configuration slugs are fixed in
  `.github/workflows/build.yml`.
- Snap: `SNAPCRAFT_STORE_CREDENTIALS`; see
  [credential refresh](howto-refresh-snap-credentials.md).
- Web, Docker Hub, and Microsoft Store credentials are named at their exact
  use sites in the corresponding workflows.

## Store listing assets

Screenshots, descriptions, and other store-listing assets remain manual unless a
workflow explicitly says otherwise. Store requirements change; use the current
App Store Connect, Google Play Console, or Partner Center requirements rather than
copying old pixel dimensions from this repository. Scan release notes and assets
for development-only labels, secrets, and personal data before upload.

## Failure and rollback

- A failed Apple lane after upload may require a new build number or manual
  completion in App Store Connect. Follow
  [Apple release automation](apple-release-automation.md#caveats).
- The Play promotion workflow can be manually dispatched for an Android-only
  release after the intended build is already on `internal`.
- Snap publishing can be manually dispatched with an existing release tag.
- Publishing a GitHub release fans out quickly. If only one channel should move,
  use that channel's supported manual workflow instead of publishing a broad
  release.
- Record the release URL and any intentionally skipped or manually completed
  channel in the release discussion.
- A failing SignPath step prints only what the connector returns, which can be a
  bare `Invalid request to SignPath API.` with no detail (v18.20.0, run
  31883046355). The workflow log cannot say more: diagnose it in the SignPath
  web UI, where the signing request record carries the real reason. SignPath's
  byte allowance is an annual quota, not a per-request limit: splitting the same
  executables across requests does not save quota. The v18.20.0 request was
  rejected after the old pipeline submitted six executables (about 892 MB) and
  exhausted the allowance. The workflow now submits only the universal installer
  and portable (about 448 MB), after checking that both x64 and arm64 payloads are
  embedded. It creates the old architecture-specific download names only after
  signing, so those compatibility copies consume no signing quota.
- Reducing a new request does not restore quota already consumed. Check the
  SignPath organization page for the active quota period and remaining bytes;
  request an exception from SignPath or wait for the period reset if necessary.
  Also verify that `SIGNPATH_API_TOKEN` is valid, that the `super-productivity`
  project, `release-signing` policy, and `github-zip-pe` artifact configuration
  still exist under those exact slugs, and that the GitHub trusted build system
  is authorized for the organization. If those checks do not explain a rejection,
  report the run URL and submission timestamp to SignPath support so they can
  inspect the server-side request record.
- Windows signing runs only on a `v*` tag, so a signing fix can only be
  exercised by re-running `windows-bin` or by pushing a pre-release tag. Never
  move a released tag to retest.
