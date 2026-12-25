/**
 * Feature screenshots for super-productivity.com pages and blog posts (the
 * images under the site's `public/images/screenshots/`), from the same seed and
 * demo day as the homepage shots. 1028×768 CSS at 2× → 2056×1536, the 4:3
 * frame those pages already use.
 *
 * Run with the landing capture: `SP_SCREENSHOT_BG_DISABLE=1 npx playwright test
 * --config e2e/playwright.store-screenshots.config.ts --project=landingSite`.
 */
import { test } from '../../fixture';
import {
  applySideNavCollapsed,
  applyTheme,
  dispatchInPage,
  gotoAndSettle,
  openIssueProviderPanel,
  openNotesPanel,
  openSchedulePanel,
  resetView,
  scrollScheduleUp,
  startFocusOverlay,
} from '../../helpers';
import type { Page } from '@playwright/test';
import { hideSnackbars, RUNNING_TASK, stageDay } from './landing-helpers';

type Shoot = (name: string) => Promise<void>;

const KANBAN_TAG = 'KANBAN_IN_PROGRESS';

const openToday = async (page: Page, isNavCollapsed: boolean): Promise<void> => {
  await applySideNavCollapsed(page, isNavCollapsed);
  await stageDay(page);
};

const openBoard = async (page: Page, boardId: string): Promise<void> => {
  await page.evaluate((id) => (location.hash = `#/boards/${id}`), boardId);
  await page.locator('board-panel').first().waitFor();
  await page.waitForTimeout(600);
};

/** In-app hash navigation keeps the in-memory demo day (a reload would drop it). */
const openRoute = async (page: Page, hash: string, selector: string): Promise<void> => {
  await page.evaluate((h) => (location.hash = h), hash);
  await page.locator(selector).first().waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
};

/** The app's default Kanban board, with two tasks in progress (in memory only). */
const stageKanban = async (page: Page): Promise<void> => {
  await dispatchInPage(page, {
    type: '[Tag] Add Tag',
    tag: {
      id: KANBAN_TAG,
      title: 'in-progress',
      color: null,
      icon: null,
      created: 0,
      taskIds: [],
      advancedCfg: { worklogExportSettings: {} },
      theme: { primary: '#607d8b', isAutoContrast: true },
    },
    meta: { isPersistent: false },
  });
  const inProgress = [
    { id: 't-release-handoff', tagIds: ['tag-deep-work', 'EM_URGENT', 'EM_IMPORTANT'] },
    { id: 't-onboarding-doc', tagIds: ['EM_IMPORTANT'] },
  ];
  for (const { id, tagIds } of inProgress) {
    await dispatchInPage(page, {
      type: '[Task Shared] updateTask',
      task: { id, changes: { tagIds: [...tagIds, KANBAN_TAG] } },
      meta: { isPersistent: false },
    });
  }
  // Mirrors the app's default Kanban board (boards.const.ts); enums inlined:
  // taskDoneState 2 = Done, 3 = UnDone; scheduledState 1 = All; backlogState 2 = NoBacklog.
  const panel = (id: string, title: string, extra: object): object => ({
    id,
    title,
    taskDoneState: 3,
    includedTagIds: [],
    excludedTagIds: [],
    taskIds: [],
    scheduledState: 1,
    backlogState: 2,
    isParentTasksOnly: false,
    projectIds: [''],
    ...extra,
  });
  await dispatchInPage(page, {
    type: '[Boards] Add Board',
    board: {
      id: 'KANBAN_DEFAULT',
      title: 'Kanban',
      cols: 3,
      panels: [
        panel('TODO', 'To Do', { excludedTagIds: [KANBAN_TAG] }),
        panel('IN_PROGRESS', 'In Progress', { includedTagIds: [KANBAN_TAG] }),
        panel('DONE', 'Done', { taskDoneState: 2 }),
      ],
    },
    meta: { isPersistent: false },
  });
};

const focusSelect = async (
  page: Page,
  mode: 'Flowtime' | 'Pomodoro',
  shoot: Shoot,
  name: string,
): Promise<void> => {
  await startFocusOverlay(page, RUNNING_TASK, mode);
  await page.locator('focus-mode-main').first().waitFor();
  await page.waitForTimeout(600);
  await shoot(name);
};

const startSession = async (page: Page, minutes: number): Promise<void> => {
  await page.locator('focus-mode-main .play-button').click();
  await page.clock.runFor(6500);
  await page.clock.runFor(minutes * 60_000);
  await page.waitForTimeout(500);
};

const captureLight = async (page: Page, shoot: Shoot): Promise<void> => {
  await openToday(page, false);
  await shoot('plan-light');
  await openBoard(page, 'EISENHOWER_MATRIX');
  await shoot('boards-light');
  await stageKanban(page);
  await openBoard(page, 'KANBAN_DEFAULT');
  await shoot('kanban-light');
  await openRoute(page, '#/schedule', 'schedule, schedule-week');
  await scrollScheduleUp(page);
  await shoot('schedule-light');
  await openRoute(page, '#/planner', 'planner, planner-day');
  await shoot('planner-light');

  await openToday(page, true);
  await openSchedulePanel(page);
  await page.waitForTimeout(600);
  await shoot('schedule-day-panel-light');

  await openToday(page, false);
  await focusSelect(page, 'Pomodoro', shoot, 'focus-mode-pomodoro-light');
  await focusSelect(page, 'Flowtime', shoot, 'focus-mode-flowtime-light');
  await dispatchInPage(page, { type: '[FocusMode] Set Mode', mode: 'Pomodoro' });
  await startSession(page, 4);
  await dispatchInPage(page, { type: '[FocusMode] Hide Overlay' });
  await page.locator('focus-mode-main').first().waitFor({ state: 'hidden' });
  await page.waitForTimeout(600);
  await shoot('focus-session-banner-light');
};

const captureDark = async (page: Page, shoot: Shoot): Promise<void> => {
  await openToday(page, false);
  await shoot('plain-dark');
  await openBoard(page, 'EISENHOWER_MATRIX');
  await shoot('boards-dark');
  await openRoute(page, '#/schedule', 'schedule, schedule-week');
  await scrollScheduleUp(page);
  await shoot('schedule-dark');

  await openToday(page, true);
  await openSchedulePanel(page);
  await page.waitForTimeout(600);
  await shoot('schedule-day-panel-dark');

  await openToday(page, true);
  await openNotesPanel(page);
  await page.waitForTimeout(600);
  await shoot('today-with-notes-dark');

  await openToday(page, true);
  await openIssueProviderPanel(page);
  await page.locator('issue-provider-setup-overview').waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  await shoot('issue-providers-dark');

  await openToday(page, false);
  await openIssueProviderPanel(page);
  await page.locator('issue-provider-setup-overview').waitFor({ state: 'visible' });
  await page.waitForTimeout(600);
  await shoot('issue-provider-panel-dark');

  await openToday(page, false);
  await focusSelect(page, 'Pomodoro', shoot, 'pomodoro-dark');
  await dispatchInPage(page, { type: '[FocusMode] Set Mode', mode: 'Flowtime' });
  await startSession(page, 14);
  await shoot('flowtime-tracking-dark');

  await openToday(page, false);
  await startFocusOverlay(page, RUNNING_TASK, 'Flowtime');
  await page.locator('focus-mode-main').first().waitFor();
  await startSession(page, 42);
  // Finishing by hand shows the summary; a Pomodoro running out goes straight to its break.
  await page.locator('focus-mode-main .complete-session-btn').first().click();
  await page.locator('focus-mode-session-done').first().waitFor();
  await page.waitForTimeout(600);
  await shoot('focus-session-complete-dark');
};

/** Today grouped by project: the view customizer reads its choice from localStorage at boot. */
const captureGrouped = async (page: Page, shoot: Shoot): Promise<void> => {
  await page.evaluate(() =>
    localStorage.setItem(
      'SUP_TASK_VIEW_CUSTOMIZER_BY_CONTEXT',
      JSON.stringify({
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'TAG:TODAY': {
          sort: { type: null, label: 'F.TASK_VIEW.CUSTOMIZER.SORT_DEFAULT' },
          group: { type: 'project', label: 'F.TASK_VIEW.CUSTOMIZER.GROUP_PROJECT' },
          filter: {
            type: null,
            preset: null,
            label: 'F.TASK_VIEW.CUSTOMIZER.FILTER_DEFAULT',
          },
          collapsedGroupIds: [],
        },
      }),
    ),
  );
  await resetView(page);
  await openToday(page, false);
  await shoot('grouped-by-project-dark');
  await page.evaluate(() =>
    localStorage.removeItem('SUP_TASK_VIEW_CUSTOMIZER_BY_CONTEXT'),
  );
};

/** Quick captures that land in the (seeded-empty) Inbox. Added last: they persist and would show in other shots. */
const INBOX_CAPTURES = [
  'Look into standing desk options',
  'Reply to Carla about the offsite 15m',
  'Idea: monthly review template',
  'Check warranty for headphones 10m',
];

const captureInbox = async (page: Page, shoot: Shoot): Promise<void> => {
  await applySideNavCollapsed(page, false);
  await gotoAndSettle(page, '/#/project/INBOX_PROJECT/tasks');
  for (const title of INBOX_CAPTURES) {
    const input = page.locator('add-task-bar.global .main-input').first();
    if (!(await input.isVisible())) await page.locator('.tour-addBtn').click();
    await input.fill(title);
    await page.locator('.e2e-add-task-submit').click();
    await page
      .locator('task')
      .filter({ hasText: title.replace(/ \d+m$/, '') })
      .waitFor();
  }
  await page.keyboard.press('Escape');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.waitForTimeout(600);
  await shoot('inbox-light');
};

test.describe('@screenshot landing site', () => {
  test.use({ locale: 'en', theme: 'light' });
  test.skip(
    process.env.SP_SCREENSHOT_BG_DISABLE !== '1',
    'website screenshots: run with SP_SCREENSHOT_BG_DISABLE=1',
  );

  test('feature screenshots, light and dark', async ({
    seededPage,
    screenshotMaster,
  }) => {
    test.setTimeout(10 * 60_000);
    const page = seededPage;
    await hideSnackbars(page);
    const shoot: Shoot = (name) => screenshotMaster('landing-site', name);
    await applyTheme(page, 'light');
    await captureLight(page, shoot);
    await applyTheme(page, 'dark');
    await captureGrouped(page, shoot);
    await applyTheme(page, 'dark');
    await captureDark(page, shoot);
    await applyTheme(page, 'light');
    await captureInbox(page, shoot);
  });
});
