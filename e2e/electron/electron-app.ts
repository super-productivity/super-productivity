import { _electron, expect, test, ElectronApplication, Page } from '@playwright/test';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Shared by the Playwright `_electron` specs in this folder. They launch the
// repository's built app (production renderer + compiled main process).

export interface Backup {
  data: {
    task: {
      ids: string[];
      entities: Record<
        string,
        { timeSpent: number; timeSpentOnDay: Record<string, number> }
      >;
    };
  };
}

/** Exports the app's data through Settings > Import/Export and parses it. */
export const exportBackup = async (
  app: ElectronApplication,
  page: Page,
  directory: string,
): Promise<Backup> => {
  await page.evaluate(() => (location.hash = '/config'));
  await page
    .locator('mat-tab-header [role=tab]')
    .filter({ hasText: 'cloud_sync' })
    .click();
  const section = page.locator('collapsible').filter({ hasText: 'Import/Export' });
  const exportButton = section.getByRole('button', { name: 'Export Data', exact: true });
  if (!(await exportButton.isVisible())) {
    await section.locator('.collapsible-header').click();
  }
  const file = path.join(directory, `export-${Date.now()}.json`);
  await app.evaluate(({ session }, target) => {
    session.defaultSession.once('will-download', (_event, item) =>
      item.setSavePath(target),
    );
  }, file);
  await exportButton.click();
  await expect
    .poll(() =>
      readFile(file, 'utf8')
        .then(JSON.parse)
        .catch(() => null),
    )
    .not.toBeNull();
  return JSON.parse(await readFile(file, 'utf8')) as Backup;
};

export interface ElectronSession {
  /** The running app. Throws when none is running. */
  readonly app: ElectronApplication;
  /** Launches the app on this session's profile and returns its window. */
  launch(): Promise<Page>;
  /** Quits through the app's own quit path and waits for the process to exit. */
  quit(): Promise<void>;
  /** Keeps the logs as test output, stops a running app and deletes the directory. */
  dispose(): Promise<void>;
}

/**
 * Runs the app with a profile in `directory`. Relaunching reuses the profile,
 * so data written before a quit is what the next launch reads.
 */
export const createElectronSession = (directory: string): ElectronSession => {
  const profile = path.join(directory, 'profile');
  let app: ElectronApplication | undefined;
  let latestPage: Page | undefined;
  // Renderer-side output never reaches the Playwright report; keep it so a
  // CI-only failure says what the app showed when the assertion failed.
  const rendererLog: string[] = [];

  const launch = async (): Promise<Page> => {
    app = await _electron.launch({
      executablePath: process.env.ELECTRON_PATH,
      args: [
        path.resolve(__dirname, '../..'),
        `--user-data-dir=${profile}`,
        '--no-sandbox',
        '--disable-gpu',
        '--disable-software-rasterizer',
        '--ozone-platform=x11',
      ],
      env: { ...process.env, NODE_ENV: 'PROD', LIBGL_ALWAYS_SOFTWARE: '1' },
    });
    const page = await app.firstWindow();
    latestPage = page;
    page.on('console', (message) =>
      rendererLog.push(`[${message.type()}] ${message.text()}`),
    );
    page.on('pageerror', (error) => rendererLog.push(`[pageerror] ${error.message}`));
    page.on('dialog', (dialog) => void dialog.accept());
    return page;
  };

  const quit = async (): Promise<void> => {
    if (!app) throw new Error('The app is not running');
    const closingApp = app;
    const electronProcess = closingApp.process();
    // Wait for the process itself, not Playwright's "close": that one fires only
    // after every stdio pipe inherited by a child process closes.
    const exited = new Promise<void>((resolve) => {
      if (electronProcess.exitCode !== null) {
        resolve();
        return;
      }
      electronProcess.once('exit', () => resolve());
    });
    await closingApp.evaluate(({ app: electronApp }) => {
      setTimeout(() => electronApp.quit(), 0);
    });
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15_000))]);
    expect(
      electronProcess.exitCode,
      'the app did not finish quitting; killing it here would hide tracked time lost in the quit flush',
    ).not.toBeNull();
    // A child that outlived the app keeps the inherited pipes open, so drop our
    // ends before asking Playwright to release the app.
    electronProcess.stdout?.destroy();
    electronProcess.stderr?.destroy();
    const released = await Promise.race([
      closingApp.close().then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000)),
    ]);
    expect(released, 'Playwright did not release the app after it quit').toBe(true);
    app = undefined;
  };

  const dispose = async (): Promise<void> => {
    // The main process logs which before-close holds it waits for, and the
    // profile is about to be deleted. Keep the log for the artifact; it cannot
    // be gated on testInfo.status, which still reads "passed" while an error is
    // unwinding.
    const logCopy = test.info().outputPath('electron-main.log');
    await mkdir(path.dirname(logCopy), { recursive: true }).catch(() => {});
    await copyFile(path.join(profile, 'logs', 'main.log'), logCopy).catch(() => {});
    const pageAtEnd = latestPage;
    if (pageAtEnd) {
      const pageState = await Promise.race([
        pageAtEnd
          .evaluate(() => ({
            url: location.href,
            tasks: document.querySelectorAll('task').length,
            body: (document.body.innerText || '').slice(0, 2_000),
          }))
          .catch((error: unknown) => ({ error: String(error) })),
        new Promise((resolve) =>
          setTimeout(() => resolve({ error: 'timed out' }), 5_000),
        ),
      ]);
      rendererLog.push(
        '--- page state at the end ---',
        JSON.stringify(pageState, null, 2),
      );
    }
    await writeFile(
      path.join(path.dirname(logCopy), 'renderer.log'),
      rendererLog.join('\n'),
    ).catch(() => {});
    if (app) {
      const electronProcess = app.process();
      const closed = app.waitForEvent('close').catch(() => {});
      // A wedged main process never answers, so bound the exit request too.
      await Promise.race([
        app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5_000))]);
      if (electronProcess.exitCode === null) {
        electronProcess.kill('SIGKILL');
      }
      app = undefined;
    }
    // Electron's child processes can still write to the profile after the main
    // process exits; retry like e2e/electron/packaged-app-smoke.cjs does.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };

  return {
    get app(): ElectronApplication {
      if (!app) throw new Error('The app is not running');
      return app;
    },
    launch,
    quit,
    dispose,
  };
};

/**
 * Marks onboarding as done on a fresh profile and reloads into the work view.
 * `beforeReload` runs once the flags are set.
 */
export const skipOnboardingAndReload = async (
  page: Page,
  beforeReload?: () => Promise<void>,
): Promise<void> => {
  // `firstWindow()` can hand back the window's initial empty document; wait for
  // the loaded page before touching it, or the evaluate races the navigation
  // and dies with "Execution context was destroyed".
  await page.waitForURL(/(index\.html|^https?:\/\/)/);
  await page.waitForLoadState('domcontentloaded');
  await page.evaluate(() => {
    for (const key of [
      'SUP_ONBOARDING_PRESET_DONE',
      'SUP_ONBOARDING_HINTS_DONE',
      'SUP_IS_SHOW_TOUR',
      'SUP_EXAMPLE_TASKS_CREATED',
    ]) {
      localStorage.setItem(key, 'true');
    }
  });
  await beforeReload?.();
  await page.reload();
  await page.locator('task-list').first().waitFor();
  await expect(page.locator('.loading-full-page-wrapper')).not.toBeVisible();
};

/** Adds the profile's only task through the add-task bar and returns its id. */
export const addTask = async (page: Page, title: string): Promise<string> => {
  const input = page.locator('add-task-bar.global .main-input');
  if (!(await input.isVisible())) await page.locator('.tour-addBtn').click();
  await input.fill(title);
  await page.locator('.e2e-add-task-submit').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('task')).toHaveCount(1);
  // Take the id from the row the test just created. `backup.data.task.ids[0]`
  // is not necessarily that task: on a clean install the app can add its own
  // sample tasks before the first reload, and the store order is not the list
  // order, which made the imported row unfindable on the slower CI runner.
  const id = await page.locator('task').first().getAttribute('data-task-id');
  expect(id, 'the created task row has no id').not.toBeNull();
  return id as string;
};

/** Starts time tracking on a task row in the current view. */
export const startTracking = async (page: Page, id: string): Promise<void> => {
  const task = page.locator(`[data-task-id="${id}"]`);
  await task.hover();
  await task.locator('.start-task-btn').click();
  await expect(task).toHaveClass(/isCurrent/);
};
