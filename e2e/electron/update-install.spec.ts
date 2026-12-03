import { _electron, ElectronApplication, expect, Page, test } from '@playwright/test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { installUpdaterProbe } from './updater-plugin-probe';

// Real application, before-close flow, task reducer/effects, storage and restart.
// Release engine, installer and provenance are substituted. Signed platform
// upgrades remain a separate gate: this cannot prove Authenticode/Squirrel trust.
const exportTasks = async (
  app: ElectronApplication,
  page: Page,
  directory: string,
): Promise<Record<string, { title: string; timeSpent: number }>> => {
  await page.evaluate(() => {
    location.hash = '/config';
  });
  await page
    .locator('mat-tab-header [role=tab]')
    .filter({ hasText: 'cloud_sync' })
    .click();
  const section = page.locator('collapsible').filter({ hasText: 'Import/Export' });
  const button = section.getByRole('button', { name: 'Export Data', exact: true });
  if (!(await button.isVisible())) await section.locator('.collapsible-header').click();
  const file = path.join(directory, `export-${Date.now()}.json`);
  await app.evaluate(({ session }, destination) => {
    session.defaultSession.once('will-download', (_event, item) =>
      item.setSavePath(destination),
    );
  }, file);
  await button.click();
  await expect
    .poll(() =>
      readFile(file, 'utf8')
        .then(JSON.parse)
        .catch(() => null),
    )
    .not.toBeNull();
  return JSON.parse(await readFile(file, 'utf8')).data.task.entities;
};

for (const mode of [
  'restart',
  'ordinary-quit',
  'cancel',
  'write-failure',
  'late-native-error',
  'plugin-attack',
] as const) {
  test(`update shutdown: ${mode} preserves local task/time data and installation consent`, async () => {
    test.skip(
      process.platform === 'linux',
      'Self-install excludes Linux; ownership routing has separate tests.',
    );
    const logs: string[] = [];
    const directory = await mkdtemp(path.join(tmpdir(), 'sp-update-install-'));
    const profile = path.join(directory, 'profile');
    const bootstrap = path.join(directory, 'app');
    const root = path.resolve(__dirname, '../..');
    await mkdir(bootstrap);
    await writeFile(
      path.join(bootstrap, 'package.json'),
      JSON.stringify({
        name: 'update-install-test',
        version: '20.2.0',
        main: 'main.cjs',
        desktopUpdateBuild: 1,
      }),
    );
    await writeFile(
      path.join(bootstrap, 'main.cjs'),
      `
const { app, BrowserWindow, net, dialog } = require('electron');
// This disposable updater harness must not claim the normal app's URL handler.
app.setAsDefaultProtocolClient = () => false;
const mode = ${JSON.stringify(mode)};
dialog.showMessageBox = async (...args) => {
  if (mode === 'late-native-error' && args.at(-1).message === 'The update could not finish') return new Promise(() => {});
  return { response: args.at(-1).message === 'Restart to update?' ? 1 : 0, checkboxChecked: false };
};
net.fetch = async () => Response.json({ tag_name: 'v99.0.0' });
const fs = require('node:fs');
// Test-only provenance substitution: the npm Electron runtime is unsigned.
// This exercises no OS signature trust and is NOT a signed-upgrade acceptance test.
const cp = require('node:child_process');
const { promisify } = require('node:util');
const realExec = cp.execFile;
const realExecute = promisify(realExec);
cp.execFile = (...args) => realExec(...args);
cp.execFile[promisify.custom] = async (file, args, options) => {
  if (file === '/usr/bin/codesign') return { stdout: '', stderr: '' };
  if (file.endsWith('reg.exe')) return {
    stdout: args[1].startsWith('HKCU') ? 'InstallLocation    REG_SZ    ' + require('node:path').dirname(app.getPath('exe')) : '',
    stderr: ''
  };
  return realExecute(file, args, options);
};
app.setAppLogsPath(require('node:path').join(__dirname, '../profile/logs'));
Object.defineProperty(app, 'isPackaged', { value: true });
app.isInApplicationsFolder = () => true;
const { autoUpdater } = require(${JSON.stringify(path.join(root, 'node_modules/electron-updater'))});
const info = { version: '99.0.0', files: [], releaseDate: new Date().toISOString() };
const audit = event => fs.appendFileSync(${JSON.stringify(path.join(directory, 'updater-audit.log'))}, event + '\\n');
autoUpdater.checkForUpdates = async () => { audit('check'); return { isUpdateAvailable: true, updateInfo: info }; };
autoUpdater.downloadUpdate = async () => {
  audit('download');
  autoUpdater.emit('update-downloaded', { ...info, downloadedFile: 'synthetic-never-execute' });
  return ['synthetic-never-execute'];
};
autoUpdater.quitAndInstall = () => {
  audit('install');
  fs.writeFileSync(${JSON.stringify(path.join(directory, 'handoff.json'))}, JSON.stringify({ windows: BrowserWindow.getAllWindows().length }));
  if (mode === 'late-native-error') setTimeout(() => autoUpdater.emit('error', new Error('synthetic native failure')), 30);
  else setTimeout(() => app.exit(0), 30);
};
require(${JSON.stringify(path.join(root, 'electron/main.js'))});
`,
    );
    let app: ElectronApplication | undefined;
    let child: ReturnType<ElectronApplication['process']> | undefined;
    const launch = async (): Promise<Page> => {
      app = await _electron.launch({
        executablePath: process.env.ELECTRON_PATH,
        args: [bootstrap, `--user-data-dir=${profile}`, '--no-sandbox', '--disable-gpu'],
        env: { ...process.env, NODE_ENV: 'PROD' },
      });
      child = app.process();
      child.stderr?.on('data', (data) => logs.push(String(data)));
      child.stdout?.on('data', (data) => logs.push(String(data)));
      const page = await app.firstWindow();
      page.on('requestfailed', (request) =>
        logs.push(`FAILED ${request.url()} ${request.failure()?.errorText}`),
      );
      page.on('pageerror', (error) => logs.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') logs.push(message.text());
      });
      page.on('dialog', (dialog) => void dialog.accept());
      await page.waitForURL(/index\.html/);
      await page.waitForLoadState('domcontentloaded');

      await page.evaluate(() => {
        for (const key of [
          'SUP_ONBOARDING_PRESET_DONE',
          'SUP_ONBOARDING_HINTS_DONE',
          'SUP_IS_SHOW_TOUR',
          'SUP_EXAMPLE_TASKS_CREATED',
        ])
          localStorage.setItem(key, 'true');
      });
      await page.goto(new URL('index.html', page.url()).href);
      await page.locator('task-list').first().waitFor();
      await expect(page.locator('.loading-full-page-wrapper')).not.toBeVisible();
      return page;
    };
    try {
      let page = await launch();
      if (mode === 'plugin-attack') {
        await installUpdaterProbe(page);
        const report = await page.evaluate(() =>
          JSON.parse(localStorage.getItem('UPDATER_PLUGIN_PROBE')!),
        );
        const attachment = {
          body: JSON.stringify(report, null, 2),
          contentType: 'application/json',
        };
        await test.info().attach('installed-plugin-probe', attachment);
        expect.soft(report.claimed).toBe(false);
        expect.soft(report.exposed).toEqual([]);
        expect.soft(report.state.isAutomaticCheckEnabled).toBe(false);
        expect.soft(report.state.status).toBe('idle');
        expect
          .soft(
            await readFile(path.join(directory, 'updater-audit.log'), 'utf8').catch(
              () => '',
            ),
          )
          .toBe('');
        await page.evaluate(() => {
          location.hash = '/tag/TODAY/tasks';
        });
      }
      const input = page.locator('add-task-bar.global .main-input');
      if (!(await input.isVisible())) await page.locator('.tour-addBtn').click();
      await input.fill('Synthetic update durability task');
      await page.locator('.e2e-add-task-submit').click();
      await page.keyboard.press('Escape');
      const task = page
        .locator('task')
        .filter({ hasText: 'Synthetic update durability task' });
      await task.hover();
      await task.locator('.start-task-btn').click();
      await expect(task).toHaveClass(/isCurrent/);
      await page.waitForTimeout(1500); // Establish genuine batched tracked time.
      const id = await task.getAttribute('data-task-id');
      expect(id).not.toBeNull();
      const before = await exportTasks(app!, page, directory);
      let minimumTime = before[id!].timeSpent;
      expect(
        (await page.evaluate(() => window.ea.getDesktopUpdateState())).capability,
      ).toBe('self-install');
      await page.getByRole('link', { name: 'Check for updates', exact: true }).click();
      // Exercise trusted UI, never publish a production test capability.
      if (
        (await page.evaluate(() => window.ea.getDesktopUpdateState())).status !== 'ready'
      )
        await page
          .locator('banner')
          .getByRole('button', { name: 'Download', exact: true })
          .click();
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.ea.getDesktopUpdateState().then((state) => state.status),
          ),
        )
        .toBe('ready');
      if (mode === 'cancel')
        await page.evaluate(() =>
          window.ea.scheduleRegisterBeforeClose('UPDATE_TEST_HOLD'),
        );
      if (mode === 'write-failure' || mode === 'plugin-attack') {
        await page.evaluate(() => {
          for (const method of ['add', 'put'] as const) {
            const original = IDBObjectStore.prototype[method];
            IDBObjectStore.prototype[method] = function (
              value: unknown,
              key?: IDBValidKey,
            ): IDBRequest<IDBValidKey> {
              if (this.name === 'ops') {
                localStorage.setItem('TEST_UPDATE_WRITE_FAILURE', 'true');
                throw new DOMException('Synthetic updater write failure', 'UnknownError');
              }
              return original.call(this, value, key);
            };
          }
          location.hash = '/tag/TODAY/tasks';
        });
        if (!(await input.isVisible())) await page.locator('.tour-addBtn').click();
        await input.fill('Synthetic unsaved task');
        await page.locator('.e2e-add-task-submit').click();
        await page.keyboard.press('Escape');
        await expect
          .poll(() =>
            page.evaluate(() => localStorage.getItem('TEST_UPDATE_WRITE_FAILURE')),
          )
          .toBe('true');
        await page.waitForTimeout(200); // Let the real persist effect mark its failed write.
      }
      if (mode === 'ordinary-quit') {
        await app!.evaluate(({ app: electronApp }) => {
          setTimeout(() => electronApp.quit(), 0);
        });
      } else {
        await page
          .locator('banner')
          .getByRole('button', { name: 'Restart to update', exact: true })
          .click();
        if (mode === 'cancel') {
          await expect
            .poll(() =>
              page.evaluate(() =>
                window.ea.getDesktopUpdateState().then((state) => state.status),
              ),
            )
            .toBe('preparingInstall');
          await page
            .locator('banner')
            .getByRole('button', { name: 'Cancel', exact: true })
            .click();
        }
        if (mode === 'cancel' || mode === 'write-failure' || mode === 'plugin-attack') {
          await expect
            .poll(() =>
              page.evaluate(() =>
                window.ea.getDesktopUpdateState().then((state) => state.status),
              ),
            )
            .toBe('ready');
          await page.waitForTimeout(300);
          expect(
            await readFile(path.join(directory, 'handoff.json'), 'utf8').catch(
              () => null,
            ),
          ).toBeNull();
          expect(page.isClosed()).toBe(false);
          expect(child!.exitCode).toBeNull();
          if (mode === 'write-failure' || mode === 'plugin-attack') {
            if (mode === 'plugin-attack') {
              const report = await page.evaluate(() =>
                JSON.parse(localStorage.getItem('UPDATER_PLUGIN_PROBE')!),
              );
              expect(report.events).toEqual([]);
              expect(
                (await page.evaluate(() => window.ea.getDesktopUpdateState()))
                  .isAutomaticCheckEnabled,
              ).toBe(false);
            }
            await expect(
              page.locator('task').filter({ hasText: 'Synthetic unsaved task' }),
            ).toBeVisible();
            return;
          }
          const canceled = await exportTasks(app!, page, directory);
          minimumTime = canceled[id!].timeSpent + 1000;
          await page.evaluate(() => {
            window.ea.unscheduleRegisterBeforeClose('UPDATE_TEST_HOLD');
            window.ea.on('NOTIFY_ON_CLOSE', (request) => {
              const ids = (request as { ids: string[] }).ids;
              if (ids.includes('SYNC_BEFORE_CLOSE_ID'))
                localStorage.setItem('TEST_UPDATE_NEXT_CLOSE_FLUSH', 'true');
            });
            location.hash = '/tag/TODAY/tasks';
          });
          const resumed = page.locator(`[data-task-id="${id}"]`);
          if (!(await resumed.getAttribute('class'))?.includes('isCurrent')) {
            await resumed.hover();
            await resumed.locator('.start-task-btn').click();
          }
          await expect(resumed).toHaveClass(/isCurrent/);
          // Two tracking ticks: a single nominal 1000ms tick can be a few
          // milliseconds short. Keep the persistence threshold, not that race.
          await page.waitForTimeout(2500);
          await app!.evaluate(({ app: electronApp }) => {
            setTimeout(() => electronApp.quit(), 0);
          });
        } else {
          await expect
            .poll(() =>
              readFile(path.join(directory, 'handoff.json'), 'utf8')
                .then(JSON.parse)
                .catch(() => null),
            )
            .not.toBeNull();
          expect(
            JSON.parse(await readFile(path.join(directory, 'handoff.json'), 'utf8'))
              .windows,
          ).toBe(0);
          if (mode === 'late-native-error') {
            await new Promise((resolve) => setTimeout(resolve, 2500)); // Beyond the old forced-exit timeout.
            expect(child!.exitCode).toBeNull();
            expect(
              await app!.evaluate(({ app: electronApp, BrowserWindow }) => {
                electronApp.emit('activate');
                electronApp.quit(); // Ordinary quit must not authorize a native pending handoff.
                return BrowserWindow.getAllWindows().length;
              }),
            ).toBe(0);
            expect(child!.exitCode).toBeNull();
            await app!.evaluate(({ app: electronApp, autoUpdater: native }) => {
              setTimeout(() => {
                native.emit('before-quit-for-update');
                electronApp.quit();
              }, 0);
            });
          }
        }
      }
      await expect.poll(() => child!.exitCode).not.toBeNull();
      child!.stdout?.destroy();
      child!.stderr?.destroy();
      await app!.close().catch(() => {});
      app = undefined;
      if (mode === 'ordinary-quit' || mode === 'cancel')
        expect(
          await readFile(path.join(directory, 'handoff.json'), 'utf8').catch(() => null),
        ).toBeNull();
      page = await launch();
      expect((await page.evaluate(() => window.ea.getDesktopUpdateState())).status).toBe(
        'idle',
      );
      if (mode === 'cancel')
        expect(
          await page.evaluate(() => localStorage.getItem('TEST_UPDATE_NEXT_CLOSE_FLUSH')),
        ).toBe('true');
      const after = await exportTasks(app!, page, directory);
      expect(after[id!].title).toBe('Synthetic update durability task');
      expect(after[id!].timeSpent).toBeGreaterThanOrEqual(minimumTime);
      expect(after[id!].timeSpent).toBeGreaterThan(0);
    } finally {
      for (const file of ['handoff.json', 'updater-audit.log']) {
        const body = await readFile(path.join(directory, file)).catch(() => null);
        if (body) await test.info().attach(file, { body, contentType: 'text/plain' });
      }
      await writeFile(test.info().outputPath('update-renderer.log'), logs.join('\n'));
      if (app) {
        await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
        child?.stdout?.destroy();
        child?.stderr?.destroy();
        await app.close().catch(() => {});
      }
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  });
}
