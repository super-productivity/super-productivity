# E2E Testing Guide for Super Productivity

This guide provides comprehensive information for writing and maintaining end-to-end tests for Super Productivity using Playwright.

For current command selection, provider prerequisites, and agent instructions,
start with [AGENTS.md](AGENTS.md).

## Table of Contents

- [Overview](#overview)
- [Running Tests](#running-tests)
- [Test Structure](#test-structure)
- [Page Objects](#page-objects)
- [Common Patterns](#common-patterns)
- [Selectors](#selectors)
- [Wait Utilities](#wait-utilities)
- [Writing New Tests](#writing-new-tests)
- [Best Practices](#best-practices)
- [Troubleshooting](#troubleshooting)

---

## Overview

Our E2E tests are built with Playwright and follow the Page Object Model (POM) pattern for maintainability and reusability. Tests are organized by feature and use shared fixtures for common setup.

### Key Technologies

- **Playwright**: Modern E2E testing framework
- **TypeScript**: Type-safe test code
- **Page Object Model**: Encapsulates page interactions
- **Fixtures**: Shared setup and utilities

---

## Running Tests

### Basic Commands

```bash
# Run regular browser tests (excludes SuperSync and WebDAV)
npm run e2e

# Run tests in UI mode (interactive)
npm run e2e:ui

# Run a single test file with detailed output
npm run e2e:file tests/task-basic/task-crud.spec.ts

# Run tests in headed mode (see browser)
npm run e2e:headed

# Run tests in debug mode
npm run e2e:debug

# Show test report
npm run e2e:show-report
```

### Faster local reruns

Keep the Angular dev server running to avoid restarting it for each test run:

```bash
# Terminal 1 (leave running)
npm run startFrontend:e2e

# Terminal 2
E2E_BASE_URL=http://localhost:4242 npm run e2e:file -- e2e/tests/task-basic/task-crud.spec.ts
```

`E2E_BASE_URL` uses that server instead of starting one. The dev server rebuilds
when source files change. Add `--grep "test name"` to run only the scenario you
are working on. Provider tests still need their provider-specific commands.

### Production PWA tests

The update and worker-migration tests use [controlled-reload.ts](pwa/controlled-reload.ts)
to start a controlled document. Legacy-worker setup uses the `ngsw-bypass` header
for scripts as well as the navigation, so a broken cached script stream cannot
prevent the initial update check from running. Current-worker setup keeps cached
asset loading. The helper waits for the worker's completion message, clears any
bypass header and fetches the cached manifest to assign the document's version
before the update, data-preservation and offline-reload checks. The controlled-reload
regression injects broken cached script streams and verifies both bypass and cleanup.

### Electron main-process tests

[electron/idle-resume.spec.ts](electron/idle-resume.spec.ts) launches the built app
through Playwright's `_electron`, so it can emit real `powerMonitor` suspend and
resume events; the CDP smoke tests in
[electron-smoke.yml](../.github/workflows/electron-smoke.yml) cannot. It needs a
production renderer, the compiled main process and the Electron runtime, which
`npm i` no longer downloads (since Electron 42).
[electron/quit-flush.spec.ts](electron/quit-flush.spec.ts) quits the real app while
a sync cycle is running and checks the tracked time after a relaunch. Both specs
share the launch helpers in [electron/electron-app.ts](electron/electron-app.ts) and
run with:

```bash
npm run buildFrontend:prod:es6 && npm run electron:build
node node_modules/electron/install.js
npm run e2e:electron   # on Linux, inside xvfb-run
```

`electron-smoke.yml` runs it on code pull requests, `master` pushes and `v*` tags
(that workflow's `paths` filter skips docs-only, translation-only and mobile-only
changes).

### Windows self-update

[electron/windows-self-update.cjs](electron/windows-self-update.cjs) lets an
installed app update itself to the newest published release. It changes the hosts
file and the installed app, so it runs only in
[windows-self-update.yml](../.github/workflows/windows-self-update.yml), on pull
requests that touch the updater or the installer.

### WebDAV Sync Tests

```bash
# Run WebDAV tests (starts Docker container)
npm run e2e:webdav
```

### Running provider servers with Podman

The `e2e:webdav*` / `e2e:supersync*` scripts, `scripts/wait-for-*.sh` and the
backup-revert spec run compose through the `COMPOSE` env var, default
`docker compose`. CI uses the default; the Podman setup below is local only and
not tested in CI.

```bash
# Rootless Podman socket, so docker-compose can talk to Podman
systemctl --user enable --now podman.socket
export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/podman/podman.sock

# Local, uncommitted override for two Podman differences
cat > .tmp/podman-compose.override.yaml <<'EOF'
services:
  db:
    # rootless service inherits oom_score_adj 200; the db healthcheck `exec` then fails
    oom_score_adj: 300
  supersync:
    # Podman's image root is 0555, so mkdir /data needs DAC_OVERRIDE under cap_drop ALL
    cap_add: [DAC_OVERRIDE]
EOF

# The override is listed first: the scripts add docker-compose.yaml themselves, and
# --project-directory keeps relative build paths pointing at the repo root.
export COMPOSE="docker-compose --project-directory . -f .tmp/podman-compose.override.yaml"
npm run e2e:supersync:file e2e/tests/sync/supersync-server-backup-revert.spec.ts -- --retries=0
```

If `podman.socket` reports active but `$XDG_RUNTIME_DIR/podman/podman.sock` is
missing, run `systemctl --user restart podman.socket`. With a Podman machine
(macOS), take the host-side socket from
`podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}'`. The
override covers the SuperSync scripts only: the WebDAV and `e2e:docker*` scripts
need their own compose files, so unset `COMPOSE` or adapt it for those.

### Released-Client Compatibility Tests

Some SuperSync specs run unmodified published app bundles next to the current
build. They skip unless `COMPAT_OLD_ASSETS` (and `COMPAT_NEW_ASSETS` for the
upgrade spec) point at extracted bundles. The scheduled workflow's
`E2E Tests (Released Clients)` job runs them nightly and on sync-path pushes to
`release/*` (and on manual dispatch unless `run_released_clients` is unchecked) and fails on
any skipped test. It selects specs by the `@supersync released` title tag, so keep
that tag on new released-client suites; the upgrade spec runs through its own
config. Locally, use the same digest-pinned bundles from
[the fetch script](../scripts/fetch-released-client-assets.sh):

```bash
./scripts/fetch-released-client-assets.sh .tmp/released-clients v20.4.0 v19.1.0 v19.0.1 v18.14.0

# v19.1.0 clients against the current build
COMPAT_OLD_ASSETS=$PWD/.tmp/released-clients/v19.1.0 npm run e2e:supersync:file \
  e2e/tests/sync/supersync-reorder-conflict-wedge.spec.ts \
  e2e/tests/sync/supersync-issue-provider-reorder-conflict.spec.ts -- --grep "@supersync released"

# Nested subtasks: the job also runs this one with v20.4.0 and v18.14.0
COMPAT_OLD_ASSETS=$PWD/.tmp/released-clients/v18.14.0 npm run e2e:supersync:file \
  e2e/tests/sync/supersync-nested-subtasks-released-client.spec.ts

# v18.14.0 -> v19.0.1 upgrade (#9962); needs SuperSync already running on 1901, e.g.
#   docker compose -f docker-compose.yaml -f docker-compose.supersync.yaml up -d --build supersync && ./scripts/wait-for-supersync.sh
COMPAT_OLD_ASSETS=$PWD/.tmp/released-clients/v18.14.0 \
  COMPAT_NEW_ASSETS=$PWD/.tmp/released-clients/v19.0.1 \
  SUPERSYNC_E2E_URL=http://127.0.0.1:1901 \
  npx playwright test --config e2e/playwright.compatibility.config.ts
```

### Performance Benchmark

[`e2e/performance/`](performance/) measures how interactions slow down as an
account grows. It runs against the production web build (`dist/browser`) and is
never collected by `npm run e2e`. It reports numbers and never asserts on them:
the run fails only when setup, validation or an endpoint fails.

```bash
npm run perf        # production build + full run (about 2 minutes locally, measured 2026-10)
npm run perf:run    # reuse the existing dist/browser build
PERF_PROFILES=baseline,long-list PERF_SCENARIOS=add-task PERF_SAMPLES=3 npm run perf:run
```

Results go to `.tmp/perf/results.json` (raw samples and environment) and
`.tmp/perf/summary.md`. The [Performance Benchmark workflow](../.github/workflows/performance-benchmark.yml)
runs on manual dispatch (with the same filters) and once a week on master. It
uploads both files and adds the table to the job summary.

- **Profiles** ([dataset.ts](performance/dataset.ts)): `baseline` (1,000 tasks, 50 in the
  focus project, 10 projects), `large-account` (10,000 tasks) and `long-list` (900 in
  the focus project). Each changes one dimension. All tasks are open standalone tasks;
  settings are the build's defaults.
- **Setup:** each profile is imported once through the backup UI. It is validated by
  the per-project task counts in the side nav, before and after a reload, and fails on
  a data repair or page error. It is then saved with
  `storageState({ indexedDB: true })`. Every sample starts a fresh browser context
  from that state. Service workers are blocked.
- **Scenarios:** `reload` (navigation start of a reload with a warm HTTP cache, until
  the focus project's first rows are rendered), `switch-project` (click on the
  focus project in the side nav, until its rows are rendered and the previous rows
  are gone) and `add-task` (Enter in the filled add-task bar, until the new row is
  rendered).
- **Metric:** a DOM response latency proxy, measured in the page from the input
  event's `timeStamp` to the first task after the next animation frame once the
  endpoint holds. It is not INP or paint time. `switch-project` includes the
  `warpRoute` animation, so a small slowdown there partly hides behind it.
- **Reading results:** one discarded warm-up and `PERF_SAMPLES` (default 5) samples
  per cell, with profile order rotated per repetition. Compare the `× baseline`
  ratios within one run. Milliseconds from different machines, browser versions or
  `harnessVersion`/`datasetVersion` are not comparable.
- **Checking the harness:** `PERF_INJECT_DELAY_MS=100` busy-waits in the input
  handler, so every interaction should rise by about 100 ms.

Out of scope: native Electron/mobile, sync, archives, long operation logs,
memory, and scrolling. A pull-request comparison or regression gate needs
calibration of runner noise first.

---

## Test Structure

### Directory Layout

```
e2e/
├── constants/          # Shared selectors and constants
│   └── selectors.ts    # Centralized CSS selectors
├── fixtures/           # Test fixtures and setup
│   └── test.fixture.ts # Custom test fixtures with page objects
├── helpers/            # Test helper functions
│   └── plugin-test.helpers.ts
├── pages/              # Page Object Models
│   ├── base.page.ts    # Base page with common methods
│   ├── work-view.page.ts
│   ├── project.page.ts
│   ├── task.page.ts
│   ├── settings.page.ts
│   ├── dialog.page.ts
│   ├── planner.page.ts
│   ├── side-nav.page.ts
│   ├── sync.page.ts
│   ├── tag.page.ts
│   └── note.page.ts
├── tests/              # Test specifications
│   ├── task-basic/
│   ├── project/
│   ├── planner/
│   └── ...
├── utils/              # Utility functions
│   ├── waits.ts        # Wait helpers
│   └── sync-helpers.ts
├── playwright.config.ts
└── global-setup.ts
```

---

## Page Objects

Page Objects encapsulate interactions with specific pages or components. All page objects extend `BasePage` and receive a `page` and optional `testPrefix`.

### Available Page Objects

#### 1. **BasePage** (`base.page.ts`)

Base class for all page objects. Provides common functionality:

```typescript
class BasePage {
  async addTask(taskName: string): Promise<void>;
  // Adds a task with automatic test prefix
}
```

**Example:**

```typescript
await workViewPage.addTask('My Task');
// Creates task with name "W0-P0-My Task" (prefixed for isolation)
```

#### 2. **WorkViewPage** (`work-view.page.ts`)

Interactions with the main work view:

```typescript
class WorkViewPage extends BasePage {
  async waitForTaskList(): Promise<void>;
  async addSubTask(task: Locator, subTaskName: string): Promise<void>;
}
```

**Example:**

```typescript
await workViewPage.waitForTaskList();
await workViewPage.addTask('Parent Task');
const task = page.locator('task').first();
await workViewPage.addSubTask(task, 'Child Task');
```

#### 3. **TaskPage** (`task.page.ts`)

Task-specific operations:

```typescript
class TaskPage extends BasePage {
  getTask(index: number): Locator;
  getTaskByText(text: string): Locator;
  async markTaskAsDone(task: Locator): Promise<void>;
  async editTaskTitle(task: Locator, newTitle: string): Promise<void>;
  async openTaskDetail(task: Locator): Promise<void>;
  async getTaskCount(): Promise<number>;
  async isTaskDone(task: Locator): Promise<boolean>;
  getDoneTasks(): Locator;
  getUndoneTasks(): Locator;
  async waitForTaskWithText(text: string): Promise<Locator>;
  async taskHasTag(task: Locator, tagName: string): Promise<boolean>;
}
```

**Example:**

```typescript
const task = taskPage.getTask(1); // First task
await taskPage.markTaskAsDone(task);
await expect(taskPage.getDoneTasks()).toHaveCount(1);
```

#### 4. **ProjectPage** (`project.page.ts`)

Project management:

```typescript
class ProjectPage extends BasePage {
  async createProject(projectName: string): Promise<void>;
  async navigateToProjectByName(projectName: string): Promise<void>;
  async createAndGoToTestProject(): Promise<void>;
  async addNote(noteContent: string): Promise<void>;
  async archiveDoneTasks(): Promise<void>;
}
```

**Example:**

```typescript
await projectPage.createProject('My Project');
await projectPage.navigateToProjectByName('My Project');
await projectPage.addNote('Project notes here');
```

#### 5. **SettingsPage** (`settings.page.ts`)

Settings and configuration:

```typescript
class SettingsPage extends BasePage {
  async navigateToSettings(): Promise<void>;
  async expandSection(sectionSelector: string): Promise<void>;
  async scrollToSection(sectionSelector: string): Promise<void>;
  async isOnSettingsPage(): Promise<boolean>;
  async navigateBackToWorkView(): Promise<void>;
}
```

**Example:**

```typescript
await settingsPage.navigateToSettings();
expect(await settingsPage.isOnSettingsPage()).toBeTruthy();
```

Plugin management lives in `helpers/plugin-test.helpers.ts`
(`waitForPluginManagementInit`, `enablePluginWithVerification`,
`disablePluginWithVerification`, `waitForPluginInMenu`).

#### 6. **DialogPage** (`dialog.page.ts`)

Dialog and modal interactions:

```typescript
class DialogPage extends BasePage {
  async waitForDialog(): Promise<Locator>;
  async waitForDialogToClose(): Promise<void>;
  async clickDialogButton(buttonText: string): Promise<void>;
  async clickSaveButton(): Promise<void>;
  async fillDialogInput(selector: string, value: string): Promise<void>;
  async fillMarkdownDialog(content: string): Promise<void>;
  async saveMarkdownDialog(): Promise<void>;
  async editDateTime(dateValue?: string, timeValue?: string): Promise<void>;
}
```

**Example:**

```typescript
await dialogPage.waitForDialog();
await dialogPage.fillDialogInput('input[name="title"]', 'New Title');
await dialogPage.clickSaveButton();
await dialogPage.waitForDialogToClose();
```

---

## Common Patterns

### Pattern 1: Basic Task CRUD

```typescript
test('should create and edit task', async ({ page, workViewPage, taskPage }) => {
  await workViewPage.waitForTaskList();

  // Create
  await workViewPage.addTask('Test Task');
  await expect(taskPage.getAllTasks()).toHaveCount(1);

  // Edit
  const task = taskPage.getTask(1);
  await taskPage.editTaskTitle(task, 'Updated Task');
  await expect(taskPage.getTaskTitle(task)).toContainText('Updated Task');

  // Mark as done
  await taskPage.markTaskAsDone(task);
  await expect(taskPage.getDoneTasks()).toHaveCount(1);
});
```

### Pattern 2: Project Workflow

```typescript
test('should create project and add tasks', async ({ projectPage, workViewPage }) => {
  await projectPage.createAndGoToTestProject();
  await workViewPage.addTask('Project Task 1');
  await workViewPage.addTask('Project Task 2');
  await expect(page.locator('task')).toHaveCount(2);
});
```

### Pattern 3: Settings Configuration

```typescript
test('should enable plugin', async ({ page }) => {
  expect(await waitForPluginManagementInit(page)).toBe(true);
  expect(await enablePluginWithVerification(page, 'My Plugin')).toBe(true);
  expect(await waitForPluginInMenu(page, 'My Plugin')).toBe(true);
});
```

### Pattern 4: Dialog Interactions

```typescript
test('should edit date in dialog', async ({ taskPage, dialogPage }) => {
  const task = taskPage.getTask(1);
  await taskPage.openTaskDetail(task);

  const dateInfo = dialogPage.getDateInfo('Created');
  await dateInfo.click();
  await dialogPage.editDateTime('12/25/2025', undefined);
  await dialogPage.clickSaveButton();
});
```

---

## Selectors

All selectors are centralized in `constants/selectors.ts`. Always use these constants instead of hardcoding selectors in tests.

### Using Selectors

```typescript
import { cssSelectors } from '../constants/selectors';

const { TASK, TASK_TITLE, TASK_DONE_BTN } = cssSelectors;

// In test:
const task = page.locator(TASK).first();
const title = task.locator(TASK_TITLE);
```

### Selector Categories

- **Navigation**: `SIDENAV`, `NAV_ITEM`, `SETTINGS_BTN`
- **Layout**: `ROUTE_WRAPPER`, `BACKDROP`, `PAGE_TITLE`
- **Tasks**: `TASK`, `TASK_TITLE`, `TASK_DONE_BTN`, `SUB_TASK`
- **Add Task**: `ADD_TASK_INPUT`, `ADD_TASK_SUBMIT`
- **Dialogs**: `MAT_DIALOG`, `DIALOG_FULLSCREEN_MARKDOWN`
- **Settings**: `PAGE_SETTINGS`, `PLUGIN_SECTION`, `PLUGIN_MANAGEMENT`
- **Projects**: `PAGE_PROJECT`, `CREATE_PROJECT_BTN`, `WORK_CONTEXT_MENU`

---

## Wait Utilities

Located in `utils/waits.ts`, these utilities help handle Angular's async nature.

### Available Wait Functions

#### `waitForAngularStability(page, timeout?)`

Waits for Angular to finish all async operations.

```typescript
await waitForAngularStability(page);
```

#### `waitForAppReady(page, options?)`

Comprehensive wait for app initialization.

```typescript
await waitForAppReady(page, {
  selector: 'task-list',
  ensureRoute: true,
  routeRegex: /#\/project\/\w+/,
});
```

#### `waitForStatePersistence(page)`

Waits for IndexedDB persistence to complete (important before sync operations).

```typescript
await workViewPage.addTask('Task');
await waitForStatePersistence(page); // Ensure saved to IndexedDB
// Now safe to trigger sync
```

---

## Writing New Tests

### Step 1: Create Test File

```typescript
// e2e/tests/my-feature/my-feature.spec.ts
import { test, expect } from '../../fixtures/test.fixture';

test.describe('My Feature', () => {
  test('should do something', async ({ page, workViewPage, taskPage }) => {
    // Test code here
  });
});
```

### Step 2: Use Page Objects

```typescript
test('my test', async ({ workViewPage, taskPage, dialogPage }) => {
  // Wait for page ready
  await workViewPage.waitForTaskList();

  // Use page objects for interactions
  await workViewPage.addTask('Task 1');
  const task = taskPage.getTask(1);
  await taskPage.markTaskAsDone(task);

  // Assertions
  await expect(taskPage.getDoneTasks()).toHaveCount(1);
});
```

### Step 3: Handle Waits Properly

```typescript
// GOOD: Use Angular stability waits
await workViewPage.addTask('Task');
await waitForAngularStability(page);
await expect(page.locator('task')).toBeVisible();

// BAD: Arbitrary timeouts
await page.waitForTimeout(5000); // Avoid unless necessary
```

### Step 4: Use Selectors from Constants

```typescript
import { cssSelectors } from '../../constants/selectors';

const { TASK, TASK_TITLE } = cssSelectors;
const title = page.locator(TASK).first().locator(TASK_TITLE);
```

---

## Best Practices

### ✅ DO

1. **Use page objects** for all interactions
2. **Use centralized selectors** from `constants/selectors.ts`
3. **Wait for Angular stability** after state changes
4. **Use test prefixes** (automatic via fixtures) for isolation
5. **Test one thing per test** - keep tests focused
6. **Use descriptive test names** - "should create task and mark as done"
7. **Clean up state** - tests should be independent
8. **Use role-based selectors** when possible (accessibility)

```typescript
// GOOD
await page.getByRole('button', { name: 'Save' }).click();

// LESS GOOD
await page.locator('.save-btn').click();
```

### ❌ DON'T

1. **Don't hardcode selectors** - use `cssSelectors`
2. **Don't use arbitrary waits** - use `waitForAngularStability`
3. **Don't share state between tests** - each test should be independent
4. **Don't access DOM directly** - use page objects
5. **Don't skip error handling** - tests should fail clearly
6. **Don't use `any` types** - maintain type safety

### Test Isolation

Each test gets:

- Isolated browser context (clean storage)
- Unique test prefix (`W0-P0-`, `W1-P0-`, etc.)
- Fresh page instance

This ensures tests don't interfere with each other.

### Handling Flakiness

```typescript
// Use waitFor with explicit conditions
await page.waitForFunction(() => document.querySelectorAll('task').length === 3, {
  timeout: 10000,
});

// Use locator assertions (auto-retry)
await expect(page.locator('task')).toHaveCount(3);

// Avoid fixed timeouts
await page.waitForTimeout(1000); // BAD
await waitForAngularStability(page); // GOOD

// Read a list in ONE snapshot. `count()` + `nth(i).innerText()` re-resolves and
// auto-waits per row, so a re-render in between (a sync applying ops, the route
// animation that keeps the leaving view mounted for ~225ms) waits out the whole
// timeout on a row that no longer exists
const count = await titles.count(); // BAD: then titles.nth(i).innerText() per row
const all = await titles.allInnerTexts(); // GOOD

// Wait for the FINAL state of a multi-step update, not for "it exists". Short syntax
// can create the task with the raw title and a default due day first and rewrite both
// in a second action, so "the task exists" or "it has some due day" are both true
// before it is applied
await expect.poll(() => readTaskTitle(page)).toBe('Cleaned title');
```

---

## Troubleshooting

### Test Fails with "Element not found"

1. Check if selector is correct in `constants/selectors.ts`
2. Add wait before interaction: `await waitForAngularStability(page)`
3. Use `await element.waitFor({ state: 'visible' })`
4. Check if element is in a different context (iframe, shadow DOM)

### Test Timeout

1. Increase timeout in specific waitFor calls
2. Check if Angular is stuck - look for pending HTTP requests
3. Use `page.pause()` to debug interactively
4. Check network tab for failed requests

### Flaky Tests

1. Add proper waits: `waitForAngularStability`, `waitForAppReady`
2. Avoid `page.waitForTimeout()` - use condition-based waits
3. Check for race conditions - ensure state is persisted
4. Use `waitForStatePersistence` before operations that depend on saved state

### Debugging

```typescript
// Pause execution and open Playwright Inspector
await page.pause();

// Take screenshot
await page.screenshot({ path: 'debug.png' });

// Console log page content
console.log(await page.content());

// Get element text for debugging
const text = await page.locator('task').first().textContent();
console.log('Task text:', text);
```

### Running Single Test

```bash
# Run specific file
npm run e2e:file tests/task-basic/task-crud.spec.ts

# Run in debug mode
npm run e2e:debug

# Run in headed mode to see browser
npm run e2e:headed
```

---

## Examples

### Example 1: Full Task CRUD Test

```typescript
import { test, expect } from '../../fixtures/test.fixture';

test.describe('Task CRUD', () => {
  test('should create, edit, and delete tasks', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();

    // Create
    await workViewPage.addTask('Task 1');
    await workViewPage.addTask('Task 2');
    await expect(taskPage.getAllTasks()).toHaveCount(2);

    // Edit
    const firstTask = taskPage.getTask(1);
    await taskPage.editTaskTitle(firstTask, 'Updated Task');
    await expect(taskPage.getTaskTitle(firstTask)).toContainText('Updated Task');

    // Mark as done
    await taskPage.markTaskAsDone(firstTask);
    await expect(taskPage.getDoneTasks()).toHaveCount(1);
    await expect(taskPage.getUndoneTasks()).toHaveCount(1);
  });
});
```

### Example 2: Project Workflow

```typescript
test('should create project with tasks', async ({
  projectPage,
  workViewPage,
  taskPage,
}) => {
  await projectPage.createAndGoToTestProject();

  await workViewPage.addTask('Project Task');
  await projectPage.addNote('Important notes');

  const task = taskPage.getTask(1);
  await taskPage.markTaskAsDone(task);

  await projectPage.archiveDoneTasks();
  await expect(taskPage.getUndoneTasks()).toHaveCount(0);
});
```

### Example 3: Settings Test

```typescript
test('should configure plugin', async ({ settingsPage, page }) => {
  expect(await waitForPluginManagementInit(page)).toBe(true);
  expect(await enablePluginWithVerification(page, 'Test Plugin')).toBe(true);

  await settingsPage.navigateBackToWorkView();
  await expect(page).toHaveURL(/tag\/TODAY/);
});
```

---

## Getting Help

- Check existing tests in `e2e/tests/` for examples
- Review page objects in `e2e/pages/` for available methods
- Look at `constants/selectors.ts` for available selectors
- Use Playwright Inspector (`npm run e2e:debug`) for debugging
- Check Playwright docs: https://playwright.dev/

---

## Summary Checklist

When writing a new test:

- [ ] Create test file in appropriate `tests/` subdirectory
- [ ] Import `test` and `expect` from `fixtures/test.fixture.ts`
- [ ] Use page objects for all interactions
- [ ] Use selectors from `constants/selectors.ts`
- [ ] Add proper waits (`waitForAngularStability`, etc.)
- [ ] Use descriptive test names
- [ ] Ensure test is isolated (no shared state)
- [ ] Run test locally before committing
- [ ] Test passes consistently (run 3+ times)
