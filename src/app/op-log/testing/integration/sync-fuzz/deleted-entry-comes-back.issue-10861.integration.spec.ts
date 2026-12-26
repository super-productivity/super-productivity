import { Action } from '@ngrx/store';
import { DEFAULT_PROJECT } from '../../../../features/project/project.const';
import {
  addProject,
  updateProject,
} from '../../../../features/project/store/project.actions';
import { DEFAULT_TAG } from '../../../../features/tag/tag.const';
import { addTag, deleteTag, updateTag } from '../../../../features/tag/store/tag.actions';
import { roundTimeSpentForDay } from '../../../../features/tasks/store/task.actions';
import { Task } from '../../../../features/tasks/task.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { getLastDeletePayload } from '../../../../root-store/meta/undo-task-delete.meta-reducer';
import { AppStateSnapshot } from '../../../core/types/backup.types';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, fuzzDay, Intent, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';
import { comparable } from './sync-fuzz-runner';

type DeviceName = 'A' | 'B' | 'C';
/** An intent, or an action that no intent covers, built from the device's tasks. */
type Edit = Intent | ((tasks: Record<string, Task>) => Action);
/** What the devices do in time order; a lone name syncs that device. */
type Step = [DeviceName, Edit] | DeviceName;
type Provider = SyncProviderId.Dropbox | undefined;
type Slice = 'task' | 'note' | 'tag' | 'project';

const APPOINTMENT = new Date('2099-03-08T14:00:00').getTime();

const SETUP: Edit[] = [
  ['addTask', 't1', 'P'],
  ['addTask', 't2', 'P'],
  ['addNote', 'n1', 'P'],
  () => addTag({ tag: { ...DEFAULT_TAG, id: 'g1', title: 'g1' } }),
  () => addProject({ project: { ...DEFAULT_PROJECT, id: 'p1', title: 'p1' } }),
];

/** Per kind of entry: its id, an edit on B, an edit on C and the delete. */
const ENTRIES: Record<Slice, [id: string, onB: Edit, onC: Edit, remove: Edit]> = {
  task: [
    't2',
    ['renameTask', 't2', 'B'],
    ['editTaskNotes', 't2', 'C'],
    ['deleteTask', 't2'],
  ],
  note: [
    'n1',
    ['editNote', 'n1', 'content', 'B'],
    ['editNote', 'n1', 'isLock', true],
    ['deleteNote', 'n1'],
  ],
  tag: [
    'g1',
    () => updateTag({ tag: { id: 'g1', changes: { title: 'B' } } }),
    () => updateTag({ tag: { id: 'g1', changes: { icon: 'star' } } }),
    () => deleteTag({ id: 'g1' }),
  ],
  project: [
    'p1',
    () => updateProject({ project: { id: 'p1', changes: { title: 'B' } } }),
    () => updateProject({ project: { id: 'p1', changes: { icon: 'star' } } }),
    () =>
      TaskSharedActions.deleteProject({ projectId: 'p1', noteIds: [], allTaskIds: [] }),
  ],
};

const deleteBoth: Edit = ({ t1, t2 }) =>
  TaskSharedActions.deleteTasks({ taskIds: ['t1', 't2'], tasks: [t1, t2] });
const deleteProjectOfT2: Edit = () =>
  TaskSharedActions.deleteProject({ projectId: 'p1', noteIds: [], allTaskIds: ['t2'] });
const undoDelete: Edit = () =>
  TaskSharedActions.restoreDeletedTask(getLastDeletePayload()!);
const roundBoth: Edit = () =>
  roundTimeSpentForDay({
    day: fuzzDay(),
    taskIds: ['t1', 't2'],
    roundTo: '5M',
    isRoundUp: true,
  });
const planForToday =
  (...taskIds: string[]): Edit =>
  () =>
    TaskSharedActions.planTasksForToday({
      taskIds,
      today: fuzzDay(),
      startOfNextDayDiffMs: 0,
      isClearScheduledTime: true,
    });

/**
 * #10861: B edits an entry, C edits it as well, then B deletes it. Detection makes
 * one conflict per op of B, so on C the delete wins one and C's edit the other. C
 * answered the other one with its whole entry, which brought the entry back on
 * devices that had applied the delete before.
 */
describe('#10861 an entry deleted after two devices edited it', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  /** Runs the steps, syncs until nothing changes, and returns the state of all devices. */
  const run = async (providerId: Provider, steps: Step[]): Promise<AppStateSnapshot> => {
    // Any options object selects the file transport, so SuperSync passes none.
    const harness = await SyncFuzzHarness.create(providerId && { providerId });
    const devices = {} as Record<DeviceName, FuzzDevice>;
    for (const name of ['A', 'B', 'C'] as const) {
      devices[name] = await harness.addDevice(name);
    }
    const all = Object.values(devices);
    const act = async (name: DeviceName, edit: Edit): Promise<void> => {
      harness.tick();
      await harness.as(devices[name], async () => {
        if (typeof edit !== 'function') return void (await executeIntent(harness, edit));
        const { tasks } = viewOf(await harness.state());
        await harness.dispatch(edit(Object.fromEntries(tasks.map((t) => [t.id, t]))));
      });
    };

    for (const edit of SETUP) await act('A', edit);
    for (const device of all) await harness.sync(device);
    for (const step of steps) {
      if (typeof step === 'string') await harness.sync(devices[step]);
      else await act(...step);
    }
    const lastSyncs = steps.filter((step) => typeof step === 'string').slice(-3);
    for (let round = 0; round < 3; round++) {
      harness.tick();
      for (const name of lastSyncs) await harness.sync(devices[name]);
    }

    const fresh = await harness.addDevice('N');
    await harness.sync(fresh);
    const expected = await harness.syncedState(fresh);
    for (const device of all) {
      expect(comparable(await harness.syncedState(device)))
        .withContext(device.name)
        .toEqual(comparable(expected));
      await harness.restart(device);
      expect(comparable(await harness.syncedState(device)))
        .withContext(`${device.name} after a restart`)
        .toEqual(comparable(expected));
    }
    expect(harness.events).toEqual([]);
    return expected;
  };

  const entity = (state: AppStateSnapshot, slice: Slice, id: string): unknown =>
    (state[slice] as { entities: Record<string, unknown> }).entities[id];

  for (const providerId of [SyncProviderId.Dropbox, undefined] as const) {
    const provider = providerId ?? 'SuperSync';

    for (const slice of ['task', 'note', 'tag', 'project'] as const) {
      const [id, onB, onC, remove] = ENTRIES[slice];
      it(`leaves a ${slice} deleted (${provider})`, async () => {
        const state = await run(providerId, [
          ['B', onB],
          ['C', onC],
          ['B', remove],
          'B',
          'A',
          'C',
        ]);
        expect(entity(state, slice, id)).toBeUndefined();
      });
    }

    // The delete of a tag or a project beats a newer edit too.
    for (const slice of ['tag', 'project'] as const) {
      const [id, onB, onC, remove] = ENTRIES[slice];
      it(`leaves a ${slice} deleted that two devices edit afterwards (${provider})`, async () => {
        const state = await run(providerId, [
          ['A', remove],
          ['B', onB],
          ['C', onC],
          'B',
          'A',
          'C',
        ]);
        expect(entity(state, slice, id)).toBeUndefined();
      });
    }

    it(`brings a note back that was edited after the delete (${provider})`, async () => {
      const state = await run(providerId, [
        ['B', ['editNote', 'n1', 'content', 'B']],
        ['C', ['editNote', 'n1', 'isLock', true]],
        ['B', ['deleteNote', 'n1']],
        ['C', ['editNote', 'n1', 'content', 'C']],
        'B',
        'A',
        'C',
      ]);
      expect(entity(state, 'note', 'n1')).toEqual(
        jasmine.objectContaining({ content: 'C', isLock: true }),
      );
    });

    it(`decides per task of a bulk delete (${provider})`, async () => {
      const state = await run(providerId, [
        ['B', ['renameTask', 't1', 'B']],
        ['B', ['renameTask', 't2', 'B']],
        ['C', ['editTaskNotes', 't1', 'C']],
        ['B', deleteBoth],
        ['C', ['editTaskNotes', 't2', 'C']],
        'B',
        'A',
        'C',
      ]);
      expect(entity(state, 'task', 't1')).toBeUndefined();
      expect(entity(state, 'task', 't2')).toEqual(
        jasmine.objectContaining({ notes: 'C' }),
      );
    });

    // The rest of the bulk edit must still reach the other devices.
    for (const [name, bulkEdit, expected] of [
      ['plans both tasks for today', planForToday('t1', 't2'), { dueDay: fuzzDay() }],
      ['rounds the time of both tasks', roundBoth, { timeSpent: 300_000 }],
    ] as [string, Edit, Partial<Task>][]) {
      it(`leaves a task deleted when C ${name} in between (${provider})`, async () => {
        const state = await run(providerId, [
          ['A', ['track', 't1', 60_000]],
          ['A', ['track', 't2', 60_000]],
          'A',
          'B',
          'C',
          ['B', ['renameTask', 't1', 'B']],
          ['C', bulkEdit],
          ['B', ['deleteTask', 't1']],
          'B',
          'A',
          'C',
        ]);
        expect(entity(state, 'task', 't1')).toBeUndefined();
        expect(entity(state, 'task', 't2')).toEqual(jasmine.objectContaining(expected));
      });
    }

    // On C, t2 is gone with its project, so no copy of it can answer the bulk edit.
    // Every later sync of C failed there.
    for (const [name, bulkEdit, onC, expected] of [
      [
        'rounds two tasks',
        roundBoth,
        [],
        jasmine.objectContaining({ timeSpent: 300_000 }),
      ],
      ['deletes two tasks', deleteBoth, [], undefined],
      [
        'rounds two tasks and deletes the other one',
        roundBoth,
        [
          ['C', ['editTaskNotes', 't1', 'C']],
          ['B', ['deleteTask', 't1']],
        ],
        undefined,
      ],
    ] as [string, Edit, Step[], unknown][]) {
      it(`syncs when B ${name} and C had edited one that is gone (${provider})`, async () => {
        const state = await run(providerId, [
          ['A', ['track', 't1', 60_000]],
          ['A', ['moveTask', 't2', 'p1']],
          'A',
          'B',
          'C',
          ['B', bulkEdit],
          ['C', ['editTaskNotes', 't2', 'C']],
          ['C', deleteProjectOfT2],
          ...onC,
          'B',
          'A',
          'C',
        ]);
        expect(entity(state, 'task', 't1')).toEqual(expected);
        expect(entity(state, 'task', 't2')).toBeUndefined();
      });
    }

    // Because t2 is deleted, C sends no copy that could answer the rounding for it.
    it(`leaves a task deleted that B rounded with another one before (${provider})`, async () => {
      const state = await run(providerId, [
        ['A', ['track', 't1', 60_000]],
        ['A', ['track', 't2', 60_000]],
        'A',
        'B',
        'C',
        ['B', roundBoth],
        ['C', ['editTaskNotes', 't2', 'C']],
        ['B', ['deleteTask', 't2']],
        'B',
        'A',
        'C',
      ]);
      expect(entity(state, 'task', 't1')).toEqual(
        jasmine.objectContaining({ timeSpent: 300_000 }),
      );
      expect(entity(state, 'task', 't2')).toBeUndefined();
    });

    // C's newer edit of t2 splits the bulk delete. C applies its part of it first, so
    // B's older undo must not follow.
    it(`leaves a task of a bulk delete deleted that B brought back before (${provider})`, async () => {
      const state = await run(providerId, [
        ['B', ['deleteTask', 't1']],
        ['B', undoDelete],
        ['C', ['editTaskNotes', 't1', 'C']],
        ['B', deleteBoth],
        ['C', ['editTaskNotes', 't2', 'C']],
        'B',
        'A',
        'C',
      ]);
      expect(entity(state, 'task', 't1')).toBeUndefined();
      expect(entity(state, 'task', 't2')).toEqual(
        jasmine.objectContaining({ notes: 'C' }),
      );
    });

    it(`leaves a task deleted that C deleted and brought back before (${provider})`, async () => {
      const state = await run(providerId, [
        ['B', ['renameTask', 't2', 'B']],
        ['C', ['deleteTask', 't2']],
        ['C', undoDelete],
        ['B', ['deleteTask', 't2']],
        'B',
        'A',
        'C',
      ]);
      expect(entity(state, 'task', 't2')).toBeUndefined();
    });

    // On SuperSync the server refuses C's copy because it has the delete already,
    // unless C's upload starts with a copy of a task whose tracked time knows the
    // delete: then the clock of every later copy contains it.
    it(`leaves a task deleted beside a planned task that A tracks (${provider})`, async () => {
      const state = await run(providerId, [
        [
          'B',
          ({ t1 }) =>
            TaskSharedActions.scheduleTaskWithTime({
              task: t1,
              dueWithTime: APPOINTMENT,
              isMoveToBacklog: false,
            }),
        ],
        ['B', ['renameTask', 't2', 'B']],
        ['C', ['editTaskNotes', 't2', 'C']],
        ['B', ['deleteTask', 't2']],
        ['C', planForToday('t1')],
        'B',
        'A',
        ['A', ['track', 't1', 1000]],
        'B',
        'A',
        'C',
      ]);
      expect(entity(state, 'task', 't2')).toBeUndefined();
    });
  }
});
