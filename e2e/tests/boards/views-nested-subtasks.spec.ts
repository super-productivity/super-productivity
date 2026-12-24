import { expect, test } from '../../fixtures/test.fixture';
import {
  addFamily,
  clickTaskMenuItem,
  expectOutline,
  indent,
  openInbox,
  rowOf,
} from '../../utils/nested-subtask-sync';
import { createView } from '../../utils/view-helpers';

// A family R > M > G in a list view. Its sections list what their rules match,
// so a matching M and G are rows of their own unless R is there to hold them.

test.describe('Nested subtasks in a list view', () => {
  test('keeps the nesting inside a listed top-level task', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, m, g] = ['R', 'M', 'G'].map((name) => `${name}-${p}`);
    await workView.waitForTaskList();
    await addFamily(client, r, [m, g]);
    await indent(client, g);

    await createView(page, { title: 'Everything', sections: [{}] });
    await expect(page.locator('boards')).toBeVisible();
    await expectOutline(client, p, ['R', '  M', '    G']);
  });

  test('promoting a nested child in a view ignores the previously visited tag', async ({
    page,
    workViewPage: workView,
    tagPage,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, m, g] = ['R', 'M', 'G'].map((name) => `${name}-${p}`);
    await workView.waitForTaskList();
    await tagPage.createTag('Red');
    await openInbox(client);
    await addFamily(client, r, [`${m} #Red`, g]);
    await indent(client, g);
    const red = tagPage.tagsGroup.getByText('Red', { exact: true }).first();
    await red.click();
    await expectOutline(client, p, ['M', '  G']);

    await createView(page, { title: 'Everything', sections: [{}] });
    await expect(page.locator('boards')).toBeVisible();
    await clickTaskMenuItem(client, g, 'Convert to parent task');
    await expectOutline(client, p, ['R', '  M', 'G']);
    await red.click();
    await expectOutline(client, p, ['M']);
  });

  test('promoting a subtask in a view after visiting Today does not plan it', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, s, t] = ['R', 'S', 'T'].map((name) => `${name}-${p}`);
    const openToday = async (): Promise<void> => {
      await page.goto(page.url().replace(/#.*$/, '#/tag/TODAY/tasks'));
      await page.waitForURL(/tag\/TODAY/);
    };
    await workView.waitForTaskList();
    await openInbox(client);
    await addFamily(client, r, [s]);
    await openToday();
    await workView.addTask(t);

    await createView(page, { title: 'Everything', sections: [{}] });
    await expect(page.locator('boards')).toBeVisible();
    await clickTaskMenuItem(client, s, 'Convert to parent task');
    await expectOutline(client, p, ['R', 'S', 'T']);
    await openToday();
    await expectOutline(client, p, ['T']);
  });

  test('moves the family within the view at the edge of its subtasks', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, x, q] = ['R', 'X', 'Q'].map((name) => `${name}-${p}`);
    await workView.waitForTaskList();
    await addFamily(client, r, [x]);
    await workView.addTask(q);

    await createView(page, { title: 'Everything', sections: [{}] });
    await expect(page.locator('boards')).toBeVisible();
    await expectOutline(client, p, ['R', '  X', 'Q']);
    const mine = page.locator('board-panel task:not(task task)').filter({ hasText: p });
    const isFirst = (await mine.first().innerText()).includes(r);

    const order = (familyFirst: boolean): RegExp[] =>
      (familyFirst ? [r, q] : [q, r]).map((title) => new RegExp(title));
    await rowOf(client, x).press(`Control+Shift+Arrow${isFirst ? 'Down' : 'Up'}`);
    await expect(mine).toContainText(order(!isFirst));
    await rowOf(client, x).press(`Control+Shift+Arrow${isFirst ? 'Up' : 'Down'}`);
    await expect(mine).toContainText(order(isFirst));
  });

  test('moves the family to the next section at the edge of its subtasks', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, x] = ['R', 'X'].map((name) => `${name}-${p}`);
    await workView.waitForTaskList();
    await workView.addTask(`${r} p1`);
    await workView.addSubTask(rowOf(client, r), x);

    await createView(page, {
      title: 'Priorities',
      sections: [
        { title: 'High', rules: [{ rule: 'Priority', value: 'High' }] },
        { title: 'Low', rules: [{ rule: 'Priority', value: 'Low' }] },
      ],
    });
    const [high, low] = [0, 1].map((i) => page.locator('boards board-panel').nth(i));
    await expectOutline(client, p, ['R', '  X']);
    await expect(high.locator('task')).toHaveCount(2);

    await rowOf(client, x).press('Control+Shift+ArrowDown');
    await expect(low.locator('task task')).toContainText(x);
    await expect(high.locator('task')).toHaveCount(0);
    // The main task moved, so it has the focus and the next press moves it on.
    await expect(rowOf(client, r)).toBeFocused();
  });

  test('counts and moves a middle task and its sub-subtask as separate rows', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, m, g] = ['R', 'M', 'G'].map((name) => `${name}-${p}`);
    await workView.waitForTaskList();
    await addFamily(client, r, [`${m} p1`, `${g} p1`]);
    await indent(client, g);

    await createView(page, {
      title: 'Priorities',
      sections: [
        { title: 'High', rules: [{ rule: 'Priority', value: 'High' }] },
        { title: 'Low', rules: [{ rule: 'Priority', value: 'Low' }] },
      ],
    });
    const [high, low] = [0, 1].map((i) => page.locator('boards board-panel').nth(i));
    await expect(high.locator('.collapsible-header')).toContainText('2');
    await expectOutline(client, p, ['M', 'G']);

    const rows = high.locator('task');
    const before = (await rows.first().locator('task-title').innerText()).trim();
    await rows.first().focus();
    await page.keyboard.press('Control+Shift+ArrowDown');
    await expect(rows.last().locator('task-title')).toContainText(before);
    await expect(rows).toHaveCount(2);
    await expect(low.locator('task')).toHaveCount(0);
  });

  test('shows an open sub-subtask of a done middle task once', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, m, g] = ['R', 'M', 'G'].map((name) => `${name}-${p}`);
    await workView.waitForTaskList();
    await addFamily(client, r, [`${m} p1`, `${g} p1`]);
    await indent(client, g);
    await rowOf(client, m).focus();
    await rowOf(client, m).press('d');
    await expect(rowOf(client, m)).toHaveClass(/isDone/);

    await createView(page, {
      title: 'High',
      sections: [{ rules: [{ rule: 'Priority', value: 'High' }] }],
    });
    await expect(page.locator('boards .done-rows')).toBeVisible();
    await expectOutline(client, p, ['G', 'M']);
  });

  test('adds a sub-subtask from a middle task listed on its own', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    const [r, m, high, plain] = ['R', 'M', 'High', 'Plain'].map((n) => `${n}-${p}`);
    await workView.waitForTaskList();
    await addFamily(client, r, [`${m} p1`]);
    await createView(page, {
      title: 'High',
      sections: [{ rules: [{ rule: 'Priority', value: 'High' }] }],
    });
    await expectOutline(client, p, ['M']);

    // The view lists what matches its rule, as for any other task.
    for (const title of [`${high} p1`, plain]) {
      await clickTaskMenuItem(client, m, 'Add subtask');
      const draft = page.locator('.e2e-add-subtask-input');
      await draft.fill(title);
      await draft.press('Enter');
      await draft.press('Escape');
      await expect(draft).toHaveCount(0);
    }
    await expectOutline(client, p, ['M', 'High']);

    await openInbox(client);
    await expectOutline(client, p, ['R', '  M', '    High', '    Plain']);
  });
});
