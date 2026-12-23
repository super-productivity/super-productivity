import type { Page, Response } from '@playwright/test';
import type { Task, TaskState } from '../../../src/app/features/tasks/task.model';
import { expect, test } from '../../fixtures/test.fixture';
import { searchFor, searchResult } from '../../utils/search-helpers';
import { openNotesEditor } from '../../utils/markdown-editor';
import { ProjectPage } from '../../pages/project.page';
import {
  addPlainspaceProvider,
  installFakePlainspace,
  PLAINSPACE_SPACE,
} from '../../utils/plainspace-fake';
import {
  assertNoRuntimeBrowserErrors,
  attachPageErrorCollector,
  installDevErrorDialogHandler,
} from '../../utils/runtime-errors';
import {
  flushPendingWrites,
  skipOnboardingForE2E,
  waitForAppReady,
  waitForMenuSettled,
} from '../../utils/waits';

const PROJECT = 'Help Center';
const TASK_ID = '4d9dd8a6-25aa-4807-9cfc-037eddb37a9e';
const TITLE = 'Update the pricing FAQ';
const CLAIM_PATH = `/api/integration/tasks/${TASK_ID}/claim`;
const TEAM_TASKS_PATH = `/api/integration/spaces/${PLAINSPACE_SPACE.id}/team-tasks`;
const ASSIGN_PATH = `${TEAM_TASKS_PATH}/${TASK_ID}`;

const openSharedProject = async (page: Page, token: string): Promise<void> => {
  const project = new ProjectPage(page);
  await project.createProject(PROJECT);
  await addPlainspaceProvider(page, PROJECT, token);
  await project.navigateToProjectByName(PROJECT);

  await page.locator('page-title .project-settings-btn').click();
  await waitForMenuSettled(page);
  await page
    .locator('.work-context-menu-panel')
    .getByRole('menuitem', { name: 'Settings', exact: true })
    .click();
  const settings = page.locator('dialog-work-context-settings');
  await settings.getByRole('switch', { name: 'Enable Project Backlog' }).click();
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(settings).toBeHidden();
  await expect(page.locator('issue-panel')).toBeHidden();
};

const previewRow = (page: Page, title: string): ReturnType<Page['locator']> =>
  page
    .locator('.task-list-wrapper > plainspace-claim-pool .claim-task')
    .filter({ has: page.getByText(title, { exact: true }) });

const claimRow = (page: Page): ReturnType<Page['locator']> => previewRow(page, TITLE);

const localTask = (page: Page, title = TITLE): ReturnType<Page['locator']> =>
  page.locator('task').filter({ has: page.getByText(title, { exact: true }) });

const waitForClaim = (page: Page): Promise<Response> =>
  page.waitForResponse(
    (response) =>
      response.url().endsWith(CLAIM_PATH) && response.request().method() === 'POST',
  );

const waitForAssignment = (page: Page): Promise<Response> =>
  page.waitForResponse(
    (response) =>
      response.url().endsWith(ASSIGN_PATH) && response.request().method() === 'PATCH',
  );

const localIssueIds = (page: Page): Promise<(string | undefined)[]> =>
  page.evaluate(() => {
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
    return tasks.map((task) => task?.issueId);
  });

test('Everyone shows team previews and Only mine hides tasks assigned to others', async ({
  page,
  projectPage,
  taskPage,
  testPrefix,
  workViewPage,
}) => {
  const server = await installFakePlainspace(page);
  const color = '#9A6AA0';
  server.members.push({ id: 'member-maya', displayName: 'Maya Chen', color });
  server.addAssignedTask('teammate-task', 'Review the setup guide', 'member-maya');
  server.addClaimableTask(TASK_ID, TITLE);
  await openSharedProject(page, 'pat_alice');
  const myTitle = `${testPrefix}-Write the onboarding checklist`;
  await workViewPage.addTask(myTitle);

  const everyone = page.getByRole('radio', { name: 'Everyone', exact: true });
  const onlyMine = page.getByRole('radio', { name: 'Only mine', exact: true });
  const teammateTask = previewRow(page, 'Review the setup guide');
  const myTask = localTask(page, myTitle);

  await expect(everyone).toBeChecked();
  await expect(teammateTask.getByText(/Maya/)).toBeVisible();
  const avatar = teammateTask.locator('.team-avatar');
  await expect(avatar).toHaveText('M');
  await expect(avatar).toHaveCSS('--member-color', color);
  await expect(claimRow(page).locator('.team-avatar')).toHaveCount(0);
  const titleButton = teammateTask.getByRole('button', {
    name: 'More actions — Review the setup guide',
  });
  const cue = titleButton.locator('.menu-cue');
  await everyone.focus();
  await page.mouse.move(0, 0);
  await expect(cue).toBeHidden();
  await teammateTask.hover();
  await expect(cue).toBeVisible();
  await titleButton.focus();
  await page.mouse.move(0, 0);
  await expect(cue).toBeVisible();
  await expect(
    teammateTask.getByRole('link', {
      name: 'Open in Plainspace — Review the setup guide',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    claimRow(page).getByRole('button', { name: `Claim ${TITLE}` }),
  ).toBeVisible();
  await expect(myTask).toBeVisible();

  await expect(everyone).toHaveAttribute('tabindex', '0');
  await expect(onlyMine).toHaveAttribute('tabindex', '-1');
  await everyone.focus();
  await page.keyboard.press('ArrowRight');
  await expect(onlyMine).toBeFocused();
  await expect(onlyMine).toBeChecked();
  await expect(onlyMine).toHaveAttribute('tabindex', '0');
  await expect(everyone).toHaveAttribute('tabindex', '-1');
  await expect(teammateTask).toHaveCount(0);
  await expect(claimRow(page)).toHaveCount(0);
  await expect(myTask).toBeVisible();

  await everyone.click();
  await expect(everyone).toBeChecked();
  await expect(teammateTask.getByText(/Maya/)).toBeVisible();
  await expect(claimRow(page)).toBeVisible();

  await expect(myTask.getByText('Plainspace', { exact: true })).toBeVisible();
  await expect(myTask.getByText('You', { exact: true })).toBeVisible();
  const localId = await myTask.getAttribute('data-task-id');
  const detailPanel = page.locator('task-detail-panel');
  const closeDetailPanel = page.getByRole('button', {
    name: 'Close panel or drag to resize',
  });
  const notes = detailPanel.locator('inline-markdown');
  // The time row shows "spent / estimate" with no dedicated class any more.
  const timeSpent = detailPanel
    .locator('task-detail-item')
    .filter({ has: page.locator('mat-icon', { hasText: 'hourglass_empty' }) })
    .locator('.input-item__value');
  const noteText = 'Personal research for the onboarding checklist';
  await myTask.press('t');
  const timeDialog = page.locator('dialog-time-estimate');
  // The dialog moves focus to the estimate shortly after it opens. A fill() that is
  // already under way then types its text there instead.
  await expect(
    timeDialog.getByRole('textbox', { name: 'Estimate', exact: true }),
  ).toBeFocused();
  await timeDialog.getByRole('textbox', { name: 'Time Spent', exact: true }).fill('1h');
  await timeDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(timeDialog).toBeHidden();
  await taskPage.openTaskDetail(myTask);
  await expect(timeSpent).toContainText(/^\s*1h \//);

  await openNotesEditor(detailPanel);
  const editor = notes.locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(noteText);
  await editor.blur();
  await expect(notes).toContainText(noteText);
  await closeDetailPanel.press('Enter');

  await myTask.locator('task-title').click({ button: 'right' });
  await waitForMenuSettled(page);
  await page.getByRole('menuitem', { name: 'Assign to…', exact: true }).click();
  await expect(page.locator('.mat-mdc-menu-panel')).toHaveCount(2);
  await waitForMenuSettled(page);
  await page.getByRole('menuitem', { name: 'Maya Chen', exact: true }).click();

  const handedOff = previewRow(page, myTitle);
  await expect(handedOff.getByText(/Maya/)).toBeVisible();
  await expect(myTask).toHaveCount(0);
  await onlyMine.click();
  await expect(handedOff).toHaveCount(0);
  await expect(myTask).toHaveCount(0);

  // Search opens over the project, so the page and its loaded team overview
  // stay; the jump switches Only mine back to Everyone to show the task.
  await searchFor(page, myTitle);
  await searchResult(page, myTitle).click();
  await expect(page).toHaveURL(new RegExp(`/project/[^/]+/tasks\\?focusItem=${localId}`));
  await expect(everyone).toBeChecked();
  const openLocalCopy = handedOff.getByRole('button', { name: `Local copy ${myTitle}` });
  await expect(myTask).toHaveCount(0);
  await expect(openLocalCopy).toBeFocused();
  await expect(openLocalCopy).toHaveClass(/highlight-searched-task/);

  // From another view the jump builds the page again: search can focus the
  // native row before the team overview replaces it.
  await page.goto('/#/tag/TODAY/tasks');
  await workViewPage.waitForTaskList();
  await searchFor(page, myTitle);
  const releaseTeamOverview = Promise.withResolvers<void>();
  await page.route(
    '**/team-tasks',
    async (route) => {
      await releaseTeamOverview.promise;
      await route.fallback();
    },
    { times: 1 },
  );
  try {
    await searchResult(page, myTitle).click();
    await expect(page).toHaveURL(
      new RegExp(`/project/[^/]+/tasks\\?focusItem=${localId}`),
    );
    await expect(myTask).toBeFocused();
  } finally {
    releaseTeamOverview.resolve();
  }
  await expect(myTask).toHaveCount(0);
  await expect(openLocalCopy).toBeFocused();
  await expect(openLocalCopy).toHaveClass(/highlight-searched-task/);
  await page.keyboard.press('Enter');
  await expect(notes.getByText(noteText, { exact: true })).toBeVisible();
  await expect(timeSpent).toContainText(/^\s*1h \//);
  // The panel auto-focuses its first item ~200ms after opening; pressing Close
  // before that lets the focus move swallow the Enter.
  await expect(detailPanel.locator('task-detail-item').first()).toBeFocused();
  await closeDetailPanel.press('Enter');
  await expect(detailPanel).toBeHidden();
  await expect(openLocalCopy).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(detailPanel).toBeVisible();
  await onlyMine.click();
  await expect(detailPanel).toBeHidden();

  await projectPage.createProject('Personal errands');
  await projectPage.navigateToProjectByName('Personal errands');
  await workViewPage.addTask('Buy stamps');
  await expect(page.locator('task').filter({ hasText: 'Buy stamps' })).toBeVisible();
  await expect(everyone).toHaveCount(0);
  await expect(onlyMine).toHaveCount(0);
  await expect(page.locator('plainspace-claim-pool .claim-task')).toHaveCount(0);

  // Maya completes the task while we're away. Its local notes and time remain accessible.
  const handedOffTask = [...server.tasks.values()].find((task) => task.title === myTitle);
  expect(handedOffTask).toBeDefined();
  server.remoteEdit(handedOffTask!.id, { done: true });
  // The team endpoint can identify this copy even when the normal assignment poll fails.
  server.isTasksOffline = true;
  await new ProjectPage(page).navigateToProjectByName(PROJECT);
  await flushPendingWrites(page);
  await page.reload();
  await expect(everyone).toBeChecked();
  await expect(handedOff).toHaveCount(0);
  await expect(myTask.getByText('Local copy', { exact: true })).toBeVisible();
  await myTask.hover();
  await myTask.getByRole('button', { name: 'Show/hide task panel' }).click();
  await expect(
    page.locator('issue-sync-state .callout', {
      hasText: 'No longer in your Plainspace list',
    }),
  ).toBeVisible();
  await expect(notes.getByText(noteText, { exact: true })).toBeVisible();
  await expect(timeSpent).toContainText(/^\s*1h \//);
  await onlyMine.click();
  await expect(myTask).toHaveCount(0);
});

test('an older server keeps owned work in Only mine and unassigned work claimable', async ({
  page,
  workViewPage,
}) => {
  const server = await installFakePlainspace(page);
  server.isOldServer = true;
  server.addClaimableTask(TASK_ID, TITLE);
  await openSharedProject(page, 'pat_alice');
  await workViewPage.addTask('Proofread the setup guide');
  const mine = page.locator('task').filter({ hasText: 'Proofread the setup guide' });
  await expect(mine.getByText('Plainspace', { exact: true })).toBeVisible();
  await flushPendingWrites(page);
  await page.reload();

  await expect(
    claimRow(page).getByRole('button', { name: `Claim ${TITLE}` }),
  ).toBeVisible();
  await page.getByRole('radio', { name: 'Only mine', exact: true }).click();
  await expect(mine.getByText('You', { exact: true })).toBeVisible();
  await expect(claimRow(page)).toHaveCount(0);

  await page.getByRole('radio', { name: 'Everyone', exact: true }).click();
  await claimRow(page)
    .getByRole('button', { name: `More actions — ${TITLE}`, exact: true })
    .press('Enter');
  const claim = page.getByRole('menuitem', { name: 'Claim', exact: true });
  await expect(claim).toBeFocused();
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveCount(1);
  const claimed = waitForClaim(page);
  await claim.press('Enter');
  expect((await claimed).status()).toBe(200);
  await expect(localTask(page)).toBeVisible();
});

test('assigns an unclaimed task directly to a teammate from the row menu', async ({
  page,
}) => {
  const server = await installFakePlainspace(page);
  server.canEditTeamTasks = false;
  server.canScheduleTeamTasks = false;
  server.members.push({ id: 'member-maya', displayName: 'Maya' });
  server.addClaimableTask(TASK_ID, TITLE);
  let claimAttempts = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith(CLAIM_PATH)) {
      claimAttempts++;
    }
  });
  await openSharedProject(page, 'pat_alice');

  const row = claimRow(page);
  await row.click({ button: 'right' });
  const assign = page.getByRole('menuitem', { name: 'Assign to…', exact: true });
  await expect(assign).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Claim', exact: true })).toBeVisible();
  await expect(
    page.getByRole('menuitem', { name: 'Schedule task', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Rename', exact: true })).toHaveCount(
    0,
  );
  await waitForMenuSettled(page);
  await assign.click();
  await expect(page.getByRole('menuitem', { name: 'Bob', exact: true })).toBeVisible();
  const assigned = waitForAssignment(page);
  await waitForMenuSettled(page);
  await page.getByRole('menuitem', { name: 'Maya', exact: true }).click();

  const response = await assigned;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual({ assigneeId: 'member-maya' });
  await expect(row.getByText('Maya', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: `Claim ${TITLE}` })).toHaveCount(0);
  expect(server.teammateAssignments.get(TASK_ID)).toBe('member-maya');
  expect(claimAttempts).toBe(0);
  expect(await localIssueIds(page)).not.toContain(TASK_ID);
});

test('refreshes the unclaimed row when another member claims it before assignment', async ({
  page,
}) => {
  const server = await installFakePlainspace(page);
  server.members.push({ id: 'member-maya', displayName: 'Maya' });
  server.addClaimableTask(TASK_ID, TITLE);
  await openSharedProject(page, 'pat_alice');

  const releaseMembers = Promise.withResolvers<void>();
  await page.route(`**/spaces/${PLAINSPACE_SPACE.id}/members`, async (route) => {
    await releaseMembers.promise;
    await route.fallback();
  });
  const row = claimRow(page);
  await row.getByRole('button', { name: `More actions — ${TITLE}` }).press('Enter');
  // The menu focuses its first item after the next render; an ArrowDown sent
  // before that only reaches the first item, never "Assign to…".
  await expect(page.getByRole('menuitem', { name: 'Claim', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(
    page.getByRole('menuitem', { name: 'Assign to…', exact: true }),
  ).toBeFocused();
  try {
    await page.keyboard.press('ArrowRight');
    await expect(
      page.getByRole('menuitem', { name: 'Loading members…', exact: true }),
    ).toBeDisabled();
  } finally {
    releaseMembers.resolve();
  }
  const bob = page.getByRole('menuitem', { name: 'Bob', exact: true });
  const teammate = page.getByRole('menuitem', { name: 'Maya', exact: true });
  await expect(teammate).toBeVisible();
  await page.route(`**${ASSIGN_PATH}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      server.claimableIds.delete(TASK_ID);
      server.teammateAssignments.set(TASK_ID, 'member-bob');
    }
    await route.fallback();
  });
  const assigned = waitForAssignment(page);
  await page.keyboard.press('Home');
  await expect(bob).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(teammate).toBeFocused();
  await page.keyboard.press('Enter');

  expect((await assigned).status()).toBe(409);
  await expect(
    page.locator('mat-snack-bar-container', { hasText: /already claimed/i }),
  ).toBeVisible();
  await expect(row.getByText('Bob', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: `Claim ${TITLE}` })).toHaveCount(0);
  expect(server.teammateAssignments.get(TASK_ID)).toBe('member-bob');
  expect(await localIssueIds(page)).not.toContain(TASK_ID);
});

test('Everyone can add and rename Plainspace tasks without importing or assigning them', async ({
  page,
}) => {
  const server = await installFakePlainspace(page);
  await openSharedProject(page, 'pat_alice');

  const headerMenu = page.getByRole('button', {
    name: 'More actions — Plainspace tasks',
  });
  const addTask = page.getByRole('menuitem', {
    name: 'Add unassigned task',
    exact: true,
  });
  const rename = page.getByRole('menuitem', { name: 'Rename', exact: true });
  const dialog = page.getByRole('dialog');
  const input = dialog.getByRole('textbox');
  const newTitle = 'Proofread the setup guide';
  const heading = page.getByRole('heading', { name: 'Plainspace tasks', exact: true });
  await heading.click({ button: 'right' });
  await expect(addTask).toBeVisible();
  await expect(rename).toHaveCount(0);
  await page.keyboard.press('Escape');
  await headerMenu.press('Enter');
  await expect(rename).toHaveCount(0);
  await expect(addTask).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await expect(dialog).toHaveAccessibleName('Add unassigned task');
  await expect(input).toHaveValue('');
  const add = dialog.getByRole('button', { name: 'Add', exact: true });
  await expect(add).toBeDisabled();
  await input.fill('   ');
  await input.press('Enter');
  await expect(add).toBeDisabled();
  await input.fill(newTitle);
  const teammate = server.addAssignedTask('teammate-task', `  ${TITLE}  `, 'member-bob');
  const teammatePath = `${TEAM_TASKS_PATH}/${teammate.id}`;
  const teammateRenames: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && request.url().endsWith(teammatePath)) {
      teammateRenames.push(request.postDataJSON());
    }
  });
  const created = page.waitForResponse(
    (res) => res.url().endsWith(TEAM_TASKS_PATH) && res.request().method() === 'POST',
  );
  await input.press('Enter');
  const createResponse = await created;
  await expect(headerMenu).toBeFocused();
  expect(createResponse.status()).toBe(201);
  expect(createResponse.request().postDataJSON()).toEqual({ title: newTitle });
  const createdTask = [...server.tasks.values()].find((task) => task.title === newTitle)!;
  await expect(
    previewRow(page, newTitle).getByRole('button', { name: `Claim ${newTitle}` }),
  ).toBeVisible();

  await previewRow(page, TITLE).getByRole('link').click({ button: 'right' });
  await expect(page.getByRole('menu')).toHaveCount(0);
  await previewRow(page, TITLE).click({ button: 'right' });
  await waitForMenuSettled(page);
  await addTask.click();
  await expect(input).toHaveValue('');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(previewRow(page, TITLE)).toBeFocused();

  await previewRow(page, TITLE)
    .getByRole('button', { name: `More actions — ${TITLE}`, exact: true })
    .press('Enter');
  await rename.press('Enter');
  await expect(dialog).toHaveAccessibleName(`Rename ${TITLE}`);
  await expect(input).toHaveValue(teammate.title);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(
    previewRow(page, TITLE).getByRole('button', { name: `More actions — ${TITLE}` }),
  ).toBeFocused();

  for (const task of [createdTask, teammate]) {
    const oldTitle = task.title.trim();
    const title = `${oldTitle} before launch`;
    await previewRow(page, oldTitle).click({ button: 'right' });
    await waitForMenuSettled(page);
    await rename.click();
    await expect(input).toHaveValue(task.title);
    await input.fill(title);
    const renamed = page.waitForResponse(
      (res) =>
        res.url().endsWith(`${TEAM_TASKS_PATH}/${task.id}`) &&
        res.request().method() === 'PATCH',
    );
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    const renameResponse = await renamed;
    expect(renameResponse.status()).toBe(200);
    expect(renameResponse.request().postDataJSON()).toEqual({ title });
    await expect(previewRow(page, title)).toBeVisible();
    await expect(previewRow(page, oldTitle)).toHaveCount(0);
  }
  expect(teammateRenames).toEqual([{ title: `${TITLE} before launch` }]);

  expect([...server.claimableIds]).toEqual([createdTask.id]);
  expect([...server.teammateAssignments]).toEqual([[teammate.id, 'member-bob']]);
  expect(server.assignedIds.size).toBe(0);
  const localTasks = await localIssueIds(page);
  expect(localTasks).not.toContain(createdTask.id);
  expect(localTasks).not.toContain(teammate.id);

  await page.getByRole('radio', { name: 'Only mine', exact: true }).click();
  await expect(headerMenu).toHaveCount(0);
});

test('Everyone can schedule shared tasks without assigning or importing them', async ({
  page,
}) => {
  const server = await installFakePlainspace(page);
  server.canEditTeamTasks = false;
  server.canAssignUnclaimedTasks = false;
  server.addClaimableTask(TASK_ID, TITLE);
  const repeating = server.addAssignedTask(
    'team-repeat',
    'Review the setup guide',
    'member-bob',
  );
  const initialTime = new Date(2032, 6, 16, 10).toISOString();
  server.remoteEdit(repeating.id, { isRecurring: true, scheduledAt: initialTime });
  const writes: unknown[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PATCH' && request.url().includes(`${TEAM_TASKS_PATH}/`)) {
      writes.push(request.postDataJSON());
    }
  });
  await openSharedProject(page, 'pat_alice');

  const unassigned = claimRow(page);
  const assigned = previewRow(page, repeating.title);
  const schedule = page.getByRole('menuitem', { name: 'Schedule task', exact: true });
  const reschedule = page.getByRole('menuitem', { name: 'Reschedule', exact: true });
  const unschedule = page.getByRole('menuitem', { name: 'Unschedule task', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Select Date and Time' });
  const date = dialog.getByRole('textbox', { name: 'Date', exact: true });
  const time = dialog.getByRole('combobox', { name: 'Time', exact: true });
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  const waitForScheduleWrite = (id: string): Promise<Response> =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith(`${TEAM_TASKS_PATH}/${id}`) &&
        response.request().method() === 'PATCH',
    );

  await expect(unassigned.getByText('Unassigned', { exact: true })).toBeVisible();
  await expect(assigned.getByText('Bob', { exact: true })).toBeVisible();
  await expect(assigned.locator('time')).toHaveAttribute('datetime', initialTime);
  await expect(unassigned.locator('time')).toHaveCount(0);
  await unassigned.click({ button: 'right' });
  await waitForMenuSettled(page);
  await schedule.click();
  await date.fill('17/07/2032');
  const scheduled = waitForScheduleWrite(TASK_ID);
  await save.click();
  expect((await scheduled).status()).toBe(200);
  const scheduledAt = new Date(2032, 6, 17).toISOString();
  await expect(unassigned.locator('time')).toHaveAttribute('datetime', scheduledAt);

  await flushPendingWrites(page);
  await page.reload();
  await expect(unassigned.locator('time')).toHaveAttribute('datetime', scheduledAt);
  await unassigned.click({ button: 'right' });
  await waitForMenuSettled(page);
  await reschedule.click();
  await expect(date).toHaveValue('17/07/2032');
  await time.fill('14:30');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(unassigned.locator('time')).toHaveAttribute('datetime', scheduledAt);
  expect(writes).toEqual([{ scheduledAt }]);

  await assigned.click({ button: 'right' });
  await expect(unschedule).toHaveCount(0);
  await waitForMenuSettled(page);
  await reschedule.click();
  await expect(date).toHaveValue('16/07/2032');
  await expect(time).toHaveValue('10:00');
  await time.fill('14:30');
  const rescheduled = waitForScheduleWrite(repeating.id);
  await save.click();
  expect((await rescheduled).status()).toBe(200);
  const rescheduledAt = new Date(2032, 6, 16, 14, 30).toISOString();
  await expect(assigned.locator('time')).toHaveAttribute('datetime', rescheduledAt);

  await unassigned.click({ button: 'right' });
  const cleared = waitForScheduleWrite(TASK_ID);
  await waitForMenuSettled(page);
  await unschedule.click();
  expect((await cleared).status()).toBe(200);
  await expect(unassigned.locator('time')).toHaveCount(0);
  expect(writes).toEqual([
    { scheduledAt },
    { scheduledAt: rescheduledAt },
    { scheduledAt: null },
  ]);
  expect(server.tasks.get(TASK_ID)?.scheduledAt).toBeNull();
  expect(server.tasks.get(repeating.id)?.scheduledAt).toBe(rescheduledAt);
  expect(server.tasks.get(repeating.id)?.isRecurring).toBe(true);
  expect([...server.claimableIds]).toEqual([TASK_ID]);
  expect([...server.teammateAssignments]).toEqual([[repeating.id, 'member-bob']]);
  const localTasks = await localIssueIds(page);
  expect(localTasks).not.toContain(TASK_ID);
  expect(localTasks).not.toContain(repeating.id);
});

test.describe('shared task menus on touchscreens', () => {
  test.use({ hasTouch: true });

  test('exposes the header and task actions at phone width', async ({ page }) => {
    const server = await installFakePlainspace(page);
    const title = 'Review the updated getting started guide before the release';
    server.addClaimableTask(TASK_ID, title);
    await openSharedProject(page, 'pat_alice');
    await page.setViewportSize({ width: 390, height: 844 });

    const heading = page.getByRole('heading', { name: 'Plainspace tasks', exact: true });
    await heading.getByRole('button').tap();
    await expect(
      page.getByRole('menuitem', { name: 'Add unassigned task' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    const titleButton = previewRow(page, title).getByRole('button', {
      name: `More actions — ${title}`,
    });
    const ellipsis = titleButton.locator('.menu-cue');
    await expect(ellipsis).toBeInViewport();
    await expect(ellipsis).toBeVisible();
    await ellipsis.tap();
    await expect(
      page.getByRole('menuitem', { name: 'Rename', exact: true }),
    ).toBeVisible();
    await waitForMenuSettled(page);
    await page.getByRole('menuitem', { name: 'Assign to…', exact: true }).tap();
    const member = page.getByRole('menuitem', { name: 'Bob', exact: true });
    await expect(member).toBeVisible();
    await waitForMenuSettled(page);
    const assigned = waitForAssignment(page);
    await member.tap();
    expect((await assigned).status()).toBe(200);
    await expect(previewRow(page, title).getByText('Bob', { exact: true })).toBeVisible();
  });
});

test('a team list without write support only offers Claim on unclaimed tasks', async ({
  page,
}) => {
  const server = await installFakePlainspace(page);
  server.canEditTeamTasks = false;
  server.canAssignUnclaimedTasks = false;
  server.canScheduleTeamTasks = false;
  server.addAssignedTask('teammate-task', 'Review the setup guide', 'member-bob');
  server.addClaimableTask(TASK_ID, TITLE);
  await openSharedProject(page, 'pat_alice');

  const assignedRow = previewRow(page, 'Review the setup guide');
  await expect(assignedRow.getByText(/Bob/)).toBeVisible();
  await expect(assignedRow.locator('.team-avatar')).toHaveText('B');
  await expect(assignedRow.locator('.team-avatar')).toHaveCSS('--member-color', '');
  await expect(
    claimRow(page).getByRole('button', { name: `Claim ${TITLE}` }),
  ).toBeVisible();
  await previewRow(page, 'Review the setup guide').click({ button: 'right' });
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'More actions — Plainspace tasks' }),
  ).toHaveCount(0);
  await claimRow(page).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Claim', exact: true })).toBeVisible();
  await expect(page.getByRole('menu').getByRole('menuitem')).toHaveCount(1);
});

test('Only mine shows tasks assigned to me while their local import is pending', async ({
  page,
}) => {
  const server = await installFakePlainspace(page);
  server.addAssignedTask(TASK_ID, TITLE);
  server.isTasksOffline = true;
  await openSharedProject(page, 'pat_alice');

  const everyone = page.getByRole('radio', { name: 'Everyone', exact: true });
  const onlyMine = page.getByRole('radio', { name: 'Only mine', exact: true });
  const remoteTask = previewRow(page, TITLE);
  await onlyMine.click();
  await expect(onlyMine).toBeChecked();
  await expect(remoteTask.getByText('You', { exact: true })).toBeVisible();
  await expect(remoteTask.getByRole('button')).toHaveCount(0);
  await expect(
    remoteTask.getByRole('link', { name: 'Open in Plainspace' }),
  ).toBeVisible();
  await expect(localTask(page)).toHaveCount(0);

  await flushPendingWrites(page);
  server.isTasksOffline = false;
  await page.reload();
  await expect(everyone).toBeChecked();
  await onlyMine.click();
  await page.locator('.backlog split button').click();
  await expect(localTask(page)).toBeVisible();
  await expect(localTask(page)).toHaveCount(1);
  await expect(remoteTask).toHaveCount(0);
  await everyone.click();
  await expect(localTask(page)).toBeVisible();
  await expect(remoteTask).toHaveCount(0);
});

test('two members can claim from the project list and only the winner imports the task', async ({
  page,
  browser,
  baseURL,
  contextOptions,
  userAgent,
}) => {
  const server = await installFakePlainspace(page);
  server.tokenEmails.set('pat_alice', 'alice@e2e.test');
  server.tokenEmails.set('pat_bob', 'bob@e2e.test');
  server.members.push({ id: 'member-alice', displayName: 'Alice' });
  server.memberIdsByToken.set('pat_alice', 'member-alice');
  server.memberIdsByToken.set('pat_bob', 'member-bob');
  server.addClaimableTask(TASK_ID, TITLE);
  const remaining = server.addClaimableTask(
    'ba133a23-b064-4e55-91e7-34985007fd50',
    'Review setup guide',
  );
  await openSharedProject(page, 'pat_alice');

  const otherContext = await browser.newContext({
    ...contextOptions,
    baseURL,
    // Keep the first test context's test-only onboarding defaults.
    userAgent: `${userAgent ?? 'Chrome'} PLAYWRIGHT`,
  });
  try {
    const other = await otherContext.newPage();
    const errors = attachPageErrorCollector(other, 'second member');
    installDevErrorDialogHandler(other, 'second member');
    await other.addInitScript(skipOnboardingForE2E);
    await installFakePlainspace(other, server);
    await other.goto('/');
    await waitForAppReady(other);

    await openSharedProject(other, 'pat_bob');

    await expect(claimRow(page)).toBeVisible();
    await expect(claimRow(other)).toBeVisible();
    const claimButtonName = `Claim ${TITLE}`;
    const winnerClaim = claimRow(page).getByRole('button', { name: claimButtonName });
    const loserClaim = claimRow(other).getByRole('button', { name: claimButtonName });
    await expect(winnerClaim).toBeVisible();
    await expect(loserClaim).toBeVisible();
    await expect(localTask(page)).toHaveCount(0);
    await expect(localTask(other)).toHaveCount(0);
    await expect(page.locator('.backlog split button')).toBeVisible();
    await expect(page.locator('backlog')).toHaveCount(0);

    await claimRow(page).getByRole('link', { name: 'Open in Plainspace' }).focus();
    await page.keyboard.press('Tab');
    await expect(winnerClaim).toBeFocused();
    const resumeClaim = Promise.withResolvers<void>();
    let claimAttempts = 0;
    await page.route(`**${CLAIM_PATH}`, async (route) => {
      claimAttempts++;
      await resumeClaim.promise;
      await route.fallback();
    });
    const won = waitForClaim(page);
    try {
      await page.keyboard.press('Enter');
      await expect(winnerClaim).toHaveAttribute('aria-busy', 'true');
      await expect(winnerClaim).toBeFocused();
      await expect(winnerClaim.locator('mat-progress-spinner')).toBeVisible();
      await page.keyboard.press('Enter');
    } finally {
      resumeClaim.resolve();
    }
    expect((await won).status()).toBe(200);

    // Bob clicks the same row from the list he loaded before Alice's claim.
    const lost = waitForClaim(other);
    await loserClaim.focus();
    await other.keyboard.press('Enter');
    expect((await lost).status()).toBe(409);
    const conflictMessage = other.locator('mat-snack-bar-container', {
      hasText: /already claimed/i,
    });
    await expect(conflictMessage).toBeVisible();
    await expect(loserClaim).toHaveCount(0);
    await expect(claimRow(other).getByText(/Alice/)).toBeVisible();
    const nextClaim = other.getByRole('button', { name: 'Claim Review setup guide' });
    await expect(nextClaim).toBeFocused();

    // The final preview also disappears if its remote task has been deleted.
    server.tasks.delete(remaining.id);
    server.claimableIds.delete(remaining.id);
    const releaseMissing = Promise.withResolvers<void>();
    await other.route(`**/tasks/${remaining.id}/claim`, async (route) => {
      await releaseMissing.promise;
      await route.fallback();
    });
    try {
      await other.keyboard.press('Enter');
      await expect(nextClaim).toHaveAttribute('aria-busy', 'true');
      await other.keyboard.press('Shift+Tab');
      await expect(previewRow(other, remaining.title).getByRole('link')).toBeFocused();
    } finally {
      releaseMissing.resolve();
    }
    await expect(nextClaim).toHaveCount(0);
    await expect(
      other.getByRole('region', { name: 'Task List', exact: true }),
    ).toBeFocused();
    await other
      .locator('mat-snack-bar-container', { hasText: /no longer available/i })
      .locator('button.close')
      .click();
    await other.locator('.backlog split button').click();
    await expect(other.locator('backlog task-list')).toBeVisible();
    await expect(localTask(other)).toHaveCount(0);

    const claimedTask = localTask(page);
    await expect(claimedTask).toHaveCount(1);
    await expect(page.locator('backlog').getByText(TITLE, { exact: true })).toBeVisible();
    await expect(claimedTask).toBeFocused();
    await expect(claimRow(page)).toHaveCount(0);
    expect(claimAttempts).toBe(1);
    assertNoRuntimeBrowserErrors(errors, 'second member');
  } finally {
    await otherContext.close();
  }
});
