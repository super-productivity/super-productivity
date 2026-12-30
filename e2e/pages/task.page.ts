import { expect, Locator, Page } from '@playwright/test';
import { BasePage } from './base.page';
import { cssSelectors } from '../constants/selectors';
import { waitForAngularStability } from '../utils/waits';

const { TASK, FIRST_TASK, TASK_DONE_BTN, SUB_TASK } = cssSelectors;

export class TaskPage extends BasePage {
  constructor(page: Page, testPrefix: string = '') {
    super(page, testPrefix);
  }

  /**
   * Get a task by index (1-based)
   */
  getTask(index: number = 1): Locator {
    if (index === 1) {
      return this.page.locator(FIRST_TASK);
    }
    return this.page.locator(TASK).nth(index - 1);
  }

  /**
   * Get a task by text content
   */
  getTaskByText(text: string): Locator {
    return this.page.locator(TASK).filter({ hasText: text });
  }

  /**
   * Get all tasks
   */
  getAllTasks(): Locator {
    return this.page.locator(TASK);
  }

  /**
   * Get task count
   */
  async getTaskCount(): Promise<number> {
    return await this.page.locator(TASK).count();
  }

  /**
   * Get task title element for a specific task
   */
  getTaskTitle(task: Locator): Locator {
    return task.locator('task-title');
  }

  /**
   * Mark a task as done
   */
  async markTaskAsDone(task: Locator): Promise<void> {
    await task.waitFor({ state: 'visible' });
    // The done-confirmation strategy differs for real <task> rows vs. wrapper
    // components (<planner-task> etc.) that render the same done-toggle. Key it
    // off the element actually being a <task>, not off `data-task-id` presence:
    // <planner-task> also carries `data-task-id` in the Planner overdue list
    // (#8851), but querying `document.querySelectorAll('task')` for it finds
    // nothing, so the <task> strategy would hang for a wrapper.
    const isTaskHost = (await task.evaluate((el) => el.tagName.toLowerCase())) === 'task';
    const taskId = isTaskHost ? await task.getAttribute('data-task-id') : null;
    await task.hover();

    // Give hover effects time to settle
    await this.page.waitForTimeout(100);

    const doneBtn = task.locator(TASK_DONE_BTN);
    await doneBtn.waitFor({ state: 'visible', timeout: 5000 });
    await doneBtn.click();

    if (taskId) {
      // <task> rows: the done animation can briefly render old and new rows
      // with the same id, so wait until every matching row reflects done.
      await this.page.waitForFunction(
        (id) => {
          const matchingTasks = Array.from(document.querySelectorAll('task')).filter(
            (el) => el.getAttribute('data-task-id') === id,
          );
          return (
            matchingTasks.length > 0 &&
            matchingTasks.every((el) => el.classList.contains('isDone'))
          );
        },
        taskId,
        { timeout: 10000 },
      );
    } else {
      // Wrappers like <planner-task> (Boards) can relocate the task to another
      // panel on done (e.g. IN_PROGRESS → DONE), detaching this locator — so a
      // done-state assertion here is unreliable. Let the toggle's 200ms
      // animation and state change settle; callers assert the resulting panel.
      await this.page.waitForTimeout(300);
    }
    await waitForAngularStability(this.page);
  }

  /**
   * Mark the first task as done
   */
  async markFirstTaskAsDone(): Promise<void> {
    const firstTask = this.getTask(1);
    await this.markTaskAsDone(firstTask);
  }

  /**
   * Edit task title
   */
  async editTaskTitle(task: Locator, newTitle: string): Promise<void> {
    // By id: a row that was found by its title is lost once the new one is typed.
    const taskId = await task.getAttribute('data-task-id');
    await this.getTaskTitle(task).first().click();

    const textarea = this.page.locator(`task[data-task-id="${taskId}"] textarea`).first();
    // The app moves the cursor to the end a moment after the click. If that comes
    // in the middle of fill(), the new title ends up behind the old one.
    await expect(async () => {
      await textarea.fill(newTitle);
      await expect(textarea).toHaveValue(newTitle, { timeout: 100 });
    }).toPass({ timeout: 10000 });
    await this.page.keyboard.press('Tab'); // Blur to save
    await waitForAngularStability(this.page);
  }

  /**
   * Open task detail panel (additional info)
   */
  async openTaskDetail(task: Locator): Promise<void> {
    await task.waitFor({ state: 'visible' });
    const showDetailBtn = this.page.getByRole('button', {
      name: 'Show/hide task panel',
    });
    // The button only renders while the row is hovered. Right after a reload
    // the list can still shift (e.g. the overdue panel settling), moving the
    // row out from under the pointer so the button disappears mid-click —
    // re-hover and retry instead of waiting on a detached button.
    await expect(async () => {
      await task.hover();
      await showDetailBtn.click({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
    await this.page.waitForTimeout(300);
  }

  /**
   * Open detail panel for the first task
   */
  async openFirstTaskDetail(): Promise<void> {
    const firstTask = this.getTask(1);
    await this.openTaskDetail(firstTask);
  }

  /**
   * Get subtasks for a task
   */
  getSubTasks(task: Locator): Locator {
    return task.locator(SUB_TASK);
  }

  /**
   * Get subtask count for a task
   */
  async getSubTaskCount(task: Locator): Promise<number> {
    return await this.getSubTasks(task).count();
  }

  /**
   * Check if a task is marked as done
   */
  async isTaskDone(task: Locator): Promise<boolean> {
    const classes = await task.getAttribute('class');
    return classes?.includes('isDone') || false;
  }

  /**
   * Get done tasks
   */
  getDoneTasks(): Locator {
    return this.page.locator(`${TASK}.isDone`);
  }

  /**
   * Get undone tasks
   */
  getUndoneTasks(): Locator {
    return this.page.locator(`${TASK}:not(.isDone)`);
  }

  /**
   * Get done task count
   */
  async getDoneTaskCount(): Promise<number> {
    return await this.getDoneTasks().count();
  }

  /**
   * Get undone task count
   */
  async getUndoneTaskCount(): Promise<number> {
    return await this.getUndoneTasks().count();
  }

  /**
   * Wait for a task to appear with specific text
   */
  async waitForTaskWithText(text: string, timeout: number = 10000): Promise<Locator> {
    const task = this.getTaskByText(text);
    await task.waitFor({ state: 'visible', timeout });
    return task;
  }

  /**
   * Wait for task count to match expected count
   */
  async waitForTaskCount(expectedCount: number, timeout: number = 10000): Promise<void> {
    await this.page.waitForFunction(
      (args) => {
        const currentCount = document.querySelectorAll('task, planner-task').length;
        return currentCount === args.expectedCount;
      },
      { expectedCount },
      { timeout },
    );
  }

  /**
   * Get task tags
   */
  getTaskTags(task: Locator): Locator {
    return task.locator('tag');
  }

  /**
   * Check if task has a specific tag
   */
  async taskHasTag(task: Locator, tagName: string): Promise<boolean> {
    // One snapshot of all tags: count() + nth(i).textContent() would wait out its
    // whole timeout on a tag that a re-render removed in between.
    const tagTexts = await this.getTaskTags(task).allTextContents();
    return tagTexts.some((tagText) => tagText.includes(tagName));
  }

  /**
   * Toggle task detail panel
   */
  async toggleTaskDetail(task: Locator): Promise<void> {
    await task.hover();
    const toggleBtn = this.page.getByRole('button', {
      name: 'Show/hide task panel',
    });
    await toggleBtn.click();
    await this.page.waitForTimeout(300);
  }

  /**
   * Start/Stop task time tracking
   */
  async toggleTaskTimeTracking(task: Locator): Promise<void> {
    await task.waitFor({ state: 'visible' });
    await task.hover();
    const playBtn = task.locator('.play-btn, .pause-btn').first();
    await playBtn.waitFor({ state: 'visible', timeout: 3000 });
    await playBtn.click();
    await waitForAngularStability(this.page);
  }

  /**
   * Get the date info element (created/completed) in task detail
   */
  getDateInfo(infoPrefix: string): Locator {
    return this.page
      .locator('.edit-date-info')
      .filter({ hasText: new RegExp(infoPrefix) });
  }
}
