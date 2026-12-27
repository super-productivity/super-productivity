import { expect, type Locator } from '@playwright/test';
import {
  archiveDoneTasks,
  getLocalOpLogSummary,
  type SimulatedE2EClient,
} from './supersync-helpers';
import { startTaskDrag } from './task-multi-drag';
import { waitForMenuSettled } from './waits';

/**
 * Shared steps of the nested-subtask sync specs: a family is a top-level task
 * whose subtasks can nest one level deeper through the display-only link.
 */

type Client = Pick<SimulatedE2EClient, 'page'>;

const INDENT = 'Alt+Shift+ArrowRight';

const setBlockFlags = (): void => {
  const flags = globalThis as typeof globalThis & Record<string, boolean>;
  flags['__SP_E2E_BLOCK_AUTO_SYNC'] = true;
  flags['__SP_E2E_BLOCK_WS_DOWNLOAD'] = true;
  flags['__SP_E2E_BLOCK_IMMEDIATE_UPLOAD'] = true;
};

/** Only explicit syncs run, also after a reload, so the crossing happens in order. */
export const blockBackgroundSync = async ({ page }: Client): Promise<void> => {
  await page.addInitScript(setBlockFlags);
  await page.evaluate(setBlockFlags);
};

/**
 * The row whose own title ends in `title` (the page object prefixes top-level
 * titles). `has-text` would also match its ancestors; a regrouped row is
 * briefly listed twice while the old one animates out.
 */
export const rowOf = ({ page }: Client, title: string): Locator =>
  page
    .locator('task-title:not(task-detail-panel *)')
    .filter({ hasText: new RegExp(`(^|[\\s-])${title}\\s*$`) })
    .locator('xpath=ancestor::task[1]')
    .and(page.locator('task:not(.ng-animating)'));

/**
 * The listed tasks of one test as an indented outline, e.g.
 * `['R', '  M', '    G']`. It reads the rows, so it works on released bundles,
 * which expose no store. Titles end in `<name>-<runId>`; names hold no dash.
 */
const outlineOf = ({ page }: Client, runId: string): Promise<string[]> =>
  page.evaluate((suffix) => {
    const rows = [...document.querySelectorAll('task:not(.ng-animating)')].filter(
      (row) => !row.closest('task-detail-panel'),
    );
    return rows.flatMap((row) => {
      const title = row.querySelector('task-title')?.textContent?.trim() ?? '';
      let depth = 0;
      for (let up = row.parentElement?.closest('task'); up; depth++) {
        up = up.parentElement?.closest('task');
      }
      return title.endsWith(suffix)
        ? ['  '.repeat(depth) + title.slice(0, -suffix.length).split('-').pop()]
        : [];
    });
  }, `-${runId}`);

/** Orders whole families by their top-level title, keeping each one's rows. */
const byFamily = (outline: string[]): string[] =>
  outline
    .join('\n')
    .split(/\n(?! )/)
    .sort()
    .flatMap((family) => family.split('\n'));

/** Compares family by family: new top-level tasks go to the top of the list. */
export const expectOutline = (
  client: Client,
  runId: string,
  expected: string[],
): Promise<void> =>
  expect
    .poll(async () => byFamily(await outlineOf(client, runId)), { timeout: 15000 })
    .toEqual(byFamily(expected));

/** Every family is listed here, also where a restored task is not due today. */
export const openInbox = async ({ page }: Client): Promise<void> => {
  await page.goto(page.url().replace(/#.*$/, '#/project/INBOX_PROJECT/tasks'));
  await page.waitForURL(/INBOX_PROJECT/);
  // The URL changes first: a task added before the list follows is due today.
  await expect(page.locator('page-title .page-title-text')).toHaveText('Inbox');
  await page.locator('task-list').first().waitFor({ state: 'visible' });
};

/** Adds `R` with the given subtasks on the current build, all ordinary. */
export const addFamily = async (
  client: Pick<SimulatedE2EClient, 'page' | 'workView'>,
  root: string,
  subTasks: string[],
): Promise<void> => {
  await client.workView.addTask(root);
  for (const title of subTasks) {
    await client.workView.addSubTask(rowOf(client, root), title);
  }
};

/** Nests the row under the level-2 row displayed above it. */
export const indent = async (client: Client, title: string): Promise<void> => {
  const row = rowOf(client, title);
  // count() doesn't wait, and a just-added row isn't matched while it animates in.
  await row.waitFor();
  const before = await row.locator('xpath=ancestor::task').count();
  await row.focus();
  await row.press(INDENT);
  await expect(row.locator('xpath=ancestor::task')).toHaveCount(before + 1);
  // The app focuses the moved row two frames later. Going on before that can
  // send the next key to it instead of the row the test focuses next.
  await expect(row).toBeFocused();
};

/** Renames like the title editor does; `renameTask` can't address a subtask row. */
export const renameRow = async (
  client: Client,
  from: string,
  to: string,
): Promise<void> => {
  await rowOf(client, from).locator('task-title').first().dispatchEvent('click');
  const textarea = client.page.locator('task-title textarea').first();
  await textarea.waitFor({ state: 'visible' });
  await textarea.evaluate((el: HTMLTextAreaElement, title: string) => {
    el.focus();
    el.dispatchEvent(new Event('focus', { bubbles: true }));
    el.value = title;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }, to);
  await expect(textarea).toBeHidden();
  await expect(rowOf(client, to)).toHaveCount(1);
};

export const clickTaskMenuItem = async (
  client: Client,
  title: string,
  name: string | RegExp,
): Promise<void> => {
  await rowOf(client, title).locator('task-title').first().click({ button: 'right' });
  const item = client.page.getByRole('menuitem', { name });
  await item.waitFor({ state: 'visible' });
  await waitForMenuSettled(client.page);
  await item.click();
};

/** Moves a subtask to the top of another task's list, which holds one row. */
export const dragRowInto = async (
  client: Client,
  source: string,
  newParent: string,
): Promise<void> => {
  const list = rowOf(client, newParent).locator('task-list').first();
  await list.scrollIntoViewIfNeeded();
  await startTaskDrag(client.page, rowOf(client, source).locator('done-toggle').first());
  // Lists shift while the row passes over them: aim again until it is inside.
  await expect(async () => {
    const box = await list.locator('task').first().boundingBox();
    if (!box) throw new Error('Missing drop target');
    const halfWidth = box.width / 2;
    const halfHeight = box.height / 2;
    await client.page.mouse.move(box.x + halfWidth, box.y + halfHeight, { steps: 10 });
    await expect(list.locator('.cdk-drag-placeholder')).toHaveCount(1, { timeout: 500 });
  }).toPass({ timeout: 15000 });
  await client.page.mouse.up();
  // Until the drop animation ends, the dragged row exists up to three times.
  await expect(
    client.page.locator('.cdk-drag-preview, .cdk-drag-placeholder'),
  ).toHaveCount(0);
  await expect(list.locator('task').filter({ hasText: source })).toHaveCount(1);
  // The drop can land on either side of the only row there; end at the top.
  await rowOf(client, source).press('Control+Shift+ArrowUp');
  await expect(list.locator('task').first()).toContainText(source);
};

/** Deletes one row by keyboard. The app asks first by default, released clients too. */
export const deleteRow = async (client: Client, title: string): Promise<void> => {
  const row = rowOf(client, title);
  await row.focus();
  await row.press('Backspace');
  await client.page.locator('mat-dialog-actions button', { hasText: 'Delete' }).click();
  await expect(row).toHaveCount(0);
};

/**
 * Archives a top-level task with its subtasks through Finish Day and restores it
 * from the history, ending in the Inbox: v18.14.0 doesn't restore it to Today.
 * Up to v19.1.0 the button is on the row, from v20 on in the task details.
 */
export const archiveAndRestore = async (
  client: SimulatedE2EClient,
  root: string,
  subTasks: string[],
): Promise<void> => {
  const { page } = client;
  for (const title of [...subTasks, root]) {
    await rowOf(client, title).press('d');
    await expect(rowOf(client, title)).toHaveClass(/isDone/);
  }
  await archiveDoneTasks(client);
  await expect(rowOf(client, root)).toHaveCount(0);

  await page.goto(page.url().replace(/#.*$/, '#/tag/TODAY/worklog'));
  await page.locator('history .day-toggle').first().click();
  const entry = page.locator('.task-summary-table tr', { hasText: root });
  const rowRestore = entry.locator('button', { hasText: 'settings_backup_restore' });
  await expect(entry).toBeVisible();
  const restoreFromDetails = !(await rowRestore.isVisible());
  if (restoreFromDetails) await entry.locator('.task-title').click();
  await rowRestore.or(page.locator('.e2e-restore-archived-task')).click();
  await page.getByRole('button', { name: 'Do it!' }).click();
  // The details dialog navigates to the restored task. Let that navigation
  // finish before opening the Inbox, or it can override the Inbox route.
  if (restoreFromDetails) await page.waitForURL(/\/tasks\b/);
  await openInbox(client);
  await expect(rowOf(client, root)).toHaveCount(1);
};

/** A nested tree must never look corrupt to any device. */
export const expectNoRepair = async (client: Client): Promise<void> => {
  // Field sync keeps no log, and repairs nothing: it reads the rows as they are.
  if (process.env.FIELD_SYNC_BUILD === 'true') return;
  const ops = await getLocalOpLogSummary(client.page);
  expect(ops.length).toBeGreaterThan(0);
  expect(ops.filter((op) => op.opType === 'REPAIR')).toEqual([]);
};
