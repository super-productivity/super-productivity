import { expect, Locator, Page } from '@playwright/test';

/**
 * Shared helpers for the recurring-task start-date E2E specs
 * (e2e/tests/recurring/*).
 *
 * These flows were duplicated — at varying levels of robustness — across the
 * start-date specs. Centralising them keeps the flaky-edge fixes (datepicker
 * text entry, SPA hash-route drops) in one place so one hardening pass covers
 * every spec that uses them.
 */

const DIALOG_CONTAINER = 'mat-dialog-container:has(dialog-edit-task-repeat-cfg)';
const SCHEDULE_DIALOG = 'mat-dialog-container:has(dialog-schedule-task)';

/**
 * Material autofocuses a dialog only after its open animation (delayFocusTrap),
 * and 'first-tabbable' moves focus even when it is already inside. A press sent
 * earlier can lose its target between Playwright's focus and the key event:
 * Enter on the "All recurring tasks" link opened the "Repeats" select instead.
 */
const waitForDialogAutoFocus = async (page: Page): Promise<void> => {
  await page
    .locator(`${DIALOG_CONTAINER}:focus-within`)
    .waitFor({ state: 'attached', timeout: 10000 });
};

/** Open the recurring-config dialog via the task detail panel's schedule row. */
export const openRecurDialog = async (page: Page): Promise<Locator> => {
  const scheduleItem = page
    .locator('task-detail-item')
    .filter({
      has: page.locator('mat-icon', {
        hasText: /^(alarm|today|schedule|repeat)$/,
      }),
    })
    .first();
  await expect(scheduleItem).toBeVisible({ timeout: 5000 });
  await scheduleItem.click();

  const scheduleDialog = page.locator(SCHEDULE_DIALOG);
  await scheduleDialog.waitFor({ state: 'visible', timeout: 10000 });
  await scheduleDialog.locator('[data-test-id="schedule-repeat-field"]').click();

  const dialog = page.locator(DIALOG_CONTAINER);
  await dialog.waitFor({ state: 'visible', timeout: 10000 });
  await waitForDialogAutoFocus(page);
  return dialog;
};

/**
 * Open the recurring-config dialog by clicking a transparent planner
 * projection. After the live instance is deleted, the repeat config can only be
 * reached this way.
 */
export const openRecurDialogFromProjection = async (
  page: Page,
  taskTitle: string,
): Promise<Locator> => {
  const projection = page
    .locator('planner-repeat-projection')
    .filter({ hasText: taskTitle })
    .first();
  await expect(projection).toBeVisible({ timeout: 15000 });
  await projection.click();
  const dialog = page.locator(DIALOG_CONTAINER);
  await dialog.waitFor({ state: 'visible', timeout: 10000 });
  await waitForDialogAutoFocus(page);
  return dialog;
};

/**
 * Open the schedule dialog nested inside the recurring-config dialog.
 */
export const openRecurScheduleDialog = async (page: Page): Promise<Locator> => {
  const dialog = page.locator(DIALOG_CONTAINER).first();
  const scheduleBtn = dialog.locator('.planned-start-date-btn');
  await expect(scheduleBtn).toBeVisible({ timeout: 5000 });
  const scheduleDialogs = page.locator(SCHEDULE_DIALOG);
  const previousScheduleDialogCount = await scheduleDialogs.count();
  await scheduleBtn.click();

  await expect(scheduleDialogs).toHaveCount(previousScheduleDialogCount + 1, {
    timeout: 5000,
  });
  return scheduleDialogs.nth(previousScheduleDialogCount);
};

/**
 * Set the recurring "Start date" by using the calendar datepicker.
 */
export const setRecurStartDate = async (page: Page, ddmmyyyy: string): Promise<void> => {
  const scheduleDialog = await openRecurScheduleDialog(page);
  await scheduleDialog.waitFor({ state: 'visible', timeout: 5000 });

  const calendar = scheduleDialog.locator('mat-calendar');
  await expect(calendar).toBeVisible({ timeout: 5000 });

  const [dayStr, monthStr, yearStr] = ddmmyyyy.split('/');
  const day = parseInt(dayStr, 10);
  const month = parseInt(monthStr, 10) - 1; // 0-indexed
  const year = parseInt(yearStr, 10);

  // Navigate to correct year
  await scheduleDialog.locator('.mat-calendar-period-button').click();
  const yearCell = scheduleDialog
    .locator('.mat-calendar-body-cell')
    .filter({ hasText: new RegExp(`^\\s*${year}\\s*$`) })
    .first();
  await expect(yearCell).toBeVisible({ timeout: 5000 });
  await yearCell.click();

  // Navigate to correct month
  const monthCell = scheduleDialog
    .locator('.mat-calendar-body-cell')
    .filter({
      hasText: new RegExp(
        `^\\s*${new Intl.DateTimeFormat('en-US', { month: 'short' }).format(new Date(year, month, 1))}\\s*$`,
        'i',
      ),
    })
    .first();
  await expect(monthCell).toBeVisible({ timeout: 5000 });
  await monthCell.click();

  // Select day
  const dayCell = scheduleDialog
    .locator('.mat-calendar-body-cell')
    .filter({ hasText: new RegExp(`^\\s*${day}\\s*$`) })
    .first();
  await expect(dayCell).toBeVisible({ timeout: 5000 });
  await dayCell.click();

  // Click Schedule button
  const scheduleSubmitBtn = scheduleDialog.locator(
    '[data-test-id="schedule-submit-btn"]',
  );
  await scheduleSubmitBtn.click();
  await scheduleDialog.waitFor({ state: 'hidden', timeout: 5000 });
};

/** Switch the recurring-config quick-setting select (e.g. Daily → Mon-Fri). */
export const setRecurQuickSetting = async (
  page: Page,
  optionLabel: RegExp,
): Promise<void> => {
  const dialog = page.locator(DIALOG_CONTAINER);
  await dialog.locator('mat-select').first().click();
  const option = page.locator('mat-option').filter({ hasText: optionLabel });
  await expect(option).toBeVisible({ timeout: 5000 });
  await option.click();
};

/**
 * Set `skipOverdue` through "If you fall behind" in the dialog's Options:
 * "Only keep the latest" turns it on, "Keep every copy" off (neither waits).
 * Opens Options first when it is collapsed.
 */
export const setRecurSkipOverdue = async (
  page: Page,
  isChecked: boolean,
): Promise<void> => {
  const dialog = page.locator(DIALOG_CONTAINER);
  const fallBehind = dialog
    .locator('mat-form-field')
    .filter({ hasText: /If you fall behind/i });
  if (!(await fallBehind.isVisible())) {
    await dialog.locator('.collapsible-header', { hasText: 'Options' }).click();
  }
  await expect(fallBehind).toBeVisible({ timeout: 5000 });
  const choice = isChecked ? /Only keep the latest/i : /Keep every copy/i;
  await fallBehind.locator('mat-select').click();
  await page.locator('mat-option').filter({ hasText: choice }).click();
  await expect(page.locator('mat-option')).toHaveCount(0, { timeout: 5000 });
  await expect(fallBehind).toContainText(choice);
};

/**
 * Click Save in the recurring-config dialog and wait for it to close. After a
 * change that asks "Update all instances?", pass the `answer`.
 */
export const saveRecurDialog = async (
  page: Page,
  answer?: 'Update all instances' | 'Only future tasks',
): Promise<void> => {
  const dialog = page.locator(DIALOG_CONTAINER);
  const saveBtn = dialog.getByRole('button', { name: /Save/i });
  await expect(saveBtn).toBeEnabled({ timeout: 5000 });
  await saveBtn.click();
  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
  if (answer) {
    // it opens above the schedule dialog
    const confirmDialog = page.locator('dialog-confirm');
    await confirmDialog.getByRole('button', { name: answer }).click();
    await confirmDialog.waitFor({ state: 'hidden', timeout: 10000 });
  }

  const scheduleDialog = page.locator(SCHEDULE_DIALOG);
  if (await scheduleDialog.isVisible()) {
    await scheduleDialog.locator('[data-test-id="schedule-cancel-btn"]').click();
    await scheduleDialog.waitFor({ state: 'hidden', timeout: 5000 });
  }
};

/** Change the series' "Default notes", with the detail panel of a copy open. */
export const setRecurDefaultNotes = async (
  page: Page,
  notes: string,
  answer: Parameters<typeof saveRecurDialog>[1],
): Promise<void> => {
  const dialog = await openRecurDialog(page);
  const field = dialog.getByLabel('Default notes');
  if (!(await field.isVisible())) {
    await dialog.locator('.collapsible-header', { hasText: 'Options' }).click();
  }
  await field.fill(notes);
  await saveRecurDialog(page, answer);
};

/** The notes of the series `title` and of its copies by due day, from the store. */
export const getRepeatNotes = (
  page: Page,
  title: string,
): Promise<{ series: string | null; copies: string[] }> =>
  page.evaluate((name: string) => {
    type Item = {
      title?: string | null;
      notes?: string | null;
      dueDay?: string | null;
      parentId?: string | null;
    };
    type State = Record<'tasks' | 'taskRepeatCfg', { entities: Record<string, Item> }>;
    type StoreLike = {
      subscribe: (next: (s: State) => void) => { unsubscribe: () => void };
    };
    const { store } = (window as unknown as { __e2eTestHelpers: { store: StoreLike } })
      .__e2eTestHelpers;
    let state!: State;
    store.subscribe((s) => (state = s)).unsubscribe();
    const named = (slice: keyof State): Item[] =>
      Object.values(state[slice].entities).filter(
        (item) => !item.parentId && item.title?.includes(name),
      );
    return {
      series: named('taskRepeatCfg')[0]?.notes ?? null,
      copies: named('tasks')
        .sort((a, b) => (a.dueDay ?? '').localeCompare(b.dueDay ?? ''))
        .map((task) => task.notes ?? ''),
    };
  }, title);

/**
 * Navigate to a SPA hash route reliably. Playwright's page.goto only mutates the
 * URL fragment for hash routes, and Angular's router occasionally drops that
 * hashchange when goto lands mid-bootstrap — leaving the previous view mounted
 * (e.g. the work-view stays on "Today" instead of switching to the Inbox
 * project) and sometimes rewriting the fragment back to the old route. When the
 * expected marker doesn't render, or the fragment was rewritten, hop through
 * about:blank so the next goto is a cross-document load that bootstraps the app
 * fresh on the target URL and reads the fragment on init.
 */
export const gotoHashRoute = async (
  page: Page,
  route: string,
  marker: Locator,
): Promise<void> => {
  await page.goto(route);
  await page.waitForLoadState('networkidle');
  const markerVisible = await marker
    .waitFor({ state: 'visible', timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  // A marker that also exists on the old view passes even after the router
  // rewrote the fragment back to it, so check the URL as well.
  if (!markerVisible || !page.url().endsWith(route)) {
    await page.goto('about:blank');
    await page.goto(route);
    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL((url) => url.href.endsWith(route));
    await expect(marker).toBeVisible({ timeout: 15000 });
  }
};

/**
 * Navigate to Today and wait for its title. Task and list markers also render
 * on the project view the router can fall back to, so assertions about what
 * is "in Today" would silently run against that view.
 */
export const gotoToday = (page: Page): Promise<void> =>
  gotoHashRoute(
    page,
    '/#/tag/TODAY/tasks',
    page.locator('page-title .page-title-text', { hasText: /^\s*Today\s*$/ }),
  );

export interface RepeatSeriesTaskView {
  id: string;
  dueDay: string | null;
  repeatCfgId: string | null;
  isDone: boolean;
}

export interface RepeatSeriesView {
  /** The repeat config titled `title`, or null when there is none. */
  cfg: {
    deletedInstanceDates: string[];
    quickSetting: string | null;
    lastTaskCreationDay: string | null;
  } | null;
  /** Every top-level task titled `title`, linked to the series or not. */
  tasks: RepeatSeriesTaskView[];
}

/**
 * The repeat config and the top-level tasks whose title contains `title`,
 * read from the live store, so tasks on days no view renders are included.
 */
export const getRepeatSeriesView = (
  page: Page,
  title: string,
): Promise<RepeatSeriesView> =>
  page.evaluate((name: string) => {
    type CfgLike = {
      title?: string | null;
      deletedInstanceDates?: string[];
      quickSetting?: string;
      lastTaskCreationDay?: string;
    };
    type TaskLike = {
      id: string;
      title?: string;
      dueDay?: string | null;
      repeatCfgId?: string | null;
      parentId?: string | null;
      isDone?: boolean;
    };
    type StoreState = {
      taskRepeatCfg?: { entities?: Record<string, CfgLike | undefined> };
      tasks?: { entities?: Record<string, TaskLike | undefined> };
    };
    type StoreLike = {
      subscribe: (next: (s: StoreState) => void) => { unsubscribe: () => void };
    };
    const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    if (!store) {
      throw new Error('__e2eTestHelpers.store missing');
    }
    let latest: StoreState | undefined;
    store
      .subscribe((s) => {
        latest = s;
      })
      .unsubscribe();
    const cfg = Object.values(latest?.taskRepeatCfg?.entities ?? {}).find((c) =>
      c?.title?.includes(name),
    );
    const tasks = Object.values(latest?.tasks?.entities ?? {})
      .filter((t): t is TaskLike => !!t && !t.parentId && !!t.title?.includes(name))
      .map((t) => ({
        id: t.id,
        dueDay: t.dueDay ?? null,
        repeatCfgId: t.repeatCfgId ?? null,
        isDone: !!t.isDone,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return {
      cfg: cfg
        ? {
            deletedInstanceDates: cfg.deletedInstanceDates ?? [],
            quickSetting: cfg.quickSetting ?? null,
            lastTaskCreationDay: cfg.lastTaskCreationDay ?? null,
          }
        : null,
      tasks,
    };
  }, title);

/**
 * The copies of the series titled `title` as "<repeat day> done|open". The
 * first copy is the task the series was made from, without a day in its id.
 */
export const getRepeatCopies = async (page: Page, title: string): Promise<string[]> =>
  (await getRepeatSeriesView(page, title)).tasks
    .filter((task) => !!task.repeatCfgId)
    .map(
      (task) =>
        `${task.id.startsWith('rpt_') ? task.id.slice(-10) : task.dueDay} ` +
        (task.isDone ? 'done' : 'open'),
    )
    .sort();

/**
 * Move a device's clock to `isoTime` (a later day) and let its day-change
 * handling run the repeat generation; the control series' cursor reaching that
 * day shows it ran (a skipped day leaves the cursor of its own series alone).
 * setSystemTime (not setFixedTime) keeps Date.now() advancing for the
 * debounced day-change chain (#6230).
 *
 * The control series is Daily, so skipOverdue is on and the reaper
 * (TaskRepeatCleanupEffects, 3s debounce after the day change) deletes its
 * empty overdue instance. Wait for that too: its deleteTasks op would otherwise
 * land just after the next syncAndWait() uploaded, and the pending op keeps the
 * sync icon from confirming. One reaper pass covers every series, so the
 * control series stands in for the tested one.
 */
export const crossDayWithControlSeries = async (
  page: Page,
  controlTitle: string,
  isoTime: string,
): Promise<void> => {
  const day = isoTime.slice(0, 10);
  await page.clock.setSystemTime(new Date(isoTime));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect
    .poll(
      async () =>
        (await getRepeatSeriesView(page, controlTitle)).cfg?.lastTaskCreationDay,
      { timeout: 60000 },
    )
    .toBe(day);
  await expect
    .poll(
      async () =>
        (await getRepeatSeriesView(page, controlTitle)).tasks.filter(
          (task) =>
            !!task.repeatCfgId && !task.isDone && !!task.dueDay && task.dueDay < day,
        ).length,
      { timeout: 30000, message: `overdue control instance reaped on ${isoTime}` },
    )
    .toBe(0);
};
