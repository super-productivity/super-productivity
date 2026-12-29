/** Faults found in field sync, played with a released version: does today's sync do that too? */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { serveReleasedClientAssets } from '../utils/released-client-assets';
import { deleteTask, SUPERSYNC_BASE_URL } from '../utils/supersync-helpers';
import {
  makeAccount,
  open,
  putIn,
  signIn,
  syncNow,
  takeOut,
  type Device,
} from './devices';

const { OLD_DIR = '', OUT = '' } = process.env;
const VERSION = process.env.VERSION ?? 'v20.4.0';
const NOTE = 'Call the bank';

interface Backup {
  task: { entities: Record<string, { title: string }> };
  globalConfig: { dailySummaryNote?: { txt?: string } };
}
const dataOf = async (d: Device, file: string): Promise<Backup> => {
  await takeOut(d, file);
  const all = JSON.parse(readFileSync(file, 'utf8')) as Backup & { data?: Backup };
  return all.data ?? all;
};
const titlesOf = (b: Backup): string[] =>
  Object.values(b.task.entities)
    .map((t) => t.title)
    .sort();

test('a deleted task whose only subtask is deleted elsewhere', async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000);
  const assets = await serveReleasedClientAssets(
    { old: path.join(OLD_DIR, VERSION), new: path.join(OLD_DIR, VERSION) },
    0,
  );
  const account = await makeAccount(`sub-${Date.now()}`, 'SuperSync', true, request);
  const a = await open(browser as Browser, assets.url);
  await signIn(a, 'SuperSync', account);
  await a.workView.addTask('Trip');
  await a.workView.addSubTask(a.page.locator('task').first(), 'Pack');
  await syncNow(a.page);
  const b = await open(browser as Browser, assets.url);
  await signIn(b, 'SuperSync', account);
  await syncNow(b.page);
  await expect(b.page.locator('task').filter({ hasText: 'Pack' }).last()).toBeVisible();

  await b.context.route(`${SUPERSYNC_BASE_URL}/**`, (route) => route.abort());
  await deleteTask({ page: a.page }, 'Trip');
  await expect(a.page.locator('task')).toHaveCount(0);
  await syncNow(a.page);
  await b.page.waitForTimeout(3000);
  // The task around it has the same text in it, so the innermost one.
  await b.page.locator('task').filter({ hasText: 'Pack' }).last().focus();
  await b.page.keyboard.press('Backspace');
  await b.page
    .locator('mat-dialog-actions button:has-text("Delete")')
    .click({ timeout: 3000 })
    .catch(() => undefined);
  await expect(b.page.locator('task')).toHaveCount(1);
  await b.context.unroute(`${SUPERSYNC_BASE_URL}/**`);
  for (const d of [b, a, b, a]) await syncNow(d.page).catch(() => undefined);
  const [x, y] = [
    titlesOf(await dataOf(a, path.join(OUT, 'sub-a.json'))),
    titlesOf(await dataOf(b, path.join(OUT, 'sub-b.json'))),
  ];
  console.log(`RESULT A has [${x}], B has [${y}]`);
  await assets.close();
});

test('the note for the daily summary and another account', async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000);
  const assets = await serveReleasedClientAssets(
    { old: path.join(OLD_DIR, VERSION), new: path.join(OLD_DIR, VERSION) },
    0,
  );
  const [x, y] = [
    await makeAccount(`note-x-${Date.now()}`, 'SuperSync', true, request),
    await makeAccount(`note-y-${Date.now()}`, 'SuperSync', true, request),
  ];
  const c = await open(browser as Browser, assets.url);
  await signIn(c, 'SuperSync', y);
  await c.workView.addTask('Task of the second account');
  await syncNow(c.page);

  const b = await open(browser as Browser, assets.url);
  await b.workView.addTask('Task of the first account');
  const file = path.join(OUT, 'note.json');
  await takeOut(b, file);
  const backup = JSON.parse(readFileSync(file, 'utf8')) as Backup & { data?: Backup };
  (backup.data ?? backup).globalConfig.dailySummaryNote = { txt: NOTE };
  writeFileSync(file, JSON.stringify(backup));
  await putIn(b, file);
  await signIn(b, 'SuperSync', x);
  await syncNow(b.page);
  const before = await dataOf(b, path.join(OUT, 'note-b1.json'));
  await signIn(b, 'SuperSync', y);
  await syncNow(b.page);
  await syncNow(c.page);
  const after = await dataOf(b, path.join(OUT, 'note-b2.json'));
  const other = await dataOf(c, path.join(OUT, 'note-c.json'));
  const show = (d: Backup): string =>
    `[${titlesOf(d)}] note: ${d.globalConfig.dailySummaryNote?.txt ?? 'none'}`;
  console.log(
    `RESULT B before ${show(before)}; B after ${show(after)}; C ${show(other)}; said ${b.said.join(' | ')}`,
  );
  await assets.close();
});
