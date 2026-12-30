import { expect, test } from '../../fixtures/test.fixture';
import { waitForMenuSettled } from '../../utils/waits';

/**
 * Basic e2e coverage for the Sections feature.
 *
 * Sections live inside a project (and tag/today, but project is the
 * simpler isolated surface). Each test creates its own project so they
 * stay independent and the testPrefix keeps names unique across workers.
 */
test.describe('Sections', () => {
  /**
   * Create a fresh project and navigate to it. Takes a per-test project name,
   * which `createAndGoToTestProject()` does not offer. (Its strict-mode
   * `.nav-children` violation is fixed, so it is no longer a reason to avoid it.)
   */
  const setupTestProject = async (
    workViewPage: import('../../pages/work-view.page').WorkViewPage,
    projectPage: import('../../pages/project.page').ProjectPage,
    projectName: string = 'Test Project',
  ): Promise<void> => {
    await workViewPage.waitForTaskList();
    await projectPage.createProject(projectName);
    await projectPage.navigateToProjectByName(projectName);
  };

  /**
   * Open the work-context menu via the page-title's `.project-settings-btn`
   * (the more_vert icon next to the project title in the main header).
   * This is the same menu the side-nav `additional-btn` opens, but the
   * header trigger is always visible without hover and isn't sensitive to
   * the tree's expand/collapse state.
   */
  const openProjectContextMenu = async (
    page: import('@playwright/test').Page,
  ): Promise<void> => {
    const trigger = page.locator('.project-settings-btn');
    await trigger.waitFor({ state: 'visible', timeout: 10000 });
    await trigger.click();
    await page
      .locator('.work-context-menu-panel')
      .first()
      .waitFor({ state: 'visible', timeout: 5000 });
  };

  /** Click the "Add Section" item in the open work-context menu. */
  const clickAddSection = async (
    page: import('@playwright/test').Page,
  ): Promise<void> => {
    await waitForMenuSettled(page);
    await page.getByRole('menu').getByRole('menuitem', { name: 'Add Section' }).click();
  };

  /** Fill the dialog-prompt input and submit. */
  const submitPromptDialog = async (
    page: import('@playwright/test').Page,
    title: string,
  ): Promise<void> => {
    const dialog = page.locator('mat-dialog-container');
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    const input = dialog.locator('input[type="text"]').first();
    await input.fill(title);
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
  };

  /** Locator for a rendered section block in the work view by title. */
  const sectionByTitle = (
    page: import('@playwright/test').Page,
    title: string,
  ): ReturnType<import('@playwright/test').Page['locator']> =>
    page.locator('.section-container').filter({
      has: page.locator('.collapsible-title').filter({ hasText: title }),
    });

  /**
   * Read a locator's bounding box defensively. `boundingBox()` takes a
   * one-shot snapshot and returns `null` whenever the element has no
   * layout box at that instant — which happens constantly here because
   * the section task-list re-renders after every CDK drop (Angular's
   * `@for track` reorders nodes) and freshly-dropped tasks run an
   * `expandInOnly` enter animation that holds them at `height: 0`. Wait
   * for the element to be visible, then poll until it reports a real box
   * so the read can't race the re-render. This was the failure the former
   * disabled cross-list scenarios hit; keeping the guard here prevents the
   * active tests from throwing "no bounding box".
   *
   * The box captured *inside* the poll is the one returned — re-reading
   * after the poll reopens the very race the poll closes (the list can
   * re-render in the gap, making the second read return `null`).
   */
  const stableBoundingBox = async (
    locator: import('@playwright/test').Locator,
  ): Promise<{ x: number; y: number; width: number; height: number }> => {
    await locator.waitFor({ state: 'visible', timeout: 10000 });
    let box: { x: number; y: number; width: number; height: number } | null = null;
    await expect
      .poll(
        async () => {
          const b = await locator.boundingBox();
          if (b && b.width > 0 && b.height > 0) {
            box = b;
            return true;
          }
          return false;
        },
        { timeout: 10000 },
      )
      .toBe(true);
    if (!box) throw new Error('drag source/target has no bounding box');
    return box;
  };

  /**
   * CDK drag-drop is event-driven via Angular CDK's own pointer-event
   * handling. Playwright's `dragTo` uses HTML5 drag-and-drop events,
   * which CDK ignores. Drive the gesture manually with multi-step mouse
   * moves so the CDK threshold + drag start fires.
   */
  const cdkDragTo = async (
    page: import('@playwright/test').Page,
    source: import('@playwright/test').Locator,
    target: import('@playwright/test').Locator,
  ): Promise<void> => {
    const sBox = await stableBoundingBox(source);
    const tBox = await stableBoundingBox(target);
    /* eslint-disable no-mixed-operators */
    const sx = sBox.x + sBox.width / 2;
    const sy = sBox.y + sBox.height / 2;
    const tx = tBox.x + tBox.width / 2;
    const ty = tBox.y + tBox.height / 2;
    /* eslint-enable no-mixed-operators */

    await page.mouse.move(sx, sy);
    await page.mouse.down();
    // Initial nudge past CDK's drag threshold (5px by default).
    await page.mouse.move(sx + 10, sy + 10, { steps: 5 });
    // Smooth move to target so each `mousemove` re-evaluates drop target.
    await page.mouse.move(tx, ty, { steps: 20 });
    await page.mouse.up();
  };

  /**
   * Disable Angular animations for the current session before driving CDK
   * drag gestures that reorder tasks *already inside* a section. Each drop
   * re-creates the moved task as a fresh `@for` `:enter`, so it replays the
   * `expandInOnly` animation (`height: 0 -> *`, expand.ani.ts) and has a
   * zero-height layout box mid-animation. `boundingBox()` returns `null` for
   * that, which is the root cause of the "drag source/target has no bounding
   * box" flake in the former disabled cross-section scenarios.
   *
   * Flipping the app's own `isDisableAnimations` config toggles the
   * `@HostBinding('@.disabled')` on the root component (app.component.ts),
   * which disables every `@trigger` including `expandInOnly` — so dropped
   * tasks render at full height instantly and their box never collapses.
   *
   * NOTE: the "drops a task into a section" test intentionally keeps
   * animations on: it drags out of the no-section list into an *empty*
   * section, and with animations off the source-removal reflow is instant,
   * so the empty drop target can jump out from under the in-flight pointer
   * and the drop misses. Reorder and cross-list scenarios disable them.
   */
  const disableAnimations = async (
    page: import('@playwright/test').Page,
  ): Promise<void> => {
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const store = (
              window as unknown as {
                __e2eTestHelpers?: { store?: { dispatch: (a: unknown) => void } };
              }
            ).__e2eTestHelpers?.store;
            if (!store) return false;
            store.dispatch({
              // updateGlobalConfigSection
              // (src/app/features/config/store/global-config.actions.ts)
              type: '[Global Config] Update Global Config Section',
              sectionKey: 'misc',
              sectionCfg: { isDisableAnimations: true },
              isSkipSnack: true,
            });
            return true;
          }),
        { timeout: 10000 },
      )
      .toBe(true);
    // `global-theme.service` mirrors the config onto a body class via an
    // `effect()`. Waiting for it confirms the `@.disabled` binding has flipped
    // before the first gesture reads layout.
    await page
      .locator('body.isDisableAnimations')
      .waitFor({ state: 'attached', timeout: 5000 });
  };

  test('creates a section via the project context menu', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'My Section');

    await expect(sectionByTitle(page, 'My Section')).toBeVisible();
  });

  test('creates a section via right-click on the work-view background', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);

    // The app-level bg context menu (shared with "Change Settings") only
    // opens when the click target itself matches the allowed selectors,
    // not on descendants. dispatchEvent fires the contextmenu directly
    // on the wrapper so target.matches('.task-list-wrapper') holds.
    const wrapper = page.locator('.task-list-wrapper').first();
    await wrapper.waitFor({ state: 'visible', timeout: 5000 });
    await wrapper.dispatchEvent('contextmenu');

    await clickAddSection(page);
    await submitPromptDialog(page, 'Right-Click Section');

    await expect(sectionByTitle(page, 'Right-Click Section')).toBeVisible();
  });

  test('rejects whitespace-only section titles', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);

    await openProjectContextMenu(page);
    await clickAddSection(page);

    const dialog = page.locator('mat-dialog-container');
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    const input = dialog.locator('input[type="text"]').first();
    await input.fill('   ');
    // The form's `required` validator considers whitespace truthy as a
    // string, so Save dispatches — but the component-side trim guard
    // (work-context-menu.component.ts) drops the dispatch. Verify no
    // section appears.
    await dialog.getByRole('button', { name: 'Save' }).click();
    // Dialog may stay open (required validation) or close without effect.
    // Either way the section list must remain empty — `toHaveCount`
    // already polls so no separate wait is needed.
    await expect(page.locator('.section-container')).toHaveCount(0, { timeout: 1500 });
  });

  test('edits an existing section title', async ({ page, workViewPage, projectPage }) => {
    await setupTestProject(workViewPage, projectPage);

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Original');

    const section = sectionByTitle(page, 'Original');
    await expect(section).toBeVisible();

    // Open the section's per-section menu and click Edit.
    await section.getByRole('button', { name: 'Section options', exact: true }).click();
    await waitForMenuSettled(page);
    await page.getByRole('menuitem', { name: 'Edit' }).click();

    const dialog = page.locator('mat-dialog-container');
    await dialog.waitFor({ state: 'visible', timeout: 5000 });
    const input = dialog.locator('input[type="text"]').first();
    await input.fill('Renamed');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });

    await expect(sectionByTitle(page, 'Renamed')).toBeVisible();
    await expect(sectionByTitle(page, 'Original')).toHaveCount(0);
  });

  test('deletes a section after confirmation', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Doomed');

    const section = sectionByTitle(page, 'Doomed');
    await expect(section).toBeVisible();

    await section.getByRole('button', { name: 'Section options', exact: true }).click();
    await waitForMenuSettled(page);
    await page.getByRole('menuitem', { name: 'Delete' }).click();

    const confirm = page.locator('dialog-confirm');
    await confirm.waitFor({ state: 'visible', timeout: 5000 });
    // The confirmation has an OK / Confirm button — match either.
    await confirm
      .getByRole('button', { name: /^(OK|Confirm)$/i })
      .first()
      .click();
    await confirm.waitFor({ state: 'hidden', timeout: 5000 });

    await expect(sectionByTitle(page, 'Doomed')).toHaveCount(0);
  });

  test('drops a task into a section and updates its task count', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);

    // Add task BEFORE creating the section so it lives in the no-section
    // bucket initially.
    await workViewPage.addTask('Movable');
    await page.waitForSelector('task', { state: 'visible' });

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Target');

    const section = sectionByTitle(page, 'Target');
    await expect(section).toBeVisible();
    const sectionTitle = section.locator('.collapsible-title');
    await expect(sectionTitle).toHaveText('Target (0)');
    // The section's inner task-list is the drop target.
    const sectionTaskList = section.locator('task-list').first();
    const noSectionTaskList = page.locator('.no-section task-list').first();

    // Drag handle is `done-toggle` (per task-dragdrop.spec.ts).
    const task = page.locator('task').filter({ hasText: 'Movable' }).first();
    const dragHandle = task.locator('done-toggle').first();

    await cdkDragTo(page, dragHandle, sectionTaskList);

    // Task should now render inside the section, not in the no-section list.
    await expect(section.locator('task').filter({ hasText: 'Movable' })).toBeVisible({
      timeout: 5000,
    });
    await expect(sectionTitle).toHaveText('Target (1)');
    await expect(
      noSectionTaskList.locator('task').filter({ hasText: 'Movable' }),
    ).toHaveCount(0);
  });

  test('snaps a section dragged onto the Done list back without an error (#10866)', async ({
    page,
    workViewPage,
    projectPage,
    taskPage,
  }) => {
    // The fixture fails the test on any page error, which is how the
    // TypeError drop() threw on `groupTagId` showed.
    await setupTestProject(workViewPage, projectPage);
    await workViewPage.addTask('Finished');
    await taskPage.markTaskAsDone(page.locator('task').filter({ hasText: 'Finished' }));
    const doneList = page.locator('task-list.tour-doneList');
    await expect(doneList.locator('task').filter({ hasText: 'Finished' })).toBeVisible();

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Dragged');
    const section = sectionByTitle(page, 'Dragged');
    await expect(section).toBeVisible();

    await cdkDragTo(page, section.locator('.collapsible-title'), doneList);
    // The drag has ended once CDK has animated its preview away.
    await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(0);

    await expect(section).toBeVisible();
    await expect(page.locator('.section-container')).toHaveCount(1);
    await expect(doneList.locator('task')).toHaveCount(1);
  });

  test('reorders tasks within a section via drag and drop', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);
    await disableAnimations(page);

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Box');

    const section = sectionByTitle(page, 'Box');
    await expect(section).toBeVisible();

    // Drag three distinctly-named tasks into the section. The exact
    // post-drag order isn't deterministic under headless CDK (depends on
    // bounding-box centers), so we capture the actual order rather than
    // assert one. The behavioral invariant we care about: AFTER an
    // intra-section drag, the dragged task is no longer at its original
    // index. Before the bug fix that didn't hold (display read
    // workContext.taskIds order, ignoring section.taskIds reorders).
    for (const name of ['Alpha', 'Beta', 'Gamma']) {
      await workViewPage.addTask(name);
      const t = page.locator('.no-section task').filter({ hasText: name }).first();
      await cdkDragTo(
        page,
        t.locator('done-toggle').first(),
        section.locator('task-list').first(),
      );
      await expect(section.locator('task').filter({ hasText: name })).toBeVisible({
        timeout: 5000,
      });
    }

    const sectionTaskTitles = async (): Promise<string[]> =>
      (await section.locator('task:not(.ng-animating) .task-title').allTextContents())
        .map((s) => s.trim())
        .filter(Boolean);

    const before = await sectionTaskTitles();
    expect(before.length).toBe(3);

    // Drag the first task onto the last task. After the drop, the first
    // task should no longer be at index 0. Exclude `.ng-animating` nodes
    // (matching the `before` capture) so we never target a task that's
    // still running its enter animation at `height: 0`.
    const firstTask = section.locator('task:not(.ng-animating)').nth(0);
    const lastTask = section.locator('task:not(.ng-animating)').nth(2);
    await cdkDragTo(page, firstTask.locator('done-toggle').first(), lastTask);

    await expect
      .poll(async () => (await sectionTaskTitles())[0], { timeout: 5000 })
      .not.toEqual(before[0]);
    // And all three tasks are still in the section.
    await expect.poll(async () => (await sectionTaskTitles()).length).toBe(3);
  });

  test('moves a task from one section to another', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);
    await disableAnimations(page);

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Left');
    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Right');

    const left = sectionByTitle(page, 'Left');
    const right = sectionByTitle(page, 'Right');
    await expect(left).toBeVisible();
    await expect(right).toBeVisible();

    // Populate Right with [Xray, Yankee] and Left with [Zulu].
    for (const [name, target] of [
      ['Xray', right],
      ['Yankee', right],
      ['Zulu', left],
    ] as const) {
      await workViewPage.addTask(name);
      const t = page.locator('.no-section task').filter({ hasText: name }).first();
      await cdkDragTo(
        page,
        t.locator('done-toggle').first(),
        target.locator('task-list').first(),
      );
      await expect(target.locator('task').filter({ hasText: name })).toBeVisible({
        timeout: 5000,
      });
    }

    // Drag Zulu into Right's actual CDK drop list. Targeting a task row can
    // race the row transform while CDK makes room for the incoming item.
    const taskZulu = left.locator('task').filter({ hasText: 'Zulu' }).first();
    await cdkDragTo(
      page,
      taskZulu.locator('done-toggle').first(),
      right.locator('.task-list-inner').first(),
    );

    // Behavioral invariant: Zulu has crossed sections. Exact slot is
    // CDK-cursor dependent, so we don't pin it.
    await expect(right.locator('task').filter({ hasText: 'Zulu' })).toBeVisible({
      timeout: 5000,
    });
    await expect(left.locator('task').filter({ hasText: 'Zulu' })).toHaveCount(0);
    await expect(right.locator('task')).toHaveCount(3);
  });

  test('drops into a collapsed section and reorders across it', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);
    await disableAnimations(page);

    for (const title of ['Target', 'Source']) {
      await openProjectContextMenu(page);
      await clickAddSection(page);
      await submitPromptDialog(page, title);
    }

    const target = sectionByTitle(page, 'Target');
    const source = sectionByTitle(page, 'Source');
    await expect(target).toBeVisible();
    await expect(source).toBeVisible();

    await workViewPage.addTask('Unsectioned');
    const unsectioned = page
      .locator('.no-section task')
      .filter({ hasText: 'Unsectioned' });
    await cdkDragTo(
      page,
      unsectioned.locator('done-toggle').first(),
      source.locator('task-list'),
    );
    await expect(source.locator('task').filter({ hasText: 'Unsectioned' })).toBeVisible();

    await workViewPage.addTask('From main');
    const fromMain = page.locator('.no-section task').filter({ hasText: 'From main' });
    await workViewPage.addTask('From source');
    const fromSource = page
      .locator('.no-section task')
      .filter({ hasText: 'From source' });
    await cdkDragTo(
      page,
      fromSource.locator('done-toggle').first(),
      source.locator('task-list'),
    );
    await expect(source.locator('task').filter({ hasText: 'From source' })).toBeVisible();

    await target.locator('.collapsible-header').click();
    await expect(target.locator('.collapsible-panel')).toBeHidden();
    const collapsedHeader = target.locator('.collapsible-header');

    await cdkDragTo(page, fromMain.locator('done-toggle').first(), collapsedHeader);
    await expect(target.locator('.collapsible-title')).toHaveText('Target (1)');
    await cdkDragTo(
      page,
      source
        .locator('task')
        .filter({ hasText: 'From source' })
        .locator('done-toggle')
        .first(),
      collapsedHeader,
    );

    await expect(target.locator('.collapsible-title')).toHaveText('Target (2)');
    await expect(source.locator('task').filter({ hasText: 'From source' })).toHaveCount(
      0,
    );

    await collapsedHeader.click();
    await expect(target.locator('.collapsible-panel')).toBeVisible();
    const targetTaskTitles = (await target.locator('task .task-title').allTextContents())
      .map((title) => title.trim())
      .filter(Boolean);
    // The collapsed list renders no rows. Each drop is anchored after the
    // section's last task, so the tasks land in drop order.
    expect(targetTaskTitles).toEqual([
      expect.stringContaining('From main'),
      expect.stringContaining('From source'),
    ]);
    await collapsedHeader.click();
    await expect(target.locator('.collapsible-panel')).toBeHidden();

    // The menu trigger sits under the drop-target overlay. Opening it must
    // not expand the section.
    await target.hover();
    await collapsedHeader.getByRole('button', { name: 'Section options' }).click();
    const sectionMenu = page.getByRole('menu');
    await expect(sectionMenu).not.toHaveClass(/mat-menu-panel-animating/);
    await expect(sectionMenu.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
    await expect(sectionMenu.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
    await expect(target.locator('.collapsible-panel')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(sectionMenu).toBeHidden();

    // The collapsed header is also nested in the section reorder list. A
    // section drag must pass through the task-list predicate and still reorder
    // the outer list rather than entering the task path.
    await cdkDragTo(page, source.locator('.collapsible-title'), collapsedHeader);
    await expect(page.locator('.section-container').nth(0)).toContainText('Source');
    await expect(page.locator('.section-container').nth(1)).toContainText('Target');

    // The collapsed section's title is its cdkDragHandle. The overlay must
    // not take the pointerdown, or this drag never starts.
    await cdkDragTo(
      page,
      target.locator('.collapsible-title'),
      source.locator('.collapsible-header'),
    );
    await expect(page.locator('.section-container').nth(0)).toContainText('Target');
    await expect(page.locator('.section-container').nth(1)).toContainText('Source');
    await expect(target.locator('.collapsible-panel')).toBeHidden();
  });

  test('drags a task back out of a section into the main list', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);

    await workViewPage.addTask('Roundtrip');
    await page.waitForSelector('task', { state: 'visible' });

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Holding');

    const section = sectionByTitle(page, 'Holding');
    const sectionTaskList = section.locator('task-list').first();
    const noSection = page.locator('.no-section').first();

    const task = page.locator('task').filter({ hasText: 'Roundtrip' }).first();
    let dragHandle = task.locator('done-toggle').first();

    // Move into section.
    await cdkDragTo(page, dragHandle, sectionTaskList);
    const taskInSection = section
      .locator('task')
      .filter({ hasText: 'Roundtrip' })
      .first();
    await expect(taskInSection).toBeVisible();

    // Give the no-section CDK list a stable row target. Its empty-state text
    // is a sibling that overlaps the otherwise-empty drop rect, so a row is
    // the deterministic equivalent of a user dropping beside another task.
    await workViewPage.addTask('Main anchor');
    const mainAnchor = noSection.locator('task').filter({ hasText: 'Main anchor' });
    await expect(mainAnchor).toBeVisible();

    // Move back out — re-acquire handle from the new DOM location.
    dragHandle = taskInSection.locator('done-toggle').first();
    await cdkDragTo(page, dragHandle, mainAnchor);

    await expect(noSection.locator('task').filter({ hasText: 'Roundtrip' })).toBeVisible({
      timeout: 5000,
    });
    await expect(section.locator('task').filter({ hasText: 'Roundtrip' })).toHaveCount(0);
  });

  test('moves a task to the top and bottom of its section via keyboard (#8049)', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const names = ['Alpha', 'Beta', 'Gamma'].map((name) => `${testPrefix}-${name}`);
    for (const name of names) {
      await workViewPage.addTask(name);
    }

    // Seed the section through the store so the starting order is exact:
    // dragging into a section is not deterministic under headless CDK.
    const sectionId = `${testPrefix}-section`;
    const isSeeded = await page.evaluate(
      ({ id, titles }) => {
        type TaskLike = { id: string; title: string };
        type StoreLike = {
          dispatch: (action: unknown) => void;
          subscribe: (next: (state: unknown) => void) => { unsubscribe: () => void };
        };
        const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
          .__e2eTestHelpers?.store;
        if (!store) return false;
        let state: { tasks?: { entities?: Record<string, TaskLike | undefined> } } = {};
        store.subscribe((value) => (state = value as typeof state)).unsubscribe();
        const tasks = Object.values(state.tasks?.entities ?? {});
        const taskIds = titles.map((title) => tasks.find((t) => t?.title === title)?.id);
        if (taskIds.some((taskId) => !taskId)) return false;

        store.dispatch({
          type: '[Section] Add Section',
          section: {
            id,
            contextId: 'TODAY',
            contextType: 'TAG',
            title: 'Box',
            isExpanded: true,
            taskIds: [],
          },
          meta: {
            isPersistent: true,
            entityType: 'SECTION',
            entityId: id,
            opType: 'CRT',
          },
        });
        taskIds.forEach((taskId, i) =>
          store.dispatch({
            type: '[Section] Add Task to Section',
            sectionId: id,
            taskId,
            afterTaskId: i ? taskIds[i - 1] : null,
            sourceSectionId: null,
            meta: {
              isPersistent: true,
              entityType: 'SECTION',
              entityId: id,
              opType: 'MOV',
            },
          }),
        );
        return true;
      },
      { id: sectionId, titles: names },
    );
    expect(isSeeded).toBe(true);

    const section = sectionByTitle(page, 'Box');
    const sectionTitles = section.locator('task task-title');
    await expect(sectionTitles).toHaveText([/Alpha/, /Beta/, /Gamma/]);

    const gamma = section.locator('task').filter({ hasText: names[2] });
    await gamma.focus();
    await expect(gamma).toBeFocused();
    await page.keyboard.press('Control+Alt+ArrowUp');
    await expect(sectionTitles).toHaveText([/Gamma/, /Alpha/, /Beta/]);

    // the component re-focuses the moved task asynchronously
    await expect(gamma).toBeFocused();
    await page.keyboard.press('Control+Alt+ArrowDown');
    await expect(sectionTitles).toHaveText([/Alpha/, /Beta/, /Gamma/]);
  });

  test('sections persist across a page reload', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Persistent');

    const section = sectionByTitle(page, 'Persistent');
    await section
      .getByRole('button', { name: 'Add task to Persistent', exact: true })
      .click();
    const input = section.locator('add-task-bar .main-input');
    await input.fill('Inside');
    await input.press('Enter');
    await expect(section.locator('task .task-title')).toHaveText(['Inside']);
    await input.press('Escape');
    await section.locator('.collapsible-header').click();
    await expect(section.locator('.collapsible-panel')).toBeHidden();

    // Reload — the project view re-hydrates from IndexedDB.
    await page.reload();
    await workViewPage.waitForTaskList();

    // The reload may land on Today; navigate back to the project so the
    // section list is what's rendered.
    await projectPage.navigateToProjectByName('Test Project');

    // Still collapsed: its rows are only built by the first expand after a load.
    await expect(section.locator('.collapsible-title')).toHaveText('Persistent (1)', {
      timeout: 10000,
    });
    await expect(section.locator('.collapsible-panel')).toBeHidden();
    await section.locator('.collapsible-header').click();
    await expect(section.locator('task .task-title')).toHaveText(['Inside']);
  });
  test('header "+" adds a task straight into the section', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);
    await workViewPage.addTask('Outside');

    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Errands');

    const section = sectionByTitle(page, 'Errands');
    await section
      .getByRole('button', { name: 'Add task to Errands', exact: true })
      .click();
    const input = section.locator('add-task-bar .main-input');
    await input.fill('Inside');
    await input.press('Enter');

    await expect(section.locator('task .task-title')).toHaveText(['Inside']);
    await expect(page.locator('.no-section task .task-title')).toHaveText([/Outside$/]);
  });

  test('one key press moves a task past the tasks of a section', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);
    await workViewPage.addTask('Last');
    await openProjectContextMenu(page);
    await clickAddSection(page);
    await submitPromptDialog(page, 'Errands');
    const section = sectionByTitle(page, 'Errands');
    await section
      .getByRole('button', { name: 'Add task to Errands', exact: true })
      .click();
    const input = section.locator('add-task-bar .main-input');
    await input.fill('Inside');
    await input.press('Enter');
    await expect(section.locator('task .task-title')).toHaveText(['Inside']);
    await input.press('Escape');
    await expect(section.locator('add-task-bar')).toHaveCount(0);

    // New tasks go to the top, so the project now holds First, Inside, Last.
    await workViewPage.addTask('First');
    const outside = page.locator('.no-section task');
    await expect(outside.locator('.task-title')).toHaveText([/First$/, /Last$/]);

    const first = outside.filter({ hasText: 'First' });
    await first.focus();
    await expect(first).toBeFocused();
    await page.keyboard.press('Control+Shift+ArrowDown');
    await expect(outside.locator('.task-title')).toHaveText([/Last$/, /First$/]);
  });

  test('header "+" on another section moves the open add bar in one click', async ({
    page,
    workViewPage,
    projectPage,
  }) => {
    await setupTestProject(workViewPage, projectPage);
    for (const title of ['Errands', 'Chores']) {
      await openProjectContextMenu(page);
      await clickAddSection(page);
      await submitPromptDialog(page, title);
    }
    const errands = sectionByTitle(page, 'Errands');
    const chores = sectionByTitle(page, 'Chores');

    await errands
      .getByRole('button', { name: 'Add task to Errands', exact: true })
      .click();
    await expect(errands.locator('add-task-bar')).toBeVisible();
    await chores.getByRole('button', { name: 'Add task to Chores', exact: true }).click();

    await expect(chores.locator('add-task-bar')).toBeVisible();
    await expect(errands.locator('add-task-bar')).toHaveCount(0);
  });
});
