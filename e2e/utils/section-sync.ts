import { expect, type Page } from '@playwright/test';
import { waitForAppReady, waitForMenuSettled } from './waits';

/**
 * Store readers and section actions, dispatched as the UI dispatches them, for
 * the section conflict specs of each sync provider (#10969, #11139).
 */
type StoreLike = {
  dispatch: (action: unknown) => void;
  subscribe: (next: (state: unknown) => void) => { unsubscribe: () => void };
};

export interface SectionView {
  title: string;
  isExpanded: boolean | undefined;
  tasks: string[];
}

export const readSections = async (
  page: Page,
  sectionIds: string[],
): Promise<Record<string, SectionView | null>> =>
  page.evaluate((ids) => {
    type TaskLike = { id: string; title: string };
    type SectionLike = { title: string; isExpanded?: boolean; taskIds: string[] };
    type State = {
      tasks?: { entities?: Record<string, TaskLike | undefined> };
      section?: { entities?: Record<string, SectionLike | undefined> };
    };
    const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    if (!store) throw new Error('__e2eTestHelpers.store missing');
    let state: State = {};
    store.subscribe((value) => (state = value as State)).unsubscribe();
    const tasks = state.tasks?.entities ?? {};
    return Object.fromEntries(
      ids.map((id) => {
        const section = state.section?.entities?.[id];
        return [
          id,
          section
            ? {
                title: section.title,
                isExpanded: section.isExpanded,
                tasks: section.taskIds.map(
                  (taskId) => tasks[taskId]?.title ?? `[missing:${taskId}]`,
                ),
              }
            : null,
        ];
      }),
    );
  }, sectionIds);

export const dispatch = async (
  page: Page,
  action: Record<string, unknown>,
): Promise<void> => {
  const ok = await page.evaluate((a) => {
    const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    if (!store) return false;
    store.dispatch(a);
    return true;
  }, action);
  expect(ok).toBe(true);
};

/** Sends a request to the Local REST API routes, without Electron's HTTP server. */
export const callLocalRestApi = async <T>(
  page: Page,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<T> => {
  type Response = { status: number; body: { ok: boolean; data?: unknown } };
  const response = await page.evaluate(
    async (request) => {
      const helpers = (
        window as unknown as {
          __e2eTestHelpers?: {
            handleLocalRestApiRequest?: (r: unknown) => Promise<Response | undefined>;
          };
        }
      ).__e2eTestHelpers;
      if (!helpers?.handleLocalRestApiRequest) {
        throw new Error('__e2eTestHelpers.handleLocalRestApiRequest missing');
      }
      return helpers.handleLocalRestApiRequest(request);
    },
    { requestId: 'e2e', method, path, query: {}, body },
  );
  expect(response?.body.ok, `${method} ${path}: ${JSON.stringify(response)}`).toBe(true);
  return response?.body.data as T;
};

export const getTaskId = async (page: Page, title: string): Promise<string> => {
  const id = await page.evaluate((taskTitle) => {
    type TaskLike = { id: string; title: string };
    const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    if (!store) return null;
    let state: { tasks?: { entities?: Record<string, TaskLike | undefined> } } = {};
    store.subscribe((value) => (state = value as typeof state)).unsubscribe();
    return (
      Object.values(state.tasks?.entities ?? {}).find((t) => t?.title === taskTitle)
        ?.id ?? null
    );
  }, title);
  if (!id) throw new Error(`Task "${title}" not found`);
  return id;
};

export const addSection = (id: string, title: string): Record<string, unknown> => ({
  type: '[Section] Add Section',
  section: {
    id,
    contextId: 'TODAY',
    contextType: 'TAG',
    title,
    isExpanded: true,
    taskIds: [],
  },
  meta: { isPersistent: true, entityType: 'SECTION', entityId: id, opType: 'CRT' },
});

/** The action task-list.component.ts dispatches for a drag between sections. */
export const moveTask = (
  taskId: string,
  sectionId: string,
  sourceSectionId: string | null,
  afterTaskId: string | null,
): Record<string, unknown> => ({
  type: '[Section] Add Task to Section',
  sectionId,
  taskId,
  afterTaskId,
  sourceSectionId,
  meta: {
    isPersistent: true,
    entityType: 'SECTION',
    ...(sourceSectionId && sourceSectionId !== sectionId
      ? { entityIds: [sourceSectionId, sectionId] }
      : { entityId: sectionId }),
    opType: 'MOV',
  },
});

/** The action a drag of a section in Today dispatches. */
export const orderSections = (ids: string[]): Record<string, unknown> => ({
  type: '[Section] Update Section Order',
  contextId: 'TODAY',
  ids,
  meta: {
    isPersistent: true,
    entityType: 'SECTION',
    entityIds: ids,
    opType: 'MOV',
    isBulk: true,
  },
});

/** The action the section header (collapse, rename) dispatches. */
export const updateSection = (
  id: string,
  changes: Record<string, unknown>,
): Record<string, unknown> => ({
  type: '[Section] Update Section',
  section: { id, changes },
  meta: { isPersistent: true, entityType: 'SECTION', entityId: id, opType: 'UPD' },
});

/** Task titles in the TODAY tag's order, which a removal from a section writes. */
export const readTodayOrder = async (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    type State = {
      tasks?: { entities?: Record<string, { title: string } | undefined> };
      tag?: { entities?: Record<string, { taskIds: string[] } | undefined> };
    };
    const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    if (!store) throw new Error('__e2eTestHelpers.store missing');
    let state: State = {};
    store.subscribe((value) => (state = value as State)).unsubscribe();
    const tasks = state.tasks?.entities ?? {};
    return (state.tag?.entities?.['TODAY']?.taskIds ?? []).map(
      (taskId) => tasks[taskId]?.title ?? `[missing:${taskId}]`,
    );
  });

/** The action task-list.component.ts dispatches for a drag to the no-section bucket. */
export const removeTask = (
  taskId: string,
  sectionId: string,
): Record<string, unknown> => ({
  type: '[Section] Remove Task from Section',
  sectionId,
  taskId,
  workContextId: 'TODAY',
  workContextType: 'TAG',
  workContextAfterTaskId: null,
  meta: { isPersistent: true, entityType: 'SECTION', entityId: sectionId, opType: 'UPD' },
});

/** The action the section menu's "delete" dispatches (work-view.component.ts). */
export const deleteSection = (id: string): Record<string, unknown> => ({
  type: '[Section] Delete Section',
  id,
  meta: { isPersistent: true, entityType: 'SECTION', entityId: id, opType: 'DEL' },
});

/** Every task title in the store, sorted. */
export const readTaskTitles = async (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    type State = {
      tasks?: { entities?: Record<string, { title: string } | undefined> };
    };
    const store = (window as unknown as { __e2eTestHelpers?: { store?: StoreLike } })
      .__e2eTestHelpers?.store;
    if (!store) throw new Error('__e2eTestHelpers.store missing');
    let state: State = {};
    store.subscribe((value) => (state = value as State)).unsubscribe();
    return Object.values(state.tasks?.entities ?? {})
      .map((t) => t?.title ?? '')
      .sort();
  });

/**
 * The Today work view as rendered: section title → task titles, and the
 * unsectioned tasks. Reads only the DOM, so it also reads a released bundle,
 * which exposes no store.
 */
export interface RenderedSections {
  sections: Record<string, string[]>;
  unsectioned: string[];
}

const openTodaySections = async (page: Page): Promise<void> => {
  await page.goto('/#/tag/TODAY/tasks');
  await waitForAppReady(page, { ensureRoute: false });
  await expect(page.locator('.sections-wrapper')).toBeVisible();
};

/** The rendered Today sections, restricted to the given task titles. */
export const readRenderedSections = async (
  page: Page,
  taskTitles: string[],
): Promise<RenderedSections> => {
  await openTodaySections(page);
  return page.locator('.sections-wrapper').evaluate((wrapper, known) => {
    const titles = (root: Element): string[] =>
      Array.from(root.querySelectorAll('task task-title'))
        .map((el) => (el.textContent ?? '').trim())
        .filter((title) => known.includes(title));
    const sections: Record<string, string[]> = {};
    for (const container of Array.from(wrapper.querySelectorAll('.section-container'))) {
      const header = (
        container.querySelector('.collapsible-title')?.textContent ?? ''
      ).trim();
      // The header reads "<title> (<count>)".
      sections[header.replace(/\s*\(\d+\)$/, '')] = titles(container);
    }
    const loose = wrapper.querySelector('.no-section');
    return { sections, unsectioned: loose ? titles(loose) : [] };
  }, taskTitles);
};

const sectionByTitle = (page: Page, title: string): ReturnType<Page['locator']> =>
  page.locator('.section-container').filter({
    has: page.locator('.collapsible-title', { hasText: new RegExp(`^\\s*${title} \\(`) }),
  });

/** The section menu's "Delete" and its confirmation, as a user does it. */
export const deleteSectionInUi = async (page: Page, title: string): Promise<void> => {
  await openTodaySections(page);
  const section = sectionByTitle(page, title);
  await expect(section).toHaveCount(1);
  const header = section.locator('.collapsible-header');
  await header.hover();
  await header.locator('button:has(mat-icon:has-text("more_vert"))').click();
  await waitForMenuSettled(page);
  await page
    .getByRole('menuitem')
    .filter({ has: page.locator('mat-icon', { hasText: /^delete$/ }) })
    .click();
  await page.locator('dialog-confirm button[e2e="confirmBtn"]').click();
  await expect(page.locator('dialog-confirm')).toBeHidden();
  await expect(section).toHaveCount(0);
};

/**
 * Drags a sectioned task into another section in the real UI (a CDK pointer
 * drag from its done toggle onto the section's list), as a user does it.
 */
export const dragTaskToSectionInUi = async (
  page: Page,
  taskTitle: string,
  toSectionTitle: string,
): Promise<void> => {
  await openTodaySections(page);
  const target = sectionByTitle(page, toSectionTitle);
  const task = page
    .locator('.section-container task')
    .filter({ hasText: taskTitle })
    .first();
  await task.hover();
  const from = await task.locator('done-toggle').first().boundingBox();
  const to = await target.locator('.task-list-inner').first().boundingBox();
  if (!from || !to) throw new Error('Drag source or target has no bounding box');
  const center = (box: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): [number, number] => {
    const [halfWidth, halfHeight] = [box.width / 2, box.height / 2];
    return [box.x + halfWidth, box.y + halfHeight];
  };
  const [x, y] = center(from);
  const [toX, toY] = center(to);
  await page.mouse.move(x, y);
  await page.mouse.down();
  // Past CDK's drag threshold, then in steps so each move re-evaluates the drop list.
  await page.mouse.move(x + 10, y + 10, { steps: 5 });
  await page.mouse.move(toX, toY, { steps: 20 });
  await page.mouse.up();
  await expect(target.locator('task').filter({ hasText: taskTitle })).toBeVisible();
  await expect(page.locator('.cdk-drag-preview')).toHaveCount(0);
};
