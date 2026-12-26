/* eslint-disable no-console -- a command line tool */
/**
 * What does one request of a hosted MCP server cost, from the encrypted data in Postgres to
 * the answer? test.sh runs everything.
 *   fill <account> <open tasks> <archived tasks>   writes an account in every form
 *   ask <case> <account> <times>                   answers that many requests in this process
 * New design:    rowsOpen (read the open tasks), rows (with the archive), one (tick off one task),
 *                bulk (change 20 tasks with the app's own reducers and write the rows back)
 * Today's sync:  saved (a saved state and the 100 changes since), savedAll (with the archive),
 *                savedBulk, and without a saved state: replay5k, replay20k
 */
import '@angular/compiler';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Action, ActionReducer, combineReducers, compose } from '@ngrx/store';
import pg from 'pg';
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
import { loadAllData } from '../../../../../../root-store/meta/load-all-data.action';
import { TaskSharedActions } from '../../../../../../root-store/meta/task-shared.actions';
import { bulkApplyOperations } from '../../../../../apply/bulk-hydration.action';
import { runWithBulkReplayFailureCollector } from '../../../../../apply/bulk-replay-failure-collector';
import { AppStateSnapshot } from '../../../../../core/types/backup.types';
import { Operation } from '../../../../../core/operation.types';
import { capture, flatten, project } from '../../cells-bridge';
import { Clock, LocalStore, Row } from '../../../../../../field-sync/core/kernel';
import { id21, makeRows, rng, words } from '../start/page';

const TODAY = '2023-11-14';
const START = 1_700_000_000_000;
const DEVICE = 'Mc1p';

// ------------------------------------------------ the app's reducers, without a store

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
/** The data as the app saves it, without the archive. */
const dataOf = (root: Root): Root =>
  Object.fromEntries(Object.entries(SLICES).map(([name, [key]]) => [name, root[key]]));
const load = (data: Root): Root =>
  reduce(empty(), loadAllData({ appDataComplete: data as never }));
const noArchive = (): Root => ({
  archiveYoung: {
    task: { ids: [], entities: {} },
    timeTracking: { project: {}, tag: {} },
  },
  archiveOld: { task: { ids: [], entities: {} }, timeTracking: { project: {}, tag: {} } },
});
const read = (rows: ReadonlyMap<string, Row>): Root =>
  project(
    rows,
    { ...dataOf(empty()), ...noArchive() } as unknown as AppStateSnapshot,
    TODAY,
  ) as unknown as Root;

let failed = 0;
const replay = (root: Root, operations: Operation[]): Root =>
  runWithBulkReplayFailureCollector(
    () => void failed++,
    () => reduce(root, bulkApplyOperations({ operations, localClientId: DEVICE })),
  );

// ------------------------------------------------ encrypted and packed, as in the server test

const key = createHash('sha256').update('bench').digest();
const seal = (value: unknown): Buffer => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const text = c.update(gzipSync(JSON.stringify(value)));
  return Buffer.concat([iv, text, c.final(), c.getAuthTag()]);
};
const open = <T>(blob: Buffer): T => {
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(-16));
  const packed = Buffer.concat([d.update(blob.subarray(12, -16)), d.final()]);
  return JSON.parse(gunzipSync(packed).toString()) as T;
};

// ------------------------------------------------ one account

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

const pool = new pg.Pool({
  host: process.env['PGSOCK'],
  port: 54329,
  user: 'bench',
  database: 'postgres',
  max: 4,
});
interface Stored {
  id: string;
  version: string;
  blob: Buffer;
}
const sql = async (text: string, values: unknown[] = []): Promise<Stored[]> =>
  (await pool.query({ text, values })).rows as Stored[];

const fill = async (account: number, live: number, archived: number): Promise<void> => {
  await sql(`CREATE TABLE IF NOT EXISTS h_entry (user_id int, id text, version bigint,
    is_archived bool, blob bytea, PRIMARY KEY (user_id, id))`);
  await sql(`CREATE TABLE IF NOT EXISTS h_state (user_id int, part text, blob bytea,
    PRIMARY KEY (user_id, part))`);
  await sql(`CREATE TABLE IF NOT EXISTS h_op (user_id int, log text, seq int, blob bytea,
    PRIMARY KEY (user_id, log, seq))`);
  for (const table of ['h_entry', 'h_state', 'h_op'])
    await sql(`DELETE FROM ${table} WHERE user_id = $1`, [account]);

  const rows = makeRows(live, archived);
  let bytes = 0;
  for (let i = 0; i < rows.length; i += 1000) {
    const part = rows.slice(i, i + 1000);
    const blobs = part.map(([, row]) => seal(row));
    bytes += blobs.reduce((n, b) => n + b.length, 0);
    await sql(
      `INSERT INTO h_entry
        SELECT $1, * FROM unnest($2::text[], $3::bigint[], $4::bool[], $5::bytea[])`,
      [
        account,
        part.map(([id]) => id),
        part.map((_, k) => i + k + 1),
        part.map(([, row]) => !!row['archived']),
        blobs,
      ],
    );
  }
  const { archiveYoung, archiveOld, ...data } = read(new Map(rows));
  const root = load(data);
  const state = seal(dataOf(root));
  const archive = seal({ archiveYoung, archiveOld });
  await sql('INSERT INTO h_state VALUES ($1, $2, $3), ($1, $4, $5)', [
    account,
    'open',
    state,
    'archive',
    archive,
  ]);
  const known = (root[TASK_FEATURE_NAME] as Tasks).ids;
  const logs: [string, string[], number][] = [['last', known, 100]];
  // The whole life of an account, which starts empty.
  if (process.env['LOGS']) logs.push(['5k', ['first'], 5000], ['20k', ['first'], 20000]);
  for (const [name, ids, n] of logs) {
    const ops = makeOps(ids, n, name === 'last' ? 7 : 9).map(seal);
    for (let i = 0; i < n; i += 1000) {
      const part = ops.slice(i, i + 1000);
      await sql('INSERT INTO h_op SELECT $1, $2, * FROM unnest($3::int[], $4::bytea[])', [
        account,
        name,
        part.map((_, k) => i + k),
        part,
      ]);
    }
  }
  const mb = (n: number): number => +(n / 1e6).toFixed(2);
  console.log(
    JSON.stringify({
      account,
      open: known.length,
      archived,
      rowsMB: mb(bytes),
      savedMB: mb(state.length),
      savedArchiveMB: mb(archive.length),
    }),
  );
};

// ------------------------------------------------ one request

const answer = (tasks: Tasks): string =>
  JSON.stringify(
    tasks.ids
      .map((id) => tasks.entities[id])
      .filter((task) => !task.isDone && task.dueDay === TODAY)
      .slice(0, 50)
      .map(({ id, title, projectId }) => ({ id, title, projectId })),
  );
/** Twenty tasks renamed and reopened with one command. */
const bulkChange = (ids: string[]): Action =>
  TaskSharedActions.updateTasks({
    tasks: ids.slice(5, 25).map((id) => ({
      id,
      changes: { title: `changed ${Math.random()}`, isDone: false },
    })),
  });

const OPEN_ROWS =
  'SELECT id, version, blob FROM h_entry WHERE user_id = $1 AND NOT is_archived';
let taskIds: string[] = [];

const readRows = async (account: number, isAll: boolean): Promise<Root> => {
  const stored = await sql(
    isAll ? 'SELECT id, blob FROM h_entry WHERE user_id = $1' : OPEN_ROWS,
    [account],
  );
  const data = read(new Map(stored.map((s) => [s.id, open<Row>(s.blob)])));
  answer(data['task'] as Tasks);
  return data;
};
const readSaved = async (account: number): Promise<Root> => {
  const [[state], ops] = await Promise.all([
    sql('SELECT blob FROM h_state WHERE user_id = $1 AND part = $2', [account, 'open']),
    sql('SELECT blob FROM h_op WHERE user_id = $1 AND log = $2 ORDER BY seq', [
      account,
      'last',
    ]),
  ]);
  const root = replay(
    load(open<Root>(state.blob)),
    ops.map((o) => open<Operation>(o.blob)),
  );
  // Kept under another name, so that every request starts from the same state.
  await sql(
    `INSERT INTO h_state VALUES ($1, 'next', $2)
      ON CONFLICT (user_id, part) DO UPDATE SET blob = EXCLUDED.blob`,
    [account, seal(dataOf(root))],
  );
  answer(root[TASK_FEATURE_NAME] as Tasks);
  return root;
};
const replayLog = async (account: number, log: string): Promise<Root> => {
  const ops = await sql(
    'SELECT blob FROM h_op WHERE user_id = $1 AND log = $2 ORDER BY seq',
    [account, log],
  );
  const start = reduce(empty(), addTask('first', 'first', START));
  const root = replay(
    start,
    ops.map((o) => open<Operation>(o.blob)),
  );
  answer(root[TASK_FEATURE_NAME] as Tasks);
  return dataOf(root);
};

const CASES: Record<string, (account: number) => Promise<Root | undefined>> = {
  rowsOpen: (account) => readRows(account, false),
  rows: (account) => readRows(account, true),
  one: async (account) => {
    const id = taskIds[Math.floor(Math.random() * taskIds.length)];
    const [row] = await sql(
      'SELECT version, blob FROM h_entry WHERE user_id = $1 AND id = $2',
      [account, id],
    );
    const store = new LocalStore(new Clock(DEVICE, () => Date.now()));
    store.rows.set(id, open(row.blob));
    store.write(id, { done: { isDone: true, doneOn: Date.now() } });
    const landed = await sql(
      `UPDATE h_entry SET version = version + 1, blob = $3
        WHERE user_id = $1 AND id = $2 AND version = $4 RETURNING version`,
      [account, id, seal(store.rows.get(id)), row.version],
    );
    if (landed.length !== 1) throw new Error('changed in between');
    return undefined;
  },
  bulk: async (account) => {
    const stored = await sql(OPEN_ROWS, [account]);
    const store = new LocalStore(new Clock(DEVICE, () => Date.now()));
    const versions = new Map(stored.map((s) => [s.id, s.version]));
    for (const s of stored) store.rows.set(s.id, open(s.blob));
    const { archiveYoung, archiveOld, ...data } = read(store.rows);
    const before = load(data);
    const after = reduce(before, bulkChange((before[TASK_FEATURE_NAME] as Tasks).ids));
    const flat = (root: Root): ReturnType<typeof flatten> =>
      flatten({
        ...dataOf(root),
        archiveYoung,
        archiveOld,
      } as unknown as AppStateSnapshot);
    capture(store, flat(before), flat(after));
    const changed = [...store.dirty];
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const landed = await c.query(
        `UPDATE h_entry e SET version = e.version + 1, blob = n.blob
          FROM unnest($2::text[], $3::bigint[], $4::bytea[]) n(id, version, blob)
          WHERE e.user_id = $1 AND e.id = n.id AND e.version = n.version`,
        [
          account,
          changed,
          changed.map((id) => versions.get(id)),
          changed.map((id) => seal(store.rows.get(id))),
        ],
      );
      await c.query(landed.rowCount === changed.length ? 'COMMIT' : 'ROLLBACK');
      if (landed.rowCount !== changed.length) throw new Error('changed in between');
    } finally {
      c.release();
    }
    return dataOf(after);
  },
  saved: async (account) => dataOf(await readSaved(account)),
  savedAll: async (account) => {
    const [archive, root] = await Promise.all([
      sql("SELECT blob FROM h_state WHERE user_id = $1 AND part = 'archive'", [account]),
      readSaved(account),
    ]);
    return { ...dataOf(root), ...open<Root>(archive[0].blob) };
  },
  savedBulk: async (account) => {
    const root = await readSaved(account);
    const action = bulkChange((root[TASK_FEATURE_NAME] as Tasks).ids);
    const after = reduce(root, action);
    await sql(
      `INSERT INTO h_op VALUES ($1, 'mine', 0, $2)
        ON CONFLICT (user_id, log, seq) DO UPDATE SET blob = EXCLUDED.blob`,
      [account, seal(action)],
    );
    return dataOf(after);
  },
  replay5k: (account) => replayLog(account, '5k'),
  replay20k: (account) => replayLog(account, '20k'),
};

/** Shows that the answers rest on the right data. */
const describe = (data: Root): Record<string, number> => {
  const tasks = Object.values((data['task'] as Tasks).entities);
  const archived = ['archiveYoung', 'archiveOld']
    .map((name) => (data[name] as { task: Tasks } | undefined)?.task.ids.length ?? 0)
    .reduce((a, b) => a + b);
  const done = tasks.filter((task) => task.isDone).length;
  return { open: tasks.length - done, done, archived, failed };
};

const ask = async (what: string, account: number, times: number): Promise<void> => {
  const gc = (globalThis as unknown as { gc: () => void }).gc;
  const heap = (): number => {
    gc();
    gc();
    return process.memoryUsage().heapUsed / 1e6;
  };
  taskIds = (await sql(OPEN_ROWS, [account]))
    .map((s) => s.id)
    .filter((id) => id.startsWith('task:'));
  const before = heap();
  const ms: number[] = [];
  let first: Root | undefined;
  let heldMB = 0;
  for (let i = 0; i < times; i++) {
    const t = performance.now();
    const data = await CASES[what](account);
    ms.push(performance.now() - t);
    if (i === 0) {
      first = data;
      heldMB = heap() - before;
    }
  }
  const later = ms.slice(1).sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      what,
      account,
      firstMs: +ms[0].toFixed(1),
      laterMs: +later[Math.floor(later.length / 2)].toFixed(1),
      heldMB: +heldMB.toFixed(1),
      ...(first && describe(first)),
    }),
  );
};

const [, , command, ...args] = process.argv;
(command === 'fill'
  ? fill(+args[0], +args[1], +args[2])
  : ask(args[0], +args[1], +args[2])
)
  .then(() => pool.end())
  .catch((e: Error) => {
    process.stderr.write(`${e.stack}\n`);
    process.exit(1);
  });
