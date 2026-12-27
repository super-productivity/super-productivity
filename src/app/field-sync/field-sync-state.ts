import { Action, ActionReducer } from '@ngrx/store';
import { boardsFeature } from '../features/boards/store/boards.reducer';
import { isAutomaticDayPlanAction } from '../features/calendar-integration/time-block/automatic-day-plan-actions';
import { CONFIG_FEATURE_NAME } from '../features/config/store/global-config.reducer';
import { ISSUE_PROVIDER_FEATURE_KEY } from '../features/issue/store/issue-provider.reducer';
import { menuTreeFeatureKey } from '../features/menu-tree/store/menu-tree.reducer';
import { METRIC_FEATURE_NAME } from '../features/metric/store/metric.reducer';
import { NOTE_FEATURE_NAME } from '../features/note/store/note.reducer';
import { plannerFeatureKey } from '../features/planner/store/planner.reducer';
import { PROJECT_FEATURE_NAME } from '../features/project/store/project.reducer';
import { REMINDER_FEATURE_NAME } from '../features/reminder/store/reminder.reducer';
import { SECTION_FEATURE_NAME } from '../features/section/store/section.reducer';
import { SIMPLE_COUNTER_FEATURE_NAME } from '../features/simple-counter/store/simple-counter.reducer';
import { TAG_FEATURE_NAME } from '../features/tag/store/tag.reducer';
import { TASK_REPEAT_CFG_FEATURE_NAME } from '../features/task-repeat-cfg/store/task-repeat-cfg.selectors';
import { TASK_FEATURE_NAME } from '../features/tasks/store/task.reducer';
import { TIME_TRACKING_FEATURE_KEY } from '../features/time-tracking/store/time-tracking.reducer';
import { isPersistentAction } from '../op-log/core/persistent-action.interface';
import { bulkApplyOperations } from '../op-log/apply/bulk-hydration.action';
import { Operation, OpType } from '../op-log/core/operation.types';
import { AppStateSnapshot } from '../op-log/core/types/backup.types';
import { PLUGIN_METADATA_FEATURE_NAME } from '../plugins/store/plugin-metadata.reducer';
import { PLUGIN_USER_DATA_FEATURE_NAME } from '../plugins/store/plugin-user-data.reducer';
import { appStateFeature } from '../root-store/app-state/app-state.reducer';
import { loadAllData } from '../root-store/meta/load-all-data.action';
import { isAutomatic, markAutomatic } from '../util/automatic-action';
import { Adapter, Entity } from './core/flatten';
import { LiveState } from './field-sync.db';

/** Where each part of the synced state is in the store. */
const SLICES: Record<keyof LiveState, string> = {
  task: TASK_FEATURE_NAME,
  project: PROJECT_FEATURE_NAME,
  tag: TAG_FEATURE_NAME,
  globalConfig: CONFIG_FEATURE_NAME,
  note: NOTE_FEATURE_NAME,
  issueProvider: ISSUE_PROVIDER_FEATURE_KEY,
  planner: plannerFeatureKey,
  boards: boardsFeature.name,
  metric: METRIC_FEATURE_NAME,
  simpleCounter: SIMPLE_COUNTER_FEATURE_NAME,
  taskRepeatCfg: TASK_REPEAT_CFG_FEATURE_NAME,
  menuTree: menuTreeFeatureKey,
  timeTracking: TIME_TRACKING_FEATURE_KEY,
  pluginUserData: PLUGIN_USER_DATA_FEATURE_NAME,
  pluginMetadata: PLUGIN_METADATA_FEATURE_NAME,
  reminders: REMINDER_FEATURE_NAME,
  section: SECTION_FEATURE_NAME,
};
const KEYS = Object.keys(SLICES) as (keyof LiveState)[];

export type StoreState = Record<string, unknown>;

/** Archived tasks are not in the store. The few that a change is about are put in here. */
export const NO_ARCHIVE = {
  task: { ids: [], entities: {} },
  timeTracking: { project: {}, tag: {} },
  lastTimeTrackingFlush: 0,
} as AppStateSnapshot['archiveYoung'];

export const liveStateOf = (root: StoreState): LiveState =>
  Object.fromEntries(KEYS.map((key) => [key, root[SLICES[key]]])) as unknown as LiveState;

/** The other way round. */
export const storeStateOf = (live: LiveState): StoreState =>
  Object.fromEntries(KEYS.map((key) => [SLICES[key], live[key]]));

/** The logical day, and how long after midnight it starts. */
export const todayOf = (root: StoreState): [todayStr: string, startsAfterMs: number] => {
  const { todayStr, startOfNextDayDiffMs } = root[appStateFeature.name] as {
    todayStr: string;
    startOfNextDayDiffMs: number;
  };
  return [todayStr, startOfNextDayDiffMs];
};

// ----------------------------------------------------- showing what came from elsewhere

type News = ReturnType<typeof bulkApplyOperations> & { news: LiveState };

/**
 * Puts a state in place. No reducer sees this: what another device did has already been
 * thought through there, and here it only has to appear. For the rest of the app it is what
 * arrives from elsewhere with today's sync too, so that the few places that follow it go on
 * working: when the day starts, and the shortcuts of the desktop app.
 */
export const showNews = (
  was: LiveState,
  news: LiveState,
  /** What was done, for those who want to know how it came about. */
  operations: Operation[] = [],
): News => {
  const [before, after] = [was, news].map(
    (s) => s.globalConfig as Record<string, unknown>,
  );
  const sections = Object.keys(after).filter((key) => after[key] !== before[key]);
  return {
    ...bulkApplyOperations({
      operations: [
        ...operations,
        ...sections.map(
          (entityId) =>
            ({
              id: entityId,
              entityType: 'GLOBAL_CONFIG',
              entityId,
              opType: OpType.Update,
              actionType: '',
              payload: {},
            }) as unknown as Operation,
        ),
      ],
    }),
    news,
  };
};

const isPlain = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** Like JSON would: a field that is undefined is not there. */
const isEqual = (a: unknown, b: unknown, ignored?: string): boolean => {
  if (a === b) return true;
  if (Array.isArray(a))
    return (
      Array.isArray(b) && a.length === b.length && a.every((x, i) => isEqual(x, b[i]))
    );
  if (!isPlain(a) || !isPlain(b)) return false;
  for (const key in a) if (key !== ignored && !isEqual(a[key], b[key])) return false;
  for (const key in b)
    if (key !== ignored && b[key] !== undefined && a[key] === undefined) return false;
  return true;
};

/**
 * The new state, made of the old objects wherever nothing changed, so that only what is
 * really new is drawn again. `modified` alone is no change: rows know it from their stamps.
 */
export const reuse = (old: LiveState, next: LiveState): LiveState => {
  const out: Record<string, unknown> = {};
  for (const key of KEYS) out[key] = next[key];
  const was = old as unknown as Record<string, unknown>;
  for (const key of KEYS) {
    const [a, b] = [was[key], out[key]] as unknown as [Adapter, Adapter];
    if (isPlain(a) && isPlain(b) && a.entities && b.entities) {
      const entities: Record<string, Entity | undefined> = {};
      let isSame = a.ids.length === b.ids.length;
      b.ids.forEach((id, i) => {
        const [x, y] = [a.entities[id], b.entities[id]];
        entities[id] = x && isEqual(x, y, 'modified') ? x : y;
        isSame &&= entities[id] === x && a.ids[i] === id;
      });
      const ids = isEqual(a.ids, b.ids) ? a.ids : b.ids;
      out[key] = isSame
        ? isEqual({ ...a, entities: 0 }, { ...b, entities: 0 })
          ? a
          : { ...b, ids, entities: a.entities }
        : { ...b, ids, entities };
    } else if (isEqual(a, b)) out[key] = a;
    else if (isPlain(a) && isPlain(b)) {
      const parts: Record<string, unknown> = {};
      for (const name in b as object) {
        const [x, y] = [a as object, b as object].map(
          (o) => (o as Record<string, unknown>)[name],
        );
        parts[name] = isEqual(x, y) ? x : y;
      }
      out[key] = parts;
    }
  }
  return KEYS.every((key) => out[key] === was[key]) ? old : (out as unknown as LiveState);
};

/**
 * What is being tracked and what is open belongs to this device and is in no row. It ends
 * with its task, and moves on to the first subtask that a tracked task gets elsewhere.
 */
export const followTasks = (was: LiveState, next: LiveState): LiveState => {
  const task = next.task as Adapter & Record<string, unknown>;
  const before = (was.task as Adapter).entities;
  const subTasksOf = (entity?: Entity): string[] =>
    (entity?.['subTaskIds'] as string[] | undefined) ?? [];
  const pointers: Record<string, string | null> = {};
  for (const key of ['currentTaskId', 'selectedTaskId', 'lastCurrentTaskId']) {
    const id = task[key] as string | null;
    const entity = id ? task.entities[id] : undefined;
    if (id && !entity) pointers[key] = null;
    else if (id && key === 'currentTaskId') {
      const [first] = subTasksOf(entity);
      if (first && !subTasksOf(before[id]).length) pointers[key] = first;
    }
  }
  return Object.keys(pointers).length
    ? { ...next, task: { ...task, ...pointers } }
    : next;
};

// --------------------------------------------------------------- noticing what changes

export interface Observer {
  /** A command that is kept: something a person or the app wrote. */
  changed(action: Action, before: StoreState, after: StoreState): void;
  /** All data was replaced: at the start of the app, or by a backup. */
  replaced(action: Action, after: StoreState): void;
}

let observer: Observer | undefined;
/** Meta-reducers cannot inject anything, see `operation-capture.meta-reducer.ts`. */
export const observeStore = (by: Observer | undefined): void => void (observer = by);

/** Notes in time that the app did it by itself. Only for the simpler log. */
export const showsNewsMetaReducer = <S, A extends Action>(
  reducer: ActionReducer<S, A>,
): ActionReducer<S, A> => {
  const show = fieldSyncMetaReducer(reducer);
  return (state, action) => {
    if (isAutomatic(action) || isAutomaticDayPlanAction(action)) markAutomatic(action);
    // What the log does again comes in the same form, but has no news to show.
    return (action as unknown as News).news
      ? show(state, action)
      : reducer(state, action);
  };
};

/** The outermost one: it sees the state before and after everything else. */
export const fieldSyncMetaReducer = <S, A extends Action>(
  reducer: ActionReducer<S, A>,
): ActionReducer<S, A> => {
  return (state: S | undefined, action: A): S => {
    if (action.type === bulkApplyOperations.type && state) {
      const { news } = action as unknown as News;
      const next = { ...state } as StoreState;
      for (const key of KEYS) next[SLICES[key]] = news[key];
      return next as S;
    }
    const after = reducer(state, action);
    if (observer && state) {
      if (action.type === loadAllData.type)
        observer.replaced(action, after as StoreState);
      else if (isPersistentAction(action) && !action.meta.isRemote)
        observer.changed(action, state as StoreState, after as StoreState);
    }
    return after;
  };
};
