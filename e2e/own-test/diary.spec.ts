import { expect, Page, test } from '@playwright/test';
import { spawnSync } from 'child_process';
import path from 'path';
import { ImportPage } from '../pages/import.page';
import { TaskPage } from '../pages/task.page';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  markTaskDone,
  SimulatedE2EClient,
  waitForTask,
} from '../utils/supersync-helpers';
import { waitForAppReady } from '../utils/waits';

/** The diary of the self-test's app, from its button to the one command that compares. */
const { OWN_APP_URL = 'http://localhost:4345', ACCOUNTS = '.tmp/own-test/accounts' } =
  process.env;

const save = async (page: Page, dir: string, name: string): Promise<void> => {
  await page.locator('[data-own-test=open]').click();
  const dialog = page.locator('[data-own-test=dialog]');
  await dialog.locator('input').first().fill(name);
  const download = page.waitForEvent('download');
  await dialog.locator('[data-own-test=save]').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(new RegExp(`^diary-${name}-[\\d-]+\\.json$`));
  await file.saveAs(path.join(dir, file.suggestedFilename()));
  await dialog.getByRole('button', { name: 'Close' }).click();
};
const compare = (
  dir: string,
  ...more: string[]
): { status: number | null; text: string } => {
  const { status, stdout } = spawnSync(
    process.execPath,
    ['tools/field-sync/own-test/compare.mjs', dir, ...more],
    { encoding: 'utf8' },
  );
  return { status, text: stdout };
};
const rename = async (
  { page }: SimulatedE2EClient,
  from: string,
  to: string,
): Promise<void> => {
  const task = page.locator(`task:has-text("${from}")`).first();
  await new TaskPage(page).editTaskTitle(task, to);
};
const today = (page: Page): Promise<void> =>
  page.evaluate(() => {
    location.hash = '#/tag/TODAY/tasks';
  });
const breakEngine = (page: Page): Promise<unknown> =>
  page.evaluate(() => {
    const { fieldSync } = globalThis as unknown as {
      fieldSync: { defect: { is?: string } };
    };
    fieldSync.defect.is = 'wholeRow';
  });

test('says that everything is there, and notices a broken engine', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const dir = test.info().outputDir;
  const [first, good, bad] = ['first', 'good', 'bad'].map((x) => path.join(dir, x));
  const config = getSuperSyncConfig(await createTestUser(`diary-${Date.now()}`));
  const a = await createSimulatedClient(browser, OWN_APP_URL, 'A', 'diary', {
    serviceWorkers: 'block',
    allowExampleTasks: true,
  });
  const page = new ImportPage(a.page);
  await page.navigateToImportPage();
  await page.importBackupFile(path.resolve(ACCOUNTS, 'everything.json'));
  await a.sync.setupSuperSync(config);
  await a.sync.syncAndWait();
  const b = await createSimulatedClient(browser, OWN_APP_URL, 'B', 'diary', {
    serviceWorkers: 'block',
    allowExampleTasks: true,
  });
  await b.sync.setupSuperSync(config);
  await b.sync.syncAndWait();
  // Nobody has done anything yet, but the new apps came with a task of their own.
  await save(a.page, first, 'computer');
  await save(b.page, first, 'phone');
  const untouched = compare(first);
  console.log(untouched.text);
  expect(untouched.text).toContain('Everything is there.');
  await Promise.all([today(a.page), today(b.page)]);

  await a.workView.addTask('Written on the computer');
  await a.sync.syncAndWait();
  await b.sync.syncAndWait();
  await waitForTask(b.page, 'Written on the computer');
  // Without having seen each other, and with a restart before anything is sent.
  await rename(a, 'Water plants today', 'Water all plants');
  await markTaskDone(b, 'Water plants today');
  await a.page.waitForTimeout(500);
  await a.page.reload();
  await waitForAppReady(a.page);
  for (const client of [a, b, a]) await client.sync.syncAndWait();
  await save(a.page, good, 'computer');
  await save(b.page, good, 'phone');
  const right = compare(good);
  console.log(right.text);
  expect(right.text).toContain('Everything is there.');
  expect(right.status).toBe(0);

  // The newest row wins as a whole now, so what the other device wrote in it is gone.
  await breakEngine(a.page);
  await breakEngine(b.page);
  await rename(a, 'Written on the computer', 'Written by hand');
  await a.page.waitForTimeout(1500);
  await markTaskDone(b, 'Written on the computer');
  for (const client of [a, b, a, b]) await client.sync.syncAndWait();
  await save(a.page, bad, 'computer');
  await save(b.page, bad, 'phone');
  const wrong = compare(bad);
  console.log(wrong.text);
  expect(wrong.status).toBe(1);
  expect(wrong.text).toMatch(
    /Written on the computer": the title was changed on computer/,
  );
  // To show to somebody: the same without what the tasks are called.
  const nameless = compare(bad, '--no-titles');
  expect(nameless.status).toBe(1);
  expect(nameless.text).not.toMatch(/Written/);
  for (const client of [a, b]) await closeClient(client);
});
