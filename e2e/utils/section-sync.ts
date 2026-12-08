import { expect, type Page } from '@playwright/test';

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
