/**
 * What does it cost to go back and do own changes again, with many tasks and many unsent
 * changes? The app's real reducers in a real browser, without the store: that is how the
 * app would do it, with one dispatch of the result at the end. run.cjs drives it.
 */
import '@angular/compiler';
import { Action, ActionReducer, combineReducers, compose } from '@ngrx/store';
import { META_REDUCERS } from '../../../../../../root-store/meta/meta-reducer-registry';
import { boardsFeature } from '../../../../../../features/boards/store/boards.reducer';
import {
  CONFIG_FEATURE_NAME,
  globalConfigReducer,
} from '../../../../../../features/config/store/global-config.reducer';
import { issueProvidersFeature } from '../../../../../../features/issue/store/issue-provider.reducer';
import {
  menuTreeFeatureKey,
  menuTreeReducer,
} from '../../../../../../features/menu-tree/store/menu-tree.reducer';
import {
  METRIC_FEATURE_NAME,
  metricReducer,
} from '../../../../../../features/metric/store/metric.reducer';
import {
  NOTE_FEATURE_NAME,
  noteReducer,
} from '../../../../../../features/note/store/note.reducer';
import { plannerFeature } from '../../../../../../features/planner/store/planner.reducer';
import {
  PROJECT_FEATURE_NAME,
  projectReducer,
} from '../../../../../../features/project/store/project.reducer';
import {
  REMINDER_FEATURE_NAME,
  reminderReducer,
} from '../../../../../../features/reminder/store/reminder.reducer';
import {
  SECTION_FEATURE_NAME,
  sectionReducer,
} from '../../../../../../features/section/store/section.reducer';
import {
  SIMPLE_COUNTER_FEATURE_NAME,
  simpleCounterReducer,
} from '../../../../../../features/simple-counter/store/simple-counter.reducer';
import {
  TAG_FEATURE_NAME,
  tagReducer,
} from '../../../../../../features/tag/store/tag.reducer';
import {
  TASK_REPEAT_CFG_FEATURE_NAME,
  taskRepeatCfgReducer,
} from '../../../../../../features/task-repeat-cfg/store/task-repeat-cfg.reducer';
import {
  TASK_FEATURE_NAME,
  taskReducer,
} from '../../../../../../features/tasks/store/task.reducer';
import { DEFAULT_TASK, Task } from '../../../../../../features/tasks/task.model';
import { syncTimeSpent } from '../../../../../../features/time-tracking/store/time-tracking.actions';
import { timeTrackingFeature } from '../../../../../../features/time-tracking/store/time-tracking.reducer';
import { WorkContextType } from '../../../../../../features/work-context/work-context.model';
import {
  PLUGIN_METADATA_FEATURE_NAME,
  pluginMetadataReducer,
} from '../../../../../../plugins/store/plugin-metadata.reducer';
import {
  PLUGIN_USER_DATA_FEATURE_NAME,
  pluginUserDataReducer,
} from '../../../../../../plugins/store/plugin-user-data.reducer';
import { appStateFeature } from '../../../../../../root-store/app-state/app-state.reducer';
import { TaskSharedActions } from '../../../../../../root-store/meta/task-shared.actions';
import { bulkApplyOperations } from '../../../../../apply/bulk-hydration.action';
import { runWithBulkReplayFailureCollector } from '../../../../../apply/bulk-replay-failure-collector';
import { Operation } from '../../../../../core/operation.types';
import { changedFields, changesBetween } from '../../simple-log';
import { id21, rng, words } from '../start/page';

const TODAY = '2023-11-14';
const START = 1_700_000_000_000;

type Root = Record<string, unknown>;
interface Tasks {
  ids: string[];
  entities: Record<string, Task>;
}
const SLICES = {
  task: [TASK_FEATURE_NAME, taskReducer],
  project: [PROJECT_FEATURE_NAME, projectReducer],
  tag: [TAG_FEATURE_NAME, tagReducer],
  globalConfig: [CONFIG_FEATURE_NAME, globalConfigReducer],
  note: [NOTE_FEATURE_NAME, noteReducer],
  issueProvider: [issueProvidersFeature.name, issueProvidersFeature.reducer],
  planner: [plannerFeature.name, plannerFeature.reducer],
  boards: [boardsFeature.name, boardsFeature.reducer],
  metric: [METRIC_FEATURE_NAME, metricReducer],
  simpleCounter: [SIMPLE_COUNTER_FEATURE_NAME, simpleCounterReducer],
  taskRepeatCfg: [TASK_REPEAT_CFG_FEATURE_NAME, taskRepeatCfgReducer],
  menuTree: [menuTreeFeatureKey, menuTreeReducer],
  timeTracking: [timeTrackingFeature.name, timeTrackingFeature.reducer],
  pluginUserData: [PLUGIN_USER_DATA_FEATURE_NAME, pluginUserDataReducer],
  pluginMetadata: [PLUGIN_METADATA_FEATURE_NAME, pluginMetadataReducer],
  reminders: [REMINDER_FEATURE_NAME, reminderReducer],
  section: [SECTION_FEATURE_NAME, sectionReducer],
} as const;
const reduce = compose(...(META_REDUCERS as unknown as [(r: unknown) => unknown]))(
  combineReducers({
    [appStateFeature.name]: appStateFeature.reducer,
    ...Object.fromEntries(Object.values(SLICES)),
  } as never),
) as ActionReducer<Root>;

const empty = (): Root => reduce(undefined, { type: 'init' });
const addTask = (id: string, title: string, created: number): Action =>
  TaskSharedActions.addTask({
    task: { ...DEFAULT_TASK, id, title, projectId: 'INBOX_PROJECT', created },
    workContextId: 'INBOX_PROJECT',
    workContextType: WorkContextType.PROJECT,
    isAddToBacklog: false,
    isAddToBottom: false,
  });

/** What the app would have sent: real actions, in the mix of an ordinary day. */
const makeOps = (known: string[], n: number, seed: number): Operation[] => {
  const r = rng(seed);
  const ids = known.slice();
  const title = (): string =>
    Array.from({ length: 5 }, () => words[Math.floor(r() * words.length)]).join(' ');
  return Array.from({ length: n }, (_, i) => {
    const id = ids[Math.floor(r() * ids.length)];
    const what = r();
    let action: Action;
    if (what < 0.25) {
      ids.push(id21(r));
      action = addTask(ids[ids.length - 1], title(), START + i);
    } else if (what < 0.45) {
      action = TaskSharedActions.updateTask({
        task: { id, changes: { title: title() } },
      });
    } else if (what < 0.65) {
      const changes = { isDone: true, doneOn: START + i };
      action = TaskSharedActions.updateTask({ task: { id, changes } });
    } else if (what < 0.85) {
      action = syncTimeSpent({ taskId: id, date: TODAY, duration: 3e5 });
    } else {
      action = TaskSharedActions.planTasksForToday({
        taskIds: [id],
        today: TODAY,
        startOfNextDayDiffMs: 0,
      });
    }
    const { type, meta, ...actionPayload } = action as Action & {
      meta: Pick<Operation, 'opType' | 'entityType' | 'entityId' | 'entityIds'>;
    };
    return {
      id: `op${seed}-${i}`,
      actionType: type,
      opType: meta.opType,
      entityType: meta.entityType,
      entityId: meta.entityId,
      entityIds: meta.entityIds,
      payload: { actionPayload, entityChanges: [] },
      clientId: i % 2 ? 'Bk3x' : 'Am9q',
      vectorClock: { Bk3x: i, Am9q: i },
      timestamp: START + i,
      schemaVersion: 2,
    } as Operation;
  });
};

const make = (n: number, seed: number, isDone: boolean): Tasks => {
  const r = rng(seed);
  const text = (k: number): string =>
    Array.from({ length: k }, () => words[Math.floor(r() * words.length)]).join(' ');
  const entities: Record<string, Task> = {};
  for (let i = 0; i < n; i++) {
    const id = id21(r);
    entities[id] = {
      ...DEFAULT_TASK,
      id,
      title: text(5),
      notes: r() < 0.3 ? text(50) : undefined,
      projectId: 'INBOX_PROJECT',
      created: START + i,
      isDone,
      timeSpentOnDay: { [TODAY]: 6e5 },
      timeSpent: 6e5,
    } as Task;
  }
  return { ids: Object.keys(entities), entities };
};

const step = (root: Root, op: Operation): Root =>
  runWithBulkReplayFailureCollector(
    () => {
      throw new Error(`failed: ${op.actionType}`);
    },
    () => reduce(root, bulkApplyOperations({ operations: [op], localClientId: 'Am9q' })),
  );
/** Replays one by one, and compares before and after each. */
const run = (root: Root, ops: Operation[]): Root => {
  for (const op of ops) {
    const next = step(root, op);
    for (const c of changesBetween(root, next))
      if (c.before && c.after) changedFields(c.before, c.after);
    root = next;
  }
  return root;
};

const idb = <T>(q: IDBRequest<T>): Promise<T> =>
  new Promise<T>((ok, no) => {
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  });
const put = (db: IDBDatabase, value: unknown): Promise<void> =>
  new Promise((ok, no) => {
    const tx = db.transaction('x', 'readwrite');
    tx.objectStore('x').put(value, 1);
    tx.oncomplete = () => ok();
    tx.onerror = () => no(tx.error);
  });

(window as unknown as Record<string, unknown>)['cost'] = async (
  live: number,
  archived: number,
  mine: number,
  news: number,
): Promise<Record<string, number>> => {
  const first = empty();
  const tasks = make(live, 1, false);
  const projects = first[PROJECT_FEATURE_NAME] as {
    entities: Record<string, { taskIds: string[] }>;
  };
  const inbox = projects.entities['INBOX_PROJECT'];
  const base: Root = {
    ...first,
    [TASK_FEATURE_NAME]: { ...(first[TASK_FEATURE_NAME] as object), ...tasks },
    [PROJECT_FEATURE_NAME]: {
      ...projects,
      entities: { ...projects.entities, INBOX_PROJECT: { ...inbox, taskIds: tasks.ids } },
    },
  };
  const own = makeOps(tasks.ids, mine, 3);
  const theirs = makeOps(tasks.ids, news, 4);
  const result: Record<string, number> = {};
  const time = async (name: string, fn: () => unknown): Promise<void> => {
    const t = performance.now();
    await fn();
    result[name] = Math.round(performance.now() - t);
  };
  run(base, own.slice(0, 20));
  let next = base;
  await time('whatOwnDid', () => run(base, own));
  await time('news', () => (next = run(base, theirs)));
  await time('reducersOnly', () => own.reduce(step, base));
  await time('ownAgain', () => run(next, own));
  const db = await new Promise<IDBDatabase>((ok) => {
    const q = indexedDB.open(`cost${live}`, 1);
    q.onupgradeneeded = () => q.result.createObjectStore('x');
    q.onsuccess = () => ok(q.result);
  });
  await time('saveOpen', () => put(db, next));
  await time('saveArchive', () => put(db, make(0, 1, true)));
  const archive = make(archived, 2, true);
  await time('saveArchive', () => put(db, archive));
  await time('readArchive', () => idb(db.transaction('x').objectStore('x').get(1)));
  return result;
};
