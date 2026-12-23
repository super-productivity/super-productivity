import { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { addFamily, indent, openInbox } from '../../utils/nested-subtask-sync';
import { flushPendingWrites } from '../../utils/waits';

// Phase 1b: every way to create or undo a third level from the UI — the
// default keyboard combos, the context menu and the detail panel's add
// button — and moving rows within the displayed tree.

const INDENT = 'Alt+Shift+ArrowRight';
const OUTDENT = 'Alt+Shift+ArrowLeft';
const ADD_UNDER = 'Alt+a';

// Rows in the main list only: the detail panel repeats titles.
const MAIN_TITLE = 'task-title:not(task-detail-panel *)';

const titlesIn = (scope: Locator | Page, prefix: string): Locator =>
  scope.locator(MAIN_TITLE).filter({ hasText: prefix });

// `hasText` on a row would also match the middle task containing it.
const rowOf = (page: Page, title: string): Locator =>
  page
    .locator(MAIN_TITLE)
    .filter({ hasText: new RegExp(`${title}\\s*$`) })
    .locator('xpath=ancestor::task[1]')
    // A regrouped row leaves its old list with an animation, briefly twice.
    .and(page.locator('task:not(.ng-animating)'));

const end = (name: string): RegExp => new RegExp(`-${name}\\s*$`);

const pressOn = async (task: Locator, combo: string): Promise<void> => {
  await task.focus();
  await task.press(combo);
};

const clickMenuItem = async (
  page: Page,
  task: Locator,
  name: string | RegExp,
): Promise<void> => {
  await task.locator('task-title').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name }).click();
};

const fillDraft = async (page: Page, title: string): Promise<void> => {
  const draft = page.locator('.e2e-add-subtask-input');
  await draft.waitFor({ state: 'visible' });
  await draft.fill(title);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  // The draft fades out; the next one would briefly coexist with it.
  await expect(draft).toHaveCount(0);
};

test.describe('Nested subtask editing', () => {
  test('indents and outdents with the keyboard and refuses a fourth level', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const p = testPrefix;
    await workViewPage.waitForTaskList();
    await workViewPage.addTask(`${p}-Parent`);
    const parent = taskPage.getTaskByText(`${p}-Parent`);
    for (const name of ['A', 'B', 'C']) {
      await workViewPage.addSubTask(parent, `${p}-${name}`);
    }
    const sub = (name: string): Locator => rowOf(page, `${p}-${name}`);
    const nestedIn = (name: string): Locator => taskPage.getSubTasks(sub(name));

    // The combo does nothing while the title is being edited.
    await sub('B').locator('task-title').click();
    await expect(sub('B').locator('task-title textarea')).toBeFocused();
    await page.keyboard.press(INDENT);
    await page.keyboard.press('Escape');
    await expect(nestedIn('A')).toHaveCount(0);

    await pressOn(sub('B'), INDENT);
    await expect(nestedIn('A')).toHaveCount(1);
    // The old row finishes leaving: B is listed once, inside A.
    await expect(page.locator(`task#${await sub('B').getAttribute('id')}`)).toHaveCount(
      1,
      {
        timeout: 3000,
      },
    );
    // C's row above is now A (B sits inside A), so C joins A's group.
    await pressOn(sub('C'), INDENT);
    await expect(titlesIn(nestedIn('A'), p)).toHaveText([end('B'), end('C')]);
    await expect(sub('C')).toBeFocused();

    // A task with nested children, or a nested one, can't go deeper.
    await pressOn(sub('A'), INDENT);
    await expect(page.getByText('Tasks nest up to three levels')).toBeVisible();
    await pressOn(sub('C'), INDENT);
    await expect(titlesIn(nestedIn('A'), p)).toHaveText([end('B'), end('C')]);

    await pressOn(sub('B'), OUTDENT);
    await expect(titlesIn(nestedIn('A'), p)).toHaveText([end('C')]);
    // The old row is gone by now and must not have kept the focus.
    await expect(page.locator(`task#${await sub('B').getAttribute('id')}`)).toHaveCount(
      1,
    );
    await expect(sub('B')).toBeFocused();

    await flushPendingWrites(page);
    await page.reload();
    await workViewPage.waitForTaskList();
    await expect(titlesIn(nestedIn('A'), p)).toHaveText([end('C')]);
    await expect(titlesIn(page, p)).toHaveText([
      end('Parent'),
      end('A'),
      end('C'),
      end('B'),
    ]);
  });

  test('adds sub-subtasks from the context menu and the detail panel', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const p = testPrefix;
    await workViewPage.waitForTaskList();
    await workViewPage.addTask(`${p}-Parent`);
    const parent = taskPage.getTaskByText(`${p}-Parent`);
    await workViewPage.addSubTask(parent, `${p}-M`);
    await workViewPage.addSubTask(parent, `${p}-X`);
    const sub = (name: string): Locator => rowOf(page, `${p}-${name}`);
    const nestedIn = (name: string): Locator => taskPage.getSubTasks(sub(name));

    await clickMenuItem(page, sub('X'), 'Add subtask');
    await fillDraft(page, `${p}-ByMenu`);
    await expect(titlesIn(nestedIn('X'), p)).toHaveText([end('ByMenu')]);

    // `A` keeps adding a sibling: at level 2 a subtask, in a group a member.
    await pressOn(sub('M'), 'a');
    await fillDraft(page, `${p}-Sibling`);
    await pressOn(sub('ByMenu'), 'a');
    await fillDraft(page, `${p}-InGroup`);
    await expect(titlesIn(nestedIn('X'), p)).toHaveText([end('ByMenu'), end('InGroup')]);
    await expect(nestedIn('M')).toHaveCount(0);
    await expect(titlesIn(page, p)).toHaveText([
      end('Parent'),
      end('M'),
      end('X'),
      end('ByMenu'),
      end('InGroup'),
      end('Sibling'),
    ]);

    await taskPage.openTaskDetail(sub('M'));
    const panel = page.locator('task-detail-panel');
    await panel.getByRole('button', { name: 'Add subtask' }).click();
    await fillDraft(page, `${p}-ByPanel`);
    await expect(titlesIn(nestedIn('M'), p)).toHaveText([end('ByPanel')]);
    // M's panel lists its nested children.
    await expect(panel.locator('task task-title').filter({ hasText: p })).toHaveText([
      end('ByPanel'),
    ]);
  });

  test('adds under the focused task with Alt+A', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const p = testPrefix;
    await workViewPage.waitForTaskList();
    await workViewPage.addTask(`${p}-Parent`);
    const parent = taskPage.getTaskByText(`${p}-Parent`);
    await workViewPage.addSubTask(parent, `${p}-M`);
    await workViewPage.addSubTask(parent, `${p}-X`);
    const sub = (name: string): Locator => rowOf(page, `${p}-${name}`);
    const nestedInM = titlesIn(taskPage.getSubTasks(sub('M')), p);
    const draft = page.locator('.e2e-add-subtask-input');

    await pressOn(sub('M'), ADD_UNDER);
    await fillDraft(page, `${p}-G1`);
    await expect(nestedInM).toHaveText([end('G1')]);
    // Cancelling the draft goes back to the row it was opened from.
    await expect(sub('M')).toBeFocused();

    // A fourth level isn't possible, so it says so and opens nothing.
    await pressOn(sub('G1'), ADD_UNDER);
    await expect(page.getByText('Tasks nest up to three levels')).toBeVisible();
    await expect(draft).toHaveCount(0);

    // On a main task it adds a subtask, the same as `A`.
    await pressOn(sub('Parent'), ADD_UNDER);
    await fillDraft(page, `${p}-Y`);
    await expect(titlesIn(page, p)).toHaveText([
      end('Parent'),
      end('M'),
      end('G1'),
      end('X'),
      end('Y'),
    ]);

    // Inside the details it adds to the task shown there...
    const panel = page.locator('task-detail-panel');
    // The middle of the whole row is over its nested rows.
    await taskPage.openTaskDetail(sub('M').locator('.first-line').first());
    await expect(panel.locator(':focus')).toBeVisible();
    await page.keyboard.press(ADD_UNDER);
    await fillDraft(page, `${p}-G2`);
    await expect(nestedInM).toHaveText([end('G1'), end('G2')]);

    // ...and on a subtask listed there, under that subtask.
    await panel
      .locator('task-detail-item')
      .filter({ hasText: `${p}-Parent` })
      .click();
    await panel.getByText('Subtasks (5)').click();
    const rowInPanel = panel
      .locator('task')
      .filter({ hasText: `${p}-M` })
      .first();
    await pressOn(rowInPanel, ADD_UNDER);
    await expect(draft).toHaveCount(1);
    await fillDraft(page, `${p}-G3`);
    await expect(nestedInM).toHaveText([end('G1'), end('G2'), end('G3')]);

    // `A` or Ctrl+Enter on a nested row there adds to its group, like in the list.
    // M also has a row in the list, but the input has to open in this one.
    const nestedInPanel = rowInPanel.locator('task').filter({ hasText: `${p}-G3` });
    for (const [combo, name] of [
      ['Control+Enter', 'G4'],
      ['a', 'G5'],
    ]) {
      await pressOn(nestedInPanel, combo);
      await expect(panel.locator('.e2e-add-subtask-input')).toBeFocused();
      await fillDraft(page, `${p}-${name}`);
      await expect(nestedInPanel).toBeFocused();
    }
    await expect(nestedInM).toHaveText(['G1', 'G2', 'G3', 'G4', 'G5'].map(end));
  });

  test('indents and outdents from the context menu', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const p = testPrefix;
    await workViewPage.waitForTaskList();
    await workViewPage.addTask(`${p}-Parent`);
    const parent = taskPage.getTaskByText(`${p}-Parent`);
    await workViewPage.addSubTask(parent, `${p}-M`);
    await workViewPage.addSubTask(parent, `${p}-Y`);
    const sub = (name: string): Locator => rowOf(page, `${p}-${name}`);

    await clickMenuItem(page, sub('Y'), 'Nest under the task above');
    await expect(titlesIn(taskPage.getSubTasks(sub('M')), p)).toHaveText([end('Y')]);
    await expect(sub('Y')).toBeFocused();

    await clickMenuItem(page, sub('Y'), 'Move out of the nested group');
    await expect(taskPage.getSubTasks(sub('M'))).toHaveCount(0);
    await expect(titlesIn(page, p)).toHaveText([end('Parent'), end('M'), end('Y')]);
    await expect(sub('Y')).toBeFocused();
  });

  test('moves the collapsed main task from its tracked nested child', async ({
    page,
    workViewPage: workView,
    testPrefix: p,
  }) => {
    const client = { page, workView };
    await openInbox(client);
    await workView.addTask(`${p}-Other`);
    await addFamily(client, `${p}-Parent`, [`${p}-M`, `${p}-G`]);
    await indent(client, `${p}-G`);
    const child = rowOf(page, `${p}-G`);
    await pressOn(child, 'y');
    await expect(child).toHaveClass(/isCurrent/);
    await rowOf(page, `${p}-Parent`).locator('.toggle-sub-tasks-btn').first().click();
    await expect(titlesIn(page, p)).toHaveText([end('Parent'), end('G'), end('Other')]);

    await pressOn(child, 'Control+Shift+ArrowDown');
    await expect(titlesIn(page, p)).toHaveText([end('Other'), end('Parent'), end('G')]);
    await expect(child).toBeFocused();
  });

  test('moves rows up and down in the displayed order', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const p = testPrefix;
    await workViewPage.waitForTaskList();
    await workViewPage.addTask(`${p}-Parent`);
    const parent = taskPage.getTaskByText(`${p}-Parent`);
    for (const name of ['M', 'G1', 'G2', 'X']) {
      await workViewPage.addSubTask(parent, `${p}-${name}`);
    }
    const sub = (name: string): Locator => rowOf(page, `${p}-${name}`);
    // Each waits until the row is nested: the titles below read the same without it,
    // and a second press during the first move can get lost.
    await indent({ page }, `${p}-G1`);
    await indent({ page }, `${p}-G2`);
    await expect(titlesIn(page, p)).toHaveText([
      end('Parent'),
      end('M'),
      end('G1'),
      end('G2'),
      end('X'),
    ]);

    // X moves above M's whole group; G2 moves within its group.
    await pressOn(sub('X'), 'Control+Shift+ArrowUp');
    await expect(titlesIn(page, p)).toHaveText([
      end('Parent'),
      end('X'),
      end('M'),
      end('G1'),
      end('G2'),
    ]);
    await pressOn(sub('G2'), 'Control+Shift+ArrowUp');
    await expect(titlesIn(page, p)).toHaveText([
      end('Parent'),
      end('X'),
      end('M'),
      end('G2'),
      end('G1'),
    ]);

    await flushPendingWrites(page);
    await page.reload();
    await workViewPage.waitForTaskList();
    await expect(titlesIn(page, p)).toHaveText([
      end('Parent'),
      end('X'),
      end('M'),
      end('G2'),
      end('G1'),
    ]);
  });
});
