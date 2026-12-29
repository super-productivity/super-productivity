import { _electron, expect, Page, test } from '@playwright/test';
import { mkdirSync } from 'fs';
import { TaskPage } from '../pages/task.page';
import { WorkViewPage } from '../pages/work-view.page';
import { createTestUser, getSuperSyncConfig } from '../utils/supersync-helpers';
import { SuperSyncPage } from '../pages/supersync.page';

/**
 * The app writes a backup on this device half a minute after a change. At the next start it
 * must not take itself for an empty app and put that older data back.
 */
const { OWN_APP_URL = 'http://localhost:4345', OWN_APP = '' } = process.env;

/** Stands in for the Android part of the app: its storage, and nothing else. */
const actAsAndroid = (): void => {
  const android: Record<string, unknown> = {
    saveToDb: (id: string, key: string, value: string) => {
      // Later ones don't get there, as when Android ends the app without telling it.
      if (!localStorage.getItem(`NATIVE_${key}`))
        localStorage.setItem(`NATIVE_${key}`, value);
      setTimeout(() => (android['saveToDbCallback'] as (i: string) => void)(id));
    },
    loadFromDb: (id: string, key: string) => {
      const value = localStorage.getItem(`NATIVE_${key}`) ?? '';
      setTimeout(() =>
        (android['loadFromDbCallback'] as (...a: string[]) => void)(id, key, value),
      );
    },
  };
  (window as unknown as { SUPAndroid: unknown }).SUPAndroid = new Proxy(android, {
    get: (own, name: string) =>
      name in own || name.endsWith('$') ? own[name] : () => undefined,
  });
};
const skipHelp = (): void => {
  for (const key of ['PRESET_DONE', 'HINTS_DONE'])
    localStorage.setItem(`SUP_ONBOARDING_${key}`, 'true');
  localStorage.setItem('SUP_IS_SHOW_TOUR', 'true');
  localStorage.setItem('SUP_EXAMPLE_TASKS_CREATED', 'true');
};
const isUp = (page: Page): Promise<void> =>
  page.locator('task-list, magic-side-nav').first().waitFor({ timeout: 60_000 });

/** Two tasks, with a backup between them. Then a start, where somebody says yes to all. */
const play = async (
  page: Page,
  hasBackup: () => Promise<boolean>,
  restart: () => Promise<Page>,
): Promise<{ asked: string[] }> => {
  const work = new WorkViewPage(page);
  // What is typed in the first moment is only in the backup after the next change.
  await page.waitForTimeout(3000);
  await work.addTask('Before the backup');
  // Half a minute, but if nobody has touched the computer for a minute, every sign of that
  // puts it off, and it comes with the timer of five minutes.
  await expect.poll(hasBackup, { timeout: 330_000 }).toBe(true);
  await work.addTask('After the backup');
  await expect(new TaskPage(page).getTaskByText('After the backup')).toBeVisible();
  await page.waitForTimeout(1000);
  const asked: string[] = [];
  const next = await restart();
  next.on('dialog', (d) => {
    asked.push(d.message());
    void d.accept();
  });
  await next.reload();
  await isUp(next);
  await next.waitForTimeout(6000);
  expect(asked, 'it offers the backup').toEqual([]);
  await expect(next.locator('task', { hasText: 'Before the backup' })).toHaveCount(1);
  await expect(next.locator('task', { hasText: 'After the backup' })).toHaveCount(1);
  return { asked };
};

for (const isSyncing of [false, true])
  test(`Android, ${isSyncing ? 'with' : 'without'} sync: keeps what is newer than its backup`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const context = await browser.newContext({
      baseURL: OWN_APP_URL,
      serviceWorkers: 'block',
    });
    await context.addInitScript(actAsAndroid);
    await context.addInitScript(skipHelp);
    const page = await context.newPage();
    await page.goto(OWN_APP_URL);
    await isUp(page);
    if (isSyncing) {
      const config = getSuperSyncConfig(await createTestUser(`backup-${Date.now()}`));
      const sync = new SuperSyncPage(page);
      await sync.setupSuperSync(config);
      await sync.syncAndWait();
    }
    await play(
      page,
      () => page.evaluate(() => !!localStorage.getItem('NATIVE_backup')),
      async () => page,
    );
    await context.close();
  });

test('desktop: keeps what is newer than its backup', async () => {
  test.skip(!OWN_APP, 'Needs OWN_APP');
  test.setTimeout(480_000);
  const home = test.info().outputPath('home');
  mkdirSync(home, { recursive: true });
  const env = { ...process.env, HOME: home } as Record<string, string>;
  delete env['XDG_CONFIG_HOME'];
  const launch = async (): Promise<{
    app: Awaited<ReturnType<typeof _electron.launch>>;
    page: Page;
  }> => {
    const app = await _electron.launch({
      executablePath: OWN_APP,
      args: ['--no-sandbox', '--disable-gpu'],
      env,
    });
    const page = await app.firstWindow();
    await page.addInitScript(skipHelp);
    return { app, page };
  };
  let { app, page } = await launch();
  await page.reload();
  await isUp(page);
  await play(
    page,
    () =>
      page.evaluate(
        async () =>
          !!(await (
            window as unknown as { ea: { checkBackupAvailable(): Promise<unknown> } }
          ).ea.checkBackupAvailable()),
      ),
    async () => {
      await app.close();
      ({ app, page } = await launch());
      return page;
    },
  );
  await app.close();
});
