import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';
import {
  addFamily,
  clickTaskMenuItem,
  expectOutline,
  indent,
  openInbox,
  rowOf,
} from '../../utils/nested-subtask-sync';
import { scheduleToday } from '../../utils/schedule-task-helper';
import { startTaskDrag } from '../../utils/task-multi-drag';
import type { WorkViewPage } from '../../pages/work-view.page';

interface Client {
  page: Page;
  workView: WorkViewPage;
}

/** `[row, where the pointer is in that row's own line (0 top … 1 bottom)]` */
type Aim = [title: string, at: number];

/**
 * What the list shows during a drag: rows by their position on screen (CDK
 * moves them with transforms), the dragged row at its placeholder. CDK parks
 * the real dragged row off screen to the left.
 */
const previewOf = (page: Page, runId: string): Promise<string[]> =>
  page.evaluate((suffix) => {
    const rows = [...document.querySelectorAll('task:not(.ng-animating)')].filter(
      (row) => !row.closest('task-detail-panel, .cdk-drag-preview'),
    );
    return rows
      .map((row) => ({
        title: row.querySelector('task-title')?.textContent?.trim() ?? '',
        box: row.getBoundingClientRect(),
        depth: [...document.querySelectorAll('task')].filter(
          (other) => other !== row && other.contains(row),
        ).length,
      }))
      .filter(
        ({ title, box }) => title.endsWith(suffix) && box.left > -100 && box.height > 0,
      )
      .sort((a, b) => a.box.top - b.box.top)
      .map(
        ({ title, depth }) =>
          '  '.repeat(depth) + title.slice(0, -suffix.length).split('-').pop(),
      );
  }, `-${runId}`);

/** Holds the dragged row over a spot of another one until `expected` shows; returns that y. */
const holdOver = async (
  client: Client,
  runId: string,
  [target, at]: Aim,
  expected: string[],
): Promise<number> => {
  const { page } = client;
  let y = 0;
  // Lists shift while the row passes over them, so aim again at the live row.
  await expect(async () => {
    const line = rowOf(client, `${target}-${runId}`).locator('.first-line').first();
    const box = await line.boundingBox();
    if (!box) throw new Error('Missing drop target');
    const halfWidth = box.width / 2;
    const offsetY = box.height * at;
    const x = box.x + Math.min(120, halfWidth);
    y = box.y + offsetY;
    await page.mouse.move(x, y, { steps: 15 });
    await page.mouse.move(x + 1, y, { steps: 2 });
    // Let the rows finish sliding into place before aiming at them again.
    await expect.poll(() => previewOf(page, runId), { timeout: 500 }).toEqual(expected);
  }).toPass({ timeout: 8000 });
  return y;
};

/** Children left behind reappear in the original list when the drag ends. */
const dragTo = async (
  client: Client,
  runId: string,
  source: string,
  aim: Aim,
  expected: string[],
  preview?: string[],
): Promise<void> => {
  const { page } = client;
  await startTaskDrag(
    page,
    rowOf(client, `${source}-${runId}`).locator('done-toggle').first(),
  );
  await holdOver(client, runId, aim, preview ?? expected);
  if (preview) {
    await expect(page.locator('.cdk-drag-preview task:visible')).toHaveCount(0);
  }
  await page.mouse.up();
  await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(0);
  // Unlike expectOutline(), this also compares the order of the main tasks.
  await expect.poll(() => previewOf(page, runId), { timeout: 15000 }).toEqual(expected);
};

test.describe('Dragging nested subtasks', () => {
  const setUp = async (client: Client, id: (name: string) => string): Promise<void> => {
    await client.workView.waitForTaskList();
    await addFamily(client, id('R'), ['W', 'M', 'G', 'H', 'X'].map(id));
    await indent(client, id('G'));
    await indent(client, id('H'));
  };

  const CASES: [name: string, source: string, aim: Aim, expected: string[]][] = [
    [
      'reorders inside a group',
      'H',
      ['G', 0.2],
      ['R', '  W', '  M', '    H', '    G', '  X'],
    ],
    [
      'takes a row out of its group, above it',
      'G',
      ['W', 0.8],
      ['R', '  W', '  G', '  M', '    H', '  X'],
    ],
    [
      'takes a row out of its group, below it',
      'G',
      ['X', 0.2],
      ['R', '  W', '  M', '    H', '  G', '  X'],
    ],
    [
      'takes a row into a group from below',
      'X',
      ['H', 0.2],
      ['R', '  W', '  M', '    G', '    X', '    H'],
    ],
    [
      'takes a row from below to the end of a group',
      'X',
      ['H', 0.8],
      ['R', '  W', '  M', '    G', '    H', '    X'],
    ],
    [
      'takes a row into a group from above',
      'W',
      ['G', 0.2],
      ['R', '  M', '    W', '    G', '    H', '  X'],
    ],
    [
      'moves a group as a whole',
      'M',
      ['X', 0.8],
      ['R', '  W', '  X', '  M', '    G', '    H'],
    ],
  ];
  for (const [name, source, aim, expected] of CASES) {
    test(name, async ({ page, workViewPage, testPrefix }) => {
      const client = { page, workView: workViewPage };
      await setUp(client, (n) => `${n}-${testPrefix}`);
      await dragTo(client, testPrefix, source, aim, expected);
    });
  }

  test('moves rows between groups, main tasks and the top level', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const id = (name: string): string => `${name}-${testPrefix}`;
    const drag = (source: string, aim: Aim, expected: string[]): Promise<void> =>
      dragTo(client, testPrefix, source, aim, expected);
    await workViewPage.waitForTaskList();
    await addFamily(client, id('R'), ['M', 'G', 'N', 'H'].map(id));
    await indent(client, id('G'));
    await indent(client, id('H'));
    // New main tasks go to the top of the list.
    await addFamily(client, id('Q'), ['S'].map(id));
    await workViewPage.addTask(id('T'));

    await test.step('to another group', () =>
      drag('G', ['H', 0.8], ['T', 'Q', '  S', 'R', '  M', '  N', '    H', '    G']));
    await test.step('a group does not nest; it goes next to the other one', () =>
      drag('N', ['M', 0.2], ['T', 'Q', '  S', 'R', '  N', '    H', '    G', '  M']));
    await test.step('a nested row to another main task', () =>
      drag('H', ['S', 0.8], ['T', 'Q', '  S', '  H', 'R', '  N', '    G', '  M']));
    await test.step('a main task into a group', () =>
      drag('T', ['G', 0.8], ['Q', '  S', '  H', 'R', '  N', '    G', '    T', '  M']));
    await test.step('a nested row to the top level', () =>
      drag('G', ['Q', 0.1], ['G', 'Q', '  S', '  H', 'R', '  N', '    T', '  M']));
    await test.step('a middle task to another main task', () =>
      dragTo(
        client,
        testPrefix,
        'N',
        ['H', 0.8],
        ['G', 'Q', '  S', '  H', '  N', 'R', '  M', '  T'],
        ['G', 'Q', '  S', '  H', '  N', 'R', '  M'],
      ));
  });

  test('keeps a row in the subtask list where a collapse button covers its edge', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const id = (name: string): string => `${name}-${testPrefix}`;
    await setUp(client, id);
    await addFamily(client, id('Q'), ['S'].map(id));
    await workViewPage.addTask(id('T'));

    // The button of a main task and the one of a nested group.
    for (const [source, target] of [
      ['T', 'R'],
      ['S', 'M'],
    ]) {
      const button = rowOf(client, id(target)).locator('.toggle-sub-tasks-btn').first();
      const list = rowOf(client, id(target)).locator('.task-list-inner').first();
      await startTaskDrag(page, rowOf(client, id(source)).locator('done-toggle').first());
      // The button moves as the list makes room for the row, so follow it.
      for (let i = 0; i < 4; i++) {
        const listBox = await list.boundingBox();
        const buttonBox = await button.boundingBox();
        if (!listBox || !buttonBox) throw new Error('Missing list or collapse button');
        const halfHeight = buttonBox.height / 2;
        await page.mouse.move(listBox.x + 3, buttonBox.y + halfHeight, { steps: 15 });
        await expect(list.locator('.cdk-drag-placeholder')).toHaveCount(1);
      }
      await page.mouse.up();
      await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(
        0,
      );
      await expect(list.locator('task').filter({ hasText: id(source) })).toHaveCount(1);
    }
  });

  test('leaves subtasks where they are when they are dropped on a project', async ({
    page,
    workViewPage,
    projectPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const id = (name: string): string => `${name}-${testPrefix}`;
    await workViewPage.waitForTaskList();
    await projectPage.createProject('Drag target');
    await openInbox(client);
    await setUp(client, id);
    const project = page
      .locator('nav-item[data-project-id]')
      .filter({ hasText: 'Drag target' })
      .first();

    for (const source of ['X', 'G', 'M']) {
      await startTaskDrag(page, rowOf(client, id(source)).locator('done-toggle').first());
      const box = await project.boundingBox();
      if (!box) throw new Error('Missing project');
      const halfWidth = box.width / 2;
      const halfHeight = box.height / 2;
      await page.mouse.move(box.x + halfWidth, box.y + halfHeight, { steps: 15 });
      await page.mouse.up();
      await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(
        0,
      );
    }
    await expectOutline(client, testPrefix, ['R', '  W', '  M', '    G', '    H', '  X']);
  });

  test('promoting an untagged nested child keeps it on the middle task’s tag page', async ({
    page,
    workViewPage,
    tagPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const id = (name: string): string => `${name}-${testPrefix}`;
    await workViewPage.waitForTaskList();
    await tagPage.createTag('Red');
    await openInbox(client);
    await addFamily(client, id('R'), [id('M') + ' #Red', id('G'), id('H')]);
    await workViewPage.addTask(id('T') + ' #Red');
    await indent(client, id('G'));
    await indent(client, id('H'));
    await tagPage.tagsGroup.getByText('Red', { exact: true }).first().click();
    await expectOutline(client, testPrefix, ['T', 'M', '  G', '  H']);
    await dragTo(client, testPrefix, 'G', ['T', 0.1], ['G', 'T', 'M', '  H']);
    await clickTaskMenuItem(client, id('H'), 'Convert to parent task');
    await expectOutline(client, testPrefix, ['G', 'T', 'M', 'H']);
    await page.reload();
    await expectOutline(client, testPrefix, ['G', 'T', 'M', 'H']);
  });

  test.describe('in a list that scrolls', () => {
    test.use({ viewport: { width: 1280, height: 480 } });

    test('follows a list that scrolls under a pointer held still', async ({
      page,
      workViewPage,
      testPrefix,
    }) => {
      const client = { page, workView: workViewPage };
      const id = (name: string): string => `${name}-${testPrefix}`;
      await workViewPage.waitForTaskList();
      const below = ['D', 'C', 'B', 'A'];
      for (const name of below) {
        await workViewPage.addTask(id(name));
      }
      await setUp(client, id);
      await addFamily(client, id('Q'), [id('S')]);

      const source = rowOf(client, id('S')).locator('done-toggle').first();
      await startTaskDrag(page, source);
      const rest = [...below].reverse();
      const inGroup = ['Q', 'R', '  W', '  M', '    S', '    G', '    H', '  X', ...rest];
      const y = await holdOver(client, testPrefix, ['G', 0.2], inGroup);

      const x = await rowOf(client, id('X')).locator('.first-line').boundingBox();
      if (!x) throw new Error('Missing row');
      const lowerPart = x.height * 0.8;
      await page.mouse.wheel(0, x.y + lowerPart - y);
      // Not the list the row came from: CDK takes it back there without asking.
      const afterX = ['Q', 'R', '  W', '  M', '    G', '    H', '  X', '  S', ...rest];
      await expect.poll(() => previewOf(page, testPrefix)).toEqual(afterX);
      await page.mouse.up();
      await expect.poll(() => previewOf(page, testPrefix)).toEqual(afterX);
    });
  });

  test('keeps outlining where the row can go while it changes lists', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const lineOf = (name: string): Locator =>
      rowOf(client, `${name}-${testPrefix}`).locator('.first-line').first();
    await setUp(client, (n) => `${n}-${testPrefix}`);
    await addFamily(client, `Q-${testPrefix}`, [`S-${testPrefix}`]);
    const listOfR = rowOf(client, `R-${testPrefix}`).locator('.task-list-inner').first();
    await startTaskDrag(page, lineOf('S').locator('done-toggle'));
    // Outlined as a place to drop, although the row is still over its own list.
    await expect(listOfR).toHaveClass(/cdk-drop-list-receiving/);

    // Single jumps, so the row crosses no main task, where every list takes it.
    const jumpTo = async (name: string): Promise<void> => {
      const box = await lineOf(name).boundingBox();
      if (!box) throw new Error('Missing drop target');
      const offsetY = box.height * 0.8;
      await page.mouse.move(box.x + 100, box.y + offsetY);
    };
    await jumpTo('G');
    await expect(
      rowOf(client, `M-${testPrefix}`).locator('.cdk-drag-placeholder'),
    ).toHaveCount(1);
    // Still outlined now that another list holds the row.
    await expect(listOfR).toHaveClass(/cdk-drop-list-receiving/);
    await jumpTo('W');
    await page.mouse.up();

    await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(0);
    await expect(rowOf(client, `S-${testPrefix}`)).toBeVisible();
    await expectOutline(client, testPrefix, [
      'Q',
      'R',
      '  S',
      '  W',
      '  M',
      '    G',
      '    H',
      '  X',
    ]);
  });

  test('moves subtasks shown as rows of their own on Today into a main task', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const id = (name: string): string => `${name}-${testPrefix}`;
    await workViewPage.waitForTaskList();
    await openInbox(client);
    await addFamily(client, id('R'), ['W', 'M', 'G'].map(id));
    await indent(client, id('G'));
    await addFamily(client, id('Q'), ['S'].map(id));
    for (const name of ['Q', 'W', 'M', 'G']) {
      await scheduleToday(page, rowOf(client, id(name)));
    }
    await page.goto(page.url().replace(/#.*$/, '#/tag/TODAY/tasks'));
    await expectOutline(client, testPrefix, ['Q', '  S', 'W', 'M', '  G']);

    await dragTo(client, testPrefix, 'W', ['S', 0.2], ['Q', '  W', '  S', 'M', '  G']);
    await dragTo(
      client,
      testPrefix,
      'M',
      ['S', 0.8],
      ['Q', '  W', '  S', '  M', 'G'],
      ['Q', '  W', '  S', '  M'],
    );

    await openInbox(client);
    await expectOutline(client, testPrefix, ['Q', '  W', '  S', '  M', 'R', '  G']);
  });

  test('reorders a group in the details of its middle task', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    await setUp(client, (n) => `${n}-${testPrefix}`);
    // The middle of the whole row is over its nested rows.
    await taskPage.openTaskDetail(
      rowOf(client, `M-${testPrefix}`).locator('.first-line').first(),
    );
    await page.locator('task-detail-panel').getByText('Subtasks (2)').click();
    const rows = page.locator('task-detail-panel task');
    await expect(rows).toHaveCount(2);

    await startTaskDrag(page, rows.nth(1).locator('done-toggle'));
    await expect(async () => {
      const box = await rows.first().boundingBox();
      if (!box) throw new Error('Missing drop target');
      await page.mouse.move(box.x + 60, box.y + 5, { steps: 15 });
      // The placeholder is a clone of the dragged row, so find it by its place.
      const placeholder = await page
        .locator('task-detail-panel .cdk-drag-placeholder')
        .boundingBox({ timeout: 500 });
      expect(placeholder?.y).toBeLessThanOrEqual(box.y);
    }).toPass({ timeout: 8000 });
    await page.mouse.up();

    await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(0);
    await expectOutline(client, testPrefix, ['R', '  W', '  M', '    H', '    G', '  X']);
    await expect(rows.first()).toContainText(`H-${testPrefix}`);
  });

  test('drops a row of the details panel where the main list shows it', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const id = (name: string): string => `${name}-${testPrefix}`;
    await setUp(client, id);
    const lineOf = (name: string): Locator =>
      rowOf(client, id(name)).locator('.first-line').first();
    await taskPage.openTaskDetail(lineOf('R'));
    await page.locator('task-detail-panel').getByText('Subtasks (').click();
    const copy = page.locator('task-detail-panel task').filter({ hasText: id('W') });
    await expect(copy).toHaveCount(1);

    await startTaskDrag(page, copy.locator('done-toggle'));
    await expect(async () => {
      const box = await lineOf('X').boundingBox();
      if (!box) throw new Error('Missing drop target');
      await page.mouse.move(box.x + 60, box.y + 5, { steps: 15 });
      await page.mouse.move(box.x + 61, box.y + 5, { steps: 2 });
      // The main list keeps its own W until the drop.
      const shown = ['R', '  W', '  M', '    G', '    H', '  W', '  X'];
      expect(await previewOf(page, testPrefix)).toEqual(shown);
    }).toPass({ timeout: 8000 });
    await page.mouse.up();

    await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(0);
    await expectOutline(client, testPrefix, ['R', '  M', '    G', '    H', '  W', '  X']);

    // Both lists belong to R. Moving M between them keeps the group intact.
    const middle = page.locator('task-detail-panel task').filter({ hasText: id('M') });
    await startTaskDrag(page, middle.locator('done-toggle').first());
    const group = ['  M', '    G', '    H'];
    await holdOver(
      client,
      testPrefix,
      ['X', 0.1],
      ['R', ...group, '  W', ...group, '  X'],
    );
    await expect(page.locator('.cdk-drag-preview task:visible')).toHaveCount(2);
    await page.mouse.up();
    await expectOutline(client, testPrefix, ['R', '  W', ...group, '  X']);
  });
});
