/** Devices with released versions of the app and with field sync, as a person uses them. */
import { copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
import { ImportPage } from '../pages/import.page';
import { SuperSyncPage } from '../pages/supersync.page';
import { SyncPage } from '../pages/sync.page';
import { TaskPage } from '../pages/task.page';
import { WorkViewPage } from '../pages/work-view.page';
import { createSyncFolder, WEBDAV_CONFIG_TEMPLATE } from '../utils/sync-helpers';
import { createTestUser, getSuperSyncConfig } from '../utils/supersync-helpers';
import { waitForAppReady } from '../utils/waits';

export const PASSWORD = 'an invented password';
const ROOT = path.join(__dirname, '../..');

export interface Device {
  context: BrowserContext;
  page: Page;
  workView: WorkViewPage;
  tasks: TaskPage;
  said: string[];
}

export const open = async (browser: Browser, url: string): Promise<Device> => {
  const context = await browser.newContext({
    baseURL: url,
    serviceWorkers: 'block',
    acceptDownloads: true,
    userAgent: 'PLAYWRIGHT',
  });
  await context.addCookies([{ name: 'compat-release', value: 'old', url }]);
  const page = await context.newPage();
  await page.addInitScript(() => {
    for (const key of [
      'SUP_ONBOARDING_PRESET_DONE',
      'SUP_ONBOARDING_HINTS_DONE',
      'SUP_IS_SHOW_TOUR',
      'SUP_EXAMPLE_TASKS_CREATED',
    ])
      localStorage.setItem(key, 'true');
  });
  const said: string[] = [];
  page.on('dialog', async (d) => {
    said.push(`${d.type()}: ${d.message().slice(0, 200)}`);
    await d.accept().catch(() => undefined);
  });
  await page.goto('/');
  await waitForAppReady(page);
  return {
    context,
    page,
    workView: new WorkViewPage(page),
    tasks: new TaskPage(page),
    said,
  };
};

export const putIn = async ({ page }: Device, file: string): Promise<void> => {
  const imports = new ImportPage(page);
  await imports.navigateToImportPage();
  await imports.fileInput.setInputFiles(file);
  // It asks about encryption, or whether an old format shall be converted.
  for (let i = 0; i < 40; i++) {
    const button = page
      .locator(
        'mat-dialog-container button[color="warn"], mat-dialog-container button[color="primary"]',
      )
      .last();
    if (await button.isVisible().catch(() => false))
      await button.click({ timeout: 2000 }).catch(() => undefined);
    // Afterwards the app opens today's list.
    if (/tag\/TODAY|active/.test(page.url()) && i > 3) break;
    await page.waitForTimeout(500);
  }
  await page.goto('/#/tag/TODAY/tasks');
  await waitForAppReady(page);
};

export const takeOut = async ({ page }: Device, file: string): Promise<void> => {
  const imports = new ImportPage(page);
  await imports.navigateToImportPage();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    imports.exportBackupBtn.first().click(),
  ]);
  copyFileSync(await download.path(), file);
  await page.goto('/#/tag/TODAY/tasks');
  await waitForAppReady(page);
};

/**
 * Clicks the button and waits until nothing turns any more. The page objects belong to the
 * newest version and look for a check mark that older ones don't have or soon take away. What
 * has arrived is checked by its content.
 */
export const syncNow = async (page: Page): Promise<void> => {
  const button = page.locator('button.sync-btn').first();
  await button.click({ timeout: 15_000 });
  await page.waitForTimeout(1200);
  await expect(button.locator('mat-icon.spin, .spin')).toHaveCount(0, {
    timeout: 60_000,
  });
  await expect(button.locator('mat-icon', { hasText: 'sync_problem' })).toHaveCount(0);
  await page.waitForTimeout(500);
};

export interface Account {
  superSync?: Parameters<SuperSyncPage['setupSuperSync']>[0];
  webdav?: Parameters<SyncPage['setupWebdavSync']>[0];
}

/** A device that is signed in: how it syncs, and how to cut it off. */
export interface Synced {
  sync: () => Promise<void>;
  cutOff: () => Promise<unknown>;
}
export const signIn = async (
  { page, context }: Device,
  provider: string,
  account: Account,
  isLater = false,
): Promise<Synced> => {
  if (provider === 'SuperSync') {
    const supersync = new SuperSyncPage(page);
    await supersync.setupSuperSync(account.superSync!).catch((e: Error) => {
      // Signed in, but this version doesn't show the check mark that is waited for.
      if (!e.message.includes('sync-state-ico')) throw e;
    });
    return {
      sync: () => syncNow(page),
      cutOff: () => context.route('**/api/**', (route) => route.abort()),
    };
  }
  const files = new SyncPage(page);
  // The page object waits for a check mark here, too.
  files.waitForSyncReady = () => syncNow(page);
  // A second device can't turn encryption on, it is asked for the password it finds.
  const { isEncryptionEnabled, encryptionPassword, ...plain } = account.webdav!;
  await files.setupWebdavSync(isLater ? plain : account.webdav!);
  if (isLater && isEncryptionEnabled) {
    const question = page.locator('dialog-enter-encryption-password');
    await question.locator('input[type="password"]').first().fill(encryptionPassword!);
    await question.locator('button[mat-flat-button][color="primary"]').click();
    await question.waitFor({ state: 'hidden' });
  }
  await syncNow(page);
  return {
    sync: () => syncNow(page),
    cutOff: () => context.route(`${WEBDAV_CONFIG_TEMPLATE.baseUrl}**`, (r) => r.abort()),
  };
};
interface Hook {
  referee: { get(name: string): Record<string, (...a: unknown[]) => Promise<unknown>> };
  bench: { sync(path: string): Promise<string> };
}
/**
 * Signs in to field sync as the dialog does, through the app's own services: the test build
 * has them at hand (tools/referee/app-hook.ts). The first device sets the password.
 */
export const signInToFieldSync = async (
  { page }: Device,
  { baseUrl, accessToken }: { baseUrl: string; accessToken: string },
  isFirst: boolean,
): Promise<void> => {
  if (process.env.SHOW)
    page.on('console', (m) => console.log('APP', m.text().slice(0, 300)));
  await page.waitForFunction(() => 'referee' in globalThis);
  await page.evaluate(
    async ([url, token, password, first]) => {
      const { referee, bench } = globalThis as unknown as Hook;
      const superSync = first
        ? { baseUrl: url, accessToken: token }
        : {
            baseUrl: url,
            accessToken: token,
            encryptKey: password,
            isEncryptionEnabled: true,
          };
      await referee.get('syncConfig')['updateSettingsFromForm'](
        {
          isEnabled: true,
          syncProvider: 'SuperSync',
          syncInterval: 300_000,
          isManualSyncOnly: false,
          isCompressionEnabled: false,
          isEncryptionEnabled: !first,
          superSync,
        },
        true,
      );
      if (first) await referee.get('encryption')['enableEncryption'](password);
      for (let i = 0; i < 2; i++) {
        const result = await bench.sync('full');
        if (/ERROR/.test(result)) throw new Error(`sync: ${result}`);
      }
    },
    [baseUrl, accessToken, PASSWORD, isFirst] as const,
  );
};
export const makeAccount = async (
  name: string,
  provider: string,
  hasPassword: boolean,
  request: APIRequestContext,
): Promise<Account> => {
  if (provider === 'SuperSync') {
    const config = getSuperSyncConfig(await createTestUser(name));
    return {
      superSync: hasPassword
        ? { ...config, isEncryptionEnabled: true, password: PASSWORD }
        : { ...config, isEncryptionEnabled: false, password: undefined },
      webdav: undefined,
    };
  }
  await createSyncFolder(request, name);
  return {
    superSync: undefined,
    webdav: {
      ...WEBDAV_CONFIG_TEMPLATE,
      syncFolderPath: `/${name}`,
      ...(hasPassword ? { isEncryptionEnabled: true, encryptionPassword: PASSWORD } : {}),
    },
  };
};

export const compare = (before: string, after: string): string => {
  try {
    return execFileSync(
      'node',
      [path.join(ROOT, 'tools/field-sync/own-test/compare-backup.mjs'), before, after],
      { encoding: 'utf8' },
    );
  } catch (e) {
    return (e as { stdout: string }).stdout;
  }
};
export const unexplained = (text: string): string[] =>
  /no known reason:\n([^]*?)\n\n/
    .exec(text)?.[1]
    .split('\n')
    .map((l) => l.trim()) ?? [];
