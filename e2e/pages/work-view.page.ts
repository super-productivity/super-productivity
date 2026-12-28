import { expect, Locator, Page } from '@playwright/test';
import { BasePage } from './base.page';
import { waitForAngularStability } from '../utils/waits';

export class WorkViewPage extends BasePage {
  readonly addTaskGlobalInput: Locator;
  readonly addBtn: Locator;
  readonly taskList: Locator;
  readonly backdrop: Locator;
  readonly routerWrapper: Locator;

  constructor(page: Page, testPrefix: string = '') {
    super(page, testPrefix);

    this.addTaskGlobalInput = page.locator('add-task-bar.global .main-input');
    // The add-task submit button's stable e2e hook (`.switch-add-to-btn` now
    // belongs to the add-to-backlog toggle, a different control).
    this.addBtn = page.locator('.e2e-add-task-submit');
    this.taskList = page.locator('task-list').first();
    this.backdrop = page.locator('.backdrop');
    this.routerWrapper = page.locator('.route-wrapper, main, [role="main"]').first();
  }

  async waitForTaskList(): Promise<void> {
    // Wait for the loading screen to disappear first (if visible).
    // The app shows `.loading-full-page-wrapper` while syncing/importing data.
    const loadingWrapper = this.page.locator('.loading-full-page-wrapper');
    try {
      const isLoadingVisible = await loadingWrapper.isVisible().catch(() => false);
      if (isLoadingVisible) {
        await loadingWrapper.waitFor({ state: 'hidden', timeout: 30000 });
      }
    } catch {
      // Loading screen might not appear at all - that's fine
    }

    // Wait for task list to be visible
    await this.page.waitForSelector('task-list', {
      state: 'visible',
      timeout: 15000,
    });

    // Ensure route wrapper is fully loaded
    await this.routerWrapper.waitFor({ state: 'visible', timeout: 10000 });

    // Wait for Angular to stabilize using shared helper
    await waitForAngularStability(this.page);
  }

  /**
   * Opens the Inbox and waits until it is the active context. A hash-only
   * `goto` returns at once and the Today list still satisfies
   * `waitForTaskList()`, so an add bar opened then keeps Today's date chip
   * and the "Inbox" task comes out due today. The title follows the active
   * context, as the add bar's defaults do.
   */
  async gotoInbox(): Promise<void> {
    await this.page.goto('/#/project/INBOX_PROJECT/tasks');
    await expect(this.page.locator('page-title .page-title-text')).toHaveText('Inbox');
    await this.waitForTaskList();
  }

  async addSubTask(task: Locator, subTaskName: string): Promise<void> {
    await task.waitFor({ state: 'visible' });

    // Focus the task element directly (avoids opening edit mode on task-title)
    await task.focus();
    await this.page.waitForTimeout(200);

    // Verify focus is on the task, retry with task.focus() if needed
    const isFocused = await task.evaluate(
      (el) => el === document.activeElement || el.contains(document.activeElement),
    );
    if (!isFocused) {
      await task.focus();
      await this.page.waitForTimeout(200);
    }

    await task.press('a');

    // 'a' opens the inline subtask draft input (a local-only draft that is not
    // persisted until committed with Enter).
    const draftInput = this.page.locator('.e2e-add-subtask-input');
    await draftInput.waitFor({ state: 'visible', timeout: 3000 });
    await draftInput.fill(subTaskName);
    await this.page.keyboard.press('Enter');

    // The draft stays open for rapid entry; close it so callers get a clean
    // state (focus returns to the originating task).
    await this.page.keyboard.press('Escape');
    await draftInput.waitFor({ state: 'detached', timeout: 3000 });

    // The refocus after Escape is deferred (setTimeout), so it can land after
    // the caller has already focused another row and steal its next shortcut.
    // Wait for it here. Compare ids: the app focuses the last rendered
    // instance of the task, which may be a detail-panel copy of `task`.
    const taskElId = await task.getAttribute('id');
    await expect
      .poll(() => this.page.evaluate(() => document.activeElement?.id))
      .toBe(taskElId);
  }
}
