import { Action } from '@ngrx/store';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { DEFAULT_TASK, Task, TaskWithSubTasks } from '../../tasks/task.model';
import { PlannerActions } from '../../planner/store/planner.actions';
import { WorkContextType } from '../../work-context/work-context.model';
import { PersistentActionMeta } from '../../../op-log/core/persistent-action.interface';
import { Operation } from '../../../op-log/core/operation.types';
import { createLWWUpdateOp } from '../../../op-log/sync/lww-update-op.util';
import fixtureJson from '../../../../../android/app/src/test/resources/background-widget-ops.json';

/**
 * Pins the ops the Android widget overlay is tested against
 * (RemoteTaskChangeFold.kt, RemoteTaskChangeFoldTest.kt) to the ones this app
 * really produces, like background-reminder-ops.spec.ts does for reminders. If a
 * payload changes shape, this fails here instead of the widget silently no longer
 * showing what other devices changed.
 */
type Fixture = { name: string; op: unknown };
const fixtures = fixtureJson as unknown as Fixture[];

const DUE = 4102444800000;
const TODAY = '2100-01-01';
const OTHER_DAY = '2100-01-05';

const task = (id: string, over: Partial<Task> = {}): TaskWithSubTasks => ({
  ...DEFAULT_TASK,
  id,
  title: `Title of ${id}`,
  projectId: 'INBOX_PROJECT',
  created: 1755700000000,
  subTasks: [],
  ...over,
});

type WireOp = Pick<
  Operation,
  'actionType' | 'opType' | 'entityType' | 'entityId' | 'entityIds' | 'payload'
>;

// What OperationLogEffects stores and uploads: the action minus type/meta.
const fromAction = (action: Action & { meta: PersistentActionMeta }): WireOp => {
  const { type, meta, ...actionPayload } = action;
  return {
    actionType: type as Operation['actionType'],
    opType: meta.opType,
    entityType: meta.entityType,
    entityId: meta.entityId ?? meta.entityIds?.[0],
    ...(meta.entityIds && { entityIds: meta.entityIds }),
    payload: { actionPayload, entityChanges: [] },
  };
};

const lwwReplace = (entity: Task): WireOp => {
  const { actionType, opType, entityType, entityId, payload } = createLWWUpdateOp(
    'TASK',
    entity.id,
    entity,
    'B',
    { B: 1 },
    1755700000000,
    'replace',
  );
  return { actionType, opType, entityType, entityId, payload };
};

const buildOps = (): Record<string, WireOp> => ({
  addTaskForToday: fromAction(
    TaskSharedActions.addTask({
      task: task('t', { dueDay: TODAY }),
      workContextId: 'TODAY',
      workContextType: WorkContextType.TAG,
      isAddToBacklog: false,
      isAddToBottom: false,
    }),
  ),
  updateTaskTitle: fromAction(
    TaskSharedActions.updateTask({ task: { id: 't', changes: { title: 'Renamed' } } }),
  ),
  updateTaskDone: fromAction(
    TaskSharedActions.updateTask({ task: { id: 't', changes: { isDone: true } } }),
  ),
  updateTaskUndone: fromAction(
    TaskSharedActions.updateTask({ task: { id: 't', changes: { isDone: false } } }),
  ),
  updateTasksDone: fromAction(
    TaskSharedActions.updateTasks({
      tasks: [
        { id: 't1', changes: { isDone: true } },
        { id: 't2', changes: { isDone: true } },
      ],
    }),
  ),
  deleteTask: fromAction(
    TaskSharedActions.deleteTask({ task: task('t', { subTaskIds: ['t-sub'] }) }),
  ),
  deleteTasks: fromAction(
    TaskSharedActions.deleteTasks({
      taskIds: ['t1', 't2'],
      tasks: [
        task('t1', { subTaskIds: ['t1-sub'] }),
        task('t1-sub', { parentId: 't1' }),
        task('t2'),
      ],
    }),
  ),
  moveToArchive: fromAction(
    TaskSharedActions.moveToArchive({
      tasks: [
        {
          ...task('t', { subTaskIds: ['t-sub'] }),
          subTasks: [task('t-sub', { parentId: 't' })],
        },
      ],
    }),
  ),
  deleteProject: fromAction(
    TaskSharedActions.deleteProject({
      projectId: 'p',
      noteIds: [],
      allTaskIds: ['t1', 't2'],
    }),
  ),
  restoreTaskToToday: fromAction(
    TaskSharedActions.restoreTask({
      task: task('t', { isDone: true, dueDay: '2099-12-01' }),
      subTasks: [],
      restoreToToday: { today: TODAY, startOfNextDayDiffMs: 0 },
    }),
  ),
  restoreDeletedTask: fromAction(
    TaskSharedActions.restoreDeletedTask({
      task: task('t', { dueDay: TODAY }),
      tagTaskIdMap: {},
      deletedTaskEntities: { t: task('t', { dueDay: TODAY }) },
    }),
  ),
  scheduleTaskWithTime: fromAction(
    TaskSharedActions.scheduleTaskWithTime({
      task: task('t'),
      dueWithTime: DUE,
      isMoveToBacklog: false,
    }),
  ),
  unscheduleTask: fromAction(TaskSharedActions.unscheduleTask({ id: 't' })),
  unscheduleTaskLeaveInToday: fromAction(
    TaskSharedActions.unscheduleTask({ id: 't', isLeaveInToday: true, today: TODAY }),
  ),
  planTasksForToday: fromAction(
    TaskSharedActions.planTasksForToday({
      taskIds: ['t1', 't2'],
      today: TODAY,
      startOfNextDayDiffMs: 0,
    }),
  ),
  planSubTaskForToday: fromAction(
    TaskSharedActions.planTasksForToday({
      taskIds: ['t'],
      today: TODAY,
      startOfNextDayDiffMs: 0,
      parentTaskMap: { t: 'parent' },
    }),
  ),
  convertToMainTaskForToday: fromAction(
    TaskSharedActions.convertToMainTask({
      task: task('t', { parentId: 'parent' }),
      isPlanForToday: true,
      today: TODAY,
    }),
  ),
  convertToSubTask: fromAction(
    TaskSharedActions.convertToSubTask({
      taskId: 't',
      targetParentId: 'parent',
      afterTaskId: null,
    }),
  ),
  planTaskForDay: fromAction(
    PlannerActions.planTaskForDay({ task: task('t'), day: OTHER_DAY }),
  ),
  transferTask: fromAction(
    PlannerActions.transferTask({
      task: task('t'),
      prevDay: TODAY,
      newDay: OTHER_DAY,
      targetIndex: 0,
      today: TODAY,
    }),
  ),
  // Mirrors ShortSyntaxEffects for "Call @friday" and "Call @15:00"
  shortSyntaxDay: fromAction(
    TaskSharedActions.applyShortSyntax({
      task: task('t', { title: 'Call @friday' }),
      taskChanges: { title: 'Call' },
      targetProjectId: 'other-project',
      schedulingInfo: { day: OTHER_DAY, isAddToTop: false },
    }),
  ),
  shortSyntaxTime: fromAction(
    TaskSharedActions.applyShortSyntax({
      task: task('t', { title: 'Call @15:00' }),
      taskChanges: { title: 'Call', dueWithTime: DUE },
      schedulingInfo: { dueWithTime: DUE, isMoveToBacklog: false },
    }),
  ),
  // A conflict winner carries the whole task: no due date in it means none is set
  lwwReplaceDoneUnscheduled: lwwReplace(task('t', { isDone: true })),
  // Orders Today only; the due date decides what is on it (Decision #2)
  removeTasksFromTodayTag: fromAction(
    TaskSharedActions.removeTasksFromTodayTag({ taskIds: ['t'] }),
  ),
});

describe('Android background widget op fixtures', () => {
  it('match the ops the app produces', () => {
    const built = JSON.parse(JSON.stringify(buildOps())) as Record<string, WireOp>;
    const fixtureOps = Object.fromEntries(fixtures.map((f) => [f.name, f.op]));
    expect(Object.keys(fixtureOps).sort()).toEqual(Object.keys(built).sort());
    for (const name of Object.keys(built)) {
      expect(fixtureOps[name]).withContext(name).toEqual(built[name]);
    }
  });
});
