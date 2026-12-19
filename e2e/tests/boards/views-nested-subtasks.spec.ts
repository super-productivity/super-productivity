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
