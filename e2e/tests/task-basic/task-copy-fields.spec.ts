import type { Page } from '@playwright/test';
import type { Store } from '@ngrx/store';
import type { RootState } from '../../../src/app/root-store/root-state';
import type { Task } from '../../../src/app/features/tasks/task.model';
import { expect, test } from '../../fixtures/test.fixture';
import { flushPendingWrites } from '../../utils/waits';

const HOUR = 3_600_000;
const NOW = new Date('2030-06-16T12:00:00').getTime();
const DAY = 24 * HOUR;
const TOMORROW = NOW + DAY;

const readTasks = (page: Page): Promise<Task[]> =>
  page.evaluate(() => {
    let state!: RootState;
    (
      window as Window & { __e2eTestHelpers: { store: Store<RootState> } }
    ).__e2eTestHelpers.store
      .subscribe((s) => (state = s))
      .unsubscribe();
    return Object.values(state.tasks.entities) as Task[];
  });

const update = (page: Page, id: string, changes: Partial<Task>): Promise<void> =>
  page.evaluate(
    (action) => {
      (
        window as Window & { __e2eTestHelpers: { store: Store<RootState> } }
      ).__e2eTestHelpers.store.dispatch(action);
    },
    {
      type: '[Task Shared] updateTask',
      task: { id, changes },
      meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
    },
  );

test.beforeEach(async ({ page }) => {
  await page.goto('about:blank');
  await page.clock.setSystemTime(new Date(NOW));
  await page.goto('/');
});

for (const kind of ['task', 'project'] as const) {
  test(`a copied ${kind} keeps reminders, nesting, tags and estimates`, async ({
    page,
    workViewPage,
    projectPage,
    tagPage,
    testPrefix: p,
  }) => {
    await workViewPage.waitForTaskList();
    await tagPage.createTag(`tag-${p}`);
    await projectPage.createProject('Release');
    await projectPage.navigateToProjectByName('Release');
    await workViewPage.waitForTaskList();
    await workViewPage.addTask(`${p}-Trip`);
    const trip = page.locator('task', { hasText: `${p}-Trip` }).first();
    for (const title of ['Pack', 'Socks', 'Passport']) {
      await workViewPage.addSubTask(trip, `${p}-${title}`);
    }

    const byTitle = (tasks: Task[], title: string): Task =>
      tasks.find((t) => t.title.endsWith(title))!;
    const before = await readTasks(page);
    const parent = byTitle(before, 'Trip');
    const pack = byTitle(before, 'Pack');
    const tagId = await page.evaluate((title) => {
      let state!: RootState;
      (
        window as Window & { __e2eTestHelpers: { store: Store<RootState> } }
      ).__e2eTestHelpers.store
        .subscribe((s) => (state = s))
        .unsubscribe();
      return Object.values(state.tag.entities).find((t) => t?.title === title)!.id;
    }, `tag-${p}`);
    await update(page, parent.id, {
      dueWithTime: TOMORROW,
      remindAt: TOMORROW - HOUR,
      issueId: '42',
    });
    await update(page, pack.id, { tagIds: [tagId] });
    await update(page, byTitle(before, 'Socks').id, { nestedUnderId: pack.id });
    // Passed: the copy must not ring at once.
    await update(page, byTitle(before, 'Passport').id, {
      timeEstimate: HOUR,
      isDone: true,
      remindAt: NOW - HOUR,
      dueWithTime: NOW - HOUR,
    });

    if (kind === 'task') {
      await page.locator(`task[id="t-${parent.id}"]`).press('Control+d');
    } else {
      await page
        .locator('magic-side-nav nav-item', { hasText: 'Release' })
        .first()
        .click({ button: 'right' });
      await page.getByRole('menuitem', { name: /Duplicate/ }).click();
    }
    await expect.poll(async () => (await readTasks(page)).length).toBe(before.length + 4);
    await flushPendingWrites(page);
    await page.reload();
    await workViewPage.waitForTaskList();

    const known = new Set(before.map((t) => t.id));
    const after = await readTasks(page);
    const copies = after.filter((t) => !known.has(t.id));
    const copy = copies.find((t) => !t.parentId)!;
    expect(copy.dueWithTime).toBe(TOMORROW);
    expect(copy.remindAt).toBe(TOMORROW - HOUR);
    expect(copy.issueId).toBeFalsy();
    expect(copy.timeEstimate).toBe(after.find((t) => t.id === parent.id)!.timeEstimate);

    const packCopy = byTitle(copies, 'Pack');
    expect(packCopy.tagIds).toEqual([tagId]);
    expect(packCopy.timeEstimate).toBe(0);
    expect(byTitle(copies, 'Socks').nestedUnderId).toBe(packCopy.id);
    const passportCopy = byTitle(copies, 'Passport');
    expect(passportCopy.timeEstimate).toBe(HOUR);
    expect(passportCopy.isDone).toBe(true);
    expect(passportCopy.remindAt).toBeFalsy();
  });
}
