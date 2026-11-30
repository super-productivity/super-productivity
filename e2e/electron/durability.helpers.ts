import { _electron, ElectronApplication, expect, Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Use buildFrontend:dev --base-href ./ + electron:build. Angular's existing development debug
// API gives these scheduling tests the REAL singleton services, not fake stores
// or flush implementations. No test hooks are added to the shipped frontend.
export const servicesScript = `(() => {
  const component = window.ng.getComponent(document.querySelector('app-root'));
  component._startupService._updateCheckService.init();
  const injector = component._startupService._injector;
  const get = (name) => {
    for (let current = injector; current; current = current.parent) {
      for (const token of current.records?.keys() || []) {
        if (token.name?.replace(/^_/, '').replace(/\\d+$/, '') === name) return injector.get(token);
      }
    }
    throw new Error('Real service not instantiated: ' + name);
  };
  return { get };
})()`;

export interface Backup {
  data: {
    task: { entities: Record<string, { title: string }> };
    simpleCounter: {
      entities: Record<string, { title: string; countOnDay: Record<string, number> }>;
    };
  };
}

export const launchDurabilityApp = async (): Promise<{
  launch: () => Promise<Page>;
  invoke: (channel: string) => Promise<void>;
  current: () => ElectronApplication;
  releaseExited: () => Promise<void>;
  cleanup: () => Promise<void>;
  directory: string;
}> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'sp-update-durability-'));
  const bootstrap = path.join(directory, 'app');
  const root = path.resolve(__dirname, '../..');
  await mkdir(bootstrap);
  await writeFile(
    path.join(bootstrap, 'package.json'),
    JSON.stringify({
      name: 'durability-test',
      version: '20.2.0',
      main: 'main.cjs',
      desktopUpdateBuild: 0,
    }),
  );
  await writeFile(
    path.join(bootstrap, 'main.cjs'),
    `
const { app, ipcMain, BrowserWindow, dialog } = require('electron');
const handlers = new Map();
const handle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => { handlers.set(channel, handler); handle(channel, handler); };
app.durabilityInvoke = async (channel) => {
  const sender = require(${JSON.stringify(path.join(root, 'electron/main-window.js'))}).getWin().webContents;
  return handlers.get(channel)({ sender, senderFrame: sender.mainFrame });
};
app.durabilityAcks = [];
ipcMain.on('BEFORE_CLOSE_DONE', (_event, payload) => app.durabilityAcks.push(payload));
dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
// Test-only release/capability substitution, not OS ownership or signature proof.
// Keep desktopUpdateBuild ZERO; do not enable production capability exposure.
require(${JSON.stringify(path.join(root, 'electron/update-eligibility.js'))}).getUpdateCapability = () => 'self-install';
const { DesktopUpdateEngine } = require(${JSON.stringify(path.join(root, 'electron/desktop-update-engine.js'))});
DesktopUpdateEngine.prototype.check = async () => ({ tag_name: 'v99.0.0' });
DesktopUpdateEngine.prototype.download = async () => {};
DesktopUpdateEngine.prototype.install = () => { require('node:fs').writeFileSync(${JSON.stringify(path.join(directory, 'handoff'))}, 'synthetic'); setTimeout(() => app.exit(0), 0); };
app.setAppLogsPath(${JSON.stringify(path.join(directory, 'logs'))});
require(${JSON.stringify(path.join(root, 'electron/main.js'))});
`,
  );
  let app: ElectronApplication | undefined;
  let child: ReturnType<ElectronApplication['process']> | undefined;
  const logs: string[] = [];
  const releaseExited = async (): Promise<void> => {
    child?.stdout?.destroy();
    child?.stderr?.destroy();
    await app!.close().catch(() => {});
    app = undefined;
  };
  return {
    directory,
    current: () => app!,
    launch: async () => {
      app = await _electron.launch({
        executablePath: process.env.ELECTRON_PATH,
        args: [
          bootstrap,
          `--user-data-dir=${path.join(directory, 'profile')}`,
          '--no-sandbox',
          '--disable-gpu',
        ],
        env: { ...process.env, NODE_ENV: 'PROD' },
      });
      child = app.process();
      child.stderr?.on('data', (data) => logs.push(String(data)));
      const page = await app.firstWindow();
      page.on('console', (message) => logs.push(message.text()));
      page.on('pageerror', (error) => logs.push(error.message));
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
      await page.waitForFunction(() => '__e2eTestHelpers' in window);
      return page;
    },
    invoke: async (channel) => {
      await app!.evaluate(async ({ app: electronApp }, name) => {
        await (
          electronApp as unknown as {
            durabilityInvoke: (name: string) => Promise<unknown>;
          }
        ).durabilityInvoke(name);
      }, channel);
    },
    releaseExited,
    cleanup: async () => {
      await writeFile(path.join(directory, 'renderer.log'), logs.join('\n'));
      // Retain evidence in Playwright's output, not the disposable profile.
      const { test } = await import('@playwright/test');
      await writeFile(test.info().outputPath('durability-renderer.log'), logs.join('\n'));
      if (app) {
        await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {});
        await releaseExited();
      }
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    },
  };
};

export const exportBackup = async (
  app: ElectronApplication,
  page: Page,
  directory: string,
): Promise<Backup> => {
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
  const file = path.join(directory, `backup-${Date.now()}.json`);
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
  return JSON.parse(await readFile(file, 'utf8')) as Backup;
};

export const readyUpdate = async (
  harness: Awaited<ReturnType<typeof launchDurabilityApp>>,
): Promise<void> => {
  await harness.invoke('DESKTOP_UPDATE_CHECK');
  await harness.invoke('DESKTOP_UPDATE_DOWNLOAD');
};
