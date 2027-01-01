import { TODAY_TAG } from '../../tag/tag.const';
import { fakeEntityStateFromArray } from '../../../util/fake-entity-state-from-array';
import {
  computeOrderedTaskIdsForToday,
  selectActiveWorkContext,
  selectStartableTasksForActiveContext,
  selectTimelineTasks,
  selectTodayTaskIds,
  selectCarriedOverIdsWithoutOrder,
  selectTodayTagRepair,
  selectTrackableTasksActiveContextFirst,
  selectTrackableTasksForActiveContext,
  selectUndoneTaskIdsForActiveContext,
  selectUndoneTodayTaskIds,
} from './work-context.selectors';
import { WorkContext, WorkContextType } from '../work-context.model';
import { DEFAULT_TASK, TaskCopy } from '../../tasks/task.model';
import { getDbDateStr } from '../../../util/get-db-date-str';
/**
 * Tests for work-context selectors.
 *
 * IMPORTANT: TODAY_TAG is a "virtual tag" - membership is derived from planned
 * dates, NOT by task.tagIds. TODAY_TAG.taskIds only stores ordering.
 * See: ARCHITECTURE-DECISIONS.md Decision #2
 */
describe('workContext selectors', () => {
  // Get today's date string for tests
  const todayStr = getDbDateStr();
  const yesterdayStr = getDbDateStr(new Date(Date.now() - 86400000));

  describe('computeOrderedTaskIdsForToday with deadline-only overdue', () => {
    it('keeps unfinished earlier-day plans without missed deadlines in Today without changing their dates', () => {
      const yesterdayAtNoon = new Date(`${yesterdayStr}T12:00:00`).getTime();
      const tasks = {
        pastDay: {
          id: 'pastDay',
          dueDay: yesterdayStr,
          deadlineDay: todayStr,
          isDone: false,
          subTaskIds: [],
        },
        pastTime: {
          id: 'pastTime',
          dueWithTime: yesterdayAtNoon,
          isDone: false,
          subTaskIds: [],
        },
        missedDeadline: {
          id: 'missedDeadline',
          dueDay: yesterdayStr,
          deadlineDay: yesterdayStr,
          isDone: false,
          subTaskIds: [],
        },
        completed: {
          id: 'completed',
          dueDay: yesterdayStr,
          isDone: true,
          subTaskIds: [],
        },
        today: {
          id: 'today',
          dueDay: todayStr,
          isDone: false,
          subTaskIds: [],
        },
        todayWithMissedDeadline: {
          id: 'todayWithMissedDeadline',
          dueDay: todayStr,
          deadlineDay: yesterdayStr,
          isDone: false,
          subTaskIds: [],
        },
      };

      const result = computeOrderedTaskIdsForToday(
        { taskIds: ['pastDay', 'pastTime', 'today'] },
        tasks,
        todayStr,
        0,
        true,
      );

      // A task planned for today stays in Today, whatever its deadline says.
      expect(result).toEqual(['pastDay', 'pastTime', 'today', 'todayWithMissedDeadline']);
      expect(tasks.pastDay.dueDay).toBe(yesterdayStr);
      expect(tasks.pastTime.dueWithTime).toBe(yesterdayAtNoon);
    });

    it('keeps the existing exact-day membership when deadline-only overdue is off', () => {
      const result = computeOrderedTaskIdsForToday(
        { taskIds: ['pastDay', 'today'] },
        {
          pastDay: { id: 'pastDay', dueDay: yesterdayStr, isDone: false },
          today: { id: 'today', dueDay: todayStr, isDone: false },
        },
        todayStr,
      );

      expect(result).toEqual(['today']);
    });
  });

  describe('selectUndoneTaskIdsForActiveContext', () => {
    const idsFor = (isMiddleDone: boolean): string[] => {
      const tasks = [
        { ...DEFAULT_TASK, id: 'R', projectId: 'P', subTaskIds: ['M', 'G'] },
        { ...DEFAULT_TASK, id: 'M', projectId: 'P', parentId: 'R', isDone: isMiddleDone },
        { ...DEFAULT_TASK, id: 'G', projectId: 'P', parentId: 'R', nestedUnderId: 'M' },
        { ...DEFAULT_TASK, id: 'S', projectId: 'P' },
      ];
      return selectUndoneTaskIdsForActiveContext.projector(
        { taskIds: ['M', 'G', 'S'] } as WorkContext,
        fakeEntityStateFromArray(tasks).entities,
      );
    };

    it('leaves out a nested subtask shown under a listed one, so a move passes a visible row', () => {
      expect(idsFor(false)).toEqual(['M', 'S']);
    });

    it('keeps a nested subtask whose middle task is done, since it has its own row', () => {
      expect(idsFor(true)).toEqual(['G', 'S']);
    });
  });

  describe('selectActiveWorkContext', () => {
    it('should select today tag', () => {
      const result = selectActiveWorkContext.projector(
        {
          activeId: TODAY_TAG.id,
          activeType: WorkContextType.TAG,
        } as any,
        // } as Partial<WorkContextCopy> as WorkContextCopy,
        fakeEntityStateFromArray([]),
        fakeEntityStateFromArray([TODAY_TAG]),
        (fakeEntityStateFromArray([]) as any).entities,
        [],
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(
        jasmine.objectContaining({
          advancedCfg: {
            worklogExportSettings: {
              cols: ['DATE', 'START', 'END', 'TIME_CLOCK', 'TITLES_INCLUDING_SUB'],
              groupBy: 'DATE',
              roundEndTimeTo: null,
              roundStartTimeTo: null,
              roundWorkTimeTo: null,
              separateTasksBy: ' | ',
            },
          },
          // breakNr: {},
          // breakTime: {},
          color: null,
          // created: 1620997370531,
          icon: 'wb_sunny',
          id: 'TODAY',
          // modified: 1620997370531,
          routerLink: 'tag/TODAY',
          taskIds: [],
          theme: TODAY_TAG.theme,
          title: 'Today',
          type: 'TAG',
          // workEnd: {},
          // workStart: {},
        }),
      );
    });

    it('should use dueDay for TODAY_TAG membership (virtual tag pattern)', () => {
      // TODAY_TAG uses dueDay for membership, not tagIds
      const task1 = {
        id: 'task1',
        tagIds: [], // TODAY_TAG should NOT be in tagIds
        dueDay: todayStr, // This determines TODAY membership
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [], // TODAY_TAG should NOT be in tagIds
        dueDay: todayStr, // This determines TODAY membership
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const taskNotForToday = {
        id: 'task3',
        tagIds: [],
        dueDay: '2000-01-01', // Not today
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      // Tag has stale taskIds including task3 which doesn't have dueDay === today
      const todayTagWithStaleIds = {
        ...TODAY_TAG,
        taskIds: ['task3', 'task1'], // task3 is stale (wrong dueDay), task2 is missing
      };

      const result = selectActiveWorkContext.projector(
        {
          activeId: TODAY_TAG.id,
          activeType: WorkContextType.TAG,
        } as any,
        fakeEntityStateFromArray([]),
        fakeEntityStateFromArray([todayTagWithStaleIds]),
        fakeEntityStateFromArray([task1, task2, taskNotForToday]).entities,
        [],
        todayStr,
        0,
        false,
      );

      // Should filter out task3 (stale) and auto-add task2 (missing from order)
      expect(result.taskIds).toEqual(['task1', 'task2']);
    });

    it('includes an unfinished earlier-day plan when deadline-only overdue is enabled', () => {
      const task = {
        id: 'pastPlan',
        tagIds: [],
        dueDay: yesterdayStr,
        isDone: false,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const result = selectActiveWorkContext.projector(
        { activeId: TODAY_TAG.id, activeType: WorkContextType.TAG } as any,
        fakeEntityStateFromArray([]),
        fakeEntityStateFromArray([TODAY_TAG]),
        fakeEntityStateFromArray([task]).entities,
        [],
        todayStr,
        0,
        true,
      );

      expect(result.taskIds).toEqual(['pastPlan']);
    });

    describe('with startOfNextDayDiff offset', () => {
      const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
      const offsetTodayStr = '2026-02-15';

      it('should include task with dueWithTime at 2 AM next day when offset extends today', () => {
        // 2 AM on Feb 16 local time; with 4h offset: 2 AM - 4h = 10 PM Feb 15 = today
        const feb16_2am = new Date(2026, 1, 16, 2, 0, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_2am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagWithOrder = { ...TODAY_TAG, taskIds: ['task1'] };

        const result = selectActiveWorkContext.projector(
          {
            activeId: TODAY_TAG.id,
            activeType: WorkContextType.TAG,
          } as any,
          fakeEntityStateFromArray([]),
          fakeEntityStateFromArray([todayTagWithOrder]),
          fakeEntityStateFromArray([task]).entities,
          [],
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );

        expect(result.taskIds).toEqual(['task1']);
      });

      it('should order tasks correctly when offset causes mixed dueDay and dueWithTime membership', () => {
        // Task with dueDay = today (Feb 15)
        const taskDueDay = {
          id: 'task-dueday',
          tagIds: [],
          dueDay: offsetTodayStr,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // Task with dueWithTime at 1 AM Feb 16 (offset makes it "today")
        const feb16_1am = new Date(2026, 1, 16, 1, 0, 0, 0).getTime();
        const taskDueWithTime = {
          id: 'task-duewithtime',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_1am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // Task with dueWithTime at 5 AM Feb 16 (offset does NOT make it "today")
        const feb16_5am = new Date(2026, 1, 16, 5, 0, 0, 0).getTime();
        const taskNotToday = {
          id: 'task-not-today',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_5am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagWithOrder = {
          ...TODAY_TAG,
          taskIds: ['task-duewithtime', 'task-dueday'],
        };

        const result = selectActiveWorkContext.projector(
          {
            activeId: TODAY_TAG.id,
            activeType: WorkContextType.TAG,
          } as any,
          fakeEntityStateFromArray([]),
          fakeEntityStateFromArray([todayTagWithOrder]),
          fakeEntityStateFromArray([taskDueDay, taskDueWithTime, taskNotToday]).entities,
          [],
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );

        // task-not-today excluded (5 AM - 4h = 1 AM Feb 16 != Feb 15)
        expect(result.taskIds).toEqual(['task-duewithtime', 'task-dueday']);
      });
    });

    it('should exclude tasks from archived projects in TAG context', () => {
      const activeTask = {
        id: 'active',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        projectId: 'activeProject',
      } as Partial<TaskCopy> as TaskCopy;
      const result = selectActiveWorkContext.projector(
        { activeId: TODAY_TAG.id, activeType: WorkContextType.TAG } as any,
        fakeEntityStateFromArray([]),
        fakeEntityStateFromArray([TODAY_TAG]),
        fakeEntityStateFromArray([activeTask]).entities,
        [],
        todayStr,
        0,
        false,
      );

      expect(result.taskIds).toEqual(['active']);
    });

    it('should pass through the project icon (regression: header title icon)', () => {
      const project = {
        id: 'p1',
        title: 'P1',
        icon: 'rocket',
        taskIds: [],
        backlogTaskIds: [],
        theme: { primary: '#fff' },
      } as any;
      const result = selectActiveWorkContext.projector(
        { activeId: 'p1', activeType: WorkContextType.PROJECT } as any,
        fakeEntityStateFromArray([project]),
        fakeEntityStateFromArray([TODAY_TAG]),
        (fakeEntityStateFromArray([]) as any).entities,
        [],
        todayStr,
        0,
        false,
      );

      expect(result.icon).toBe('rocket');
    });

    it('should default project icon to null when unset', () => {
      const project = {
        id: 'p1',
        title: 'P1',
        taskIds: [],
        backlogTaskIds: [],
        theme: { primary: '#fff' },
      } as any;
      const result = selectActiveWorkContext.projector(
        { activeId: 'p1', activeType: WorkContextType.PROJECT } as any,
        fakeEntityStateFromArray([project]),
        fakeEntityStateFromArray([TODAY_TAG]),
        (fakeEntityStateFromArray([]) as any).entities,
        [],
        todayStr,
        0,
        false,
      );

      expect(result.icon).toBeNull();
    });

    describe('on a time tracking tick (only timeSpent changes)', () => {
      const tracked = {
        id: 'tracked',
        tagIds: ['tagA'],
        subTaskIds: [],
        dueDay: todayStr,
        timeSpent: 0,
      } as Partial<TaskCopy> as TaskCopy;
      const tagA = { id: 'tagA', title: 'A', taskIds: ['tracked'] };
      const tasksWith = (timeSpent: number): object => ({
        ...fakeEntityStateFromArray([{ ...tracked, timeSpent }]),
        currentTaskId: 'tracked',
      });
      const stateFor = (activeId: string): Record<string, unknown> => ({
        appState: { todayStr, startOfNextDayDiffMs: 0 },
        workContext: { activeId, activeType: WorkContextType.TAG },
        projects: fakeEntityStateFromArray([]),
        note: { ...fakeEntityStateFromArray([]), todayOrder: [] },
        tag: fakeEntityStateFromArray([TODAY_TAG, tagA]),
        tasks: tasksWith(0),
      });

      beforeEach(() => selectActiveWorkContext.clearResult());

      it('still excludes tasks of archived projects', () => {
        selectActiveWorkContext.release();
        const archivedTask = {
          ...tracked,
          id: 'archivedTask',
          projectId: 'archivedP',
        } as TaskCopy;
        const result = selectActiveWorkContext({
          ...stateFor(TODAY_TAG.id),
          projects: fakeEntityStateFromArray([{ id: 'archivedP', isArchived: true }]),
          tasks: fakeEntityStateFromArray([tracked, archivedTask]),
        });
        expect(result.taskIds).toEqual(['tracked']);
      });

      [TODAY_TAG.id, 'tagA'].forEach((activeId) => {
        it(`returns the identical context for ${activeId}`, () => {
          selectActiveWorkContext.release();
          const state = stateFor(activeId);
          const r1 = selectActiveWorkContext(state);
          // a tick replaces only the tasks slice; every other slice keeps its ref
          const r2 = selectActiveWorkContext({ ...state, tasks: tasksWith(1000) });
          expect(r1.taskIds).toEqual(['tracked']);
          expect(r2).toBe(r1);
        });
      });
    });
  });
  describe('selectTrackableTasksForActiveContext', () => {
    it('should select tasks for project', () => {
      const M1 = {
        id: 'M1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const M2 = {
        id: 'M2',
        subTaskIds: [],
        tagIds: [],
        dueDay: todayStr,
        dueWithTime: 1234,
        reminderId: 'asd',
      } as Partial<TaskCopy> as TaskCopy;
      const ctx: Partial<WorkContext> = {
        id: TODAY_TAG.id,
        taskIds: [M1.id, M2.id],
      };
      const result = selectTrackableTasksForActiveContext.projector(
        ctx as WorkContext,
        fakeEntityStateFromArray([M2, M1]).entities,
      );
      expect(result).toEqual([
        { id: 'M1', subTaskIds: [], tagIds: [], dueDay: todayStr },
        {
          id: 'M2',
          dueWithTime: 1234,
          reminderId: 'asd',
          subTaskIds: [],
          tagIds: [],
          dueDay: todayStr,
        },
      ] as any[]);
    });
  });

  describe('selectStartableTasksForActiveContext', () => {
    it('should select tasks for project', () => {
      const M1 = {
        id: 'M1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        isDone: true,
      } as Partial<TaskCopy> as TaskCopy;
      const M2 = {
        id: 'M2',
        subTaskIds: [],
        tagIds: [],
        dueDay: todayStr,
        dueWithTime: 1234,
      } as Partial<TaskCopy> as TaskCopy;

      const result = selectStartableTasksForActiveContext.projector([M1, M2]);
      expect(result).toEqual([
        {
          id: 'M2',
          dueWithTime: 1234,
          subTaskIds: [],
          tagIds: [],
          dueDay: todayStr,
        },
      ] as Partial<TaskCopy>[] as TaskCopy[]);
    });
  });

  describe('selectTrackableTasksActiveContextFirst', () => {
    it('should not crash when a task entity has undefined subTaskIds (issue #6562)', () => {
      const taskWithUndefinedSubTaskIds = {
        id: 'broken-task',
        tagIds: [],
        subTaskIds: undefined, // Corrupted/legacy entity
      } as Partial<TaskCopy> as TaskCopy;

      const normalTask = {
        id: 'normal-task',
        tagIds: [],
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      // Should not throw "Cannot read properties of undefined (reading 'length')"
      const result = selectTrackableTasksActiveContextFirst.projector(
        [taskWithUndefinedSubTaskIds, normalTask],
        [],
      );
      expect(result.length).toBe(2);
    });
  });

  describe('selectTimelineTasks', () => {
    it('should not show done tasks', () => {
      const P = {
        id: 'P',
        subTaskIds: ['SUB1', 'SUB_S'],
        tagIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const SUB1 = {
        id: 'SUB1',
        subTaskIds: [],
        tagIds: [],
        parentId: P.id,
        isDone: true,
      } as Partial<TaskCopy> as TaskCopy;
      const SUB_S = {
        id: 'SUB_S',
        dueWithTime: 1234,
        reminderId: 'HA',
        parentId: P.id,
        subTaskIds: [],
        tagIds: [],
        isDone: true,
      } as Partial<TaskCopy> as TaskCopy;

      const activeTaskMap = new Map([P, SUB1, SUB_S].map((t) => [t.id, t]));
      const result = selectTimelineTasks.projector([SUB1.id, SUB_S.id], activeTaskMap);
      expect(result).toEqual({
        unPlanned: [],
        planned: [],
      } as any);
    });

    it('should handle missing task entities gracefully (issue #6014)', () => {
      // Simulate state where todayIds contains IDs that don't exist in entities
      // This can happen during sync or when tasks are deleted
      const existingTask = {
        id: 'existing',
        subTaskIds: [],
        tagIds: [],
        isDone: false,
      } as Partial<TaskCopy> as TaskCopy;

      // Map contains only existing task; missing1/missing2 absent (simulating filtered state)
      const activeTaskMap = new Map([[existingTask.id, existingTask]]);

      // This should not throw "Cannot read properties of undefined"
      const result = selectTimelineTasks.projector(
        ['existing', 'missing1'],
        activeTaskMap,
      );

      // Should only include the existing task, not crash on missing ones
      expect(result.unPlanned.length).toBe(1);
      expect(result.unPlanned[0].id).toBe('existing');
      expect(result.planned.length).toBe(0);
    });

    it('should handle task with dueWithTime when some entities are missing (issue #6014)', () => {
      const taskWithDueTime = {
        id: 'withDueTime',
        subTaskIds: [],
        tagIds: [],
        isDone: false,
        dueWithTime: Date.now(),
      } as Partial<TaskCopy> as TaskCopy;

      // Map contains only taskWithDueTime; missingTask absent
      const activeTaskMap = new Map([[taskWithDueTime.id, taskWithDueTime]]);

      // This should not throw "Cannot read properties of undefined (reading 'dueWithTime')"
      const result = selectTimelineTasks.projector(['missingTask'], activeTaskMap);

      expect(result.planned.length).toBe(1);
      expect(result.planned[0].id).toBe('withDueTime');
    });

    it('should exclude tasks from archived projects from planned', () => {
      const activeTask = {
        id: 'active',
        subTaskIds: [],
        tagIds: [],
        isDone: false,
        projectId: 'activeProject',
        dueWithTime: Date.now(),
      } as Partial<TaskCopy> as TaskCopy;
      // Map excludes archived task (simulating selectActiveTaskMap filtering archived projects)
      const activeTaskMap = new Map([[activeTask.id, activeTask]]);
      const result = selectTimelineTasks.projector([], activeTaskMap);

      expect(result.planned.length).toBe(1);
      expect(result.planned[0].id).toBe('active');
    });
  });

  describe('selectTodayTaskIds (virtual tag pattern - uses dueDay)', () => {
    it('should return empty array when no tasks have dueDay === today', () => {
      const tagState = fakeEntityStateFromArray([TODAY_TAG]);
      const taskState = fakeEntityStateFromArray([]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual([]);
    });

    it('should return tasks in stored order when all tasks have dueDay === today', () => {
      // TODAY_TAG membership is determined by dueDay, not tagIds
      const task1 = {
        id: 'task1',
        tagIds: [], // TODAY_TAG should NOT be in tagIds
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [], // TODAY_TAG should NOT be in tagIds
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagWithTasks = {
        ...TODAY_TAG,
        taskIds: ['task1', 'task2'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithTasks]);
      const taskState = fakeEntityStateFromArray([task1, task2]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['task1', 'task2']);
    });

    it('includes unfinished earlier-day plans without missed deadlines when enabled', () => {
      const earlierPlan = {
        id: 'earlierPlan',
        dueDay: yesterdayStr,
        isDone: false,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const missedDeadline = {
        id: 'missedDeadline',
        dueDay: yesterdayStr,
        deadlineDay: yesterdayStr,
        isDone: false,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const tagState = fakeEntityStateFromArray([TODAY_TAG]);
      const taskState = fakeEntityStateFromArray([earlierPlan, missedDeadline]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        true,
      );

      expect(result).toEqual(['earlierPlan']);
    });

    it('should filter out stale taskIds (tasks that no longer have dueDay === today)', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: '2000-01-01', // No longer today
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagWithStaleIds = {
        ...TODAY_TAG,
        taskIds: ['task1', 'task2'], // task2 is stale
      };

      const tagState = fakeEntityStateFromArray([todayTagWithStaleIds]);
      const taskState = fakeEntityStateFromArray([task1, task2]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['task1']);
    });

    it('should auto-add tasks with dueDay === today but not in stored order', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagMissingTask2 = {
        ...TODAY_TAG,
        taskIds: ['task1'], // task2 missing from order
      };

      const tagState = fakeEntityStateFromArray([todayTagMissingTask2]);
      const taskState = fakeEntityStateFromArray([task1, task2]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['task1', 'task2']);
    });

    it('should exclude subtasks when parent is also in TODAY', () => {
      const parentTask = {
        id: 'parent',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: ['subtask1'],
      } as Partial<TaskCopy> as TaskCopy;
      const subtask = {
        id: 'subtask1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagWithTasks = {
        ...TODAY_TAG,
        taskIds: ['parent', 'subtask1'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithTasks]);
      const taskState = fakeEntityStateFromArray([parentTask, subtask]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['parent']); // subtask excluded - shown nested under parent
    });

    it('should include subtasks as top-level when parent is NOT in TODAY', () => {
      const parentTask = {
        id: 'parent',
        tagIds: [],
        dueDay: null, // Parent not in TODAY
        subTaskIds: ['subtask1'],
      } as Partial<TaskCopy> as TaskCopy;
      const subtask = {
        id: 'subtask1',
        tagIds: [],
        dueDay: todayStr, // Subtask in TODAY
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagWithTasks = {
        ...TODAY_TAG,
        taskIds: ['subtask1'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithTasks]);
      const taskState = fakeEntityStateFromArray([parentTask, subtask]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['subtask1']); // subtask included as top-level item
    });

    it('should filter out deleted tasks (taskIds referencing non-existent tasks)', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      // task2 exists in TODAY_TAG.taskIds but not in taskState (deleted)
      const todayTagWithDeletedTask = {
        ...TODAY_TAG,
        taskIds: ['task1', 'deleted-task', 'also-deleted'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithDeletedTask]);
      const taskState = fakeEntityStateFromArray([task1]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['task1']); // deleted tasks filtered out
    });

    it('should filter out archived tasks with dueDay === today', () => {
      const activeTask = {
        id: 'active-task',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        // No 'archived' property - this is the active task
      } as Partial<TaskCopy> as TaskCopy;

      // In the app, archived tasks are stored in TimeTrackingState, not TaskState.
      // An archived task would not exist in the regular task entities.
      // This test verifies that if somehow an archived task ID is in TODAY_TAG.taskIds,
      // it gets filtered out because it doesn't exist in the active task state.
      const todayTagWithArchivedRef = {
        ...TODAY_TAG,
        taskIds: ['active-task', 'archived-task-id'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithArchivedRef]);
      // Only active task in state - archived-task-id doesn't exist
      const taskState = fakeEntityStateFromArray([activeTask]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['active-task']); // archived task ID filtered out
    });

    // Tests for dueWithTime fallback (issue #5841)
    it('should include task with dueWithTime for today but no dueDay (fallback)', () => {
      // Create a timestamp for today (e.g., 8:00 AM today)
      const today = new Date();
      today.setHours(8, 0, 0, 0);
      const todayTimestamp = today.getTime();

      const taskWithDueWithTimeOnly = {
        id: 'task1',
        tagIds: [],
        dueDay: undefined, // No dueDay set
        dueWithTime: todayTimestamp, // But has dueWithTime for today
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagEmpty = {
        ...TODAY_TAG,
        taskIds: [],
      };

      const tagState = fakeEntityStateFromArray([todayTagEmpty]);
      const taskState = fakeEntityStateFromArray([taskWithDueWithTimeOnly]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['task1']); // Should be included via dueWithTime fallback
    });

    it('should INCLUDE task with dueWithTime for today even when dueDay is set to different date (dueWithTime takes priority)', () => {
      // Create a timestamp for today (e.g., 8:00 AM today)
      const today = new Date();
      today.setHours(8, 0, 0, 0);
      const todayTimestamp = today.getTime();

      // This is a legacy data scenario - with mutual exclusivity, this shouldn't happen in new data
      const taskWithBothFields = {
        id: 'task1',
        tagIds: [],
        dueDay: '2000-01-01', // Legacy dueDay set to different date
        dueWithTime: todayTimestamp, // dueWithTime for today takes priority
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagEmpty = {
        ...TODAY_TAG,
        taskIds: [],
      };

      const tagState = fakeEntityStateFromArray([todayTagEmpty]);
      const taskState = fakeEntityStateFromArray([taskWithBothFields]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['task1']); // dueWithTime takes priority - task IS in today
    });

    it('should NOT include task with dueWithTime for tomorrow (no fallback)', () => {
      // Create a timestamp for tomorrow
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(8, 0, 0, 0);
      const tomorrowTimestamp = tomorrow.getTime();

      const taskWithDueWithTimeTomorrow = {
        id: 'task1',
        tagIds: [],
        dueDay: undefined,
        dueWithTime: tomorrowTimestamp, // dueWithTime is for tomorrow
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagEmpty = {
        ...TODAY_TAG,
        taskIds: [],
      };

      const tagState = fakeEntityStateFromArray([todayTagEmpty]);
      const taskState = fakeEntityStateFromArray([taskWithDueWithTimeTomorrow]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual([]); // Should NOT be included
    });

    it('should use dueWithTime when both are set for today (dueWithTime takes priority)', () => {
      // Create a timestamp for today
      const today = new Date();
      today.setHours(8, 0, 0, 0);
      const todayTimestamp = today.getTime();

      // This is a legacy data scenario - with mutual exclusivity, both wouldn't be set
      const taskWithBoth = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr, // dueDay is today (legacy)
        dueWithTime: todayTimestamp, // dueWithTime is also today - takes priority
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagEmpty = {
        ...TODAY_TAG,
        taskIds: [],
      };

      const tagState = fakeEntityStateFromArray([todayTagEmpty]);
      const taskState = fakeEntityStateFromArray([taskWithBoth]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['task1']); // Should be included via dueWithTime (no duplicates)
    });

    it('should handle mix of dueDay and dueWithTime fallback tasks', () => {
      // Create a timestamp for today (e.g., 8:00 AM today)
      const today = new Date();
      today.setHours(8, 0, 0, 0);
      const todayTimestamp = today.getTime();

      const taskWithDueDay = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const taskWithDueWithTimeOnly = {
        id: 'task2',
        tagIds: [],
        dueDay: undefined,
        dueWithTime: todayTimestamp,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagWithTask1 = {
        ...TODAY_TAG,
        taskIds: ['task1'], // Only task1 is in stored order
      };

      const tagState = fakeEntityStateFromArray([todayTagWithTask1]);
      const taskState = fakeEntityStateFromArray([
        taskWithDueDay,
        taskWithDueWithTimeOnly,
      ]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual(['task1', 'task2']); // Both included, task2 appended
    });

    // Test for dueWithTime priority pattern
    it('task with dueWithTime for today should be in today list even with stale dueDay', () => {
      // With mutual exclusivity pattern, dueWithTime takes priority over dueDay
      // This handles legacy data where both might be set inconsistently
      const today = new Date();
      today.setHours(8, 0, 0, 0);
      const todayTimestamp = today.getTime();

      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowStr = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;

      const taskWithConflictingState = {
        id: 'task1',
        tagIds: [],
        dueDay: tomorrowStr, // Legacy dueDay set to tomorrow
        dueWithTime: todayTimestamp, // But dueWithTime is for today - takes priority
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagEmpty = {
        ...TODAY_TAG,
        taskIds: [],
      };

      const tagState = fakeEntityStateFromArray([todayTagEmpty]);
      const taskState = fakeEntityStateFromArray([taskWithConflictingState]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      // dueWithTime takes priority - task IS in today (despite stale dueDay)
      expect(result).toEqual(['task1']);
    });

    it('task scheduled for tomorrow via dialog should NOT appear in today (mutual exclusivity)', () => {
      // This tests the mutual exclusivity pattern:
      // 1. Task starts in "today" list (dueDay = today)
      // 2. User schedules it for tomorrow via schedule dialog
      // 3. After scheduling: dueWithTime is set, dueDay is cleared (undefined)
      // 4. Task should NOT appear in today's list (dueWithTime is for tomorrow)

      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(9, 0, 0, 0);
      const tomorrowTimestamp = tomorrow.getTime();

      // Task that was scheduled for tomorrow - with mutual exclusivity, dueDay is undefined
      const taskScheduledForTomorrow = {
        id: 'task1',
        tagIds: [],
        dueDay: undefined, // Mutual exclusivity: dueDay cleared when dueWithTime is set
        dueWithTime: tomorrowTimestamp, // Scheduled for 9am tomorrow
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagEmpty = {
        ...TODAY_TAG,
        taskIds: [], // Task was removed from today tag when scheduled for future
      };

      const tagState = fakeEntityStateFromArray([todayTagEmpty]);
      const taskState = fakeEntityStateFromArray([taskScheduledForTomorrow]) as any;

      const result = selectTodayTaskIds.projector(
        tagState,
        taskState.entities,
        todayStr,
        0,
        false,
      );
      // Task should NOT appear in today (dueWithTime is for tomorrow)
      expect(result).toEqual([]);
    });

    // Tests for startOfNextDayDiff offset behavior
    describe('with startOfNextDayDiff offset', () => {
      const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
      const offsetTodayStr = '2026-02-15';

      it('should include task with dueWithTime at 2 AM Feb 16 when offset is 4h (2 AM - 4h = 10 PM Feb 15 = today)', () => {
        // 2 AM on Feb 16 local time
        const feb16_2am = new Date(2026, 1, 16, 2, 0, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_2am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagEmpty = { ...TODAY_TAG, taskIds: [] };
        const tagState = fakeEntityStateFromArray([todayTagEmpty]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTaskIds.projector(
          tagState,
          taskState.entities,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual(['task1']);
      });

      it('should NOT include task with dueWithTime at 5 AM Feb 16 when offset is 4h (5 AM - 4h = 1 AM Feb 16 != Feb 15)', () => {
        // 5 AM on Feb 16 local time
        const feb16_5am = new Date(2026, 1, 16, 5, 0, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_5am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagEmpty = { ...TODAY_TAG, taskIds: [] };
        const tagState = fakeEntityStateFromArray([todayTagEmpty]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTaskIds.projector(
          tagState,
          taskState.entities,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual([]);
      });

      it('should NOT include task with dueWithTime at 11 PM Feb 14 when offset is 4h (11 PM - 4h = 7 PM Feb 14 != Feb 15)', () => {
        // 11 PM on Feb 14 local time
        const feb14_11pm = new Date(2026, 1, 14, 23, 0, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb14_11pm,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagEmpty = { ...TODAY_TAG, taskIds: [] };
        const tagState = fakeEntityStateFromArray([todayTagEmpty]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTaskIds.projector(
          tagState,
          taskState.entities,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual([]);
      });

      it('should NOT include task with dueWithTime at exactly 4:00 AM Feb 16 when offset is 4h (4 AM - 4h = midnight Feb 16 != Feb 15)', () => {
        // Exactly 4:00 AM on Feb 16 local time
        // 4 AM - 4h offset = midnight Feb 16, which is Feb 16, NOT Feb 15
        const feb16_4am = new Date(2026, 1, 16, 4, 0, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_4am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagEmpty = { ...TODAY_TAG, taskIds: [] };
        const tagState = fakeEntityStateFromArray([todayTagEmpty]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTaskIds.projector(
          tagState,
          taskState.entities,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual([]);
      });

      it('should include task with dueWithTime at 3:59 AM Feb 16 when offset is 4h (3:59 AM - 4h = 11:59 PM Feb 15 = today)', () => {
        // 3:59 AM on Feb 16 local time
        // 3:59 AM - 4h offset = 11:59 PM Feb 15, which IS Feb 15 (today)
        const feb16_3_59am = new Date(2026, 1, 16, 3, 59, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_3_59am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagEmpty = { ...TODAY_TAG, taskIds: [] };
        const tagState = fakeEntityStateFromArray([todayTagEmpty]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTaskIds.projector(
          tagState,
          taskState.entities,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual(['task1']);
      });

      it('should still include task with dueDay matching todayStr regardless of offset', () => {
        // dueDay is a string comparison against todayStr, offset does not affect it
        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: offsetTodayStr, // Matches todayStr directly
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagEmpty = { ...TODAY_TAG, taskIds: [] };
        const tagState = fakeEntityStateFromArray([todayTagEmpty]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTaskIds.projector(
          tagState,
          taskState.entities,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual(['task1']);
      });

      it('should handle mix of dueDay and offset-adjusted dueWithTime tasks', () => {
        // Task via dueDay (string match)
        const taskDueDay = {
          id: 'task-dueday',
          tagIds: [],
          dueDay: offsetTodayStr,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // Task via dueWithTime at 1 AM Feb 16 (offset: 1 AM - 4h = 9 PM Feb 15 = today)
        const feb16_1am = new Date(2026, 1, 16, 1, 0, 0, 0).getTime();
        const taskDueWithTimeInRange = {
          id: 'task-offset-ok',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_1am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // Task via dueWithTime at 6 AM Feb 16 (offset: 6 AM - 4h = 2 AM Feb 16 != Feb 15)
        const feb16_6am = new Date(2026, 1, 16, 6, 0, 0, 0).getTime();
        const taskDueWithTimeOutOfRange = {
          id: 'task-offset-out',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_6am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagWithOrder = {
          ...TODAY_TAG,
          taskIds: ['task-dueday', 'task-offset-ok'],
        };
        const tagState = fakeEntityStateFromArray([todayTagWithOrder]);
        const taskState = fakeEntityStateFromArray([
          taskDueDay,
          taskDueWithTimeInRange,
          taskDueWithTimeOutOfRange,
        ]) as any;

        const result = selectTodayTaskIds.projector(
          tagState,
          taskState.entities,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        // task-offset-out excluded, the other two included in stored order
        expect(result).toEqual(['task-dueday', 'task-offset-ok']);
      });
    });
  });

  describe('selectUndoneTodayTaskIds', () => {
    it('should filter out done tasks', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        isDone: false,
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        isDone: true,
      } as Partial<TaskCopy> as TaskCopy;
      const task3 = {
        id: 'task3',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        isDone: false,
      } as Partial<TaskCopy> as TaskCopy;

      const taskState = fakeEntityStateFromArray([task1, task2, task3]) as any;

      // selectUndoneTodayTaskIds takes todayTaskIds and taskState
      const result = selectUndoneTodayTaskIds.projector(
        ['task1', 'task2', 'task3'],
        taskState,
      );
      expect(result).toEqual(['task1', 'task3']);
    });

    it('should return empty array when all tasks are done', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        isDone: true,
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        isDone: true,
      } as Partial<TaskCopy> as TaskCopy;

      const taskState = fakeEntityStateFromArray([task1, task2]) as any;

      const result = selectUndoneTodayTaskIds.projector(['task1', 'task2'], taskState);
      expect(result).toEqual([]);
    });

    it('should handle tasks that do not exist in taskState', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        isDone: false,
      } as Partial<TaskCopy> as TaskCopy;

      const taskState = fakeEntityStateFromArray([task1]) as any;

      // task2 doesn't exist in taskState (may have been deleted)
      const result = selectUndoneTodayTaskIds.projector(['task1', 'task2'], taskState);
      // task2 is filtered out because taskState.entities[task2]?.isDone is undefined (falsy but not false)
      expect(result).toEqual(['task1']);
    });
  });

  describe('selectTodayTagRepair (post-sync consistency check)', () => {
    it('should return null when TODAY_TAG.taskIds is consistent with tasks dueDay', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagConsistent = {
        ...TODAY_TAG,
        taskIds: ['task1', 'task2'],
      };

      const tagState = fakeEntityStateFromArray([todayTagConsistent]);
      const taskState = fakeEntityStateFromArray([task1, task2]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toBeNull();
    });

    describe('with tasks carried over from earlier days (deadline-only overdue)', () => {
      const task = (id: string, changes: Partial<TaskCopy>): TaskCopy =>
        ({ id, tagIds: [], subTaskIds: [], isDone: false, ...changes }) as TaskCopy;
      const taskState = fakeEntityStateFromArray([
        task('today', { dueDay: todayStr }),
        task('carriedOver', { dueDay: yesterdayStr }),
        task('finished', { dueDay: yesterdayStr, isDone: true }),
        task('missedDeadline', { dueDay: yesterdayStr, deadlineDay: yesterdayStr }),
      ]) as any;
      const repair = (
        taskIds: string[],
        isOverdueByDeadlineOnly: boolean,
      ): { needsRepair: boolean; repairedTaskIds: string[] } | null =>
        selectTodayTagRepair.projector(
          fakeEntityStateFromArray([{ ...TODAY_TAG, taskIds }]),
          taskState,
          todayStr,
          0,
          isOverdueByDeadlineOnly,
        );

      it('should keep the position the user gave them', () => {
        expect(repair(['carriedOver', 'today'], true)).toBeNull();
      });

      it('should keep the place of a finished one in case it is reopened', () => {
        expect(repair(['finished', 'today'], true)).toBeNull();
      });

      it('should not add them, so an older app version cannot start a write loop', () => {
        expect(repair(['today'], true)).toBeNull();
      });

      it('should tell which of them have no place in the stored order yet', () => {
        const idsWithoutOrder = (taskIds: string[]): string[] =>
          selectCarriedOverIdsWithoutOrder.projector(
            ['today', 'carriedOver'],
            fakeEntityStateFromArray([{ ...TODAY_TAG, taskIds }]),
            taskState.entities,
            todayStr,
            0,
          );

        expect(idsWithoutOrder([])).toEqual(['carriedOver']);
        expect(idsWithoutOrder(['carriedOver', 'today'])).toEqual([]);
      });

      it('should still remove them when the setting is off or their deadline passed', () => {
        const repaired = { needsRepair: true, repairedTaskIds: ['today'] };
        expect(repair(['carriedOver', 'today'], false)).toEqual(repaired);
        expect(repair(['missedDeadline', 'today'], true)).toEqual(repaired);
      });
    });

    it('should return null when TODAY_TAG does not exist', () => {
      // Create a tag state without TODAY_TAG by using a different tag
      const otherTag = { ...TODAY_TAG, id: 'OTHER_TAG', taskIds: [] };
      const tagState = fakeEntityStateFromArray([otherTag]);
      // Remove the TODAY tag from entities to simulate it not existing
      const tagStateWithoutToday = {
        ...tagState,
        entities: { OTHER_TAG: otherTag },
      };
      const taskState = fakeEntityStateFromArray([]) as any;

      const result = selectTodayTagRepair.projector(
        tagStateWithoutToday as any,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toBeNull();
    });

    it('should detect stale taskIds (tasks that no longer have dueDay === today)', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: '2000-01-01', // NOT today - should be removed
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagWithStaleIds = {
        ...TODAY_TAG,
        taskIds: ['task1', 'task2'], // task2 is stale
      };

      const tagState = fakeEntityStateFromArray([todayTagWithStaleIds]);
      const taskState = fakeEntityStateFromArray([task1, task2]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual({
        needsRepair: true,
        repairedTaskIds: ['task1'], // task2 removed
      });
    });

    it('should detect missing taskIds (tasks with dueDay === today not in taskIds)', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: todayStr, // Should be in today
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagMissingTask2 = {
        ...TODAY_TAG,
        taskIds: ['task1'], // task2 is missing
      };

      const tagState = fakeEntityStateFromArray([todayTagMissingTask2]);
      const taskState = fakeEntityStateFromArray([task1, task2]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual({
        needsRepair: true,
        repairedTaskIds: ['task1', 'task2'], // task2 added
      });
    });

    it('should handle both stale and missing taskIds', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: '2000-01-01', // NOT today - stale
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task3 = {
        id: 'task3',
        tagIds: [],
        dueDay: todayStr, // Should be in today - missing
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagWithIssues = {
        ...TODAY_TAG,
        taskIds: ['task2', 'task1'], // task2 is stale, task3 is missing
      };

      const tagState = fakeEntityStateFromArray([todayTagWithIssues]);
      const taskState = fakeEntityStateFromArray([task1, task2, task3]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual({
        needsRepair: true,
        repairedTaskIds: ['task1', 'task3'], // task2 removed, task3 added, order preserved for task1
      });
    });

    it('should preserve original order for valid tasks', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task2 = {
        id: 'task2',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;
      const task3 = {
        id: 'task3',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      // Original order: task3, task1 (task2 missing)
      const todayTagMissingOne = {
        ...TODAY_TAG,
        taskIds: ['task3', 'task1'],
      };

      const tagState = fakeEntityStateFromArray([todayTagMissingOne]);
      const taskState = fakeEntityStateFromArray([task1, task2, task3]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual({
        needsRepair: true,
        repairedTaskIds: ['task3', 'task1', 'task2'], // Preserve task3, task1 order; append task2
      });
    });

    it('should exclude subtasks whose parent IS in Today list', () => {
      const parentTask = {
        id: 'parent',
        tagIds: [],
        dueDay: todayStr, // Parent IS in Today
        subTaskIds: ['subtask1'],
      } as Partial<TaskCopy> as TaskCopy;
      const subtask = {
        id: 'subtask1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;

      // taskIds incorrectly includes subtask (should only have parent)
      const todayTagWithSubtask = {
        ...TODAY_TAG,
        taskIds: ['parent', 'subtask1'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithSubtask]);
      const taskState = fakeEntityStateFromArray([parentTask, subtask]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual({
        needsRepair: true,
        repairedTaskIds: ['parent'], // subtask removed - it will appear nested under parent
      });
    });

    it('should include subtasks whose parent is NOT in Today list', () => {
      const parentTask = {
        id: 'parent',
        tagIds: [],
        dueDay: '2000-01-01', // Parent is NOT in Today
        subTaskIds: ['subtask1'],
      } as Partial<TaskCopy> as TaskCopy;
      const subtask = {
        id: 'subtask1',
        tagIds: [],
        dueDay: todayStr, // Subtask IS in Today
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;

      // taskIds correctly includes subtask as top-level item
      const todayTagWithSubtaskAsTopLevel = {
        ...TODAY_TAG,
        taskIds: ['subtask1'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithSubtaskAsTopLevel]);
      const taskState = fakeEntityStateFromArray([parentTask, subtask]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      // No repair needed - subtask should be included because parent is not in Today
      expect(result).toBeNull();
    });

    it('should add missing subtasks whose parent is NOT in Today list', () => {
      const parentTask = {
        id: 'parent',
        tagIds: [],
        dueDay: '2000-01-01', // Parent is NOT in Today
        subTaskIds: ['subtask1'],
      } as Partial<TaskCopy> as TaskCopy;
      const subtask = {
        id: 'subtask1',
        tagIds: [],
        dueDay: todayStr, // Subtask IS in Today
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;
      const regularTask = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      // taskIds is missing the subtask
      const todayTagMissingSubtask = {
        ...TODAY_TAG,
        taskIds: ['task1'],
      };

      const tagState = fakeEntityStateFromArray([todayTagMissingSubtask]);
      const taskState = fakeEntityStateFromArray([
        parentTask,
        subtask,
        regularTask,
      ]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual({
        needsRepair: true,
        repairedTaskIds: ['task1', 'subtask1'], // subtask added because parent not in Today
      });
    });

    it('should return null when empty and consistent', () => {
      const todayTagEmpty = {
        ...TODAY_TAG,
        taskIds: [],
      };

      const tagState = fakeEntityStateFromArray([todayTagEmpty]);
      const taskState = fakeEntityStateFromArray([]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toBeNull();
    });

    it('should handle duplicate task IDs in storedTaskIds gracefully', () => {
      const task1 = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      // Duplicate IDs in taskIds
      const todayTagWithDuplicates = {
        ...TODAY_TAG,
        taskIds: ['task1', 'task1', 'task1'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithDuplicates]);
      const taskState = fakeEntityStateFromArray([task1]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      // All duplicates are valid (task1 has dueDay === today), so no repair needed
      // The repair logic filters by tasksForTodaySet.has(id), which returns true for all
      expect(result).toBeNull();
    });

    it('should handle task with parentId pointing to non-existent task', () => {
      // Subtask whose parent doesn't exist in taskState
      const orphanSubtask = {
        id: 'orphan-sub',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        parentId: 'non-existent-parent',
      } as Partial<TaskCopy> as TaskCopy;

      const todayTagWithOrphan = {
        ...TODAY_TAG,
        taskIds: ['orphan-sub'],
      };

      const tagState = fakeEntityStateFromArray([todayTagWithOrphan]);
      const taskState = fakeEntityStateFromArray([orphanSubtask]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      // Orphan subtask's parent is not in allTasksWithDueToday, so subtask IS valid
      expect(result).toBeNull();
    });

    it('should handle complex subtask hierarchy', () => {
      // Parent with dueDay today
      const parent = {
        id: 'parent',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: ['sub1'],
      } as Partial<TaskCopy> as TaskCopy;

      // Subtask of parent - should NOT be in today list (parent is)
      const sub1 = {
        id: 'sub1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;

      // Another parent without dueDay today
      const parent2 = {
        id: 'parent2',
        tagIds: [],
        dueDay: '2000-01-01',
        subTaskIds: ['sub2'],
      } as Partial<TaskCopy> as TaskCopy;

      // Subtask of parent2 - SHOULD be in today list (parent2 is not)
      const sub2 = {
        id: 'sub2',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        parentId: 'parent2',
      } as Partial<TaskCopy> as TaskCopy;

      const todayTag = {
        ...TODAY_TAG,
        taskIds: ['parent', 'sub2'], // Correct: parent and sub2 (whose parent is not today)
      };

      const tagState = fakeEntityStateFromArray([todayTag]);
      const taskState = fakeEntityStateFromArray([parent, sub1, parent2, sub2]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      // No repair needed - parent is valid, sub2 is valid (parent2 not in today)
      expect(result).toBeNull();
    });

    it('should detect when subtask incorrectly appears alongside its parent', () => {
      const parent = {
        id: 'parent',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: ['sub1'],
      } as Partial<TaskCopy> as TaskCopy;

      const sub1 = {
        id: 'sub1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;

      // Incorrectly includes sub1 alongside parent
      const todayTagIncorrect = {
        ...TODAY_TAG,
        taskIds: ['parent', 'sub1'],
      };

      const tagState = fakeEntityStateFromArray([todayTagIncorrect]);
      const taskState = fakeEntityStateFromArray([parent, sub1]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual({
        needsRepair: true,
        repairedTaskIds: ['parent'], // sub1 removed - it will appear nested under parent
      });
    });

    it('should preserve ordering for valid subtasks when repairing', () => {
      // Parent NOT in today
      const parent = {
        id: 'parent',
        tagIds: [],
        dueDay: '2000-01-01',
        subTaskIds: ['sub1', 'sub2'],
      } as Partial<TaskCopy> as TaskCopy;

      const sub1 = {
        id: 'sub1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;

      const sub2 = {
        id: 'sub2',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
        parentId: 'parent',
      } as Partial<TaskCopy> as TaskCopy;

      const regularTask = {
        id: 'task1',
        tagIds: [],
        dueDay: todayStr,
        subTaskIds: [],
      } as Partial<TaskCopy> as TaskCopy;

      // Order: sub2, task1 (sub1 is missing)
      const todayTag = {
        ...TODAY_TAG,
        taskIds: ['sub2', 'task1'],
      };

      const tagState = fakeEntityStateFromArray([todayTag]);
      const taskState = fakeEntityStateFromArray([
        parent,
        sub1,
        sub2,
        regularTask,
      ]) as any;

      const result = selectTodayTagRepair.projector(
        tagState,
        taskState,
        todayStr,
        0,
        false,
      );
      expect(result).toEqual({
        needsRepair: true,
        repairedTaskIds: ['sub2', 'task1', 'sub1'], // Preserve order, append missing sub1
      });
    });

    describe('with startOfNextDayDiff offset', () => {
      const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;
      const offsetTodayStr = '2026-02-15';

      it('should return null when task with offset-adjusted dueWithTime is consistent', () => {
        // 2 AM on Feb 16: with 4h offset, maps to Feb 15 (today)
        const feb16_2am = new Date(2026, 1, 16, 2, 0, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_2am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagConsistent = {
          ...TODAY_TAG,
          taskIds: ['task1'],
        };

        const tagState = fakeEntityStateFromArray([todayTagConsistent]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTagRepair.projector(
          tagState,
          taskState,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toBeNull();
      });

      it('should detect stale task when dueWithTime falls outside offset range', () => {
        // 5 AM on Feb 16: with 4h offset, maps to 1 AM Feb 16 != Feb 15
        const feb16_5am = new Date(2026, 1, 16, 5, 0, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_5am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // Stale: task1 is in storedTaskIds but its offset-adjusted time is NOT Feb 15
        const todayTagWithStale = {
          ...TODAY_TAG,
          taskIds: ['task1'],
        };

        const tagState = fakeEntityStateFromArray([todayTagWithStale]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTagRepair.projector(
          tagState,
          taskState,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual({
          needsRepair: true,
          repairedTaskIds: [],
        });
      });

      it('should detect missing task when dueWithTime falls within offset range', () => {
        // 1 AM on Feb 16: with 4h offset, maps to 9 PM Feb 15 = today
        const feb16_1am = new Date(2026, 1, 16, 1, 0, 0, 0).getTime();

        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_1am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // Missing: task1 belongs to today but is not in storedTaskIds
        const todayTagEmpty = {
          ...TODAY_TAG,
          taskIds: [],
        };

        const tagState = fakeEntityStateFromArray([todayTagEmpty]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTagRepair.projector(
          tagState,
          taskState,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual({
          needsRepair: true,
          repairedTaskIds: ['task1'],
        });
      });

      it('should correctly recognize dueDay task as belonging to today with non-zero offset', () => {
        // dueDay is compared as string against todayStr; offset does not affect it
        const task = {
          id: 'task1',
          tagIds: [],
          dueDay: offsetTodayStr,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        const todayTagConsistent = {
          ...TODAY_TAG,
          taskIds: ['task1'],
        };

        const tagState = fakeEntityStateFromArray([todayTagConsistent]);
        const taskState = fakeEntityStateFromArray([task]) as any;

        const result = selectTodayTagRepair.projector(
          tagState,
          taskState,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toBeNull();
      });

      it('should handle mixed dueDay and offset-adjusted dueWithTime tasks needing repair', () => {
        // dueDay task - belongs to today
        const taskDueDay = {
          id: 'task-dueday',
          tagIds: [],
          dueDay: offsetTodayStr,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // dueWithTime at 3 AM Feb 16 (3 AM - 4h = 11 PM Feb 15 = today)
        const feb16_3am = new Date(2026, 1, 16, 3, 0, 0, 0).getTime();
        const taskInRange = {
          id: 'task-in-range',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_3am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // dueWithTime at 6 AM Feb 16 (6 AM - 4h = 2 AM Feb 16 != Feb 15) - stale
        const feb16_6am = new Date(2026, 1, 16, 6, 0, 0, 0).getTime();
        const taskOutOfRange = {
          id: 'task-out-range',
          tagIds: [],
          dueDay: undefined,
          dueWithTime: feb16_6am,
          subTaskIds: [],
        } as Partial<TaskCopy> as TaskCopy;

        // Stored order has stale task-out-range, missing task-in-range
        const todayTag = {
          ...TODAY_TAG,
          taskIds: ['task-dueday', 'task-out-range'],
        };

        const tagState = fakeEntityStateFromArray([todayTag]);
        const taskState = fakeEntityStateFromArray([
          taskDueDay,
          taskInRange,
          taskOutOfRange,
        ]) as any;

        const result = selectTodayTagRepair.projector(
          tagState,
          taskState,
          offsetTodayStr,
          FOUR_HOURS_MS,
          false,
        );
        expect(result).toEqual({
          needsRepair: true,
          repairedTaskIds: ['task-dueday', 'task-in-range'],
        });
      });
    });
  });
});
