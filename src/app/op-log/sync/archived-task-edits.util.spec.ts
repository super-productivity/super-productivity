import { DEFAULT_TASK, Task } from '../../features/tasks/task.model';
import { ActionType, EntityConflict, Operation, OpType } from '../core/operation.types';
import {
  archivedTaskEditGroups,
  archivedTaskEditPayload,
  foldEditsIntoArchive,
  foldedPartOfArchive,
} from './archived-task-edits.util';

const DAY = '2026-07-13';

const task = (id: string, extra: Partial<Task> = {}): Task => ({
  ...DEFAULT_TASK,
  id,
  title: id,
  projectId: 'p',
  created: 1,
  isDone: true,
  ...extra,
});

let opCount = 0;
const op = (extra: Partial<Operation>): Operation => ({
  id: `op-${++opCount}`,
  actionType: ActionType.TASK_SHARED_UPDATE,
  opType: OpType.Update,
  entityType: 'TASK',
  entityId: 't',
  payload: {},
  clientId: 'editor',
  vectorClock: { editor: 1 },
  timestamp: 100,
  schemaVersion: 1,
  ...extra,
});
const update = (changes: Partial<Task>, extra: Partial<Operation> = {}): Operation =>
  op({
    payload: {
      actionPayload: { task: { id: extra.entityId ?? 't', changes } },
      entityChanges: [],
    },
    ...extra,
  });
const track = (duration: number, extra: Partial<Operation> = {}): Operation =>
  op({
    actionType: ActionType.TIME_TRACKING_SYNC_TIME_SPENT,
    payload: {
      actionPayload: { taskId: extra.entityId ?? 't', date: DAY, duration },
      entityChanges: [],
    },
    ...extra,
  });
const archive = (tasks: unknown[], extra: Partial<Operation> = {}): Operation =>
  op({
    actionType: ActionType.TASK_SHARED_MOVE_TO_ARCHIVE,
    payload: { actionPayload: { tasks }, entityChanges: [] },
    clientId: 'archiver',
    vectorClock: { archiver: 1 },
    timestamp: 200,
    ...extra,
  });
const conflict = (
  localOps: Operation[],
  remoteOps: Operation[],
  entityId = 't',
): EntityConflict => ({ entityType: 'TASK', entityId, localOps, remoteOps });
const tasksOf = (payload: unknown): (Task & { subTasks: Task[] })[] =>
  (payload as { actionPayload: { tasks: (Task & { subTasks: Task[] })[] } }).actionPayload
    .tasks;
const idsOf = (...ops: Operation[]): Set<string> => new Set(ops.map(({ id }) => id));

describe('foldEditsIntoArchive', () => {
  it('returns the payload itself when no edit is missing', () => {
    const archiveOp = archive([task('t')]);
    const done = update({ isDone: false, dueDay: DAY });
    expect(foldEditsIntoArchive(archiveOp, [conflict([archiveOp], [done])])).toBe(
      archiveOp.payload,
    );
  });

  it('adds the edits, and nothing twice when a copy carries them already', () => {
    const archiveOp = archive([task('t')]);
    const edits = [update({ notes: 'kept' }), track(5, { vectorClock: { editor: 2 } })];
    const rows = [conflict([archiveOp], edits)];
    const payload = foldEditsIntoArchive(archiveOp, rows);
    expect(tasksOf(payload)[0]).toEqual(
      jasmine.objectContaining({ notes: 'kept', timeSpent: 5, isDone: true }),
    );
    const copy = { ...archiveOp, payload, vectorClock: { archiver: 2, editor: 2 } };
    expect(foldEditsIntoArchive(copy, [conflict([archiveOp, copy], edits)])).toBe(
      payload,
    );
    expect(foldedPartOfArchive(copy, [archiveOp])).toEqual(copy);
    expect(foldedPartOfArchive({ ...archiveOp }, [archiveOp])).toBeUndefined();
  });

  it('writes only the tasks that took in edits into the own archive', () => {
    const archiveOp = archive([task('t'), { ...task('u'), subTasks: [task('v')] }]);
    const payload = foldEditsIntoArchive(archiveOp, [
      conflict([archiveOp], [update({ notes: 'kept' })]),
    ]);
    expect(tasksOf(payload).map(({ id }) => id)).toEqual(['t', 'u']);
    const own = foldedPartOfArchive({ ...archiveOp, payload }, [archiveOp]);
    expect(tasksOf(own?.payload).map(({ id }) => id)).toEqual(['t']);
  });

  it("moves a subtask's time into the totals of its parent", () => {
    const parent = task('t', { subTaskIds: ['s'], timeSpentOnDay: { [DAY]: 1 } });
    const sub = task('s', { parentId: 't', timeSpentOnDay: { [DAY]: 1 } });
    const archiveOp = archive([{ ...parent, subTasks: [sub] }]);
    const [folded] = tasksOf(
      foldEditsIntoArchive(archiveOp, [
        conflict([archiveOp], [track(5, { entityId: 's' })], 's'),
      ]),
    );
    expect(folded.timeSpentOnDay[DAY]).toBe(6);
    expect(folded.subTasks[0].timeSpentOnDay[DAY]).toBe(6);
  });

  it("keeps the archiving device's own newer title", () => {
    const own = update(
      { title: 'newer' },
      { clientId: 'archiver', vectorClock: { archiver: 1 }, timestamp: 150 },
    );
    const archiveOp = archive([task('t', { title: 'newer' })], {
      vectorClock: { archiver: 2 },
    });
    const older = update({ title: 'older' });
    expect(foldEditsIntoArchive(archiveOp, [conflict([own, archiveOp], [older])])).toBe(
      archiveOp.payload,
    );
  });
});

describe('archivedTaskEditGroups', () => {
  it('states the edits as changes to the archived snapshot', () => {
    const local = [update({ notes: 'mine' }), track(5, { timestamp: 110 })];
    const archiveOp = archive([task('t', { timeSpentOnDay: { [DAY]: 2 } })]);
    expect(archivedTaskEditGroups(conflict(local, [archiveOp]), idsOf(...local))).toEqual(
      [
        { timestamp: 100, changes: { notes: 'mine' } },
        {
          timestamp: 110,
          changes: { timeSpentOnDay: { [DAY]: 7 } },
          addedTime: { [DAY]: 5 },
        },
      ],
    );
  });

  it('adds up two re-sent totals, whichever is newer', () => {
    const resent = (added: number, extra: Partial<Operation>): Operation =>
      op({
        payload: {
          actionPayload: archivedTaskEditPayload('t', {
            timestamp: 0,
            changes: { timeSpentOnDay: { [DAY]: added } },
            addedTime: { [DAY]: added },
          }),
          entityChanges: [],
        },
        ...extra,
      });
    for (const timestamp of [50, 500]) {
      const mine = resent(5, { timestamp });
      const theirs = resent(7, { clientId: 'third', vectorClock: { third: 1 } });
      const archivedHere = task('t', { timeSpentOnDay: { [DAY]: 5 } });
      const groups = archivedTaskEditGroups(
        conflict([mine], [theirs]),
        idsOf(mine),
        archivedHere,
      );
      expect(groups?.[0].changes.timeSpentOnDay).toEqual({ [DAY]: 12 });
    }
  });

  it('ignores a malformed statement of what a total added', () => {
    const mine = update({ timeSpentOnDay: { [DAY]: 5 } }, { timestamp: 50 });
    (mine.payload as { actionPayload: object }).actionPayload = {
      ...(mine.payload as { actionPayload: object }).actionPayload,
      addedTimeOnDay: { [DAY]: 'x' },
    };
    const theirs = update({ timeSpentOnDay: { [DAY]: 7 } }, { clientId: 'third' });
    const groups = archivedTaskEditGroups(
      conflict([mine], [theirs]),
      idsOf(mine),
      task('t'),
    );
    expect(groups?.[0].changes.timeSpentOnDay).toEqual({ [DAY]: 7 });
  });

  it('leaves synced edits and a task that was restored alone', () => {
    const local = update({ notes: 'mine' });
    const archiveOp = archive([task('t')]);
    expect(archivedTaskEditGroups(conflict([local], [archiveOp]), new Set())).toEqual([]);
    const restore = op({ actionType: ActionType.TASK_SHARED_RESTORE });
    expect(
      archivedTaskEditGroups(conflict([local], [archiveOp, restore]), idsOf(local)),
    ).toBeUndefined();
  });
});
