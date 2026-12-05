import type { Page } from '@playwright/test';
import type { Task, TaskState } from '../../../src/app/features/tasks/task.model';
import { expect, test } from '../../fixtures/test.fixture';
import {
  addPlainspaceProvider,
  installFakePlainspace,
} from '../../utils/plainspace-fake';
import { waitForAppReady } from '../../utils/waits';

// #12202: deleting the Space on Plainspace left the project bound to it — tasks
// kept their Plainspace link and "Collaborate on Plainspace" stayed hidden.

const PROJECT = 'Shared Project';
const TASK_ID = 'c1f1d5a2-6f43-4a51-9c2e-2d8c7b1a0e11';
const TITLE = 'Draft the release notes';

const localTask = (page: Page): ReturnType<Page['locator']> =>
  page.locator('task').filter({ has: page.getByText(TITLE, { exact: true }) });

const issueIdOfLocalTask = (page: Page): Promise<string | null | undefined> =>
  page.evaluate((title) => {
    const { store } = (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (next: (state: { tasks: TaskState }) => void) => {
              unsubscribe: () => void;
            };
          };
        };
      }
    ).__e2eTestHelpers;
    let tasks: (Task | undefined)[] = [];
    store
      .subscribe((state) => (tasks = Object.values(state.tasks.entities)))
      .unsubscribe();
    return tasks.find((task) => task?.title === title)?.issueId;
  }, TITLE);

test('a deleted Space offers to remove its link and keeps the tasks', async ({
  page,
  projectPage,
}) => {
  const server = await installFakePlainspace(page);
  server.addAssignedTask(TASK_ID, TITLE);
  await projectPage.createProject(PROJECT);
  await addPlainspaceProvider(page, PROJECT);
  await projectPage.navigateToProjectByName(PROJECT);
  await expect.poll(() => issueIdOfLocalTask(page), { timeout: 60000 }).toBe(TASK_ID);
  await expect(localTask(page)).toBeVisible();

  // The creator deletes the Space in Plainspace's web app: it and its tasks are gone.
  server.spaces = [];
  server.tasks.clear();
  server.assignedIds.clear();
  await page.reload();
  await waitForAppReady(page);

  const notice = page.getByText(/Plainspace can no longer find this Space/);
  await expect(notice).toBeVisible({ timeout: 30000 });
  const collaborate = page.getByRole('menuitem', { name: /Collaborate on Plainspace/ });
  await projectPage.openProjectContextMenu(PROJECT);
  await expect(page.locator('.work-context-menu-panel')).toBeVisible();
  await expect(collaborate).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(page.locator('.work-context-menu-panel')).toBeHidden();
  await page.getByRole('button', { name: 'Remove link', exact: true }).click();
  await page
    .locator('dialog-confirm')
    .getByRole('button', { name: 'Delete', exact: true })
    .click();

  await expect(notice).toBeHidden();
  await expect(localTask(page)).toBeVisible();
  await expect.poll(() => issueIdOfLocalTask(page)).toBeFalsy();
  await projectPage.openProjectContextMenu(PROJECT);
  await expect(collaborate).toBeVisible();
});
