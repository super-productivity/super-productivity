import { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import {
  addFamily,
  clickTaskMenuItem,
  deleteRow,
  dragRowInto,
  expectOutline,
  indent,
  openInbox,
  rowOf,
} from '../../utils/nested-subtask-sync';
import { scheduleToday } from '../../utils/schedule-task-helper';

// What existing task actions do to a family R > M > G. M's sub-subtasks are
// stored as subtasks of R, so acting on M leaves them there as ordinary ones.

const TEN_MIN_MS = 600000;
const TWENTY_MIN_MS = 1200000;
const FIVE_MIN_MS = 300000;

/** Stored time per title, read at one moment so running totals compare exactly. */
const storedTimes = (page: Page, titles: string[]): Promise<number[]> =>
  page.evaluate((ends) => {
    type Root = {
      tasks: { entities: Record<string, { title: string; timeSpent: number }> };
    };
    const { store } = (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers;
    let root!: Root;
    store.subscribe((value) => (root = value)).unsubscribe();
    const tasks = Object.values(root.tasks.entities);
    return ends.map((end) => tasks.find((t) => t.title.endsWith(end))!.timeSpent);
  }, titles);

const ownTime = (row: Locator): Locator =>
  row.locator('.time-wrapper').first().locator('.time-val').first();

test.describe('Actions on a family with nested subtasks', () => {
  test('tracks time on the middle task and on its sub-subtask separately', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, m, g, x] = ['R', 'M', 'G', 'X'].map((name) => `${name}-${p}`);
    await workView.waitForTaskList();
    await addFamily(client, r, [`${m} 10m/1h`, `${g} 20m/1h`, `${x} 5m/1h`]);
    await indent(client, g);

    // M shows its own time plus G's; the stored times stay apart.
    await expect(ownTime(rowOf(client, m))).toContainText('30m');
    await expect(ownTime(rowOf(client, r))).toContainText('35m');
    await expect(ownTime(rowOf(client, g))).toContainText('20m');

    await rowOf(client, m).press('y');
    await expect(rowOf(client, m)).toHaveClass(/isCurrent/);
    await expect(rowOf(client, g)).not.toHaveClass(/isCurrent/);
    await expect
      .poll(async () => (await storedTimes(page, [m]))[0])
      .toBeGreaterThan(TEN_MIN_MS);
    expect((await storedTimes(page, [g]))[0]).toBe(TWENTY_MIN_MS);

    await rowOf(client, g).press('y');
    await expect(rowOf(client, g)).toHaveClass(/isCurrent/);
    await expect(rowOf(client, m)).not.toHaveClass(/isCurrent/);
    const [trackedOnM] = await storedTimes(page, [m]);
    await expect
      .poll(async () => (await storedTimes(page, [g]))[0])
      .toBeGreaterThan(TWENTY_MIN_MS);

    const [timeR, timeM, timeG, timeX] = await storedTimes(page, [r, m, g, x]);
    expect(timeM).toBe(trackedOnM);
    expect(timeX).toBe(FIVE_MIN_MS);
    // R's stored total counts each task once.
    expect(timeR).toBe(timeM + timeG + timeX);
  });

  test('keeps the sub-subtasks when the middle task is deleted, and undo nests them again', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await workView.waitForTaskList();
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`, `X-${p}`]);
    await indent(client, `G-${p}`);
    await expectOutline(client, p, ['R', '  M', '    G', '  X']);

    await deleteRow(client, `M-${p}`);
    await expectOutline(client, p, ['R', '  G', '  X']);

    await page.locator('snack-custom button', { hasText: 'Undo' }).click();
    await expectOutline(client, p, ['R', '  M', '    G', '  X']);
  });

  test('keeps the sub-subtasks when the middle task leaves its parent', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await workView.waitForTaskList();
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`, `N-${p}`, `H-${p}`]);
    await addFamily(client, `Other-${p}`, [`Y-${p}`]);
    await indent(client, `G-${p}`);
    await indent(client, `H-${p}`);
    const other = ['Other', '  Y'];
    await expectOutline(client, p, ['R', '  M', '    G', '  N', '    H', ...other]);

    await dragRowInto(client, `M-${p}`, `Other-${p}`);
    const otherWithM = ['Other', '  M', '  Y'];
    await expectOutline(client, p, ['R', '  G', '  N', '    H', ...otherWithM]);

    await clickTaskMenuItem(client, `N-${p}`, 'Convert to parent task');
    await expectOutline(client, p, ['R', '  G', '  H', 'N', ...otherWithM]);
  });

  test('duplicates the family with ordinary subtasks', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await workView.waitForTaskList();
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`, `X-${p}`]);
    await indent(client, `G-${p}`);

    await rowOf(client, `R-${p}`).press('Control+d');
    const copyTitle = page.locator('task-title', { hasText: `R-${p} (copy)` });
    const copy = copyTitle.locator('xpath=ancestor::task[1]');
    await expect(copy.locator('xpath=.//task//task-title')).toHaveText([
      new RegExp(`M-${p}\\s*$`),
      new RegExp(`G-${p}\\s*$`),
      new RegExp(`X-${p}\\s*$`),
    ]);
    // No row inside another row: the copy is flat, the original stays nested.
    await expect(copy.locator('xpath=.//task//task')).toHaveCount(0);
    const original = page
      .locator('task-title', { hasText: new RegExp(`R-${p}\\s*$`) })
      .locator('xpath=ancestor::task[1]');
    await expect(original.locator('xpath=.//task//task')).toHaveCount(1);
  });

  test('groups rows on Today only when the middle task is there too', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const openToday = async (): Promise<void> => {
      await page.goto('/#/tag/TODAY/tasks');
      await page.waitForURL(/TODAY/);
      await workView.waitForTaskList();
    };
    await openInbox(client);
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`]);
    await indent(client, `G-${p}`);

    await scheduleToday(page, rowOf(client, `G-${p}`));
    await openToday();
    await expectOutline(client, p, ['G']);
    // On its own, G names the task it shows under elsewhere.
    await expect(rowOf(client, `G-${p}`).locator('.parent-title')).toContainText(
      `M-${p}`,
    );

    await openInbox(client);
    await scheduleToday(page, rowOf(client, `M-${p}`));
    await openToday();
    await expectOutline(client, p, ['M', '  G']);
  });

  test('hiding done subtasks keeps a done middle task with an open sub-subtask', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await workView.waitForTaskList();
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`, `N-${p}`, `X-${p}`]);
    await indent(client, `G-${p}`);
    for (const title of [`M-${p}`, `N-${p}`]) {
      await rowOf(client, title).press('d');
      await expect(rowOf(client, title)).toHaveClass(/isDone/);
    }

    await rowOf(client, `R-${p}`).locator('.toggle-sub-tasks-btn').first().click();
    await expectOutline(client, p, ['R', '  M', '    G', '  X']);

    await rowOf(client, `G-${p}`).press('d');
    await expectOutline(client, p, ['R', '  X']);
  });
});
