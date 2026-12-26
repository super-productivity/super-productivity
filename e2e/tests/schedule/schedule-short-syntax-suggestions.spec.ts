import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

interface SavedTask {
  title: string;
  tagIds: string[];
  projectId: string;
  dueWithTime?: number;
}

const readTask = (page: Page, titleStart: string): Promise<SavedTask | null> =>
  page.evaluate((start) => {
    type Root = {
      tasks: { entities: Record<string, SavedTask & { id: string }> };
    };
    const store = (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers.store;
    let root!: Root;
    store.subscribe((value) => (root = value)).unsubscribe();
    const task = Object.values(root.tasks.entities).find((t) =>
      t.title.startsWith(start),
    );
    return task
      ? {
          title: task.title,
          tagIds: task.tagIds,
          projectId: task.projectId,
          dueWithTime: task.dueWithTime,
        }
      : null;
  }, titleStart);

const readIdByTitle = (
  page: Page,
  slice: 'tag' | 'projects',
  title: string,
): Promise<string | undefined> =>
  page.evaluate(
    ([key, wanted]) => {
      type Root = Record<string, { entities: Record<string, { title: string }> }>;
      const store = (
        window as unknown as {
          __e2eTestHelpers: {
            store: {
              subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
            };
          };
        }
      ).__e2eTestHelpers.store;
      let root!: Root;
      store.subscribe((value) => (root = value)).unsubscribe();
      return Object.entries(root[key].entities).find(([, e]) => e.title === wanted)?.[0];
    },
    [slice, title] as const,
  );

// Clicks a free slot in the middle of a day column, which opens the create box.
const openEditor = async (page: Page): Promise<void> => {
  const col = page.locator('schedule-week .col:not(.end-of-day)[data-day]').nth(2);
  await col.click({
    position: {
      x: await col.evaluate((el) => el.clientWidth / 2),
      y: await col.evaluate((el) => el.clientHeight / 2),
    },
  });
};

test('the schedule suggests tags and projects while naming a new task', async ({
  page,
  workViewPage,
  projectPage,
  tagPage,
  testPrefix,
}) => {
  await workViewPage.waitForTaskList();
  await projectPage.createProject('Garden');
  await tagPage.createTag('errands');
  const projectTitle = `${testPrefix}-Garden`;

  await page.goto('/#/schedule');
  const input = page.locator('create-task-placeholder').getByRole('combobox');
  const suggestions = page.locator('mention-list');

  // Escape closes the suggestions first, then the editor.
  await openEditor(page);
  await input.pressSequentially('Buy seeds #err');
  await expect(suggestions.getByText('errands')).toBeVisible();
  await input.press('Escape');
  await expect(suggestions.getByText('errands')).toBeHidden();
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(input).toBeHidden();

  await openEditor(page);
  await expect(input).toBeFocused();
  await input.pressSequentially('Buy seeds #err');
  // In the viewport, not just rendered: the block around the input must not clip it.
  await expect(suggestions.getByText('errands')).toBeInViewport({ ratio: 1 });
  // Enter picks the suggestion and keeps the editor open.
  await input.press('Enter');
  await expect(input).toHaveValue('Buy seeds #errands ');
  await expect(input).toBeFocused();

  await input.pressSequentially(`+${testPrefix}`);
  await expect(suggestions.getByText(projectTitle)).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue(`Buy seeds #errands +${projectTitle} `);

  await input.press('Enter');
  await expect.poll(() => readTask(page, 'Buy seeds')).not.toBeNull();
  await expect
    .poll(async () => (await readTask(page, 'Buy seeds'))?.title)
    .toBe('Buy seeds');
  const task = (await readTask(page, 'Buy seeds'))!;
  expect(task.dueWithTime).toBeDefined();
  expect(task.tagIds).toContain((await readIdByTitle(page, 'tag', 'errands'))!);
  expect(task.projectId).toBe((await readIdByTitle(page, 'projects', projectTitle))!);
});

test('without a matching tag, Escape and Enter act on the editor', async ({
  page,
  workViewPage,
  tagPage,
}) => {
  await workViewPage.waitForTaskList();
  await tagPage.createTag('errands');

  await page.goto('/#/schedule');
  const input = page.locator('create-task-placeholder').getByRole('combobox');
  const suggestions = page.locator('mention-list');

  // No tag matches, so no list is shown, but a tag search is still active.
  await openEditor(page);
  await input.pressSequentially('Call mom #zzz');
  await expect(suggestions.getByText('errands')).toBeHidden();
  await input.press('Escape');
  await expect(input).toBeHidden();
  expect(await readTask(page, 'Call mom')).toBeNull();

  await openEditor(page);
  await input.pressSequentially('Call mom #zzz');
  await input.press('Enter');
  await expect(input).toBeHidden();
  await expect
    .poll(async () => (await readTask(page, 'Call mom'))?.title)
    .toBe('Call mom');
});

test('Enter picks a tag even when an existing task also matches', async ({
  page,
  workViewPage,
  tagPage,
  testPrefix,
}) => {
  await workViewPage.waitForTaskList();
  await tagPage.createTag('errands');
  // "#" followed by a space is no tag, so the title keeps it.
  await workViewPage.addTask('Learn C# basics');
  const existingTitle = `${testPrefix}-Learn C# basics`;
  await expect
    .poll(async () => (await readTask(page, existingTitle))?.title)
    .toBe(existingTitle);

  await page.goto('/#/schedule');
  const input = page.locator('create-task-placeholder').getByRole('combobox');
  const suggestions = page.locator('mention-list');

  // The typed text matches the existing task and opens the tag list.
  await openEditor(page);
  await input.pressSequentially(`${testPrefix}-Learn C#`);
  await expect(suggestions.getByText('errands')).toBeVisible();
  await input.press('Enter');

  await expect(input).toHaveValue(`${testPrefix}-Learn C#errands `);
  await expect(input).toBeFocused();
  expect((await readTask(page, existingTitle))?.dueWithTime).toBeUndefined();
});
