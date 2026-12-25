# Finish dependency deprecation cleanup

**Status:** Proposed; this plan does not authorize or include implementation.
**Date:** 2026-12-25
**Scope:** Eliminate deprecated packages from the complete resolved install
tree, including runtime, test, build, optional, and platform-specific branches.
**Decision:** No deprecated package may remain as a documented exception; use
supported migrations or maintained replacements, not warning suppression.

**Sections:** [1. Goal and boundaries](#1-goal-and-boundaries) ·
[2. Current findings](#2-current-findings) ·
[3. Decisions and guardrails](#3-decisions-and-guardrails) ·
[4. Delivery plan](#4-delivery-plan) ·
[5. Files and ownership](#5-files-and-ownership) ·
[6. Validation](#6-validation) ·
[7. Risks and stop conditions](#7-risks-and-stop-conditions) ·
[8. Completion criteria](#8-completion-criteria)

## 1. Goal and boundaries

Remove every package marked deprecated from the complete dependency graph,
including packages used only by development, test, optional, or platform
packaging paths. A clean `npm ci` must emit no `npm warn deprecated` notices,
and the resolved lockfile must contain no package whose registry metadata marks
it deprecated. Do not trade away supported application, test, packaging, or
proxy behavior; if current upstream releases cannot meet the goal, the plan
must include a maintained fork or a replacement toolchain rather than accept a
deprecated dependency as a permanent exception.

This plan follows the previous cleanup, which removed the direct Electron type
stub, unused SimpleWebAuthn types, deprecated Angular dynamic testing imports,
and the unused `core-js` dependency and its stale polyfill examples. The earlier
`npm audit` remediation is separate: deprecation notices do not imply audit
vulnerabilities, and this work must not undo those fixes.

In scope:

- The `http-server` dependency path and its PWA/measurement test-server users.
- Legacy transitive dependencies from Electron packaging, Karma, and coverage
  tooling, including required peer dependencies not selected as output targets.
- The direct Angular animations package and app-owned animation definitions,
  if their behavior can be migrated safely to CSS.
- A fresh provenance review for remaining warnings such as Electron proxy
  support dependencies.

Out of scope:

- Disabling install scripts or hiding npm warnings globally.
- Shipping prerelease build tooling or applying a major-version override
  without compatibility evidence and focused packaging/test validation.
- Removing a supported Electron proxy path, browser coverage, or Windows target
  just to make the warning count zero; replace or migrate it instead.

## 2. Current findings

The following paths were observed in the reviewed dependency tree. Re-run
`npm explain` before implementation because package versions and ownership may
change:

- `whatwg-encoding@2` is reached through `html-encoding-sniffer` from the root
  `http-server` development dependency. The server is used by the PWA test
  server, measurement setup, and the `serveFrontend:e2e:prod` script.
- `electron-winstaller@5.4.0` brings a legacy branch including `temp`,
  `glob@7`, `rimraf@2`, and `inflight`. The project configures Windows `nsis`
  and `portable` targets, not Squirrel, but current `app-builder-lib` still
  declares the Squirrel package as a peer; an unused target does not remove its
  dependency branch.
- `glob@7`, `rimraf@2/3`, and `inflight@1` also occur under Karma and coverage
  tooling; removing the Squirrel branch alone cannot make the dependency tree
  clean.
- `boolean@3.2.0` is reached through Electron's optional `global-agent` /
  `roarr` proxy-support dependency path. Keep that behavior unless a compatible
  supported replacement is demonstrated.
- `@angular/animations` is still directly used by many app components and
  reusable animation definitions. The current Angular release deprecates the
  package in favor of CSS-based `animate.enter` and `animate.leave`; removal is
  a broad behavior migration, not a package-only change.
- The test suite runs Angular specs through `@angular/build:karma`, Jasmine,
  and `ChromeHeadless`. It has global setup in `src/test.ts`, Karma
  configuration in `src/karma.conf.js`, and timezone/shard behavior in
  `tools/test-shards.js`; any runner migration must preserve or explicitly
  replace these behaviors.

### Version assessment (registry snapshot: 2026-12-25)

These are evidence-based candidates, not blanket upgrade instructions. Recheck
the registry and lockfile before implementation:

| Deprecated package or owner path                                                                                                                       | Current / candidate versions                                                                                                                                                                                             | What would remove it and what remains to prove                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@angular/animations@22.3.2`                                                                                                                           | Current Angular major is 22; no major bump is needed.                                                                                                                                                                    | Migrate app-owned animation DSL to Angular's CSS `animate.enter` / `animate.leave` and class-based transitions, then remove the dependency. Updating Angular alone does not remove this deprecated package.                                                                                                                                                                                                                      |
| `http-server@14.1.1` → `html-encoding-sniffer@3` → `whatwg-encoding@2`                                                                                 | `http-server@14.1.1` is the latest version returned by the configured registry.                                                                                                                                          | No newer `http-server` major is available to fix the chain; replace the project-owned server usage with Node built-ins or a maintained alternative whose full tree is clean.                                                                                                                                                                                                                                                     |
| `karma@6.4.4` and `karma-coverage-istanbul-reporter@3.0.3` → `glob@7`, `rimraf@2/3`, `inflight@1`                                                      | No `karma@7` release was found. Angular Build `22.3.0` exposes `@angular/build:unit-test` and accepts Vitest 4.x or 5.x; workspace packages already use Vitest `5.0.3` (registry latest queried: `5.1.2`).               | A test-runner migration can remove the Karma-owned tree, with Vitest coverage replacing the Istanbul reporter. Vitest is currently package-local and not resolvable from the root app; determine a dependency-ownership approach that obeys the repo rule against adding root dependencies, and preserve Chrome/browser coverage, setup, reporting, timezone splits, and sharding. A runner change is not a simple version bump. |
| `app-builder-lib@26.18.1` → `@electron/asar@3.4.1` → `glob@7`                                                                                          | `@electron/asar@4.3.4` uses `glob@^14.0.2` and `minimatch@^11.0.1`. Electron Builder `27.0.0-alpha.18` uses `@electron/asar@^4.3.2`; the stable line queried remains 26.x.                                               | A stable Electron Builder/app-builder-lib release that adopts asar 4 can remove this old `glob` branch. Do not ship the current alpha merely to clear warnings; validate the eventual stable major against all configured targets and the existing patch.                                                                                                                                                                        |
| `@electron/get@3.1.0` → `global-agent@3` / `roarr@2` → `boolean@3.2.0`                                                                                 | `@electron/get@5.1.1` no longer depends on `global-agent` or `boolean`; Builder 27 alpha adopts `@electron/get@^5.1.0`.                                                                                                  | Upgrade through a supported builder release, then test proxy behavior. `@electron/get` 5 changes the downloader and proxy implementation to Undici's `EnvHttpProxyAgent`; `GLOBAL_AGENT_` variables are no longer supported, so verify the project's actual proxy configuration before adoption.                                                                                                                                 |
| `app-builder-lib` peer → `electron-builder-squirrel-windows@26.18.1` → `electron-winstaller@5.4.0` → `temp@0.9.4` → old `rimraf` / `glob` / `inflight` | Builder 27.0.0-alpha.18 still declares the Squirrel peer, but that alpha's Squirrel package metadata no longer lists `electron-winstaller`; `electron-winstaller@5.4.4` would still depend on `temp@^0.9.0` if retained. | A stable Builder 27 release may remove this deprecated transitive branch without removing the Squirrel peer itself. Verify the complete stable lockfile and target build; do not infer a production fix solely from alpha metadata.                                                                                                                                                                                              |

### Angular test-runner comparison (registry and documentation snapshot: 2026-12-25)

| Concern                        | Vitest with Angular's unit-test builder                                                                                                                                                                                                                                                                                                         | Web Test Runner (WTR)                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Angular support                | Vitest is Angular CLI's default runner for new projects and is the current first-party path. Migrating an existing Karma/Jasmine project is still documented as experimental and requires the application build system.                                                                                                                         | Angular's earlier [migration announcement](https://blog.angular.dev/moving-angular-cli-to-jest-and-web-test-runner-ef85ef69ceca) proposed WTR, but the [Angular v21 announcement](https://blog.angular.dev/announcing-angular-v21-57946c34f14b) says the experimental WTR integration is deprecated and planned for removal in v22. WTR remains a general browser runner, but Angular 22 no longer provides that announced first-party migration path. |
| Browser fidelity               | The Angular builder defaults to a Node environment; its current [migration guide](https://angular.dev/guide/testing/migrating-to-vitest) documents browser mode with providers such as Playwright. Configure and validate Playwright Chromium to retain the current real-browser coverage; do not assume jsdom is equivalent to ChromeHeadless. | Real-browser execution is WTR's native model, and its [official overview](https://modern-web.dev/docs/test-runner/overview/) lists browser launchers including Playwright. This is the closest conceptual match to the current Karma/Chrome setup.                                                                                                                                                                                                     |
| Test APIs and setup            | Requires Jasmine API/matcher and setup migration to Vitest, followed by review of async and fake-timer semantics. Angular provides a migration guide and refactoring schematic, but automated conversion still needs test-by-test review.                                                                                                       | Could preserve browser execution and potentially use a Jasmine adapter, but the Angular-integrated Jasmine migration promised in the earlier announcement is not available as a supported Angular 22 path. Angular compilation, TestBed bootstrap, Zone setup, and adapters would need a separate integration proof and ongoing ownership.                                                                                                             |
| Dependency/deprecation outcome | Can remove Karma and its reporter tree if coverage, browser-provider, and Angular builder dependencies resolve without deprecated packages. Requires a full lockfile check.                                                                                                                                                                     | Could also remove Karma, but would replace it with a custom Angular-to-WTR integration; the WTR dependency tree and any adapters must independently pass the same zero-deprecation audit.                                                                                                                                                                                                                                                              |
| Project fit                    | Recommended pilot: Angular owns the integration, browser mode can preserve Chromium execution, and the runner aligns with the framework's current direction. Main costs are Jasmine migration and reproducing reporting, timezone splits, and sharding.                                                                                         | Do not select solely because of the earlier Angular announcement or because it uses a browser. Its first-party Angular path has been withdrawn; consider standalone WTR only if Vitest browser mode fails a concrete requirement and a bounded proof demonstrates maintainable Angular integration.                                                                                                                                                    |

The earlier Angular announcement is historical context, not the current
recommendation. Prefer a Vitest browser-mode pilot with Playwright Chromium;
keep WTR as a contingency for a demonstrated Vitest limitation, not as an
equivalent supported Angular option.

## 3. Decisions and guardrails

1. **Meet the zero-deprecation goal across all dependency classes.** A
   deprecated leaf in a dev-only, optional, or peer branch still fails the
   completion criteria.
2. **Prefer Angular's unit-test builder with Vitest browser mode over WTR.**
   Angular's current first-party path is Vitest; its earlier WTR integration
   was experimental and is deprecated for removal in v22. Pilot with a
   Playwright Chromium provider so real-browser coverage is preserved, and
   migrate Jasmine behavior, reporting, timezone splits, and sharding. Treat
   standalone WTR as a contingency only if the pilot exposes a concrete
   unmet requirement and a custom Angular integration is proven maintainable.
   Do not add a root dependency contrary to repository policy; resolve
   dependency ownership before implementation.
3. **Replace the project-owned static server path.** Prefer a small helper
   based on Node built-ins over replacing `http-server` with another package
   that introduces an equivalent dependency chain.
4. **Update the Electron packaging owner, not just its leaves.** Builder 27's
   current alpha demonstrates the `@electron/asar` 4 and `@electron/get` 5
   dependency changes and drops Squirrel's old installer dependency, but is
   not a production target and still retains the Squirrel peer. Recheck a
   stable release and prove it removes every deprecated packaging branch while
   preserving NSIS, portable, and proxy behavior.
5. **Update dependency owners before overriding leaves.** Use narrowly scoped
   resolutions only after checking API compatibility and exercising the
   relevant build/test path. Do not blanket-upgrade every `glob` or `rimraf`
   instance across majors.
6. **Use CSS for app-owned animations.** Prefer structural enter/leave
   directives for simple transitions and class-driven CSS transitions or
   animations for stateful sequences. Reuse existing timing/easing tokens and
   avoid changing user-visible timing or interaction semantics.
7. **No deprecated exception list.** No suppression, `--ignore-scripts`,
   unsupported override, or documented residual is a completion criterion; if
   any deprecated package remains, the goal is not complete.

## 4. Delivery plan

### Phase 1: Replace the deprecated static-server dependency path

Add a small in-repository Node HTTP helper using `node:http`, `node:fs`, and
`node:path`, then migrate the PWA and measurement use cases before removing
`http-server` from the root manifest and regenerating the lockfile.

The helper should serve files beneath a configured root with safe path
resolution, configurable port and cache policy, and any needed SPA fallback.
Adapt the PWA test server without changing its version selection, manifest
counting, gateway-timeout route, or request interception. Adapt measurement
configuration and instructions to preserve their directory/port behavior and
the production build path expected by Playwright.

**Acceptance for this phase:** the focused PWA scenarios still serve the
selected version and static assets, preserve no-cache behavior, and return the
explicit gateway-timeout response; the measurement server serves the expected
build from its configured directory and port. `npm explain whatwg-encoding`
must no longer identify the root `http-server` path after lockfile refresh.

### Phase 2: Remove the deprecated Angular test-tooling branch

Pilot Angular's current `@angular/build:unit-test` builder with a compatible
Vitest 5 release in browser mode using Playwright Chromium. The registry
metadata for `@angular/build@22.3.0` accepts Vitest 4 or 5, and the repository
already has Vitest 5.0.3 in package-owned test suites, but that copy is not
resolvable from the root Angular app today. First establish an allowed
dependency-ownership and module-resolution path for Vitest and its browser
provider; the repository rule against adding root dependencies still applies.
Do not silently add root dependencies or assume package-local Vitest is
sufficient.

WTR was also evaluated because Angular's earlier migration announcement
promised a browser-based Karma alternative with Jasmine integration. That
promise did not become the current Angular 22 path: Angular v21 announced the
experimental WTR integration's deprecation and planned removal in v22. WTR's
standalone runner remains browser-focused, but selecting it would require
project-owned Angular compilation, TestBed/Zone bootstrap, Jasmine integration,
and maintenance outside Angular's supported unit-test builder. Do not start
that custom integration unless the Vitest browser-mode pilot fails a specific
requirement; if it does, first run a small WTR proof of concept and audit its
entire dependency tree before choosing it.

Inventory Jasmine globals/matchers, `src/test.ts` setup, ChromeHeadless-only
assumptions, coverage reporters, timezone splits, and `tools/test-shards.js`.
Migrate them to supported Vitest equivalents and run the representative suite
in Playwright Chromium; do not make the builder's default Node environment an
unreviewed substitute for ChromeHeadless. Remove Karma, Karma reporters, and
`karma-coverage-istanbul-reporter` only after the converted Angular suite,
browser-mode execution, coverage, timezone splits, and shard behavior pass. If
the Vitest browser provider or coverage package requires a new dependency,
resolve its ownership under repository policy before proceeding.

**Acceptance for this phase:** Angular specs run through the supported builder
in Playwright Chromium; setup, browser fidelity, coverage, timezone splits,
and shard behavior are verified; and `npm explain glob`, `npm explain rimraf`,
and `npm explain inflight` no longer show Karma or Istanbul reporter paths. If
the Vitest browser pilot fails a documented requirement, WTR is reconsidered
only after its custom Angular integration and complete dependency tree pass a
small proof of concept.

### Phase 3: Update Electron packaging to a supported clean dependency line

The current Builder 27 alpha is evidence that the next major may move
`app-builder-lib` to `@electron/asar` 4 and `@electron/get` 5, but it is not a
safe release target. Wait for a stable compatible major (or use a separately
reviewed maintained fork) and validate the configured NSIS/portable outputs,
macOS/Linux packaging, existing `app-builder-lib` patch, and Electron download
proxy behavior. Test the proxy variables used by the project because
`@electron/get` 5 no longer supports `GLOBAL_AGENT_` variables.

The Squirrel installer is not a configured output target, but it remains a
peer of `app-builder-lib`. The current 27 alpha still declares that peer while
its Squirrel package metadata drops `electron-winstaller`; verify the same is
true in the stable lockfile and that the full tree no longer contains the old
`temp` / `rimraf` / `glob` / `inflight` branch. Do not treat prerelease
metadata alone as proof of the stable package tree.

**Acceptance for this phase:** no deprecated Electron packaging dependency
remains in the resolved tree; NSIS and portable behavior, other configured
targets, proxy downloads, and patch-package customizations pass their relevant
build/package checks. If no stable release meets this condition, use a
maintained fork or packaging replacement rather than retaining deprecated
packages as exceptions.

### Phase 4: Convert simple Angular entry and exit animations to CSS

Inventory consumers and migrate reusable, simple fade, blend, slide, warp, and
small UI transitions to Angular's supported enter/leave directives with CSS
classes. Reuse existing duration/easing tokens in
[`src/styles/_css-variables.scss`](../../src/styles/_css-variables.scss) and
follow the [styling guide](../styling-guide.md). Keep component styles local
unless a genuinely shared reusable variant is needed.

Make the migration in focused groups, each with a component-level check for the
visible entering/leaving state and stable end state. Do not mechanically
translate complex `query`, `stagger`, or `animateChild` definitions in this
phase; classify them for Phase 5.

**Acceptance for this phase:** each converted component preserves its
visibility, end state, and interaction behavior; changed TypeScript and SCSS
pass the repository file checks.

### Phase 5: Migrate sequenced/stateful animations and retire animation test modules

Convert list, route, state-driven, and parent/child sequences to explicit CSS
classes and transitions. Start with reusable definitions such as
[`standard-list.ani.ts`](../../src/app/ui/animations/standard-list.ani.ts),
[`warp.ani.ts`](../../src/app/ui/animations/warp.ani.ts), and the route
animation definitions, then migrate their board, task, side-navigation,
banner, and tree drag/drop consumers. Preserve list staggering, layout
clipping/height behavior, route transitions, ordering, and existing easing.
Prefer existing CDK drag/drop transition styles when they already provide the
needed behavior.

After app references are gone, remove `NoopAnimationsModule` imports and
configuration from specs in focused batches. Replace waits that were only
needed for Angular's animation engine only when tests demonstrate they are no
longer meaningful; retain assertions about DOM visibility and stable rendered
state. Remove the direct `@angular/animations` dependency only after source,
templates, tests, and generated lockfile no longer require it.

**Acceptance for this phase:** app-owned animation DSL imports and bindings are
gone, specs no longer require Angular animation test modules, and focused
browser-runner tests cover the changed motion's observable state and ordering.

### Phase 6: Prove the zero-deprecation result

Re-enumerate the entire resolved dependency graph, including optional and
platform-specific packages, and inspect registry deprecation metadata for each
locked package. Trace every `npm warn deprecated` line to its owner and remove
the owning path or replace it with a maintained supported alternative. A
remaining deprecated package means the stated goal has not been achieved.

Run a clean lockfile install with the repository-pinned npm version. Confirm
that deprecation warnings are absent, the prior audit remediation remains
intact, and no warning or install-script policy was hidden to manufacture a
clean result.

## 5. Files and ownership

Expected files to investigate or change; the actual set depends on the
verified implementation:

- **Dependency ownership:** [`package.json`](../../package.json),
  [`package-lock.json`](../../package-lock.json),
  [`electron-builder.yaml`](../../electron-builder.yaml).
- **Test servers:** [`e2e/pwa/pwa-test-server.cjs`](../../e2e/pwa/pwa-test-server.cjs),
  `e2e/measure/playwright.measure.config.ts`,
  `e2e/measure/tracking-tick.measure.ts`, package scripts, and a proposed
  `tools/static-server.cjs`.
- **Animation implementation:** animation definitions under
  `src/app/ui/animations/` and consuming component templates/styles, including
  task, board, route, side-navigation, banner, and tree drag/drop UI; shared
  tokens in `src/styles/_css-variables.scss`.
- **Angular test runner migration:** [`angular.json`](../../angular.json),
  [`src/test.ts`](../../src/test.ts),
  [`src/karma.conf.js`](../../src/karma.conf.js),
  [`tools/test-shards.js`](../../tools/test-shards.js), and the package-owned
  Vitest manifests/configuration. Keep or replace each behavior intentionally;
  this plan allows a runner switch because the current Karma dependency tree
  contains deprecated packages.

## 6. Validation

Run validation in proportion to each phase and use focused checks before
broadening:

- Before and after dependency changes, use `npm explain` on every known
  deprecated package and `npm ls --all --include=optional` for packages
  intended to disappear. Inspect registry `deprecated` metadata for every
  package/version in the complete lockfile, including optional and
  platform-specific entries; a non-warning install alone is not sufficient.
- For every modified `.ts` or `.scss` file, run `npm run checkFile` with the
  complete changed-file list in one invocation, then run `git diff --check`.
- After app animation or test-runner changes, run `npm run typecheck` and
  `npm run quiet -- test:affected`; add focused component specs for behavior
  changed by the migration. Confirm browser execution, coverage, timezone
  subsets, setup, and shard execution remain deterministic where affected.
- Run the focused PWA E2E after static-server replacement. Exercise the
  measurement server path with its expected production build and Playwright
  configuration.
- Validate the Electron distribution build on the available host. Validate
  Windows NSIS and portable packaging in Windows CI/release infrastructure;
  absence of a local Windows host is not evidence that these targets pass.
- Run `npm audit` to verify the existing audit state was not regressed, and
  perform a clean install from `package-lock.json` with the repository-pinned
  npm version. Require zero `npm warn deprecated` lines and zero deprecated
  package metadata in the full resolved graph.

Do not treat skipped E2E tests, an empty affected-test run, or a successful
lockfile update alone as validation of the corresponding behavior.

## 7. Risks and stop conditions

- CSS cannot reproduce every Angular animation query/stagger/child sequence by
  direct translation. If preserving ordering, layout, or perceived timing
  requires a large behavioral redesign, stop that sub-migration and split it
  into a separately reviewed change rather than silently changing the UI.
- Removing animation modules may change test stabilization. Keep meaningful
  rendered-state assertions and investigate failures instead of weakening or
  skipping tests.
- The task row is a hot path in long lists. Animation changes must not add
  template function calls, unnecessary change detection, or uncleaned
  subscriptions.
- The current stable Electron Builder line has not yet been shown to contain
  Builder 27's cleaner `@electron/asar`, `@electron/get`, and Squirrel package
  metadata. Do not ship the alpha to get those changes; if no stable clean
  release is available, a maintained fork or packaging migration is required
  before the zero-deprecation goal can be completed.
- Migrating Karma may require a new Angular test-runner dependency that is not
  currently resolvable from the root. Do not violate the no-new-root-dependency
  rule or drop browser coverage; determine an approved dependency owner and
  prove the migrated runner preserves essential test behavior.
- Test `@electron/get` 5 proxy semantics explicitly, particularly if the
  environment uses `GLOBAL_AGENT_` variables no longer supported by that major.
- A Node static server introduces path traversal, MIME type, and routing risks.
  Resolve request paths beneath the configured root, handle directory/index
  and fallback behavior deliberately, and test error responses and the
  PWA-specific endpoints.

## 8. Completion criteria

- No direct or transitive package marked deprecated remains in the complete
  lockfile dependency graph, including dev, optional, and platform-specific
  dependencies; a clean `npm ci` emits no deprecation notices.
- PWA and measurement server behavior is preserved and verified after
  `http-server` removal.
- App-owned Angular animation DSL use and the direct package dependency are
  removed only if all relevant component behavior and test coverage survive the
  CSS migration; otherwise the remaining scope is documented rather than
  forced.
- Angular tests retain verified browser coverage, required setup, coverage
  reporting, timezone splits, and sharding through the selected supported
  runner; configured Electron targets and proxy behavior remain intact.
- `npm audit`, typecheck, affected tests, required focused E2E/package checks,
  per-file checks, and clean-install warning review are recorded.
- No deprecated package is accepted as a residual exception, and no warning
  suppression is used as a substitute for remediation.
