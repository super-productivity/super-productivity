/** Faults found in field sync, played with a released version: does today's sync do that too? */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { serveReleasedClientAssets } from '../utils/released-client-assets';
import { restoreFromArchive } from '../utils/history-helpers';
import {
  archiveDoneTasks,
  deleteTask,
  SUPERSYNC_BASE_URL,
} from '../utils/supersync-helpers';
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
const EMPTY: Backup = { task: { entities: {} }, globalConfig: {} };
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

/** What a backup of the device says about sections and planned times. */
interface More {
  section: { entities: Record<string, { title: string; taskIds: string[] }> };
  task: { entities: Record<string, { title: string; dueWithTime?: number }> };
  archiveYoung: More | { task: More['task'] };
}
const moreOf = async (d: Device, name: string): Promise<More> =>
  (await dataOf(d, path.join(OUT, name))) as unknown as More;

test('a deleted task in a section that is brought back', async ({ browser, request }) => {
  test.setTimeout(240_000);
  const assets = await serveReleasedClientAssets(
    { old: path.join(OLD_DIR, VERSION), new: path.join(OLD_DIR, VERSION) },
    0,
  );
  const account = await makeAccount(`section-${Date.now()}`, 'SuperSync', true, request);
  const a = await open(browser as Browser, assets.url);
  await a.workView.addTask('Buy seeds');
  const file = path.join(OUT, 'section.json');
  await takeOut(a, file);
  const backup = JSON.parse(readFileSync(file, 'utf8')) as { data?: unknown };
  const data = (backup.data ?? backup) as {
    section: unknown;
    task: { ids: string[] };
  };
  data.section = {
    ids: ['week'],
    entities: {
      week: {
        id: 'week',
        contextId: 'TODAY',
        contextType: 'TAG',
        title: 'This week',
        isExpanded: true,
        taskIds: data.task.ids,
      },
    },
  };
  writeFileSync(file, JSON.stringify(backup));
  await putIn(a, file);
  await signIn(a, 'SuperSync', account);
  await syncNow(a.page);
  const b = await open(browser as Browser, assets.url);
  await signIn(b, 'SuperSync', account);
  await syncNow(b.page);
  const members = async (d: Device, name: string): Promise<string> => {
    const all = await moreOf(d, name);
    const tasks = Object.values(all.task.entities).map((t) => t.title);
    const { taskIds } = all.section.entities['week'];
    return `tasks [${tasks}], in the section ${taskIds.length}`;
  };
  console.log(`RESULT before: B ${await members(b, 'section-b0.json')}`);
  await a.page.goto(a.page.url().replace(/#.*$/, '#/tag/TODAY/tasks'));
  await deleteTask({ page: a.page }, 'Buy seeds');
  await a.page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(a.page.locator('task')).toHaveCount(1);
  for (const d of [a, b, a, b]) await syncNow(d.page);
  console.log(
    `RESULT A ${await members(a, 'section-a.json')}; B ${await members(b, 'section-b.json')}`,
  );
  await assets.close();
});

test('a subtask planned while its task is archived elsewhere', async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000);
  const assets = await serveReleasedClientAssets(
    { old: path.join(OLD_DIR, VERSION), new: path.join(OLD_DIR, VERSION) },
    0,
  );
  const account = await makeAccount(`plan-${Date.now()}`, 'SuperSync', true, request);
  const a = await open(browser as Browser, assets.url);
  await signIn(a, 'SuperSync', account);
  await a.workView.addTask('Trip');
  await a.workView.addSubTask(a.page.locator('task').first(), 'Pack');
  await syncNow(a.page);
  const b = await open(browser as Browser, assets.url);
  await signIn(b, 'SuperSync', account);
  await syncNow(b.page);
  const row = (d: Device, title: string): ReturnType<Device['page']['locator']> =>
    d.page.locator('task').filter({ hasText: title }).last();
  await expect(row(b, 'Pack')).toBeVisible();
  await b.context.route(`${SUPERSYNC_BASE_URL}/**`, (route) => route.abort());

  for (const title of ['Pack', 'Trip']) {
    await a.page
      .locator('task')
      .filter({ hasText: title })
      [title === 'Pack' ? 'last' : 'first']()
      .press('d');
    await a.page.waitForTimeout(500);
  }
  await archiveDoneTasks({ page: a.page } as never);
  await syncNow(a.page);

  // With the short form in the title, as somebody types it.
  const title = row(b, 'Pack').locator('task-title').first();
  await title.click();
  await b.page.keyboard.press('End');
  // In one go: typed letter by letter, the list of suggestions takes part of it.
  await b.page.keyboard.insertText(' @tomorrow 16:00');
  await b.page.waitForTimeout(500);
  await b.page.keyboard.press('Escape');
  await b.page
    .locator('main, app-root')
    .first()
    .click({ position: { x: 5, y: 5 } });
  await b.page.waitForTimeout(1500);
  const planned = async (d: Device, name: string): Promise<string> => {
    const all = await moreOf(d, name);
    const say = (from: More['task']): string =>
      Object.values(from.entities)
        .map((t) => `${t.title}${t.dueWithTime ? ' (planned for a time)' : ''}`)
        .join(', ');
    return `list [${say(all.task)}], archive [${say(all.archiveYoung.task)}]`;
  };
  console.log(`RESULT before: B ${await planned(b, 'plan-b0.json')}`);
  await b.context.unroute(`${SUPERSYNC_BASE_URL}/**`);
  for (const d of [b, a, b, a]) await syncNow(d.page).catch(() => undefined);
  console.log(
    `RESULT synced: A ${await planned(a, 'plan-a1.json')}; B ${await planned(b, 'plan-b1.json')}`,
  );
  if ((await b.page.locator('task').count()) === 0) {
    await restoreFromArchive(b.page, 'Trip');
    for (const d of [b, a, b, a]) await syncNow(d.page).catch(() => undefined);
  }
  console.log(
    `RESULT after: A ${await planned(a, 'plan-a2.json')}; B ${await planned(b, 'plan-b2.json')}`,
  );
  await assets.close();
});

test('two devices with a restored backup each join at the same moment', async ({
  browser,
  request,
}) => {
  test.setTimeout(240_000);
  const assets = await serveReleasedClientAssets(
    { old: path.join(OLD_DIR, VERSION), new: path.join(OLD_DIR, VERSION) },
    0,
  );
  const account = await makeAccount(`both-${Date.now()}`, 'SuperSync', true, request);
  const make = async (name: string): Promise<Device> => {
    const file = path.join(OUT, `both-${name}.json`);
    const first = await open(browser as Browser, assets.url);
    await first.workView.addTask(`Written on ${name}`);
    await takeOut(first, file);
    const next = await open(browser as Browser, assets.url);
    await putIn(next, file);
    return next;
  };
  const both = [await make('A'), await make('B')];
  // Neither helper waits for the other one, and neither answers for a person.
  const ended = await Promise.all(
    both.map((d) =>
      signIn(d, 'SuperSync', account).then(
        () => 'signed in',
        (e: Error) => e.message.split('\n')[0].slice(0, 200),
      ),
    ),
  );
  const asked = await Promise.all(
    both.map((d) => d.page.locator('mat-dialog-container').allInnerTexts()),
  );
  console.log(`RESULT ${JSON.stringify({ ended, asked }).slice(0, 1200)}`);
  for (const d of [...both, ...both]) await syncNow(d.page).catch(() => undefined);
  const [x, y] = [
    titlesOf(await dataOf(both[0], path.join(OUT, 'both-a2.json')).catch(() => EMPTY)),
    titlesOf(await dataOf(both[1], path.join(OUT, 'both-b2.json')).catch(() => EMPTY)),
  ];
  console.log(`RESULT A has [${x}], B has [${y}]`);
  await assets.close();
});
