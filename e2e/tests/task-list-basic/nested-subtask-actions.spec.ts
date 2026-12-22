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

  test('shows the sub-subtasks time on a middle task without its own', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await workView.waitForTaskList();
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p} 20m/1h`]);
    const time = ownTime(rowOf(client, `M-${p}`));
    await expect(time).toBeHidden();

    await indent(client, `G-${p}`);
    await expect(time).toBeVisible();
    await expect(time).toContainText('20m');
  });

  test('adds a subtask from a tracked sub-subtask shown under its collapsed family', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await workView.waitForTaskList();
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`]);
    await indent(client, `G-${p}`);
    await rowOf(client, `G-${p}`).press('y');
    await expect(rowOf(client, `G-${p}`)).toHaveClass(/isCurrent/);
    await rowOf(client, `R-${p}`).locator('.toggle-sub-tasks-btn').first().click();
    // A collapsed family keeps showing the tracked task, without its middle task.
    await expectOutline(client, p, ['R', '  G']);

    await rowOf(client, `G-${p}`).press('a');
    const input = page.locator('.e2e-add-subtask-input');
    await expect(input).toBeFocused();
    await input.fill(`N-${p}`);
    await input.press('Enter');
    await expectOutline(client, p, ['R', '  M', '    G', '  N']);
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

    // Clicking before the snack starts to scale in misses the button: it moves
    // between mouse down and up. Once that runs, click() waits for it to end.
    const undo = page.locator('snack-custom button', { hasText: 'Undo' });
    await page.locator('.mat-snack-bar-container-enter', { has: undo }).waitFor();
    await undo.click();
    await expectOutline(client, p, ['R', '  M', '    G', '  X']);
  });

  test('moving or promoting a middle task leaves its children as ordinary subtasks', async ({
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

    // Once M is done, G stays open work of its own instead of sitting under Done.
    await rowOf(client, `M-${p}`).focus();
    await rowOf(client, `M-${p}`).press('d');
    const openList = page.locator('task-list.tour-undoneList');
    await expect(openList.locator('task')).toHaveCount(1);
    await expect(openList.locator('task')).toContainText(`G-${p}`);
    await expect(openList.locator('task')).toBeVisible();
  });

  test('opens the middle task from the details of its sub-subtask without leaving Today', async ({
    page,
    workViewPage: workView,
    taskPage,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await openInbox(client);
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`]);
    await indent(client, `G-${p}`);
    for (const name of ['M', 'G']) {
      await scheduleToday(page, rowOf(client, `${name}-${p}`));
    }
    await page.goto('/#/tag/TODAY/tasks');
    await page.waitForURL(/TODAY/);
    await expectOutline(client, p, ['M', '  G']);

    await taskPage.openTaskDetail(rowOf(client, `G-${p}`));
    const panel = page.locator('task-detail-panel');
    await panel
      .locator('task-detail-item')
      .filter({ hasText: `M-${p}` })
      .click();
    await expect(panel.locator('task-title').first()).toContainText(`M-${p}`);
    // R isn't listed on Today, but M is.
    await expect(page).toHaveURL(/TODAY/);
  });

  test('nests only under a subtask that is listed', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await openInbox(client);
    await addFamily(client, `R-${p}`, [`M-${p}`, `X-${p}`]);
    await scheduleToday(page, rowOf(client, `X-${p}`));
    await page.goto('/#/tag/TODAY/tasks');
    await page.waitForURL(/TODAY/);
    await workView.waitForTaskList();
    await expectOutline(client, p, ['X']);

    await rowOf(client, `X-${p}`).press('Alt+Shift+ArrowRight');
    await expect(page.getByText('There is no subtask above')).toBeVisible();

    // The same where "hide done" hides the one above.
    await openInbox(client);
    await expectOutline(client, p, ['R', '  M', '  X']);
    await rowOf(client, `M-${p}`).press('d');
    await expect(rowOf(client, `M-${p}`)).toHaveClass(/isDone/);
    await rowOf(client, `R-${p}`).locator('.toggle-sub-tasks-btn').first().click();
    await expectOutline(client, p, ['R', '  X']);
    await rowOf(client, `X-${p}`).press('Alt+Shift+ArrowRight');
    await rowOf(client, `R-${p}`).locator('.expand-tasks-btn').click();
    await expectOutline(client, p, ['R', '  M', '  X']);
  });

  test('adding next to a subtask whose parent is not listed opens nothing later', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await openInbox(client);
    await addFamily(client, `R-${p}`, [`M-${p}`]);
    await scheduleToday(page, rowOf(client, `M-${p}`));
    await page.goto('/#/tag/TODAY/tasks');
    await page.waitForURL(/TODAY/);
    await expectOutline(client, p, ['M']);
    await rowOf(client, `M-${p}`).press('a');

    await openInbox(client);
    await expectOutline(client, p, ['R', '  M']);
    await rowOf(client, `M-${p}`).press('a');
    const draft = page.locator('.e2e-add-subtask-input');
    await expect(draft).toBeFocused();
    await draft.press('Escape');
    await expect(draft).toHaveCount(0);
  });

  test('moves a subtask past the done ones that are hidden', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await openInbox(client);
    await addFamily(client, `R-${p}`, [`A-${p}`, `M-${p}`, `B-${p}`]);
    await rowOf(client, `M-${p}`).press('d');
    await expect(rowOf(client, `M-${p}`)).toHaveClass(/isDone/);
    await rowOf(client, `R-${p}`).locator('.toggle-sub-tasks-btn').first().click();
    await expectOutline(client, p, ['R', '  A', '  B']);

    const subTitles = rowOf(client, `R-${p}`).locator('task task-title');
    await rowOf(client, `B-${p}`).press('Control+Shift+ArrowUp');
    await expect(subTitles).toContainText([`B-${p}`, `A-${p}`]);
    await expect(subTitles).toHaveCount(2);
  });

  test('moving a sub-subtask past its group on Today keeps the order of its family', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await openInbox(client);
    await addFamily(client, `R-${p}`, [`A-${p}`, `M-${p}`, `G-${p}`]);
    await indent(client, `G-${p}`);
    await workView.addTask(`S-${p}`);
    for (const name of ['M', 'G', 'S']) {
      await scheduleToday(page, rowOf(client, `${name}-${p}`));
    }
    await page.goto('/#/tag/TODAY/tasks');
    await page.waitForURL(/TODAY/);
    await expectOutline(client, p, ['M', '  G', 'S']);
    const rowTitles = page.locator('task-list.tour-undoneList task task-title');
    const inOrder = (...names: string[]): string[] => names.map((n) => `${n}-${p}`);
    await expect(rowTitles).toContainText(inOrder('M', 'G', 'S'));

    // M shows on its own here, so it moves past S, not among its siblings in R.
    await rowOf(client, `G-${p}`).press('Control+Shift+ArrowDown');
    await expect(rowTitles).toContainText(inOrder('S', 'M', 'G'));
    await rowOf(client, `G-${p}`).press('Control+Shift+ArrowUp');
    await expect(rowTitles).toContainText(inOrder('M', 'G', 'S'));

    await openInbox(client);
    await expect(rowOf(client, `R-${p}`).locator('task task-title')).toContainText(
      inOrder('A', 'M', 'G'),
    );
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

  test('collapses a family in one step when only a sub-subtask is done', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await workView.waitForTaskList();
    await addFamily(client, `R-${p}`, [`M-${p}`, `G-${p}`, `X-${p}`]);
    await indent(client, `G-${p}`);
    await rowOf(client, `G-${p}`).press('d');
    await expect(rowOf(client, `G-${p}`)).toHaveClass(/isDone/);

    // Hiding done rows of R would hide none: G is hidden by M's own button.
    await rowOf(client, `R-${p}`).locator('.toggle-sub-tasks-btn').first().click();
    await expectOutline(client, p, ['R']);
  });
});
