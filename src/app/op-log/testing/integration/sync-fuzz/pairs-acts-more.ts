/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { TestBed } from '@angular/core/testing';
import { Action } from '@ngrx/store';
import { ArchiveDbAdapter } from '../../../../core/persistence/archive-db-adapter.service';
import { compressArchive } from '../../../../features/archive/store/archive.actions';
import { TaskArchiveService } from '../../../../features/archive/task-archive.service';
import {
  deleteFolder,
  updateFolder,
  updateTagTree,
} from '../../../../features/menu-tree/store/menu-tree.actions';
import { MenuTreeKind } from '../../../../features/menu-tree/store/menu-tree.model';
import {
  logFocusSession,
  updateMetric,
} from '../../../../features/metric/store/metric.actions';
import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { getPlannerDayIndex } from '../../../../features/planner/util/get-planner-day-index';
import { DEFAULT_PROJECT } from '../../../../features/project/project.const';
import {
  addProject,
  moveAllProjectBacklogTasksToRegularList,
  moveProjectTaskDownInBacklogList,
  moveProjectTaskInBacklogList,
  moveProjectTaskToBacklogListAuto,
  moveProjectTaskToBottomInBacklogList,
  moveProjectTaskToRegularListAuto,
  moveProjectTaskToTopInBacklogList,
  moveProjectTaskUpInBacklogList,
  reopenProject,
  toggleHideFromMenu,
  unarchiveProject,
  updateProject,
} from '../../../../features/project/store/project.actions';
import { EMPTY_SIMPLE_COUNTER } from '../../../../features/simple-counter/simple-counter.const';
import {
  addSimpleCounter,
  decreaseSimpleCounterCounterToday,
  deleteSimpleCounter,
  setSimpleCounterCounterForDate,
  setSimpleCounterCounterToday,
  tickSimpleCounterLocal,
  turnOffAllSimpleCounterCounters,
  updateSimpleCounter,
} from '../../../../features/simple-counter/store/simple-counter.actions';
import { DEFAULT_TAG } from '../../../../features/tag/tag.const';
import {
  addTag,
  updateAdvancedConfigForTag,
  updateTag,
} from '../../../../features/tag/store/tag.actions';
import { getRepeatableTaskId } from '../../../../features/task-repeat-cfg/get-repeatable-task-id.util';
import {
  addTaskRepeatCfgToTask,
  updateTaskRepeatCfg,
  upsertTaskRepeatCfg,
} from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.actions';
import { DEFAULT_TASK_REPEAT_CFG } from '../../../../features/task-repeat-cfg/task-repeat-cfg.model';
import {
  addSubTask,
  moveSubTaskDown,
  moveSubTaskToBottom,
  moveSubTaskToTop,
  moveSubTaskUp,
  roundTimeSpentForDay,
  updateTaskUi,
} from '../../../../features/tasks/store/task.actions';
import {
  HideSubTasksMode,
  Task,
  TaskWithSubTasks,
} from '../../../../features/tasks/task.model';
import {
  syncTimeSpent,
  TimeTrackingActions,
  updateWorkContextData,
} from '../../../../features/time-tracking/store/time-tracking.actions';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import {
  moveTaskDownInTodayList,
  moveTaskInTodayList,
  moveTaskToBottomInTodayList,
  moveTaskToTopInTodayList,
  moveTaskUpInTodayList,
} from '../../../../features/work-context/store/work-context-meta.actions';
import {
  deletePluginMetadata,
  deletePluginUserData,
} from '../../../../plugins/store/plugin.actions';
import { OpType } from '../../../core/operation.types';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { getLastDeletePayload } from '../../../../root-store/meta/undo-task-delete.meta-reducer';
import { markAutomatic } from '../../../../util/automatic-action';
import {
  add,
  archive,
  deleteWholeProject,
  editHabit,
  folder,
  MIN,
  newTask,
  PairAct,
  PairCtx,
  PROJECT,
  plan,
  schedule,
  set,
  TAG,
  tagNode,
  TODAY,
  walk,
  withTask,
} from './pairs-acts';

/**
 * A test for the field sync trial: the changes that the first list (`pairs-acts.ts`) did not
 * have, and other ways in which the app uses the ones it had. Each is sent the way the app
 * sends it. Which kind of change is where: `field-sync-every-change-kinds.md`.
 * `on: ['all']`: a change to the whole account goes with every other one.
 */
const DAY = 86_400_000;

const undoneOf = (c: PairCtx, ids: readonly string[] = []): string[] =>
  ids.filter((id) => c.s.tasks.entities[id] && !c.s.tasks.entities[id]?.isDone);
const byKey =
  (
    move: (props: {
      taskId: string;
      workContextId: string;
      workContextType: WorkContextType;
      doneTaskIds: string[];
    }) => Action,
    where: 'today' | 'project' = 'today',
  ) =>
  (c: PairCtx): Action[] => {
    const t = c.s.tasks.entities['t'];
    if (!t || t.parentId) return [];
    const ids =
      where === 'today'
        ? c.s.tag.entities[TODAY]?.taskIds
        : c.s.projects.entities[t.projectId]?.taskIds;
    return ids?.includes('t')
      ? [
          move({
            taskId: 't',
            workContextId: where === 'today' ? TODAY : t.projectId,
            workContextType: where === 'today' ? TAG : PROJECT,
            doneTaskIds: undoneOf(c, ids),
          }),
        ]
      : [];
  };
const inBacklog =
  (
    move: (props: {
      taskId: string;
      workContextId: string;
      doneBacklogTaskIds: string[];
    }) => Action,
  ) =>
  (c: PairCtx): Action[] => {
    const ids = c.s.projects.entities['pA']?.backlogTaskIds ?? [];
    return ids.includes('k')
      ? [
          move({
            taskId: 'k',
            workContextId: 'pA',
            doneBacklogTaskIds: undoneOf(c, ids),
          }),
        ]
      : [];
  };
/** Typing a new title with words that say something: first the title, then what they mean. */
const short = (
  title: string,
  more: (
    c: PairCtx,
    t: Task,
  ) => Partial<Parameters<typeof TaskSharedActions.applyShortSyntax>[0]>,
): PairAct['run'] => {
  return async (c) => {
    if (!c.s.tasks.entities['t']) return;
    await c.dispatch(
      TaskSharedActions.updateTask({ task: { id: 't', changes: { title } } }),
    );
    const task = c.s.tasks.entities['t']!;
    const { taskChanges, ...rest } = more(c, task);
    await c.dispatch(
      TaskSharedActions.applyShortSyntax({
        task,
        taskChanges: { title: `t ${c.who}`, ...taskChanges },
        ...rest,
      }),
    );
  };
};
const deleteMany =
  (ids: string[]): PairAct['run'] =>
  (c) => {
    const there = ids.filter((id) => c.s.tasks.entities[id]);
    if (there.length !== ids.length) return [];
    const tasks = there
      .flatMap((id) => [id, ...c.s.tasks.entities[id]!.subTaskIds])
      .map((id) => c.s.tasks.entities[id]!);
    return [TaskSharedActions.deleteTasks({ taskIds: ids, tasks })];
  };
/** Deleted by mistake: the message offers to undo it. */
const deleteAndUndo =
  (id: string): PairAct['run'] =>
  async (c) => {
    const t = c.s.tasks.entities[id];
    if (!t) return;
    const task = {
      ...t,
      subTasks: t.subTaskIds.map((x) => c.s.tasks.entities[x]!),
    } as TaskWithSubTasks;
    await c.dispatch(TaskSharedActions.deleteTask({ task }));
    await c.dispatch(TaskSharedActions.restoreDeletedTask(getLastDeletePayload()!));
  };
const batch =
  (
    operations: (
      c: PairCtx,
    ) => Parameters<typeof TaskSharedActions.batchUpdateForProject>[0]['operations'],
    needs = 't',
  ): PairAct['run'] =>
  (c) =>
    c.s.projects.entities['pA'] && c.s.tasks.entities[needs]?.projectId === 'pA'
      ? [
          TaskSharedActions.batchUpdateForProject({
            projectId: 'pA',
            operations: operations(c),
            createdTaskIds: { temp: `t_${c.who}` },
            createdTaskTimestamp: c.at(12),
          }),
        ]
      : [];
/** Changes tasks in the archive: the service writes them, then says so. */
const inArchive =
  (
    id: string,
    changes: (c: PairCtx, t: Task) => Partial<Task>,
    isBulk = false,
  ): PairAct['run'] =>
  async (c) => {
    const db = TestBed.inject(ArchiveDbAdapter);
    const parts = [await db.loadArchiveYoung(), await db.loadArchiveOld()];
    const task = parts.map((x) => x?.task.entities[id]).find((x) => !!x) as
      | Task
      | undefined;
    if (!task) return;
    const update = { id, changes: changes(c, task) };
    const service = TestBed.inject(TaskArchiveService);
    const skip = { isSkipDispatch: true };
    if (isBulk) await service.updateTasks([update], skip);
    else await service.updateTask(id, update.changes, skip);
    await c.dispatch(
      isBulk
        ? TaskSharedActions.updateTasks({ tasks: [update] })
        : TaskSharedActions.updateTask({ task: update }),
    );
  };
const reschedule =
  (
    id: string,
    when: (c: PairCtx, t: Task) => { dueWithTime: number; remindAt?: number },
  ): PairAct['run'] =>
  (c) => {
    const task = c.s.tasks.entities[id];
    return task?.dueWithTime
      ? [
          TaskSharedActions.reScheduleTaskWithTime({
            task,
            ...when(c, task),
            isMoveToBacklog: false,
          }),
        ]
      : [];
  };
const snooze = (id: string): PairAct['run'] =>
  reschedule(id, (c, t) => ({
    dueWithTime: t.dueWithTime!,
    remindAt: c.at(12) + (c.who === 'a' ? 15 : 60) * MIN,
  }));
/** Finishing a task also takes back its reminders. */
const finish =
  (id: string): PairAct['run'] =>
  async (c) => {
    if (!c.s.tasks.entities[id]) return;
    await c.dispatch(
      TaskSharedActions.updateTask({ task: { id, changes: { isDone: true } } }),
    );
    const t = c.s.tasks.entities[id];
    if (t?.remindAt) await c.dispatch(TaskSharedActions.dismissReminderOnly({ id }));
    if (t?.deadlineRemindAt)
      await c.dispatch(TaskSharedActions.clearDeadlineReminder({ taskId: id }));
  };
const remove = (id: string): PairAct['run'] =>
  withTask(id, (_c, t) => [TaskSharedActions.deleteTask({ task: t })]);
const title = (id: string): PairAct['run'] =>
  set(id, (c) => ({ title: `title ${c.who}` }));
const transfer =
  (id: string, offset: number): PairAct['run'] =>
  (c) => {
    const task = c.s.tasks.entities[id];
    if (!task?.dueDay) return [];
    return [
      PlannerActions.transferTask({
        task,
        prevDay: task.dueDay,
        newDay: c.day(offset),
        targetIndex: 0,
        today: c.day(0),
      }),
      ...(offset
        ? []
        : [
            moveTaskInTodayList({
              taskId: id,
              afterTaskId: null,
              src: 'UNDONE',
              target: 'UNDONE',
              workContextId: TODAY,
              workContextType: TAG,
            }),
          ]),
    ];
  };
const work =
  (
    type: WorkContextType,
    id: string,
    offset: number,
    updates: (
      c: PairCtx,
      now: { s?: number; e?: number; b?: number; bt?: number },
    ) => object,
  ): PairAct['run'] =>
  (c) => {
    if (type === PROJECT && !c.s.projects.entities[id]) return [];
    const date = c.day(offset);
    const now = c.s.timeTracking[type === PROJECT ? 'project' : 'tag'][id]?.[date] ?? {};
    return [updateWorkContextData({ ctx: { id, type }, date, updates: updates(c, now) })];
  };
const project =
  (id: string, changes: object | ((c: PairCtx) => object)): PairAct['run'] =>
  (c) =>
    c.s.projects.entities[id]
      ? [
          updateProject({
            project: {
              id,
              changes: typeof changes === 'function' ? changes(c) : changes,
            },
          }),
        ]
      : [];
const ofProject =
  (id: string, action: Action): PairAct['run'] =>
  (c) =>
    c.s.projects.entities[id] ? [action] : [];
const count =
  (id: string, fn: (c: PairCtx, now: number) => Action[]): PairAct['run'] =>
  (c) => {
    const h = c.s.simpleCounter.entities[id];
    return h ? fn(c, h.countOnDay[c.day(0)] ?? 0) : [];
  };
export const MORE_ACTS: Record<string, PairAct> = {
  // ---- the whole archive
  aCompress: {
    on: ['all'],
    run: (c) => [
      compressArchive({
        timestamp: c.at(12),
        oneYearAgoTimestamp: c.at(12) - 365 * DAY,
      }),
    ],
  },
  aFlush: {
    on: ['all'],
    run: async (c) => {
      // Two weeks after the last time, archiving also moves what is old to the old part.
      const db = TestBed.inject(ArchiveDbAdapter);
      const old = await db.loadArchiveOld();
      await db.saveArchiveOld({ ...old!, lastTimeTrackingFlush: c.at(12) - 15 * DAY });
      await archive(c, [`j_${c.who}`]);
    },
  },

  // ---- the plain task: other ways to change it
  priority: { on: ['t'], run: set('t', (c) => ({ priority: c.who === 'a' ? 1 : 3 })) },
  toProjectApi: {
    on: ['t', 'pB'],
    run: withTask('t', (c, t) =>
      t.projectId === 'pB' || t.parentId
        ? []
        : [
            TaskSharedActions.updateTask({
              task: { id: 't', changes: { projectId: 'pB' } },
              projectMoveSubTaskIds: t.subTaskIds,
            }),
          ],
    ),
  },
  unplan: {
    on: ['t'],
    run: withTask('t', () => [TaskSharedActions.unscheduleTask({ id: 't' })]),
  },
  undoDelete: { on: ['t'], run: deleteAndUndo('t') },
  deleteMany: { on: ['t', 'm'], run: deleteMany(['t', 'm']) },
  autoBacklog: {
    on: ['t'],
    run: withTask('t', (c, t) =>
      c.s.projects.entities[t.projectId]?.taskIds.includes('t')
        ? [moveProjectTaskToBacklogListAuto({ taskId: 't', projectId: t.projectId })]
        : [],
    ),
  },
  round: {
    on: ['t', 'm', 'm1'],
    run: (c) => {
      const taskIds = ['t', 'm', 'm1', 'm2'].filter((id) => c.s.tasks.entities[id]);
      return taskIds.length
        ? [
            roundTimeSpentForDay({
              day: c.day(0),
              taskIds,
              roundTo: c.who === 'a' ? 'QUARTER' : 'HALF',
              isRoundUp: true,
            }),
          ]
        : [];
    },
  },
  trackBefore: {
    on: ['t'],
    run: async (c) => {
      const task = c.s.tasks.entities['t'];
      if (!task) return;
      const [date, duration] = [c.day(-1), 10 * MIN];
      await c.dispatch(
        TimeTrackingActions.addTimeSpent({
          task,
          date,
          duration,
          isFromTrackingReminder: false,
          isBackfill: true,
        }),
        syncTimeSpent({ taskId: 't', date, duration }),
      );
    },
  },
  repeat: {
    on: ['t'],
    run: withTask('t', (c, t) =>
      t.parentId || t.repeatCfgId
        ? []
        : [
            addTaskRepeatCfgToTask({
              taskId: 't',
              taskRepeatCfg: {
                ...DEFAULT_TASK_REPEAT_CFG,
                id: `r_${c.who}`,
                title: t.title,
                projectId: t.projectId,
                tagIds: t.tagIds,
                startDate: c.day(0),
              },
            }),
            updateTaskRepeatCfg({
              taskRepeatCfg: {
                id: `r_${c.who}`,
                changes: {
                  lastTaskCreationDay: c.day(0),
                  lastTaskCreation: c.at(12),
                },
              },
            }),
          ],
    ),
  },
  newTag: {
    on: ['t', 'g1'],
    run: withTask('t', (c, t) => [
      addTag({ tag: { ...DEFAULT_TAG, id: `g_${c.who}`, title: c.who } }),
      TaskSharedActions.updateTask({
        task: { id: 't', changes: { tagIds: [...t.tagIds, `g_${c.who}`] } },
      }),
    ]),
  },
  shortDay: {
    on: ['t'],
    run: short('t @3days', (c) => ({
      schedulingInfo: { day: c.day(3), isAddToTop: false },
    })),
  },
  shortTime: {
    on: ['t'],
    run: short('t @tomorrow 9:00', (c) => ({
      schedulingInfo: {
        dueWithTime: c.at(9, 1),
        remindAt: c.at(9, 1),
        isMoveToBacklog: false,
      },
    })),
  },
  shortTag: {
    on: ['t', 'g2'],
    run: short('t #g2', (_c, t) => ({
      taskChanges: { tagIds: [...new Set([...t.tagIds, 'g2'])] },
    })),
  },
  shortProject: {
    on: ['t', 'pB'],
    run: short('t +pB', (c, t) =>
      t.parentId || !c.s.projects.entities['pB'] ? {} : { targetProjectId: 'pB' },
    ),
  },
  shortSpent: {
    on: ['t'],
    run: short('t 20m/1h', (c, t) => ({
      taskChanges: {
        timeSpentOnDay: {
          ...t.timeSpentOnDay,
          [c.day(0)]: (c.who === 'a' ? 20 : 25) * MIN,
        },
        timeEstimate: 60 * MIN,
      },
    })),
  },
  shortDeadline: {
    on: ['t'],
    run: short('t !5days', (c) => ({ taskChanges: { deadlineDay: c.day(5) } })),
  },
  shortNew: {
    on: ['pA', 'pB', 'g2'],
    run: async (c) => {
      if (!['pA', 'pB'].every((p) => c.s.projects.entities[p])) return;
      const task = newTask(c, `t_${c.who}`, { title: 'new +pB #g2 @tomorrow' });
      await c.dispatch(add(task));
      await c.dispatch(
        TaskSharedActions.applyShortSyntax({
          task,
          taskChanges: {
            title: 'new',
            ...(c.s.tag.entities['g2'] ? { tagIds: ['g2'] } : {}),
          },
          targetProjectId: 'pB',
          schedulingInfo: { day: c.day(1), isAddToTop: false },
          isAddToBottom: true,
        }),
      );
    },
  },

  // ---- a plugin changes several tasks of a project at once
  batchNew: {
    on: ['pA', 'm'],
    run: batch(
      (c) => [
        {
          type: 'create',
          tempId: 'temp',
          data: { title: `new ${c.who}`, parentId: 'm' },
        },
      ],
      'm',
    ),
  },
  batchEdit: {
    on: ['t', 'pA'],
    run: batch((c) => [
      {
        type: 'update',
        taskId: 't',
        updates: { title: `title ${c.who}`, isDone: true, timeEstimate: 50 * MIN },
      },
    ]),
  },
  batchNest: {
    on: ['t', 'm'],
    run: batch((c) =>
      c.s.tasks.entities['m'] && !c.s.tasks.entities['t']!.subTaskIds.length
        ? [{ type: 'update', taskId: 't', updates: { parentId: 'm' } }]
        : [],
    ),
  },
  batchDelete: { on: ['t', 'pA'], run: batch(() => [{ type: 'delete', taskId: 't' }]) },
  batchOrder: {
    on: ['pA', 't'],
    run: batch((c) => [
      { type: 'reorder', taskIds: [...c.s.projects.entities['pA']!.taskIds].reverse() },
    ]),
  },

  // ---- lists, by keyboard and by dragging
  todayUp: { on: ['t'], run: byKey(moveTaskUpInTodayList) },
  todayDown: { on: ['t'], run: byKey(moveTaskDownInTodayList) },
  todayTop: { on: ['t'], run: byKey(moveTaskToTopInTodayList) },
  todayBottom: { on: ['t'], run: byKey(moveTaskToBottomInTodayList) },
  listDown: { on: ['t', 'pA'], run: byKey(moveTaskDownInTodayList, 'project') },
  orderProject: {
    on: ['t', 'pA'],
    run: withTask('t', (c, t) =>
      c.s.projects.entities[t.projectId]?.taskIds.includes('t')
        ? [
            moveTaskInTodayList({
              taskId: 't',
              afterTaskId: c.who === 'a' ? null : 'v',
              src: 'UNDONE',
              target: 'UNDONE',
              workContextId: t.projectId,
              workContextType: PROJECT,
            }),
          ]
        : [],
    ),
  },
  orderTag: {
    on: ['t', 'g1'],
    run: (c) =>
      c.s.tag.entities['g1']?.taskIds.includes('t')
        ? [
            moveTaskInTodayList({
              taskId: 't',
              afterTaskId: c.who === 'a' ? 'x' : null,
              src: 'UNDONE',
              target: 'UNDONE',
              workContextId: 'g1',
              workContextType: TAG,
            }),
          ]
        : [],
  },
  kUp: { on: ['k'], run: inBacklog(moveProjectTaskUpInBacklogList) },
  kDown: { on: ['k'], run: inBacklog(moveProjectTaskDownInBacklogList) },
  kTop: { on: ['k'], run: inBacklog(moveProjectTaskToTopInBacklogList) },
  kBottom: { on: ['k'], run: inBacklog(moveProjectTaskToBottomInBacklogList) },
  kOrder: {
    on: ['k'],
    run: inBacklog(({ taskId, workContextId }) =>
      moveProjectTaskInBacklogList({ taskId, workContextId, afterTaskId: 'k3' }),
    ),
  },
  kAutoRegular: {
    on: ['k'],
    run: inBacklog(({ taskId, workContextId }) =>
      moveProjectTaskToRegularListAuto({
        taskId,
        projectId: workContextId,
        isMoveToTop: false,
      }),
    ),
  },
  kDelete: { on: ['k'], run: remove('k') },
  kArchive: { on: ['k'], run: (c) => archive(c, ['k']) },
  pNoBacklog: {
    on: ['pA', 'k', 't'],
    run: (c) =>
      c.s.projects.entities['pA']
        ? [
            updateProject({
              project: { id: 'pA', changes: { isEnableBacklog: false } },
            }),
            moveAllProjectBacklogTasksToRegularList({ projectId: 'pA' }),
          ]
        : [],
  },

  // ---- an appointment that rings, and one tomorrow
  aSnooze: { on: ['a'], run: snooze('a') },
  aMoveTime: {
    on: ['a'],
    run: reschedule('a', (c) => ({
      dueWithTime: c.at(c.who === 'a' ? 16 : 17),
      remindAt: c.at(c.who === 'a' ? 16 : 17),
    })),
  },
  aMoveDay: {
    on: ['a'],
    run: reschedule('a', (c) => ({ dueWithTime: c.at(10, 1), remindAt: c.at(10, 1) })),
  },
  aTomorrow: { on: ['a'], run: plan('a', 1) },
  aToday: {
    on: ['a'],
    run: withTask('a', (c) => [
      TaskSharedActions.planTasksForToday({
        taskIds: ['a'],
        today: c.day(0),
        startOfNextDayDiffMs: 0,
        isClearScheduledTime: true,
      }),
    ]),
  },
  aNoTime: {
    on: ['a'],
    run: withTask('a', (c) => [
      TaskSharedActions.unscheduleTask({
        id: 'a',
        isLeaveInToday: true,
        today: c.day(0),
        isIndirectDateChange: true,
      }),
    ]),
  },
  aUnplan: {
    on: ['a'],
    run: withTask('a', () => [TaskSharedActions.unscheduleTask({ id: 'a' })]),
  },
  aDismiss: {
    on: ['a'],
    run: withTask('a', (_c, t) =>
      t.remindAt ? [TaskSharedActions.dismissReminderOnly({ id: 'a' })] : [],
    ),
  },
  aDone: { on: ['a'], run: finish('a') },
  aTitle: { on: ['a'], run: title('a') },
  aTrack: { on: ['a'], run: (c) => c.track('a', 10 * MIN) },
  aArchive: { on: ['a'], run: (c) => archive(c, ['a']) },
  aDelete: { on: ['a'], run: remove('a') },
  sSnooze: { on: ['s'], run: snooze('s') },
  sMoveTime: {
    on: ['s'],
    run: reschedule('s', (c) => ({ dueWithTime: c.at(14, 1), remindAt: c.at(14, 1) })),
  },
  sMoveDay: {
    on: ['s'],
    run: reschedule('s', (c) => ({ dueWithTime: c.at(10, 4), remindAt: c.at(10, 4) })),
  },
  sDeadlineToday: {
    on: ['s'],
    run: withTask('s', (c) => [
      TaskSharedActions.setDeadline({
        taskId: 's',
        deadlineDay: c.day(0),
        autoPlanToday: c.day(0),
        autoPlanStartOfNextDayDiffMs: 0,
      }),
    ]),
  },

  // ---- a deadline that rings
  dSnooze: {
    on: ['d'],
    run: withTask('d', (c, t) =>
      t.deadlineWithTime || t.deadlineDay
        ? [
            TaskSharedActions.setDeadline({
              taskId: 'd',
              ...(t.deadlineDay ? { deadlineDay: t.deadlineDay } : {}),
              ...(t.deadlineWithTime ? { deadlineWithTime: t.deadlineWithTime } : {}),
              deadlineRemindAt: c.at(12) + (c.who === 'a' ? 15 : 60) * MIN,
              isIndirectDateChange: true,
            }),
          ]
        : [],
    ),
  },
  dDismiss: {
    on: ['d'],
    run: withTask('d', () => [TaskSharedActions.clearDeadlineReminder({ taskId: 'd' })]),
  },
  dMove: {
    on: ['d'],
    run: withTask('d', (c) => [
      TaskSharedActions.setDeadline({
        taskId: 'd',
        deadlineWithTime: c.at(18, c.who === 'a' ? 2 : 3),
        deadlineRemindAt: c.at(11, c.who === 'a' ? 2 : 3),
      }),
    ]),
  },
  dMoveDay: {
    on: ['d'],
    run: withTask('d', (c) => [
      TaskSharedActions.setDeadline({ taskId: 'd', deadlineDay: c.day(4) }),
    ]),
  },
  dNone: {
    on: ['d'],
    run: withTask('d', () => [TaskSharedActions.removeDeadline({ taskId: 'd' })]),
  },
  dAutoToday: {
    on: ['d'],
    run: withTask('d', (c, t) =>
      t.dueDay || t.dueWithTime
        ? []
        : [
            markAutomatic(
              TaskSharedActions.planDeadlineTasksForToday({
                taskIds: ['d'],
                today: c.day(0),
                startOfNextDayDiffMs: 0,
              }),
            ),
          ],
    ),
  },
  dTomorrow: {
    on: ['d'],
    run: withTask('d', (c, t) => [
      PlannerActions.planTaskForDay({ task: t, day: c.day(1), isShowSnack: true }),
      TaskSharedActions.clearDeadlineReminder({ taskId: 'd' }),
    ]),
  },
  dTime: { on: ['d'], run: schedule('d', 16, 1) },
  dDone: { on: ['d'], run: finish('d') },
  dTitle: { on: ['d'], run: title('d') },
  dArchive: { on: ['d'], run: (c) => archive(c, ['d']) },
  dDelete: { on: ['d'], run: remove('d') },

  // ---- the plan of the coming days
  qTransfer: { on: ['q'], run: transfer('q1', 3) },
  qTransferToday: { on: ['q'], run: transfer('q1', 0) },
  qOrder: {
    on: ['q'],
    run: (c) => {
      const day = c.day(2);
      const ids = c.s.planner.days[day] ?? [];
      return ids.includes('q1')
        ? [
            PlannerActions.moveInList({
              targetDay: day,
              fromIndex: ids.indexOf('q1'),
              toIndex: getPlannerDayIndex(ids, 'q1', c.who === 'a' ? 'q2' : 'q3'),
            }),
          ]
        : [];
    },
  },
  qBefore: {
    on: ['q'],
    run: (c) => {
      const [fromTask, to] = ['q1', 'q3'].map((id) => c.s.tasks.entities[id]);
      return fromTask && to
        ? [PlannerActions.moveBeforeTask({ fromTask, toTaskId: 'q3' })]
        : [];
    },
  },
  qBeforeToday: {
    on: ['q'],
    run: (c) => {
      const [fromTask, to] = ['q1', 'u'].map((id) => c.s.tasks.entities[id]);
      return fromTask && to
        ? [PlannerActions.moveBeforeTask({ fromTask, toTaskId: 'u' })]
        : [];
    },
  },
  qPlan: { on: ['q'], run: plan('q1', 4) },
  qTime: { on: ['q'], run: schedule('q1', 16, 2) },
  qUnplan: {
    on: ['q'],
    run: withTask('q1', () => [TaskSharedActions.unscheduleTask({ id: 'q1' })]),
  },
  qDone: { on: ['q'], run: finish('q1') },
  qTitle: { on: ['q'], run: title('q1') },
  qDelete: { on: ['q'], run: remove('q1') },

  // ---- subtasks: their order, folding, and a task with only one
  subUp: {
    on: ['m', 'm1'],
    run: withTask('m', (_c, m) =>
      m.subTaskIds.includes('m2') ? [moveSubTaskUp({ id: 'm2', parentId: 'm' })] : [],
    ),
  },
  subDown: {
    on: ['m', 'm1'],
    run: withTask('m', (_c, m) =>
      m.subTaskIds.includes('m1') ? [moveSubTaskDown({ id: 'm1', parentId: 'm' })] : [],
    ),
  },
  subTop: {
    on: ['m', 'm1'],
    run: withTask('m', (_c, m) =>
      m.subTaskIds.includes('m2') ? [moveSubTaskToTop({ id: 'm2', parentId: 'm' })] : [],
    ),
  },
  subBottom: {
    on: ['m', 'm1'],
    run: withTask('m', (_c, m) =>
      m.subTaskIds.includes('m1')
        ? [moveSubTaskToBottom({ id: 'm1', parentId: 'm' })]
        : [],
    ),
  },
  subNest: {
    on: ['m', 'm1'],
    run: withTask('m', (_c, m) =>
      ['m1', 'm2'].every((x) => m.subTaskIds.includes(x))
        ? [
            TaskSharedActions.updateTask({
              task: { id: 'm2', changes: { nestedUnderId: 'm1' } },
            }),
          ]
        : [],
    ),
  },
  subToMainToday: {
    on: ['m', 'm1'],
    run: withTask('m1', (c, t) =>
      t.parentId
        ? [
            TaskSharedActions.convertToMainTask({
              task: t,
              parentTagIds: c.s.tasks.entities[t.parentId]?.tagIds,
              isPlanForToday: true,
              today: c.day(0),
              modified: c.at(12),
            }),
          ]
        : [],
    ),
  },
  mFold: {
    on: ['m'],
    run: withTask('m', (c) => [
      updateTaskUi({
        task: {
          id: 'm',
          changes: {
            _hideSubTasksMode:
              c.who === 'a' ? HideSubTasksMode.HideAll : HideSubTasksMode.HideDone,
          },
        },
      }),
    ]),
  },
  mUndoDelete: { on: ['m'], run: deleteAndUndo('m') },
  wSubTitle: { on: ['w'], run: title('w1') },
  wSubTrack: { on: ['w'], run: (c) => c.track('w1', 10 * MIN) },
  wSubEstimate: { on: ['w'], run: set('w1', () => ({ timeEstimate: 40 * MIN })) },
  wSubDelete: { on: ['w'], run: remove('w1') },
  wSubToMain: {
    on: ['w'],
    run: withTask('w1', (c, t) =>
      t.parentId
        ? [
            TaskSharedActions.convertToMainTask({
              task: t,
              parentTagIds: c.s.tasks.entities[t.parentId]?.tagIds,
              isPlanForToday: false,
              today: c.day(0),
              modified: c.at(12),
            }),
          ]
        : [],
    ),
  },
  wSubNew: {
    on: ['w'],
    run: withTask('w', (c, w) => [
      addSubTask({
        task: newTask(c, `w_${c.who}`, {
          projectId: w.projectId,
          timeEstimate: 5 * MIN,
        }),
        parentId: 'w',
        ...(w.subTaskIds.length ? { isIgnoreParentTimes: true } : {}),
      }),
    ]),
  },
  wSubUndo: { on: ['w'], run: deleteAndUndo('w1') },
  wDone: { on: ['w'], run: finish('w') },
  wArchive: { on: ['w'], run: (c) => archive(c, ['w']) },
  wDeleteMany: { on: ['w'], run: deleteMany(['w', 'v']) },

  // ---- in the archive
  zTitle: { on: ['z'], run: inArchive('z', (c) => ({ title: `title ${c.who}` })) },
  zTime: {
    on: ['z'],
    run: inArchive('z', (c, t) => ({
      timeSpentOnDay: {
        ...t.timeSpentOnDay,
        [c.day(0)]: (c.who === 'a' ? 30 : 45) * MIN,
      },
    })),
  },
  yTitle: { on: ['y'], run: inArchive('y', (c) => ({ title: `title ${c.who}` })) },
  ySubTime: {
    on: ['y'],
    run: inArchive('y1', (c, t) => ({
      timeSpentOnDay: {
        ...t.timeSpentOnDay,
        [c.day(0)]: (c.who === 'a' ? 30 : 45) * MIN,
      },
    })),
  },
  lTitle: { on: ['l'], run: inArchive('l', (c) => ({ title: `title ${c.who}` })) },
  oRestore: {
    on: ['o'],
    run: async (c) => {
      // In the old part or in the young one: that differs per device.
      const db = TestBed.inject(ArchiveDbAdapter);
      const parts = [await db.loadArchiveYoung(), await db.loadArchiveOld()];
      const all = parts.map((x) => x?.task.entities).find((x) => x?.['o']);
      const task = all?.['o'] as Task | undefined;
      if (!task) return [];
      const subTasks = task.subTaskIds.map((id) => all![id] as Task).filter((t) => !!t);
      return [
        TaskSharedActions.restoreTask({
          task,
          subTasks,
          restoreToToday: { today: c.day(0), startOfNextDayDiffMs: 0 },
        }),
      ];
    },
  },
  trashRestore: {
    on: ['trash'],
    run: (c) => [
      // Its title, notes and time come from the list of deleted tasks on the device.
      TaskSharedActions.restoreTask({
        task: { ...newTask(c, 'gone'), parentId: undefined },
        subTasks: [],
      }),
    ],
  },

  // ---- projects
  pHide: { on: ['pA'], run: ofProject('pA', toggleHideFromMenu({ id: 'pA' })) },
  pListApi: {
    on: ['pA', 't'],
    run: (c) => {
      const p = c.s.projects.entities['pA'];
      return p
        ? [
            updateProject({
              project: { id: 'pA', changes: { taskIds: [...p.taskIds].reverse() } },
            }),
          ]
        : [];
    },
  },
  pDUnarchive: { on: ['pD'], run: ofProject('pD', unarchiveProject({ id: 'pD' })) },
  pDHide: { on: ['pD'], run: ofProject('pD', toggleHideFromMenu({ id: 'pD' })) },
  pDTitle: {
    on: ['pD'],
    run: project('pD', (c: PairCtx) => ({ title: `title ${c.who}` })),
  },
  pDTask: { on: ['pD'], run: title('d1') },
  pDDelete: { on: ['pD'], run: deleteWholeProject('pD') },
  pEReopen: { on: ['pE'], run: ofProject('pE', reopenProject({ id: 'pE' })) },
  pEHide: { on: ['pE'], run: ofProject('pE', toggleHideFromMenu({ id: 'pE' })) },
  pETitle: {
    on: ['pE'],
    run: project('pE', (c: PairCtx) => ({ title: `title ${c.who}` })),
  },
  pETask: { on: ['pE'], run: title('e1') },
  pEDelete: { on: ['pE'], run: deleteWholeProject('pE') },

  // ---- tags and their folders
  gAdd: {
    on: ['g1', 'f3'],
    run: (c) => [addTag({ tag: { ...DEFAULT_TAG, id: `g_${c.who}`, title: c.who } })],
  },
  gExport: {
    on: ['g1'],
    run: (c) => {
      const g = c.s.tag.entities['g1'];
      return g
        ? [
            updateAdvancedConfigForTag({
              tagId: 'g1',
              sectionKey: 'worklogExportSettings',
              data: {
                ...g.advancedCfg.worklogExportSettings,
                ...(c.who === 'a'
                  ? { separateTasksBy: '; ' }
                  : { roundWorkTimeTo: 'HOUR' }),
              },
            }),
          ]
        : [];
    },
  },
  gSort: {
    on: ['g1', 't'],
    run: (c) => {
      const g = c.s.tag.entities['g1'];
      return g
        ? [
            updateTag({
              tag: { id: 'g1', changes: { taskIds: [...g.taskIds].reverse() } },
            }),
          ]
        : [];
    },
  },
  gIn: {
    on: ['f3', 'g1', 'g2'],
    run: (c) =>
      c.s.menuTree.tagTree.some((n) => n.id === 'f3')
        ? [
            updateTagTree({
              tree: walk(c.s.menuTree.tagTree, (nodes, at) => {
                const rest = nodes.filter((n) => n.id !== 'g2');
                return at === 'f3' ? [...rest, tagNode('g2')] : rest;
              }),
            }),
          ]
        : [],
  },
  gOut: {
    on: ['f3', 'g1'],
    run: (c) => [
      updateTagTree({
        tree: [
          ...walk(c.s.menuTree.tagTree, (nodes) => nodes.filter((n) => n.id !== 'g1')),
          tagNode('g1'),
        ],
      }),
    ],
  },
  gFolderNew: {
    on: ['f3'],
    run: (c) => [
      updateTagTree({
        tree: [
          ...walk(c.s.menuTree.tagTree, (nodes) => nodes.filter((n) => n.id !== 'g3')),
          folder(`f_${c.who}`, [tagNode('g3')]),
        ],
      }),
    ],
  },
  gFolderTitle: {
    on: ['f3'],
    run: (c) => [
      updateFolder({
        folderId: 'f3',
        name: `title ${c.who}`,
        treeType: MenuTreeKind.TAG,
      }),
    ],
  },
  gFolderDelete: {
    on: ['f3'],
    run: () => [deleteFolder({ folderId: 'f3', treeType: MenuTreeKind.TAG })],
  },

  // ---- habits
  hAdd: {
    on: ['h1'],
    run: (c) => [
      addSimpleCounter({
        simpleCounter: { ...EMPTY_SIMPLE_COUNTER, id: `h_${c.who}`, title: c.who },
      }),
    ],
  },
  hReset: {
    on: ['h1'],
    run: count('h1', (c) => [
      setSimpleCounterCounterToday({ id: 'h1', newVal: 0, today: c.day(0) }),
    ]),
  },
  hTap: {
    on: ['h1'],
    run: count('h1', (c, now) => [
      setSimpleCounterCounterForDate({
        id: 'h1',
        date: c.day(0),
        newVal: now + 1,
        increaseBy: 1,
      }),
    ]),
  },
  hSetToday: {
    on: ['h1'],
    run: count('h1', (c) => [
      setSimpleCounterCounterForDate({
        id: 'h1',
        date: c.day(0),
        newVal: c.who === 'a' ? 7 : 8,
      }),
    ]),
  },
  hPlugin: {
    on: ['h1'],
    run: (c) => {
      const h = c.s.simpleCounter.entities['h1'];
      return h
        ? [
            updateSimpleCounter({
              simpleCounter: {
                id: 'h1',
                changes: {
                  countOnDay: { ...h.countOnDay, [c.day(0)]: c.who === 'a' ? 7 : 8 },
                },
              },
            }),
          ]
        : [];
    },
  },
  hOff: { on: ['h1'], run: editHabit(() => ({ isEnabled: false })) },
  hWatch: {
    on: ['h4'],
    run: count('h4', (c, now) => [
      tickSimpleCounterLocal({ id: 'h4', increaseBy: 10 * MIN, today: c.day(0) }),
      setSimpleCounterCounterToday({
        id: 'h4',
        newVal: now + 10 * MIN,
        today: c.day(0),
      }),
    ]),
  },
  hWatchIdle: {
    on: ['h4'],
    run: count('h4', (c, now) => [
      // Away from the computer: that time is taken off, and every stopwatch stops.
      decreaseSimpleCounterCounterToday({
        id: 'h4',
        decreaseBy: 20 * MIN,
        today: c.day(0),
      }),
      setSimpleCounterCounterToday({
        id: 'h4',
        newVal: Math.max(0, now - 20 * MIN),
        today: c.day(0),
      }),
      turnOffAllSimpleCounterCounters(),
    ]),
  },
  hWatchTitle: {
    on: ['h4'],
    run: count('h4', (c) => [
      updateSimpleCounter({
        simpleCounter: { id: 'h4', changes: { title: `title ${c.who}` } },
      }),
    ]),
  },
  hWatchDelete: {
    on: ['h4'],
    run: (c) => {
      const simpleCounter = c.s.simpleCounter.entities['h4'];
      return simpleCounter ? [deleteSimpleCounter({ id: 'h4', simpleCounter })] : [];
    },
  },

  // ---- repeating tasks
  rAll: {
    on: ['r1', 'rA'],
    run: async (c) => {
      // "Update all": the setting, the open tasks and the archived ones.
      if (!c.s.taskRepeatCfg.entities['r1']) return;
      const changes = { title: `title ${c.who}` };
      await c.dispatch(
        updateTaskRepeatCfg({
          taskRepeatCfg: { id: 'r1', changes },
          isAskToUpdateAllTaskInstances: true,
        }),
      );
      if (c.s.tasks.entities['r'])
        await c.dispatch(TaskSharedActions.updateTask({ task: { id: 'r', changes } }));
      await inArchive('rA', () => changes, true)(c);
    },
  },
  rArchived: {
    on: ['rA'],
    run: inArchive('rA', (c, t) => ({
      timeSpentOnDay: {
        ...t.timeSpentOnDay,
        [c.day(0)]: (c.who === 'a' ? 30 : 45) * MIN,
      },
    })),
  },
  rCopy: {
    on: ['r1', 'pA'],
    run: (c) => {
      const [cfg, r] = [c.s.taskRepeatCfg.entities['r1'], c.s.tasks.entities['r']];
      if (!cfg || !r || !c.s.projects.entities['pA']) return [];
      const [projectId, id, repeatCfgId] = ['p', 't', 'r'].map((x) => `${x}_${c.who}`);
      return [
        addProject({
          project: { ...DEFAULT_PROJECT, id: projectId, title: 'pA (copy)' },
        }),
        add(newTask(c, id, { title: r.title, projectId })),
        {
          ...upsertTaskRepeatCfg({
            taskRepeatCfg: { ...cfg, id: repeatCfgId, projectId },
          }),
          // As ProjectService says it.
          meta: {
            isPersistent: true,
            entityType: 'TASK_REPEAT_CFG',
            entityId: repeatCfgId,
            opType: OpType.Create,
          },
        } as Action,
        TaskSharedActions.updateTask({
          task: { id, changes: { repeatCfgId, created: r.created } },
        }),
      ];
    },
  },
  rCleanup: {
    on: ['rO'],
    run: (c) => {
      const rO = c.s.tasks.entities['rO'];
      return rO && !rO.isDone
        ? [markAutomatic(TaskSharedActions.deleteTasks({ taskIds: ['rO'], tasks: [rO] }))]
        : [];
    },
  },
  rOTitle: { on: ['rO'], run: title('rO') },
  rODone: { on: ['rO'], run: finish('rO') },
  rOTrack: { on: ['rO'], run: (c) => c.track('rO', 10 * MIN) },
  r2New: {
    on: ['r2'],
    run: (c) => {
      const cfg = c.s.taskRepeatCfg.entities['r2'];
      const id = getRepeatableTaskId('r2', c.day(0));
      return cfg && !c.s.tasks.entities[id]
        ? [
            markAutomatic(
              add(
                newTask(c, id, {
                  title: cfg.title!,
                  repeatCfgId: 'r2',
                  dueDay: c.day(0),
                  created: c.at(12),
                }),
              ),
            ),
            markAutomatic(
              updateTaskRepeatCfg({
                taskRepeatCfg: {
                  id: 'r2',
                  changes: {
                    lastTaskCreation: c.at(12),
                    lastTaskCreationDay: c.day(0),
                  },
                },
              }),
            ),
          ]
        : [];
    },
  },
  r2NewDone: {
    on: ['r2'],
    run: async (c) => {
      await c.dispatch(...(MORE_ACTS['r2New'].run(c) as Action[]));
      const id = getRepeatableTaskId('r2', c.day(0));
      await c.dispatch(
        TaskSharedActions.updateTask({ task: { id, changes: { isDone: true } } }),
      );
    },
  },
  r2Title: {
    on: ['r2'],
    run: (c) =>
      c.s.taskRepeatCfg.entities['r2']
        ? [
            updateTaskRepeatCfg({
              taskRepeatCfg: { id: 'r2', changes: { title: `title ${c.who}` } },
            }),
          ]
        : [],
  },
  r2Delete: {
    on: ['r2'],
    run: (c) =>
      c.s.taskRepeatCfg.entities['r2']
        ? [TaskSharedActions.deleteTaskRepeatCfg({ taskRepeatCfgId: 'r2' })]
        : [],
  },

  // ---- the day's evaluation, its work time and its breaks
  eSessions: {
    on: ['metric'],
    run: (c) => [
      // A session ends, then its length is corrected in the list of the day.
      logFocusSession({ day: c.day(0), duration: 25 * MIN }),
      updateMetric({
        metric: {
          id: c.day(0),
          changes: {
            focusSessions: [
              ...(c.s.metric.entities[c.day(0)]?.focusSessions ?? []),
              (c.who === 'a' ? 30 : 35) * MIN,
            ],
          },
        },
      }),
    ],
  },
  wStart: {
    on: ['work'],
    run: work(TAG, TODAY, 0, (c) => ({ s: c.at(c.who === 'a' ? 9 : 10) })),
  },
  wEnd: {
    on: ['work'],
    run: work(TAG, TODAY, 0, (c) => ({ e: c.at(c.who === 'a' ? 18 : 17) })),
  },
  wBreaks: {
    on: ['work'],
    run: work(TAG, TODAY, 0, (c) => ({ b: c.who === 'a' ? 3 : 2 })),
  },
  wBreakTime: {
    on: ['work'],
    run: work(TAG, TODAY, 0, (c) => ({ bt: (c.who === 'a' ? 30 : 20) * MIN })),
  },
  wBreak: {
    on: ['work'],
    run: work(TAG, TODAY, 0, (_c, { b = 0, bt = 0 }) => ({
      b: b + 1,
      bt: bt + 10 * MIN,
    })),
  },
  wProject: {
    on: ['work'],
    run: work(PROJECT, 'pA', 0, (c) => ({ s: c.at(c.who === 'a' ? 9 : 10) })),
  },
  wBefore: {
    on: ['work'],
    run: work(TAG, TODAY, -1, (c) => ({
      s: c.at(c.who === 'a' ? 9 : 10, -1),
    })),
  },

  // ---- a plugin is removed
  dUninstall: {
    on: ['pl1'],
    run: () => [
      deletePluginUserData({ pluginId: 'pl1' }),
      deletePluginMetadata({ pluginId: 'pl1' }),
    ],
  },
};
