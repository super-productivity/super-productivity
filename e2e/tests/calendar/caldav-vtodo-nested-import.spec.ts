import { expect, test } from '../../fixtures/test.fixture';
import {
  addProvider,
  currentProjectId,
  foreignTodo,
  stubCaldav,
  tasksTitled,
} from '../../utils/caldav-vtodo-stub';
import { flushPendingWrites } from '../../utils/waits';

/**
 * CalDAV task provider, nested todos (#7307): one import brings the whole tree,
 * the third level shows under its own parent, and the server is only read.
 */
test.describe('CalDAV VTODO nested import (#7307)', () => {
  test('imports all levels at once and keeps three of them', async ({
    page,
    projectPage,
    testPrefix,
  }) => {
    const p = `${testPrefix}-tree`;
    const stub = await stubCaldav(page);
    // Children first: a server returns todos in any order.
    stub.todos.push(
      foreignTodo('l4', `${p} L4`, 'l3'),
      foreignTodo('l3', `${p} L3`, 'l2'),
      foreignTodo('l2', `${p} L2`, 'l1'),
      foreignTodo('l1', `${p} L1`),
      foreignTodo('l2b', `${p} L2b`, 'l1'),
    );
    await projectPage.createAndGoToTestProject();
    await addProvider(page, await currentProjectId(page), undefined, {
      isAddSubTasks: true,
    });

    // The next poll is ten minutes away, so all of this comes from the first.
    for (const level of ['L1', 'L2', 'L2b', 'L3', 'L4']) {
      await expect
        .poll(async () => (await tasksTitled(page, `${p} ${level}`)).length, {
          timeout: 30000,
        })
        .toBe(1);
    }

    const row = async (level: string): Promise<string> =>
      `task[id="t-${(await tasksTitled(page, `${p} ${level}`))[0].id}"]`;
    const root = page.locator(await row('L1')).first();
    await expect(root).toBeVisible();
    const middle = root.locator(await row('L2'));
    await expect(middle.locator(await row('L3'))).toBeVisible();
    await expect(middle.locator(await row('L4'))).toBeVisible();
    await expect(root.locator(await row('L2b'))).toBeVisible();
    await expect(middle.locator(await row('L2b'))).toHaveCount(0);

    // A todo added on the server later, below a subtask that is already here.
    stub.todos.push(foreignTodo('l3b', `${p} L3b`, 'l2'));
    await flushPendingWrites(page);
    await page.reload();
    await expect(middle.locator('task', { hasText: `${p} L3b` })).toBeVisible({
      timeout: 60000,
    });
    for (const level of ['L1', 'L2', 'L2b', 'L3', 'L3b', 'L4']) {
      expect(await tasksTitled(page, `${p} ${level}`)).toHaveLength(1);
    }

    expect(stub.puts).toEqual([]);
    expect(stub.deletes).toEqual([]);
  });
});
