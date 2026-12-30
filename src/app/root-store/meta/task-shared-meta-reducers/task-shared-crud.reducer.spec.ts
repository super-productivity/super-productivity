/* eslint-disable @typescript-eslint/explicit-function-return-type,@typescript-eslint/naming-convention */
import { taskSharedCrudMetaReducer } from './task-shared-crud.reducer';
import { TaskSharedActions } from '../task-shared.actions';
import { RootState } from '../../root-state';
import { TASK_FEATURE_NAME } from '../../../features/tasks/store/task.reducer';
import { TAG_FEATURE_NAME } from '../../../features/tag/store/tag.reducer';
import { PROJECT_FEATURE_NAME } from '../../../features/project/store/project.reducer';
import { Task, TaskWithSubTasks } from '../../../features/tasks/task.model';
import { Tag } from '../../../features/tag/tag.model';
import { Project } from '../../../features/project/project.model';
import { WorkContextType } from '../../../features/work-context/work-context.model';
import { Action, ActionReducer } from '@ngrx/store';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { IN_PROGRESS_TAG } from '../../../features/tag/tag.const';
import { ActionType, Operation, OpType } from '../../../op-log/core/operation.types';
import { promotionWrites } from '../../../op-log/sync/conflict-disjoint-merge.util';
import { appStateFeatureKey } from '../../app-state/app-state.reducer';
import {
  createBaseState,
  createMockTag,
  createMockTask,
  createStateWithExistingTasks,
  expectProjectUpdate,
  expectStateUpdate,
  expectTagUpdate,
  expectTagUpdates,
  expectTaskEntityExists,
  expectTaskEntityNotExists,
  expectTaskUpdate,
  expectTaskUpdates,
} from './test-utils';
import {
  getWontDoChanges,
  isCompletedTask,
  isWontDoTask,
} from '../../../features/tasks/util/is-wont-do-task';

describe('taskSharedCrudMetaReducer', () => {
  let mockReducer: jasmine.Spy;
  let metaReducer: ActionReducer<any, Action>;
  let baseState: RootState;

  beforeEach(() => {
    mockReducer = jasmine.createSpy('reducer').and.callFake((state, action) => state);
    metaReducer = taskSharedCrudMetaReducer(mockReducer);
    baseState = createBaseState();
  });

  describe('addTask action for a repeat instance (#10812)', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const todayStr = getDbDateStr();
    const yesterday = new Date(Date.now() - DAY_MS);
    const yesterdayStr = getDbDateStr(yesterday);

    const createAddInstanceAction = (taskOverrides: Partial<Task> = {}) =>
      TaskSharedActions.addTask({
        task: createMockTask({
          id: 'rpt_today',
          repeatCfgId: 'cfg1',
          dueDay: todayStr,
          created: Date.now(),
          ...taskOverrides,
        }),
        workContextId: 'project1',
        workContextType: WorkContextType.PROJECT,
        isAddToBottom: false,
        isAddToBacklog: false,
      });

    it('takes the place of the previous instance in the project and tag lists', () => {
      const state = createStateWithExistingTasks(
        ['a', 'rpt_yesterday', 'b'],
        [],
        ['c', 'rpt_yesterday'],
      );
      state[TASK_FEATURE_NAME].entities.rpt_yesterday = {
        ...(state[TASK_FEATURE_NAME].entities.rpt_yesterday as Task),
        repeatCfgId: 'cfg1',
        dueDay: yesterdayStr,
        created: yesterday.getTime(),
        isDone: true,
      };
      const action = createAddInstanceAction();

      metaReducer(state, action);

      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', {
            taskIds: ['a', 'rpt_today', 'rpt_yesterday', 'b'],
          }),
          ...expectTagUpdate('tag1', { taskIds: ['c', 'rpt_today', 'rpt_yesterday'] }),
        },
        action,
        mockReducer,
        state,
      );
    });

    it('follows the most recently created instance when several are left', () => {
      const state = createStateWithExistingTasks(['rpt_old', 'a', 'rpt_yesterday', 'b']);
      for (const [id, created] of [
        ['rpt_old', yesterday.getTime() - DAY_MS],
        ['rpt_yesterday', yesterday.getTime()],
      ] as const) {
        state[TASK_FEATURE_NAME].entities[id] = {
          ...(state[TASK_FEATURE_NAME].entities[id] as Task),
          repeatCfgId: 'cfg1',
          created,
        };
      }
      const action = createAddInstanceAction();

      metaReducer(state, action);

      expectStateUpdate(
        expectProjectUpdate('project1', {
          taskIds: ['rpt_old', 'a', 'rpt_today', 'rpt_yesterday', 'b'],
        }),
        action,
        mockReducer,
        state,
      );
    });

    it('goes to the top as before when the previous instance is already archived', () => {
      // The archived instance is no longer in task state or any list
      const state = createStateWithExistingTasks(['a', 'b'], [], ['c'], ['d', 'e']);
      const action = createAddInstanceAction();

      metaReducer(state, action);

      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['rpt_today', 'a', 'b'] }),
          ...expectTagUpdates({
            tag1: { taskIds: ['rpt_today', 'c'] },
            TODAY: { taskIds: ['rpt_today', 'd', 'e'] },
          }),
        },
        action,
        mockReducer,
        state,
      );
    });

    it('goes to the top when the previous instance sits in the backlog, not the task list', () => {
      const state = createStateWithExistingTasks(['a', 'rpt_yesterday'], ['b']);
      state[TASK_FEATURE_NAME].entities.b = {
        ...(state[TASK_FEATURE_NAME].entities.b as Task),
        repeatCfgId: 'cfg1',
        created: yesterday.getTime(),
      };
      state[TASK_FEATURE_NAME].entities.rpt_yesterday = {
        ...(state[TASK_FEATURE_NAME].entities.rpt_yesterday as Task),
        repeatCfgId: 'cfg1',
        created: yesterday.getTime() - DAY_MS,
      };
      const action = createAddInstanceAction();

      metaReducer(state, action);

      // anchor 'b' is only in backlogTaskIds, so the main list falls back to the top
      expectStateUpdate(
        expectProjectUpdate('project1', { taskIds: ['rpt_today', 'a', 'rpt_yesterday'] }),
        action,
        mockReducer,
        state,
      );
    });
  });

  describe('addTask action', () => {
    const createAddTaskAction = (
      taskOverrides: Partial<Task> = {},
      actionOverrides = {},
    ) =>
      TaskSharedActions.addTask({
        task: createMockTask(taskOverrides),
        workContextId: 'project1',
        workContextType: WorkContextType.PROJECT,
        isAddToBottom: false,
        isAddToBacklog: false,
        ...actionOverrides,
      });

    it('should add task to project taskIds when not adding to backlog', () => {
      const action = createAddTaskAction();

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('task1'),
          ...expectProjectUpdate('project1', { taskIds: ['task1'] }),
          ...expectTagUpdate('tag1', { taskIds: ['task1'] }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should create task entity with correct properties', () => {
      const taskData = {
        id: 'task1',
        title: 'Test Task with Time',
        timeSpentOnDay: { '2023-12-06': 3600000 }, // 1 hour
        projectId: 'project1',
        tagIds: ['tag1'],
      };
      const action = createAddTaskAction(taskData);

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', {
            id: 'task1',
            title: 'Test Task with Time',
            timeSpent: 3600000, // Should be calculated from timeSpentOnDay
            projectId: 'project1',
            tagIds: ['tag1'],
          }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should create task entity with default values when minimal data provided', () => {
      const action = createAddTaskAction({ id: 'task1', title: 'Minimal Task' });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', {
            id: 'task1',
            title: 'Minimal Task',
            timeSpent: 0, // Should default to 0
            isDone: false, // Should use DEFAULT_TASK values
            subTaskIds: [],
          }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should add task to project backlogTaskIds when adding to backlog', () => {
      const action = createAddTaskAction({}, { isAddToBacklog: true });

      metaReducer(baseState, action);
      expectStateUpdate(
        expectProjectUpdate('project1', { backlogTaskIds: ['task1'] }),
        action,
        mockReducer,
        baseState,
      );
    });

    it('should add task to Today tag when due today', () => {
      const action = createAddTaskAction({ dueDay: getDbDateStr() });

      metaReducer(baseState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['task1'] },
          TODAY: { taskIds: ['task1'] },
        }),
        action,
        mockReducer,
        baseState,
      );
    });

    it('should add task to planner days when due in future', () => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowStr = getDbDateStr(tomorrow);

      const action = createAddTaskAction({ dueDay: tomorrowStr });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('task1'),
          ...expectTagUpdate('tag1', { taskIds: ['task1'] }),
          planner: jasmine.objectContaining({
            days: jasmine.objectContaining({
              [tomorrowStr]: ['task1'],
            }),
          }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    // #11263: REST clients often POST both dueDay and dueWithTime. dueWithTime
    // wins; the task must not also land in planner.days (that caused a second,
    // untimed block packed into free space next to the timed one).
    it('should not add a timed task to planner days when dueDay is also set (#11263)', () => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const tomorrowStr = getDbDateStr(tomorrow);
      const dueWithTime = new Date(tomorrow).setHours(16, 0, 0, 0);

      const action = createAddTaskAction({
        dueDay: tomorrowStr,
        dueWithTime: dueWithTime,
      });

      const result = metaReducer(baseState, action);
      const stored = result[TASK_FEATURE_NAME].entities['task1'] as Task;
      expect(stored.dueWithTime).toBe(dueWithTime);
      expect(stored.dueDay).toBeUndefined();
      expect(result.planner.days[tomorrowStr] ?? []).not.toContain('task1');
    });

    it('should honour startOfNextDayDiffMs for a timed task after midnight (#11263)', () => {
      const stateWithOffset = {
        ...baseState,
        [appStateFeatureKey]: {
          ...baseState[appStateFeatureKey],
          todayStr: '2024-06-15',
          startOfNextDayDiffMs: 4 * 60 * 60 * 1000,
        },
      };
      // 02:00 on the next calendar day still belongs to the logical day 2024-06-15
      const dueWithTime = new Date(2024, 5, 16, 2, 0, 0, 0).getTime();

      const result = metaReducer(
        stateWithOffset,
        createAddTaskAction({ dueWithTime, dueDay: undefined }),
      );

      expect(result[TAG_FEATURE_NAME].entities['TODAY']!.taskIds).toContain('task1');
    });

    it('should not add to Today or planner days when dueDay is today but dueWithTime is tomorrow (#11263)', () => {
      const stateToday = {
        ...baseState,
        [appStateFeatureKey]: {
          ...baseState[appStateFeatureKey],
          todayStr: '2024-06-15',
          startOfNextDayDiffMs: 0,
        },
      };
      const dueWithTime = new Date(2024, 5, 16, 16, 0, 0, 0).getTime();

      const result = metaReducer(
        stateToday,
        createAddTaskAction({ dueDay: '2024-06-15', dueWithTime }),
      );

      expect(result[TAG_FEATURE_NAME].entities['TODAY']!.taskIds).not.toContain('task1');
      expect(result.planner.days['2024-06-15'] ?? []).not.toContain('task1');
      expect(
        (result[TASK_FEATURE_NAME].entities['task1'] as Task).dueDay,
      ).toBeUndefined();
    });

    it('should not add task to planner days when due today (should go to TODAY tag instead)', () => {
      const today = getDbDateStr();
      const action = createAddTaskAction({ dueDay: today });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('task1'),
          ...expectTagUpdates({
            tag1: { taskIds: ['task1'] },
            TODAY: { taskIds: ['task1'] },
          }),
          planner: jasmine.objectContaining({
            days: {}, // Should remain empty
          }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should not add task to planner days when no dueDay is specified', () => {
      const action = createAddTaskAction({ dueDay: undefined });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('task1'),
          ...expectTagUpdate('tag1', { taskIds: ['task1'] }),
          planner: jasmine.objectContaining({
            days: {}, // Should remain empty
          }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should add task to bottom when isAddToBottom is true', () => {
      const testState = createStateWithExistingTasks(
        ['existing-task'],
        [],
        ['existing-task'],
      );
      const action = createAddTaskAction({}, { isAddToBottom: true });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['existing-task', 'task1'] }),
          ...expectTagUpdate('tag1', { taskIds: ['existing-task', 'task1'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should skip project update when task has no projectId', () => {
      const action = createAddTaskAction({ projectId: '' });

      metaReducer(baseState, action);
      expectStateUpdate(
        expectTagUpdate('tag1', { taskIds: ['task1'] }),
        action,
        mockReducer,
        baseState,
      );
    });

    it('should handle task with missing properties gracefully', () => {
      const action = createAddTaskAction(
        {
          id: 'minimal-task',
          title: 'Minimal',
          projectId: '',
          tagIds: [],
          // No timeSpentOnDay, etc.
        },
        { workContextId: '', workContextType: WorkContextType.PROJECT },
      );

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('minimal-task'),
          ...expectTaskUpdate('minimal-task', {
            timeSpent: 0, // Should default to 0
            projectId: '', // Should default to empty string
            title: 'Minimal',
          }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should add task to correct project list based on isEnableBacklog', () => {
      // Test with project that has backlog disabled
      const testState = createStateWithExistingTasks();
      const project1 = testState[PROJECT_FEATURE_NAME].entities.project1 as Project;
      testState[PROJECT_FEATURE_NAME].entities.project1 = {
        ...project1,
        isEnableBacklog: false,
      };

      const action = createAddTaskAction({}, { isAddToBacklog: true });

      metaReducer(testState, action);
      expectStateUpdate(
        // Should add to taskIds instead of backlogTaskIds when backlog is disabled
        expectProjectUpdate('project1', { taskIds: ['task1'] }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle non-existent project gracefully', () => {
      const action = createAddTaskAction({ projectId: 'non-existent-project' });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('task1'),
          // Project should not be updated since it doesn't exist
          [PROJECT_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining(baseState[PROJECT_FEATURE_NAME].entities),
          }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should handle non-existent tags gracefully', () => {
      const action = createAddTaskAction({ tagIds: ['non-existent-tag'] });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('task1'),
          // No tag updates should happen since the tag doesn't exist
          [TAG_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              tag1: jasmine.objectContaining({
                taskIds: [], // Should remain empty since task only has non-existent tag
              }),
            }),
          }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should not list an existing task in a second project', () => {
      const testState = createStateWithExistingTasks([], [], ['task1']);
      const movedState: RootState = {
        ...testState,
        [TASK_FEATURE_NAME]: {
          ...testState[TASK_FEATURE_NAME],
          ids: ['task1'],
          entities: { task1: createMockTask({ projectId: 'other-project' }) },
        },
      };
      const action = createAddTaskAction();

      metaReducer(movedState, action);
      expectStateUpdate(
        expectProjectUpdate('project1', { taskIds: [] }),
        action,
        mockReducer,
        movedState,
      );
    });

    it('should not duplicate task ID in project or tag taskIds when task already exists', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createAddTaskAction();

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['task1'] }),
          ...expectTagUpdate('tag1', { taskIds: ['task1'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });
  });

  describe('convertToMainTask action', () => {
    const createConvertAction = (
      taskOverrides: Partial<Task> = {},
      actionOverrides = {},
    ) => {
      // Create state with parent task that has tagIds for the sub-task to inherit
      const parentTask = createMockTask({
        id: 'parent-task',
        tagIds: ['tag1'],
        projectId: 'project1',
      });

      // Set up state with parent task
      const stateWithParent = {
        ...baseState,
        [TASK_FEATURE_NAME]: {
          ...baseState[TASK_FEATURE_NAME],
          entities: {
            ...baseState[TASK_FEATURE_NAME].entities,
            'parent-task': parentTask,
          },
          ids: [...baseState[TASK_FEATURE_NAME].ids, 'parent-task'],
        },
      };

      const action = TaskSharedActions.convertToMainTask({
        task: createMockTask({ parentId: 'parent-task', ...taskOverrides }),
        parentTagIds: ['tag1'],
        isPlanForToday: false,
        ...actionOverrides,
      });

      return { action, testState: stateWithParent };
    };

    it('should add task to project taskIds', () => {
      const { action, testState } = createConvertAction();

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['task1'] }),
          ...expectTagUpdate('tag1', { taskIds: ['task1'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should add task to Today tag when isPlanForToday is true', () => {
      const { action, testState } = createConvertAction({}, { isPlanForToday: true });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['task1'] },
          TODAY: { taskIds: ['task1'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('writes exactly the fields conflict resolution reads from the op', () => {
      const cases: [Partial<Task>, Record<string, unknown>][] = [
        [{}, {}],
        [{ tagIds: ['tag2'] }, {}],
        [{}, { isPlanForToday: true }],
        [{ dueDay: '2026-12-24', remindAt: 4 }, { isPlanForToday: true }],
        [{ dueWithTime: 5, remindAt: 4 }, { isPlanForToday: true }],
        [{}, { isPlanForToday: true, isDone: true, doneOn: 1500 }],
        [{ dueWithTime: 5 }, { isDone: true, doneOn: 1500 }],
        [{ isDone: true, doneOn: 5 }, { isDone: false }],
      ];
      for (const [taskOverrides, actionOverrides] of cases) {
        const { action, testState } = createConvertAction(taskOverrides, {
          today: '2026-12-23',
          modified: 1000,
          ...actionOverrides,
        });
        const before = action.task;
        const tasks = testState[TASK_FEATURE_NAME];
        metaReducer(
          {
            ...testState,
            [TASK_FEATURE_NAME]: {
              ...tasks,
              entities: { ...tasks.entities, [before.id]: before },
            },
          } as RootState,
          action,
        );
        const after = mockReducer.calls.mostRecent().args[0][TASK_FEATURE_NAME].entities[
          before.id
        ] as Task;
        const op = {
          actionType: ActionType.TASK_SHARED_CONVERT_TO_MAIN,
          opType: OpType.Update,
          entityType: 'TASK',
          entityId: before.id,
          payload: { actionPayload: { ...action }, entityChanges: [] },
        } as unknown as Operation;
        const writes = promotionWrites(op, before.id);
        expect(writes).toBeDefined();
        expect(after).toEqual({ ...before, ...writes, modified: 1000 } as Task);
      }
    });

    it('clears an older appointment when replaying an untimed promotion to Today', () => {
      const { action, testState } = createConvertAction(
        {},
        { isPlanForToday: true, today: '2026-12-23' },
      );
      const stored = { ...action.task, dueWithTime: 5, remindAt: 4 };
      const tasks = testState[TASK_FEATURE_NAME];
      const state = {
        ...testState,
        [TASK_FEATURE_NAME]: {
          ...tasks,
          entities: { ...tasks.entities, [stored.id]: stored },
        },
      };
      metaReducer(state, action);
      expectStateUpdate(
        expectTaskUpdate(stored.id, {
          dueDay: '2026-12-23',
          dueWithTime: undefined,
          remindAt: undefined,
        }),
        action,
        mockReducer,
        state,
      );
    });

    it('should keep own tags instead of inheriting the parent tags (#9651)', () => {
      const { action, testState: baseTestState } = createConvertAction({
        tagIds: ['tag2'],
      });
      const testState = {
        ...baseTestState,
        [TASK_FEATURE_NAME]: {
          ...baseTestState[TASK_FEATURE_NAME],
          entities: {
            ...baseTestState[TASK_FEATURE_NAME].entities,
            task1: action.task,
          },
          ids: [...baseTestState[TASK_FEATURE_NAME].ids, 'task1'],
        },
        [TAG_FEATURE_NAME]: {
          ...baseTestState[TAG_FEATURE_NAME],
          ids: [...(baseTestState[TAG_FEATURE_NAME].ids as string[]), 'tag2'],
          entities: {
            ...baseTestState[TAG_FEATURE_NAME].entities,
            tag2: createMockTag({ id: 'tag2', taskIds: ['task1'] }),
          },
        },
      };

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', { parentId: undefined, tagIds: ['tag2'] }),
          ...expectTagUpdates({
            tag1: { taskIds: [] },
            tag2: { taskIds: ['task1'] },
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should inherit the parent tags when the task has no own tags', () => {
      const { action, testState: baseTestState } = createConvertAction({ tagIds: [] });
      const testState = {
        ...baseTestState,
        [TASK_FEATURE_NAME]: {
          ...baseTestState[TASK_FEATURE_NAME],
          entities: {
            ...baseTestState[TASK_FEATURE_NAME].entities,
            task1: action.task,
          },
          ids: [...baseTestState[TASK_FEATURE_NAME].ids, 'task1'],
        },
      };

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', { parentId: undefined, tagIds: ['tag1'] }),
          ...expectTagUpdate('tag1', { taskIds: ['task1'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should use captured dates when replaying on a different day', () => {
      const capturedToday = '2024-06-14';
      const capturedTimestamp = new Date(2024, 5, 14, 12, 0, 0, 0).getTime();
      const { action, testState: baseTestState } = createConvertAction(
        {},
        {
          isPlanForToday: true,
          isDone: true,
          today: capturedToday,
          doneOn: capturedTimestamp,
          modified: capturedTimestamp,
        },
      );
      const testState = {
        ...baseTestState,
        [TASK_FEATURE_NAME]: {
          ...baseTestState[TASK_FEATURE_NAME],
          entities: {
            ...baseTestState[TASK_FEATURE_NAME].entities,
            task1: action.task,
          },
          ids: [...baseTestState[TASK_FEATURE_NAME].ids, 'task1'],
        },
        [appStateFeatureKey]: {
          ...baseTestState[appStateFeatureKey],
          todayStr: '2024-06-15',
        },
      };

      metaReducer(testState, action);

      expectStateUpdate(
        expectTaskUpdate('task1', {
          dueDay: capturedToday,
          doneOn: capturedTimestamp,
          modified: capturedTimestamp,
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should add task at the beginning of existing taskIds', () => {
      const { action, testState: baseTestState } = createConvertAction();

      // Combine with existing tasks state
      const testState = {
        ...baseTestState,
        [TASK_FEATURE_NAME]: {
          ...baseTestState[TASK_FEATURE_NAME],
          entities: {
            ...baseTestState[TASK_FEATURE_NAME].entities,
            'existing-task': createMockTask({ id: 'existing-task' }),
          },
          ids: [...baseTestState[TASK_FEATURE_NAME].ids, 'existing-task'],
        },
        [PROJECT_FEATURE_NAME]: {
          ...baseTestState[PROJECT_FEATURE_NAME],
          entities: {
            ...baseTestState[PROJECT_FEATURE_NAME].entities,
            project1: {
              ...baseTestState[PROJECT_FEATURE_NAME].entities.project1,
              taskIds: ['existing-task'],
            } as Project,
          },
        },
        [TAG_FEATURE_NAME]: {
          ...baseTestState[TAG_FEATURE_NAME],
          entities: {
            ...baseTestState[TAG_FEATURE_NAME].entities,
            tag1: {
              ...baseTestState[TAG_FEATURE_NAME].entities.tag1,
              taskIds: ['existing-task'],
            } as Tag,
          },
        },
      };

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['task1', 'existing-task'] }),
          ...expectTagUpdate('tag1', { taskIds: ['task1', 'existing-task'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should place a converted task after the drag anchor', () => {
      const { action, testState: baseTestState } = createConvertAction(
        {},
        { afterTaskId: 'existing-task' },
      );

      const testState = {
        ...baseTestState,
        [TASK_FEATURE_NAME]: {
          ...baseTestState[TASK_FEATURE_NAME],
          entities: {
            ...baseTestState[TASK_FEATURE_NAME].entities,
            'existing-task': createMockTask({ id: 'existing-task' }),
          },
          ids: [...baseTestState[TASK_FEATURE_NAME].ids, 'existing-task'],
        },
        [PROJECT_FEATURE_NAME]: {
          ...baseTestState[PROJECT_FEATURE_NAME],
          entities: {
            ...baseTestState[PROJECT_FEATURE_NAME].entities,
            project1: {
              ...baseTestState[PROJECT_FEATURE_NAME].entities.project1,
              taskIds: ['existing-task'],
            } as Project,
          },
        },
        [TAG_FEATURE_NAME]: {
          ...baseTestState[TAG_FEATURE_NAME],
          entities: {
            ...baseTestState[TAG_FEATURE_NAME].entities,
            tag1: {
              ...baseTestState[TAG_FEATURE_NAME].entities.tag1,
              taskIds: ['existing-task'],
            } as Tag,
          },
        },
      };

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['existing-task', 'task1'] }),
          ...expectTagUpdate('tag1', { taskIds: ['existing-task', 'task1'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should append a converted done task when dropped at the start of DONE', () => {
      const { action, testState: baseTestState } = createConvertAction(
        {},
        { afterTaskId: null, isDone: true },
      );

      const testState = {
        ...baseTestState,
        [TASK_FEATURE_NAME]: {
          ...baseTestState[TASK_FEATURE_NAME],
          entities: {
            ...baseTestState[TASK_FEATURE_NAME].entities,
            task1: action.task,
          },
          ids: [...baseTestState[TASK_FEATURE_NAME].ids, 'task1'],
        },
        [PROJECT_FEATURE_NAME]: {
          ...baseTestState[PROJECT_FEATURE_NAME],
          entities: {
            ...baseTestState[PROJECT_FEATURE_NAME].entities,
            project1: {
              ...baseTestState[PROJECT_FEATURE_NAME].entities.project1,
              taskIds: ['existing-task'],
            } as Project,
          },
        },
        [TAG_FEATURE_NAME]: {
          ...baseTestState[TAG_FEATURE_NAME],
          entities: {
            ...baseTestState[TAG_FEATURE_NAME].entities,
            tag1: {
              ...baseTestState[TAG_FEATURE_NAME].entities.tag1,
              taskIds: ['existing-task'],
            } as Tag,
          },
        },
      };

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['existing-task', 'task1'] }),
          ...expectTagUpdate('tag1', { taskIds: ['existing-task', 'task1'] }),
          ...expectTaskUpdate('task1', {
            isDone: true,
            doneOn: jasmine.any(Number) as unknown as number,
            dueDay: getDbDateStr(),
            dueWithTime: undefined,
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should not duplicate task ID in project or tag taskIds when task already exists', () => {
      const { action, testState: baseTestState } = createConvertAction();

      const testState = {
        ...baseTestState,
        [PROJECT_FEATURE_NAME]: {
          ...baseTestState[PROJECT_FEATURE_NAME],
          entities: {
            ...baseTestState[PROJECT_FEATURE_NAME].entities,
            project1: {
              ...baseTestState[PROJECT_FEATURE_NAME].entities.project1,
              taskIds: ['task1'],
            } as Project,
          },
        },
        [TAG_FEATURE_NAME]: {
          ...baseTestState[TAG_FEATURE_NAME],
          entities: {
            ...baseTestState[TAG_FEATURE_NAME].entities,
            tag1: {
              ...baseTestState[TAG_FEATURE_NAME].entities.tag1,
              taskIds: ['task1'],
            } as Tag,
          },
        },
      };

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['task1'] }),
          ...expectTagUpdate('tag1', { taskIds: ['task1'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    // Regression: a fresh client bulk-replaying SuperSync ops hit
    // "TypeError: r is not iterable" inside handleConvertToMainTask when the
    // captured op carried a malformed parentTagIds. Two shapes can produce
    // this — both must survive the reducer:
    //   (a) parentTagIds is missing AND parent.tagIds is missing
    //       — the original `??` chain handled this but only by accident.
    //   (b) parentTagIds is truthy but not an array (e.g. carried through
    //       as a number/object from a producer bug or legacy op payload)
    //       — `??` does NOT catch this, only Array.isArray does. This is
    //       the case the user actually hit during SuperSync replay.
    it('should not throw when parentTagIds is omitted and parent.tagIds is missing', () => {
      const parentTask = {
        ...createMockTask({ id: 'parent-task', projectId: 'project1' }),
        tagIds: undefined as unknown as string[],
      };
      const testState: RootState = {
        ...baseState,
        [TASK_FEATURE_NAME]: {
          ...baseState[TASK_FEATURE_NAME],
          entities: {
            ...baseState[TASK_FEATURE_NAME].entities,
            'parent-task': parentTask,
          },
          ids: [...baseState[TASK_FEATURE_NAME].ids, 'parent-task'],
        },
      };

      const action = TaskSharedActions.convertToMainTask({
        task: createMockTask({ id: 'task1', parentId: 'parent-task' }),
        isPlanForToday: false,
      });

      expect(() => metaReducer(testState, action)).not.toThrow();
    });

    it('should not throw when parentTagIds is truthy-but-non-array (legacy/corrupt op)', () => {
      const parentTask = createMockTask({
        id: 'parent-task',
        projectId: 'project1',
        tagIds: ['tag1'],
      });
      const testState: RootState = {
        ...baseState,
        [TASK_FEATURE_NAME]: {
          ...baseState[TASK_FEATURE_NAME],
          entities: {
            ...baseState[TASK_FEATURE_NAME].entities,
            'parent-task': parentTask,
          },
          ids: [...baseState[TASK_FEATURE_NAME].ids, 'parent-task'],
        },
      };

      const action = TaskSharedActions.convertToMainTask({
        task: createMockTask({ id: 'task1', parentId: 'parent-task' }),
        // Truthy non-array bypasses `??` — only Array.isArray catches it.
        parentTagIds: 0 as unknown as string[],
        isPlanForToday: false,
      });

      expect(() => metaReducer(testState, action)).not.toThrow();
    });
  });

  describe('convertToSubTask action', () => {
    const createConvertToSubTaskState = (
      taskOverrides: Partial<Task> = {},
      parentOverrides: Partial<Task> = {},
    ): RootState => {
      const task = createMockTask({
        id: 'task1',
        projectId: 'project1',
        tagIds: ['tag1'],
        subTaskIds: [],
        ...taskOverrides,
      });
      const parentTask = createMockTask({
        id: 'parent-task',
        projectId: 'project1',
        tagIds: ['tag1'],
        subTaskIds: [],
        ...parentOverrides,
      });

      return {
        ...baseState,
        [TASK_FEATURE_NAME]: {
          ...baseState[TASK_FEATURE_NAME],
          ids: ['parent-task', 'task1'],
          entities: {
            'parent-task': parentTask,
            task1: task,
          },
        },
        [PROJECT_FEATURE_NAME]: {
          ...baseState[PROJECT_FEATURE_NAME],
          entities: {
            ...baseState[PROJECT_FEATURE_NAME].entities,
            project1: {
              ...baseState[PROJECT_FEATURE_NAME].entities.project1,
              taskIds: ['parent-task', 'task1'],
              backlogTaskIds: ['task1'],
            } as Project,
          },
        },
        [TAG_FEATURE_NAME]: {
          ...baseState[TAG_FEATURE_NAME],
          entities: {
            ...baseState[TAG_FEATURE_NAME].entities,
            tag1: {
              ...baseState[TAG_FEATURE_NAME].entities.tag1,
              taskIds: ['parent-task', 'task1'],
            } as Tag,
            TODAY: {
              ...baseState[TAG_FEATURE_NAME].entities.TODAY,
              taskIds: ['task1'],
            } as Tag,
          },
        },
      };
    };

    const createConvertToSubTaskAction = (afterTaskId: string | null = null) =>
      TaskSharedActions.convertToSubTask({
        taskId: 'task1',
        targetParentId: 'parent-task',
        afterTaskId,
      });

    it('should move a main task under the target parent and keep its own tags', () => {
      const testState = createConvertToSubTaskState();
      const action = createConvertToSubTaskAction();

      metaReducer(testState, action);
      expectStateUpdate(
        expectTaskUpdates({
          task1: {
            parentId: 'parent-task',
            projectId: 'project1',
            tagIds: ['tag1'],
          },
          'parent-task': { subTaskIds: ['task1'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove converted task from project lists and TODAY ordering but keep own tag membership', () => {
      const testState = createConvertToSubTaskState();
      const action = createConvertToSubTaskAction();

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', {
            taskIds: ['parent-task'],
            backlogTaskIds: [],
          }),
          ...expectTagUpdates({
            tag1: { taskIds: ['parent-task', 'task1'] },
            TODAY: { taskIds: [] },
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should keep a tag the target parent does not have (#9651)', () => {
      const base = createConvertToSubTaskState({ tagIds: ['tag2'] });
      const testState = {
        ...base,
        [TAG_FEATURE_NAME]: {
          ...base[TAG_FEATURE_NAME],
          ids: [...(base[TAG_FEATURE_NAME].ids as string[]), 'tag2'],
          entities: {
            ...base[TAG_FEATURE_NAME].entities,
            tag1: {
              ...base[TAG_FEATURE_NAME].entities.tag1,
              taskIds: ['parent-task'],
            } as Tag,
            tag2: createMockTag({ id: 'tag2', taskIds: ['task1'] }),
          },
        },
      };
      const action = createConvertToSubTaskAction();

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', {
            parentId: 'parent-task',
            tagIds: ['tag2'],
          }),
          ...expectTagUpdates({
            tag2: { taskIds: ['task1'] },
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should clear dueDay and planner placement from a converted task', () => {
      const testState = {
        ...createConvertToSubTaskState({ dueDay: '2099-12-25' }),
        planner: {
          ...baseState.planner,
          days: {
            '2099-12-25': ['other-task', 'task1'],
          },
        },
      };
      const action = createConvertToSubTaskAction();

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', {
            parentId: 'parent-task',
            dueDay: undefined,
            tagIds: ['tag1'],
          }),
          ...expectTagUpdates({
            tag1: { taskIds: ['parent-task', 'task1'] },
            TODAY: { taskIds: [] },
          }),
          planner: jasmine.objectContaining({
            days: jasmine.objectContaining({
              '2099-12-25': ['other-task'],
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should place the converted task after the target anchor', () => {
      const existingSubTask = createMockTask({
        id: 'existing-sub',
        parentId: 'parent-task',
        tagIds: [],
      });
      const base = createConvertToSubTaskState({}, { subTaskIds: ['existing-sub'] });
      const testState = {
        ...base,
        [TASK_FEATURE_NAME]: {
          ...base[TASK_FEATURE_NAME],
          ids: ['parent-task', 'existing-sub', 'task1'],
          entities: {
            ...base[TASK_FEATURE_NAME].entities,
            'existing-sub': existingSubTask,
          },
        },
      };
      const action = createConvertToSubTaskAction('existing-sub');

      metaReducer(testState, action);
      expectStateUpdate(
        expectTaskUpdate('parent-task', { subTaskIds: ['existing-sub', 'task1'] }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should not convert a task that already has subtasks', () => {
      const testState = createConvertToSubTaskState({ subTaskIds: ['child-task'] });
      const action = createConvertToSubTaskAction();

      metaReducer(testState, action);
      expect(mockReducer).toHaveBeenCalledWith(testState, action);
    });

    it('should not convert scheduled, repeating, or issue-linked tasks', () => {
      const blockedCases: Partial<Task>[] = [
        { dueWithTime: 4070908800000 },
        { reminderId: 'reminder1' },
        { remindAt: 4070908800000 },
        { repeatCfgId: 'repeat1' },
        { issueId: 'ISSUE-1' },
        { issueProviderId: 'github' },
        { issueType: 'GITHUB' as Task['issueType'] },
      ];

      blockedCases.forEach((taskOverrides) => {
        const testState = createConvertToSubTaskState(taskOverrides);
        const action = createConvertToSubTaskAction();

        metaReducer(testState, action);
        expect(mockReducer).toHaveBeenCalledWith(testState, action);
        mockReducer.calls.reset();
      });
    });

    it('should not convert under a target parent that is itself a subtask', () => {
      // Nesting under a subtask would create a third level the UI cannot render
      // (orphaning the task) and leave the grandparent's time aggregation stale.
      const testState = createConvertToSubTaskState({}, { parentId: 'grandparent' });
      const action = createConvertToSubTaskAction();

      metaReducer(testState, action);
      expect(mockReducer).toHaveBeenCalledWith(testState, action);
    });

    it('should not convert a task onto itself', () => {
      const testState = createConvertToSubTaskState();
      const action = TaskSharedActions.convertToSubTask({
        taskId: 'task1',
        targetParentId: 'task1',
        afterTaskId: null,
      });

      metaReducer(testState, action);
      expect(mockReducer).toHaveBeenCalledWith(testState, action);
    });
  });

  describe('deleteTask action', () => {
    const createDeleteAction = (taskOverrides: Partial<TaskWithSubTasks> = {}) =>
      TaskSharedActions.deleteTask({
        task: {
          ...createMockTask(),
          subTasks: [],
          ...taskOverrides,
        } as TaskWithSubTasks,
      });

    it('transfers the last child’s time only if the delete did not record siblings', () => {
      const time = {
        timeSpentOnDay: { '2026-09-08': 50 },
        timeSpent: 50,
        timeEstimate: 80,
      };
      const child = {
        ...createMockTask({ id: 'child', parentId: 'parent', ...time }),
        subTasks: [],
      };
      const parent = createMockTask({ id: 'parent', subTaskIds: ['child'], ...time });
      const state = createStateWithExistingTasks(['parent'], [], [], []);
      state[TASK_FEATURE_NAME] = {
        ...state[TASK_FEATURE_NAME],
        ids: ['parent', 'child'],
        entities: { parent, child },
      };

      const replay = (
        action: ReturnType<typeof TaskSharedActions.deleteTask>,
      ): Task | undefined => {
        metaReducer(state, action);
        const result = mockReducer.calls.mostRecent().args[0] as RootState;
        return result[TASK_FEATURE_NAME].entities['parent'];
      };
      expect(replay(TaskSharedActions.deleteTask({ task: child }))).toEqual(
        jasmine.objectContaining({ subTaskIds: [], ...time }),
      );
      expect(
        replay(TaskSharedActions.deleteTask({ task: child, hadSiblings: true })),
      ).toEqual(
        jasmine.objectContaining({
          subTaskIds: [],
          timeSpentOnDay: {},
          timeSpent: 0,
          timeEstimate: 0,
        }),
      );
    });

    it('should remove task from project taskIds and backlogTaskIds', () => {
      const testState = createStateWithExistingTasks(
        ['task1', 'other-task'],
        ['task1', 'backlog-task'],
        ['task1', 'other-task'],
        ['task1', 'today-task'],
      );
      const action = createDeleteAction();

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityNotExists('task1', baseState),
          ...expectProjectUpdate('project1', {
            taskIds: ['other-task'],
            backlogTaskIds: ['backlog-task'],
          }),
          ...expectTagUpdates({
            tag1: { taskIds: ['other-task'] },
            TODAY: { taskIds: ['today-task'] },
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove the task from a project other than the payload`s (#11685)', () => {
      // The receiving client still lists the task in the project it left:
      // the payload names the project the deleting client held it in.
      const testState = createStateWithExistingTasks(['task1', 'other-task'], [], [], []);
      const action = createDeleteAction({ projectId: 'project-elsewhere' });

      metaReducer(testState, action);
      expectStateUpdate(
        expectProjectUpdate('project1', { taskIds: ['other-task'] }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should delete task entity and handle subtasks', () => {
      const testState = createStateWithExistingTasks(
        ['task1', 'subtask1', 'other-task'],
        [],
        ['task1', 'subtask1', 'other-task'],
        [],
      );
      const action = createDeleteAction({
        id: 'task1',
        subTaskIds: ['subtask1'],
        subTasks: [{ id: 'subtask1', tagIds: ['tag1'] } as Task],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityNotExists('task1', baseState),
          ...expectTagUpdate('tag1', { taskIds: ['other-task'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should delete task entity even when not in any project or tag', () => {
      const testState = createStateWithExistingTasks(['task1'], [], [], []);
      const action = createDeleteAction({ projectId: '', tagIds: [] });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityNotExists('task1', baseState),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should dismiss a deleted iCal event from future auto-imports', () => {
      const testState = createStateWithExistingTasks(['task1'], [], [], []);
      const action = createDeleteAction({
        issueType: 'ICAL',
        issueProviderId: 'calendar-provider',
        issueId: 'calendar-event',
      });

      metaReducer(testState, action);

      const updatedState = mockReducer.calls.mostRecent().args[0];
      const taskState = updatedState[TASK_FEATURE_NAME] as unknown as {
        dismissedCalendarAutoImportEventIdsByProvider?: Record<string, string[]>;
      };
      expect(taskState.dismissedCalendarAutoImportEventIdsByProvider).toEqual({
        'calendar-provider': ['calendar-event'],
      });
    });

    it('should handle task with subtasks removal from tags', () => {
      const testState = createStateWithExistingTasks(
        [],
        [],
        ['task1', 'subtask1', 'other-task'],
        ['task1', 'subtask1', 'today-task'],
      );
      const action = createDeleteAction({
        projectId: '',
        subTaskIds: ['subtask1'],
        subTasks: [{ id: 'subtask1', tagIds: ['tag1'] } as Task],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['other-task'] },
          TODAY: { taskIds: ['today-task'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove task from tags in state even when payload tagIds are stale (sync scenario)', () => {
      // Scenario: During sync, an LWW Update recreated a task and added it to tag1 and TODAY,
      // but the deleteTask payload (from the originating client) has empty tagIds because
      // the task had no tags when it was deleted there.
      const testState = createStateWithExistingTasks(
        [],
        [],
        ['task1', 'other-task'],
        ['task1', 'today-task'],
      );

      // Payload has EMPTY tagIds — simulating a stale payload from the originating client
      const action = createDeleteAction({
        tagIds: [],
        projectId: '',
      });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['other-task'] },
          TODAY: { taskIds: ['today-task'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove task from extra tags not in payload (sync divergence)', () => {
      // Scenario: Payload says task is in tag1, but state also has it in a second tag.
      // The second tag association was created by an LWW Update on this client.
      const tag2 = createMockTag({ id: 'tag2', title: 'Extra Tag', taskIds: ['task1'] });
      const testState = createStateWithExistingTasks([], [], ['task1', 'other-task'], []);
      // Add tag2 which also contains task1 in its taskIds
      (testState[TAG_FEATURE_NAME].ids as string[]).push('tag2');
      testState[TAG_FEATURE_NAME].entities['tag2'] = tag2;

      // Payload only knows about tag1, not tag2
      const action = createDeleteAction({
        tagIds: ['tag1'],
        projectId: '',
      });

      metaReducer(testState, action);

      // Verify task1 is removed from BOTH tags, even though payload only listed tag1
      const updatedState = mockReducer.calls.mostRecent().args[0];
      expect(updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds).toEqual([
        'other-task',
      ]);
      expect(updatedState[TAG_FEATURE_NAME].entities.tag2.taskIds).toEqual([]);
    });
  });

  describe('deleteTasks action', () => {
    it('should remove multiple task IDs from all tags', () => {
      const testState = createStateWithExistingTasks(
        [],
        [],
        ['task1', 'task2', 'other-task'],
        ['task1', 'task3', 'today-task'],
      );
      const action = TaskSharedActions.deleteTasks({
        taskIds: ['task1', 'task2', 'task3'],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['other-task'] },
          TODAY: { taskIds: ['today-task'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove task entities and handle currentTaskId', () => {
      const testState = createStateWithExistingTasks(
        ['task1', 'task2', 'other-task'],
        [],
        ['task1', 'task2', 'other-task'],
        [],
      );
      testState[TASK_FEATURE_NAME].currentTaskId = 'task1';

      const action = TaskSharedActions.deleteTasks({
        taskIds: ['task1', 'task2'],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityNotExists('task1', baseState),
          ...expectTaskEntityNotExists('task2', baseState),
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            currentTaskId: null, // Should be reset when current task is deleted
            entities: jasmine.objectContaining({
              'other-task': jasmine.anything(),
            }),
            ids: ['other-task'],
          }),
          ...expectTagUpdate('tag1', { taskIds: ['other-task'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove a deleted subtask id from its parent subTaskIds and recalc its times', () => {
      const testState = createStateWithExistingTasks(['parent1'], [], [], []);
      const parent = createMockTask({
        id: 'parent1',
        projectId: 'project1',
        subTaskIds: ['sub1', 'sub2'],
        timeSpentOnDay: { '2026-09-08': 150 },
        timeSpent: 150,
        timeEstimate: 90,
      });
      const sub1 = createMockTask({
        id: 'sub1',
        projectId: 'project1',
        parentId: 'parent1',
        timeSpentOnDay: { '2026-09-08': 100 },
        timeSpent: 100,
        timeEstimate: 60,
      });
      const sub2 = createMockTask({
        id: 'sub2',
        projectId: 'project1',
        parentId: 'parent1',
        timeSpentOnDay: { '2026-09-08': 50 },
        timeSpent: 50,
        timeEstimate: 80,
      });
      testState[TASK_FEATURE_NAME] = {
        ...testState[TASK_FEATURE_NAME],
        ids: ['parent1', 'sub1', 'sub2'],
        entities: { parent1: parent, sub1, sub2 },
      };

      const action = TaskSharedActions.deleteTasks({ taskIds: ['sub1'] });
      metaReducer(testState, action);

      const resultState = mockReducer.calls.mostRecent().args[0] as RootState;
      expect(resultState[TASK_FEATURE_NAME].entities['sub1']).toBeUndefined();
      expect(resultState[TASK_FEATURE_NAME].entities['sub2']).toBeDefined();
      const resultParent = resultState[TASK_FEATURE_NAME].entities['parent1'];
      expect(resultParent?.subTaskIds).toEqual(['sub2']);
      expect(resultParent?.timeSpent).toBe(50);
      expect(resultParent?.timeSpentOnDay).toEqual({ '2026-09-08': 50 });
      // time left of the remaining subtask: 80 - 50
      expect(resultParent?.timeEstimate).toBe(30);
    });

    it('should match the singular delete path when a parent loses every subtask', () => {
      const makeState = (): RootState => {
        const s = createStateWithExistingTasks(['parent1'], [], [], []);
        s[TASK_FEATURE_NAME] = {
          ...s[TASK_FEATURE_NAME],
          ids: ['parent1', 'sub1', 'sub2'],
          entities: {
            parent1: createMockTask({
              id: 'parent1',
              projectId: 'project1',
              subTaskIds: ['sub1', 'sub2'],
              timeSpentOnDay: { '2026-09-08': 150 },
              timeSpent: 150,
              timeEstimate: 140,
            }),
            sub1: createMockTask({
              id: 'sub1',
              projectId: 'project1',
              parentId: 'parent1',
              timeSpentOnDay: { '2026-09-08': 100 },
              timeSpent: 100,
              timeEstimate: 60,
            }),
            sub2: createMockTask({
              id: 'sub2',
              projectId: 'project1',
              parentId: 'parent1',
              timeSpentOnDay: { '2026-09-08': 50 },
              timeSpent: 50,
              timeEstimate: 80,
            }),
          },
        };
        return s;
      };
      const parentAfter = (): Task | undefined =>
        (mockReducer.calls.mostRecent().args[0] as RootState)[TASK_FEATURE_NAME].entities[
          'parent1'
        ] as Task | undefined;

      metaReducer(
        makeState(),
        TaskSharedActions.deleteTasks({ taskIds: ['sub1', 'sub2'] }),
      );
      const bulkParent = parentAfter();

      // Two subtasks on purpose: with only one there is no intermediate
      // recalculation, so both orderings agree and the test cannot discriminate.
      // Deleting them one at a time is the behaviour the bulk path must match.
      let sequentialState = makeState();
      for (const id of ['sub1', 'sub2']) {
        const subTask = sequentialState[TASK_FEATURE_NAME].entities[id] as Task;
        metaReducer(
          sequentialState,
          TaskSharedActions.deleteTask({
            task: { ...subTask, subTasks: [] } as unknown as TaskWithSubTasks,
          }),
        );
        sequentialState = mockReducer.calls.mostRecent().args[0] as RootState;
      }
      const sequentialParent = sequentialState[TASK_FEATURE_NAME].entities['parent1'] as
        | Task
        | undefined;

      expect(bulkParent?.subTaskIds).toEqual([]);
      // Recalculating from the emptied subTaskIds instead would zero all three.
      expect(bulkParent?.timeSpent).toBe(50);
      expect(bulkParent?.timeSpentOnDay).toEqual({ '2026-09-08': 50 });
      expect(bulkParent?.timeEstimate).toBe(80);
      expect(bulkParent).toEqual(sequentialParent);
    });

    it('should inherit the last-listed subtask times when all subtasks go at once', () => {
      const testState = createStateWithExistingTasks(['parent1'], [], [], []);
      const parent = createMockTask({
        id: 'parent1',
        projectId: 'project1',
        subTaskIds: ['sub1', 'sub2'],
        timeSpentOnDay: { '2026-09-08': 150 },
        timeSpent: 150,
        timeEstimate: 140,
      });
      const sub1 = createMockTask({
        id: 'sub1',
        projectId: 'project1',
        parentId: 'parent1',
        timeSpentOnDay: { '2026-09-08': 100 },
        timeSpent: 100,
        timeEstimate: 60,
      });
      const sub2 = createMockTask({
        id: 'sub2',
        projectId: 'project1',
        parentId: 'parent1',
        timeSpentOnDay: { '2026-09-08': 50 },
        timeSpent: 50,
        timeEstimate: 80,
      });
      testState[TASK_FEATURE_NAME] = {
        ...testState[TASK_FEATURE_NAME],
        ids: ['parent1', 'sub1', 'sub2'],
        entities: { parent1: parent, sub1, sub2 },
      };

      // Deliberately reversed against subTaskIds order: the outcome must follow
      // the parent's list order, not the payload order, so every client replays
      // the same state.
      const action = TaskSharedActions.deleteTasks({ taskIds: ['sub2', 'sub1'] });
      metaReducer(testState, action);

      const resultParent = (mockReducer.calls.mostRecent().args[0] as RootState)[
        TASK_FEATURE_NAME
      ].entities['parent1'];
      expect(resultParent?.subTaskIds).toEqual([]);
      expect(resultParent?.timeSpentOnDay).toEqual({ '2026-09-08': 50 });
      expect(resultParent?.timeSpent).toBe(50);
      expect(resultParent?.timeEstimate).toBe(80);
    });

    // A concurrent delete of the sibling can leave the receiver's parent with
    // only this subtask, so its "last" here is not the last where it was deleted.
    it('transfers the last subtask’s time only if the delete did not record the parent as kept', () => {
      const time = {
        timeSpentOnDay: { '2026-09-08': 50 },
        timeSpent: 50,
        timeEstimate: 80,
      };
      const testState = createStateWithExistingTasks(['parent1'], [], [], []);
      const parent = createMockTask({
        id: 'parent1',
        projectId: 'project1',
        subTaskIds: ['sub1'],
        ...time,
      });
      const sub1 = createMockTask({
        id: 'sub1',
        projectId: 'project1',
        parentId: 'parent1',
        ...time,
      });
      testState[TASK_FEATURE_NAME] = {
        ...testState[TASK_FEATURE_NAME],
        ids: ['parent1', 'sub1'],
        entities: { parent1: parent, sub1 },
      };
      const replay = (
        action: ReturnType<typeof TaskSharedActions.deleteTasks>,
      ): Task | undefined => {
        metaReducer(testState, action);
        return (mockReducer.calls.mostRecent().args[0] as RootState)[TASK_FEATURE_NAME]
          .entities['parent1'];
      };

      expect(replay(TaskSharedActions.deleteTasks({ taskIds: ['sub1'] }))).toEqual(
        jasmine.objectContaining({ subTaskIds: [], ...time }),
      );
      expect(
        replay(
          TaskSharedActions.deleteTasks({
            taskIds: ['sub1'],
            parentIdsKeepingSubTasks: ['parent1'],
          }),
        ),
      ).toEqual(
        jasmine.objectContaining({
          subTaskIds: [],
          timeSpentOnDay: {},
          timeSpent: 0,
          timeEstimate: 0,
        }),
      );
    });

    it('should not touch a parent that is deleted in the same action', () => {
      const testState = createStateWithExistingTasks(['parent1'], [], [], []);
      const parent = createMockTask({
        id: 'parent1',
        projectId: 'project1',
        subTaskIds: ['sub1'],
      });
      const sub1 = createMockTask({
        id: 'sub1',
        projectId: 'project1',
        parentId: 'parent1',
      });
      testState[TASK_FEATURE_NAME] = {
        ...testState[TASK_FEATURE_NAME],
        ids: ['parent1', 'sub1'],
        entities: { parent1: parent, sub1 },
      };

      const action = TaskSharedActions.deleteTasks({ taskIds: ['sub1', 'parent1'] });
      metaReducer(testState, action);

      const resultState = mockReducer.calls.mostRecent().args[0] as RootState;
      expect(resultState[TASK_FEATURE_NAME].entities['parent1']).toBeUndefined();
      expect(resultState[TASK_FEATURE_NAME].entities['sub1']).toBeUndefined();
      expect(resultState[TASK_FEATURE_NAME].ids).toEqual([]);
    });

    it('should clear currentTaskId when the tracked subtask goes with its deleted parent', () => {
      const testState = createStateWithExistingTasks(['parent1'], [], [], []);
      const parent = createMockTask({
        id: 'parent1',
        projectId: 'project1',
        subTaskIds: ['sub1'],
      });
      const sub1 = createMockTask({
        id: 'sub1',
        projectId: 'project1',
        parentId: 'parent1',
      });
      testState[TASK_FEATURE_NAME] = {
        ...testState[TASK_FEATURE_NAME],
        ids: ['parent1', 'sub1'],
        entities: { parent1: parent, sub1 },
        currentTaskId: 'sub1',
      };

      const action = TaskSharedActions.deleteTasks({ taskIds: ['parent1'] });
      metaReducer(testState, action);

      const resultState = mockReducer.calls.mostRecent().args[0] as RootState;
      expect(resultState[TASK_FEATURE_NAME].currentTaskId).toBeNull();
    });

    it('should carry and apply iCal dismissals for deterministic remote replay', () => {
      const calendarTask = createMockTask({
        id: 'task1',
        issueType: 'ICAL',
        issueProviderId: 'calendar-provider',
        issueId: 'calendar-event',
      });
      const action = TaskSharedActions.deleteTasks({
        taskIds: ['task1'],
        tasks: [calendarTask],
      });

      expect(
        (
          action as unknown as {
            calendarAutoImportDismissals?: {
              issueProviderId: string;
              issueId: string;
            }[];
          }
        ).calendarAutoImportDismissals,
      ).toEqual([{ issueProviderId: 'calendar-provider', issueId: 'calendar-event' }]);

      const remoteAction = {
        type: action.type,
        taskIds: action.taskIds,
        calendarAutoImportDismissals: action.calendarAutoImportDismissals,
        meta: action.meta,
      };
      metaReducer(createBaseState(), remoteAction);
      const updatedState = mockReducer.calls.mostRecent().args[0];
      const taskState = updatedState[TASK_FEATURE_NAME] as unknown as {
        dismissedCalendarAutoImportEventIdsByProvider?: Record<string, string[]>;
      };
      expect(taskState.dismissedCalendarAutoImportEventIdsByProvider).toEqual({
        'calendar-provider': ['calendar-event'],
      });
    });

    it('should ignore malformed calendar dismissal markers during remote replay', () => {
      const action = {
        ...TaskSharedActions.deleteTasks({ taskIds: ['missing-task'] }),
        calendarAutoImportDismissals: [
          null,
          { issueProviderId: 'calendar-provider' },
          { issueProviderId: 123, issueId: 'calendar-event' },
        ],
      } as unknown as Action;

      expect(() => metaReducer(createBaseState(), action)).not.toThrow();
    });

    it('should preserve currentTaskId when not in deleted tasks', () => {
      const testState = createStateWithExistingTasks(
        ['task1', 'task2', 'current-task'],
        [],
        ['task1', 'task2', 'current-task'],
        [],
      );
      testState[TASK_FEATURE_NAME].currentTaskId = 'current-task';

      const action = TaskSharedActions.deleteTasks({
        taskIds: ['task1', 'task2'],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            currentTaskId: 'current-task', // Should be preserved
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle tasks with subtasks', () => {
      const testState = createStateWithExistingTasks(
        ['task1', 'subtask1', 'other-task'],
        [],
        ['task1', 'other-task'], // subtask1 should not be in tags directly
        [],
      );

      // Setup parent-child relationship
      const task1 = testState[TASK_FEATURE_NAME].entities.task1 as Task;
      const subtask1 = testState[TASK_FEATURE_NAME].entities.subtask1 as Task;
      testState[TASK_FEATURE_NAME].entities.task1 = {
        ...task1,
        subTaskIds: ['subtask1'],
      };
      testState[TASK_FEATURE_NAME].entities.subtask1 = {
        ...subtask1,
        parentId: 'task1',
        tagIds: [], // Subtasks typically don't have tags
      };

      const action = TaskSharedActions.deleteTasks({
        taskIds: ['task1'], // Only deleting parent, but should include subtasks
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTagUpdate('tag1', { taskIds: ['other-task'] }),
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            ids: ['other-task'], // Only other-task should remain
            entities: jasmine.objectContaining({
              'other-task': jasmine.anything(),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle empty taskIds array', () => {
      const action = TaskSharedActions.deleteTasks({ taskIds: [] });

      metaReducer(baseState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: [] },
          TODAY: { taskIds: [] },
        }),
        action,
        mockReducer,
        baseState,
      );
    });

    it('should only update tags that contain the deleted tasks', () => {
      const testState = createStateWithExistingTasks(
        [],
        [],
        ['task1', 'other-task'],
        ['different-task'], // TODAY tag doesn't contain task1
      );

      const action = TaskSharedActions.deleteTasks({
        taskIds: ['task1'],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTagUpdate('tag1', { taskIds: ['other-task'] }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove subtasks from tags when parent is deleted (sync scenario)', () => {
      // Scenario: Parent task deleted, subtask is in Today tag but not in action payload
      const testState = createStateWithExistingTasks(
        ['task1', 'subtask1', 'other-task'],
        [],
        ['task1', 'other-task'],
        ['subtask1', 'today-task'], // Subtask in Today, not in tag1
      );

      // Setup parent-child relationship
      const task1 = testState[TASK_FEATURE_NAME].entities.task1 as Task;
      const subtask1 = testState[TASK_FEATURE_NAME].entities.subtask1 as Task;
      testState[TASK_FEATURE_NAME].entities.task1 = {
        ...task1,
        subTaskIds: ['subtask1'],
      };
      testState[TASK_FEATURE_NAME].entities.subtask1 = {
        ...subtask1,
        parentId: 'task1',
        tagIds: [], // Subtask doesn't have tagIds in payload
      };

      const action = TaskSharedActions.deleteTasks({
        taskIds: ['task1'],
      });

      metaReducer(testState, action);
      // Subtask should be removed from TODAY tag even though not in payload
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['other-task'] },
          TODAY: { taskIds: ['today-task'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove subtasks from multiple tags when parent is deleted', () => {
      // Scenario: Subtask is in both tag1 and TODAY, parent deleted
      const testState = createStateWithExistingTasks(
        ['task1', 'subtask1', 'other-task'],
        [],
        ['task1', 'subtask1', 'other-task'], // Subtask in tag1
        ['subtask1', 'today-task'], // Subtask also in TODAY
      );

      const task1 = testState[TASK_FEATURE_NAME].entities.task1 as Task;
      const subtask1 = testState[TASK_FEATURE_NAME].entities.subtask1 as Task;
      testState[TASK_FEATURE_NAME].entities.task1 = {
        ...task1,
        subTaskIds: ['subtask1'],
      };
      testState[TASK_FEATURE_NAME].entities.subtask1 = {
        ...subtask1,
        parentId: 'task1',
      };

      const action = TaskSharedActions.deleteTasks({
        taskIds: ['task1'],
      });

      metaReducer(testState, action);
      // Subtask should be removed from both tags
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['other-task'] },
          TODAY: { taskIds: ['today-task'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });
  });

  describe('updateTask action', () => {
    const createUpdateTaskAction = (
      taskId: string,
      changes: Partial<Task>,
      projectMoveSubTaskIds?: string[],
    ) =>
      TaskSharedActions.updateTask({
        task: { id: taskId, changes },
        ...(projectMoveSubTaskIds !== undefined && { projectMoveSubTaskIds }),
      });

    it('should update task properties without affecting tags', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createUpdateTaskAction('task1', {
        title: 'Updated Title',
        isDone: true,
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                title: 'Updated Title',
                isDone: true,
              }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should clear dueDay when dueWithTime is set (#11263)', () => {
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const testState = createStateWithExistingTasks(['task1'], [], []);
      testState[TASK_FEATURE_NAME].entities.task1 = createMockTask({
        id: 'task1',
        dueDay: getDbDateStr(tomorrow),
      });
      const dueWithTime = new Date(tomorrow).setHours(16, 0, 0, 0);

      const result = metaReducer(
        testState,
        createUpdateTaskAction('task1', { dueWithTime }),
      );

      const stored = result[TASK_FEATURE_NAME].entities['task1'] as Task;
      expect(stored.dueWithTime).toBe(dueWithTime);
      expect(stored.dueDay).toBeUndefined();
    });

    it('should atomically move a task and its subtasks to another project', () => {
      const testState = createStateWithExistingTasks(['task1'], ['subtask1']);
      testState[TASK_FEATURE_NAME].entities.task1 = createMockTask({
        id: 'task1',
        projectId: 'project1',
        subTaskIds: ['subtask1'],
      });
      testState[TASK_FEATURE_NAME].entities.subtask1 = createMockTask({
        id: 'subtask1',
        projectId: 'project1',
        parentId: 'task1',
      });
      testState[TASK_FEATURE_NAME].entities['target-task'] = createMockTask({
        id: 'target-task',
        projectId: 'project2',
      });
      (testState[TASK_FEATURE_NAME].ids as string[]).push('target-task');
      testState[PROJECT_FEATURE_NAME].entities.project2 = {
        ...testState[PROJECT_FEATURE_NAME].entities.project1,
        id: 'project2',
        title: 'Project 2',
        taskIds: ['target-task'],
        backlogTaskIds: [],
      } as Project;
      (testState[PROJECT_FEATURE_NAME].ids as string[]).push('project2');

      const action = createUpdateTaskAction('task1', {
        projectId: 'project2',
        title: 'Moved task',
      });

      metaReducer(testState, action);

      expectStateUpdate(
        {
          [PROJECT_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              project1: jasmine.objectContaining({
                taskIds: [],
                backlogTaskIds: [],
              }),
              project2: jasmine.objectContaining({
                taskIds: ['target-task', 'task1'],
              }),
            }),
          }),
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                projectId: 'project2',
                title: 'Moved task',
              }),
              subtask1: jasmine.objectContaining({ projectId: 'project2' }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should replay only the captured project-move footprint on divergent state', () => {
      const testState = createStateWithExistingTasks(['task1'], ['orphan-subtask']);
      testState[TASK_FEATURE_NAME].entities.task1 = createMockTask({
        id: 'task1',
        projectId: 'project1',
        subTaskIds: [],
      });
      testState[TASK_FEATURE_NAME].entities['orphan-subtask'] = createMockTask({
        id: 'orphan-subtask',
        projectId: 'project1',
        parentId: 'task1',
      });
      (testState[TASK_FEATURE_NAME].ids as string[]).push('receiver-only-subtask');
      testState[TASK_FEATURE_NAME].entities['receiver-only-subtask'] = createMockTask({
        id: 'receiver-only-subtask',
        projectId: 'project1',
        parentId: 'task1',
      });
      testState[PROJECT_FEATURE_NAME].entities.project2 = {
        ...testState[PROJECT_FEATURE_NAME].entities.project1,
        id: 'project2',
        title: 'Project 2',
        taskIds: [],
        backlogTaskIds: [],
      } as Project;
      (testState[PROJECT_FEATURE_NAME].ids as string[]).push('project2');
      const action = createUpdateTaskAction('task1', { projectId: 'project2' }, [
        'orphan-subtask',
      ]);

      expect(action.meta.entityIds).toEqual(['task1', 'orphan-subtask']);

      metaReducer(testState, action);

      expectStateUpdate(
        {
          [PROJECT_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              project1: jasmine.objectContaining({
                taskIds: [],
                backlogTaskIds: [],
              }),
              project2: jasmine.objectContaining({ taskIds: ['task1'] }),
            }),
          }),
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({ projectId: 'project2' }),
              'orphan-subtask': jasmine.objectContaining({ projectId: 'project2' }),
              'receiver-only-subtask': jasmine.objectContaining({
                projectId: 'project1',
              }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should ignore a missing project destination while applying other fields', () => {
      const testState = createStateWithExistingTasks(['task1']);
      const action = createUpdateTaskAction('task1', {
        projectId: 'missing-project',
        title: 'Updated title',
      });

      metaReducer(testState, action);

      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: ['task1'] }),
          ...expectTaskUpdate('task1', {
            projectId: 'project1',
            title: 'Updated title',
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    for (const invalidTarget of [
      { label: 'prototype-like', id: 'constructor' },
      { label: 'prototype-like', id: '__proto__' },
    ]) {
      it(`should ignore a ${invalidTarget.label} project destination while applying other fields`, () => {
        const testState = createStateWithExistingTasks(['task1']);
        const action = createUpdateTaskAction('task1', {
          projectId: invalidTarget.id,
          title: 'Updated title',
        });

        metaReducer(testState, action);

        expectStateUpdate(
          {
            ...expectProjectUpdate('project1', { taskIds: ['task1'] }),
            ...expectTaskUpdate('task1', {
              projectId: 'project1',
              title: 'Updated title',
            }),
          },
          action,
          mockReducer,
          testState,
        );
      });
    }

    it('should replay a move to an archived-but-existing project', () => {
      const testState = createStateWithExistingTasks(['task1']);
      testState[PROJECT_FEATURE_NAME].entities['archived-project'] = {
        ...(testState[PROJECT_FEATURE_NAME].entities.project1 as Project),
        id: 'archived-project',
        isArchived: true,
        taskIds: [],
        backlogTaskIds: [],
      };
      (testState[PROJECT_FEATURE_NAME].ids as string[]).push('archived-project');
      const action = createUpdateTaskAction('task1', {
        projectId: 'archived-project',
        title: 'Updated title',
      });

      metaReducer(testState, action);

      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: [] }),
          ...expectProjectUpdate('archived-project', { taskIds: ['task1'] }),
          ...expectTaskUpdate('task1', {
            projectId: 'archived-project',
            title: 'Updated title',
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should allow clearing the project with an empty project id', () => {
      const testState = createStateWithExistingTasks(['task1']);
      const action = createUpdateTaskAction('task1', {
        projectId: '',
        title: 'Updated title',
      });

      metaReducer(testState, action);

      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', { taskIds: [] }),
          ...expectTaskUpdate('task1', {
            projectId: '',
            title: 'Updated title',
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should ignore direct project changes on subtasks', () => {
      const testState = createStateWithExistingTasks(['task1'], ['subtask1']);
      testState[TASK_FEATURE_NAME].entities.task1 = createMockTask({
        id: 'task1',
        projectId: 'project1',
        subTaskIds: ['subtask1'],
      });
      testState[TASK_FEATURE_NAME].entities.subtask1 = createMockTask({
        id: 'subtask1',
        projectId: 'project1',
        parentId: 'task1',
      });
      testState[PROJECT_FEATURE_NAME].entities.project2 = {
        ...testState[PROJECT_FEATURE_NAME].entities.project1,
        id: 'project2',
        title: 'Project 2',
        taskIds: [],
        backlogTaskIds: [],
      } as Project;
      (testState[PROJECT_FEATURE_NAME].ids as string[]).push('project2');
      const action = createUpdateTaskAction('subtask1', {
        projectId: 'project2',
        title: 'Updated subtask',
      });

      metaReducer(testState, action);

      expectStateUpdate(
        expectTaskUpdate('subtask1', {
          projectId: 'project1',
          title: 'Updated subtask',
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should repair stale project memberships when projectId is patched unchanged', () => {
      const testState = createStateWithExistingTasks(['task1']);
      testState[PROJECT_FEATURE_NAME].entities.project2 = {
        ...testState[PROJECT_FEATURE_NAME].entities.project1,
        id: 'project2',
        title: 'Project 2',
        taskIds: [],
        backlogTaskIds: [],
      } as Project;
      (testState[PROJECT_FEATURE_NAME].ids as string[]).push('project2');
      testState[TASK_FEATURE_NAME].entities.task1 = createMockTask({
        id: 'task1',
        projectId: 'project2',
      });

      const action = createUpdateTaskAction('task1', { projectId: 'project2' });

      metaReducer(testState, action);

      expectStateUpdate(
        {
          [PROJECT_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              project1: jasmine.objectContaining({ taskIds: [] }),
              project2: jasmine.objectContaining({ taskIds: ['task1'] }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should preserve task order when projectId is patched unchanged', () => {
      const testState = createStateWithExistingTasks(['before', 'task1', 'after']);
      const action = createUpdateTaskAction('task1', { projectId: 'project1' });

      metaReducer(testState, action);

      expectStateUpdate(
        expectProjectUpdate('project1', {
          taskIds: ['before', 'task1', 'after'],
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should preserve backlog position when projectId is patched unchanged', () => {
      const testState = createStateWithExistingTasks([], ['before', 'task1', 'after']);
      const action = createUpdateTaskAction('task1', { projectId: 'project1' });

      metaReducer(testState, action);

      expectStateUpdate(
        expectProjectUpdate('project1', {
          taskIds: [],
          backlogTaskIds: ['before', 'task1', 'after'],
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should add task to new tags and remove from old tags when tagIds are updated', () => {
      const testState = createStateWithExistingTasks(
        ['task1'],
        [],
        ['task1', 'other-task'],
      );

      // Add tag2 to the test state
      testState[TAG_FEATURE_NAME].entities.tag2 = createMockTag({
        id: 'tag2',
        title: 'Tag 2',
      });
      (testState[TAG_FEATURE_NAME].ids as string[]) = [
        ...(testState[TAG_FEATURE_NAME].ids as string[]),
        'tag2',
      ];

      const action = createUpdateTaskAction('task1', { tagIds: ['tag2'] });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['other-task'] },
          tag2: { taskIds: ['task1'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle adding multiple new tags', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);

      // Add additional tags
      testState[TAG_FEATURE_NAME].entities.tag2 = createMockTag({
        id: 'tag2',
        title: 'Tag 2',
      });
      testState[TAG_FEATURE_NAME].entities.tag3 = createMockTag({
        id: 'tag3',
        title: 'Tag 3',
      });
      (testState[TAG_FEATURE_NAME].ids as string[]) = [
        ...(testState[TAG_FEATURE_NAME].ids as string[]),
        'tag2',
        'tag3',
      ];

      const action = createUpdateTaskAction('task1', {
        tagIds: ['tag1', 'tag2', 'tag3'],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['task1'] },
          tag2: { taskIds: ['task1'] },
          tag3: { taskIds: ['task1'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle removing all tags', () => {
      const testState = createStateWithExistingTasks(
        ['task1'],
        [],
        ['task1', 'other-task'],
      );
      const action = createUpdateTaskAction('task1', { tagIds: [] });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTagUpdates({
          tag1: { taskIds: ['other-task'] },
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle no tag changes when tagIds are the same', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createUpdateTaskAction('task1', {
        title: 'Updated Title',
        tagIds: ['tag1'],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TAG_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              tag1: jasmine.objectContaining({
                taskIds: ['task1'],
              }),
            }),
          }),
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                title: 'Updated Title',
                tagIds: ['tag1'],
              }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle updating non-existent task gracefully', () => {
      const testState = createStateWithExistingTasks([], [], []);
      const action = createUpdateTaskAction('non-existent', { title: 'Updated' });

      metaReducer(testState, action);
      expect(mockReducer).toHaveBeenCalledWith(testState, action);
    });

    it('should update both task properties and tags in one action', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);

      // Add tag2
      testState[TAG_FEATURE_NAME].entities.tag2 = createMockTag({
        id: 'tag2',
        title: 'Tag 2',
      });
      (testState[TAG_FEATURE_NAME].ids as string[]) = [
        ...(testState[TAG_FEATURE_NAME].ids as string[]),
        'tag2',
      ];

      const action = createUpdateTaskAction('task1', {
        title: 'Updated Title',
        isDone: true,
        tagIds: ['tag2'],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TAG_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              tag1: jasmine.objectContaining({
                taskIds: [],
              }),
              tag2: jasmine.objectContaining({
                taskIds: ['task1'],
              }),
            }),
          }),
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                title: 'Updated Title',
                isDone: true,
                tagIds: ['tag2'],
              }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle timeSpentOnDay updates and recalculate timeSpent', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createUpdateTaskAction('task1', {
        timeSpentOnDay: {
          '2023-12-06': 3600000, // 1 hour
          '2023-12-07': 1800000, // 30 minutes
        },
      });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTaskUpdate('task1', {
          timeSpentOnDay: {
            '2023-12-06': 3600000,
            '2023-12-07': 1800000,
          },
          timeSpent: 5400000, // Should be sum: 1.5 hours
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle timeEstimate updates', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createUpdateTaskAction('task1', {
        timeEstimate: 7200000, // 2 hours
      });

      metaReducer(testState, action);
      expectStateUpdate(
        expectTaskUpdate('task1', {
          timeEstimate: 7200000,
        }),
        action,
        mockReducer,
        testState,
      );
    });

    it('sets doneOn but no dueDay when completing an unscheduled task', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createUpdateTaskAction('task1', {
        isDone: true,
      });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as RootState;
      const updatedTask = resultState[TASK_FEATURE_NAME].entities['task1'] as Task;
      expect(updatedTask.isDone).toBe(true);
      expect(updatedTask.doneOn).toEqual(jasmine.any(Number));
      // Completion records only doneOn; it never synthesizes a dueDay, so the task
      // is not added to TODAY_TAG via completion (the Today "Done" list is driven by
      // isDone/doneOn, not dueDay).
      expect(updatedTask.dueDay).toBeUndefined();
      expect(
        (resultState[TAG_FEATURE_NAME].entities['TODAY'] as Tag).taskIds,
      ).not.toContain('task1');
    });

    // Won't do is a `wontDoOn` equal to `doneOn`: reopening clears `doneOn`
    // and completing stamps a new one, so the old `wontDoOn` stops counting.
    it("leaves a completed task after won't do, reopen and complete", () => {
      let state: RootState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const taskAfter = (changes: Partial<Task>): Task => {
        state = metaReducer(state, createUpdateTaskAction('task1', changes));
        return state[TASK_FEATURE_NAME].entities['task1'] as Task;
      };

      expect(isWontDoTask(taskAfter(getWontDoChanges(1000)))).toBe(true);
      const reopened = taskAfter({ isDone: false });
      expect(reopened.doneOn).toBeUndefined();
      expect(reopened.wontDoOn).toBe(1000);
      expect(isCompletedTask(taskAfter({ isDone: true }))).toBe(true);
    });

    it('should add completed task to TODAY_TAG.taskIds', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = getDbDateStr();
      const action = createUpdateTaskAction('task1', {
        isDone: true,
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTagUpdate('TODAY', {
            taskIds: jasmine.arrayContaining(['task1']) as any,
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should remove Kanban in-progress tag when marking task done', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).tagIds = [
        'tag1',
        IN_PROGRESS_TAG.id,
      ];
      (testState[TAG_FEATURE_NAME].ids as string[]) = [
        ...(testState[TAG_FEATURE_NAME].ids as string[]),
        IN_PROGRESS_TAG.id,
      ];
      testState[TAG_FEATURE_NAME].entities[IN_PROGRESS_TAG.id] = {
        ...IN_PROGRESS_TAG,
        taskIds: ['task1'],
      };
      const action = createUpdateTaskAction('task1', {
        isDone: true,
      });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as RootState;
      const updatedTask = resultState[TASK_FEATURE_NAME].entities['task1'] as Task;
      const inProgressTag = resultState[TAG_FEATURE_NAME].entities[
        IN_PROGRESS_TAG.id
      ] as Tag;

      expect(updatedTask.tagIds).toEqual(['tag1']);
      expect(inProgressTag.taskIds).not.toContain('task1');
      expect((resultState[TAG_FEATURE_NAME].entities['tag1'] as Tag).taskIds).toContain(
        'task1',
      );
    });

    it('should keep Kanban in-progress tag when marking task undone', () => {
      const testState = createStateWithExistingTasks(['task1'], [], []);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).tagIds = [
        IN_PROGRESS_TAG.id,
      ];
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).isDone = true;
      (testState[TAG_FEATURE_NAME].ids as string[]) = [
        ...(testState[TAG_FEATURE_NAME].ids as string[]),
        IN_PROGRESS_TAG.id,
      ];
      testState[TAG_FEATURE_NAME].entities[IN_PROGRESS_TAG.id] = {
        ...IN_PROGRESS_TAG,
        taskIds: ['task1'],
      };
      const action = createUpdateTaskAction('task1', {
        isDone: false,
      });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as RootState;

      expect((resultState[TASK_FEATURE_NAME].entities['task1'] as Task).tagIds).toEqual([
        IN_PROGRESS_TAG.id,
      ]);
      expect(
        (resultState[TAG_FEATURE_NAME].entities[IN_PROGRESS_TAG.id] as Tag).taskIds,
      ).toContain('task1');
    });

    it('should not duplicate task in TODAY_TAG.taskIds if already present', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1'], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = getDbDateStr();
      const action = createUpdateTaskAction('task1', {
        isDone: true,
      });

      metaReducer(testState, action);
      const todayTag = (mockReducer.calls.mostRecent().args[0] as RootState)[
        TAG_FEATURE_NAME
      ].entities['TODAY'] as Tag;
      expect(todayTag.taskIds.filter((id) => id === 'task1').length).toBe(1);
    });

    it('should preserve dueWithTime when marking task as done', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const dueWithTime = Date.now() + 3600000;
      // Set dueWithTime on the task
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueWithTime = dueWithTime;
      const action = createUpdateTaskAction('task1', {
        isDone: true,
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                isDone: true,
                dueWithTime,
              }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should preserve dueDay when un-doing a completed task', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1'], ['task1']);
      // Task was previously completed with dueDay set
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).isDone = true;
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).doneOn = Date.now();
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = getDbDateStr();
      const action = createUpdateTaskAction('task1', {
        isDone: false,
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                isDone: false,
                doneOn: undefined,
                dueDay: getDbDateStr(),
              }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should preserve future dueDay when marking task as done', () => {
      const futureDate = '2099-12-25';
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = futureDate;
      const action = createUpdateTaskAction('task1', {
        isDone: true,
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', {
            dueDay: futureDate,
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should ignore legacy synthetic completion dueDay for an already scheduled task', () => {
      const scheduledDate = '2099-12-25';
      const completionDay = getDbDateStr();
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = scheduledDate;
      const action = createUpdateTaskAction('task1', {
        isDone: true,
        dueDay: completionDay,
        doneOn: Date.now(),
      });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as RootState;
      const updatedTask = resultState[TASK_FEATURE_NAME].entities['task1'] as Task;
      expect(updatedTask.isDone).toBe(true);
      expect(updatedTask.dueDay).toBe(scheduledDate);
    });

    it('should not add subtask to TODAY_TAG.taskIds when marked done', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      // Create a subtask
      const subtaskId = 'subtask1';
      (testState[TASK_FEATURE_NAME] as any).ids = ['task1', subtaskId];
      (testState[TASK_FEATURE_NAME] as any).entities[subtaskId] = createMockTask({
        id: subtaskId,
        parentId: 'task1',
        tagIds: [],
        projectId: undefined,
      });
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).subTaskIds = [subtaskId];

      const action = createUpdateTaskAction(subtaskId, {
        isDone: true,
      });

      metaReducer(testState, action);
      const todayTag = (mockReducer.calls.mostRecent().args[0] as RootState)[
        TAG_FEATURE_NAME
      ].entities['TODAY'] as Tag;
      expect(todayTag.taskIds).not.toContain(subtaskId);
    });

    it('should preserve planner days when a scheduled task is marked done', () => {
      const futureDate = '2099-12-25';
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = futureDate;
      (testState as any).planner = {
        days: { [futureDate]: ['task1'] },
        addPlannedTasksDialogLastShown: undefined,
      };
      const action = createUpdateTaskAction('task1', {
        isDone: true,
      });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as any;
      expect(resultState.planner.days[futureDate] || []).toContain('task1');
    });

    it('should skip tag updates when tagIds are not provided', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createUpdateTaskAction('task1', {
        title: 'Updated Title',
        // No tagIds provided
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                title: 'Updated Title',
              }),
            }),
          }),
          // Tags should remain unchanged
          [TAG_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              tag1: jasmine.objectContaining({
                taskIds: ['task1'], // Should remain unchanged
              }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle updating task with invalid tag IDs gracefully', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createUpdateTaskAction('task1', {
        tagIds: ['tag1', 'non-existent-tag'],
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TAG_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              tag1: jasmine.objectContaining({
                taskIds: ['task1'], // Should still be updated
              }),
              // non-existent-tag should be ignored
            }),
          }),
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                tagIds: ['tag1', 'non-existent-tag'], // Task should still have both tags in its data
              }),
            }),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should move task to new planner day when dueDay changes to a future date', () => {
      const oldDay = '2099-12-20';
      const newDay = '2099-12-25';
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = oldDay;
      (testState as any).planner = {
        days: { [oldDay]: ['task1', 'other-task'] },
        addPlannedTasksDialogLastShown: undefined,
      };

      const action = createUpdateTaskAction('task1', { dueDay: newDay });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as any;
      expect(resultState.planner.days[oldDay]).not.toContain('task1');
      expect(resultState.planner.days[newDay]).toContain('task1');
    });

    it('should remove task from planner days when dueDay changes to today', () => {
      const oldDay = '2099-12-20';
      const todayStr = getDbDateStr();
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = oldDay;
      (testState as any).planner = {
        days: { [oldDay]: ['task1'] },
        addPlannedTasksDialogLastShown: undefined,
      };

      const action = createUpdateTaskAction('task1', { dueDay: todayStr });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as any;
      expect(resultState.planner.days[oldDay] || []).not.toContain('task1');
      // Today's tasks use TODAY_TAG.taskIds, not planner.days
      const todayTag = resultState[TAG_FEATURE_NAME].entities['TODAY'] as Tag;
      expect(todayTag.taskIds).toContain('task1');
    });

    it('should remove task from TODAY_TAG when dueDay changes away from today', () => {
      const todayStr = getDbDateStr();
      const newDay = '2099-12-25';
      const testState = createStateWithExistingTasks(['task1'], [], ['task1'], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = todayStr;

      const action = createUpdateTaskAction('task1', { dueDay: newDay });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as any;
      const todayTag = resultState[TAG_FEATURE_NAME].entities['TODAY'] as Tag;
      expect(todayTag.taskIds).not.toContain('task1');
      expect(resultState.planner.days[newDay]).toContain('task1');
    });

    it('should remove task from its old planner day when dueWithTime is set (#11522)', () => {
      const oldDay = '2099-12-20';
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = oldDay;
      (testState as any).planner = {
        days: { [oldDay]: ['task1', 'other-task'] },
        addPlannedTasksDialogLastShown: undefined,
      };
      const dueWithTime = new Date(2099, 11, 25, 16, 0, 0, 0).getTime();

      metaReducer(testState, createUpdateTaskAction('task1', { dueWithTime }));
      const resultState = mockReducer.calls.mostRecent().args[0] as any;
      expect(resultState.planner.days[oldDay]).toEqual(['other-task']);
    });

    it('should keep the Today order when a task due today gets a time today', () => {
      const todayStr = getDbDateStr();
      const testState = createStateWithExistingTasks(
        ['task1', 'task2'],
        [],
        ['task1', 'task2'],
        ['task1', 'task2'],
      );
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = todayStr;
      const dueWithTime = new Date().setHours(23, 0, 0, 0);

      metaReducer(testState, createUpdateTaskAction('task1', { dueWithTime }));
      const resultState = mockReducer.calls.mostRecent().args[0] as any;
      const todayTag = resultState[TAG_FEATURE_NAME].entities['TODAY'] as Tag;
      expect(todayTag.taskIds).toEqual(['task1', 'task2']);
    });

    it('should not update planner when dueDay does not change', () => {
      const day = '2099-12-20';
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      (testState[TASK_FEATURE_NAME].entities['task1'] as any).dueDay = day;
      (testState as any).planner = {
        days: { [day]: ['task1'] },
        addPlannedTasksDialogLastShown: undefined,
      };

      const action = createUpdateTaskAction('task1', {
        title: 'New title',
        dueDay: day,
      });

      metaReducer(testState, action);
      const resultState = mockReducer.calls.mostRecent().args[0] as any;
      expect(resultState.planner.days[day]).toContain('task1');
    });
  });

  describe('edge cases and error handling', () => {
    it('should handle unknown actions gracefully', () => {
      const unknownAction = { type: 'UNKNOWN_ACTION' };

      metaReducer(baseState, unknownAction);

      // Should pass through to reducer without modification
      expect(mockReducer).toHaveBeenCalledWith(baseState, unknownAction);
    });

    it('should handle null or undefined state gracefully', () => {
      const action = { type: 'SOME_ACTION' };

      metaReducer(null, action);
      expect(mockReducer).toHaveBeenCalledWith(null, action);

      metaReducer(undefined, action);
      expect(mockReducer).toHaveBeenCalledWith(undefined, action);
    });

    it('should preserve task entity order when adding tasks', () => {
      const testState = createStateWithExistingTasks(['existing1', 'existing2']);
      const action = TaskSharedActions.addTask({
        task: createMockTask({ id: 'new-task' }),
        workContextId: 'project1',
        workContextType: WorkContextType.PROJECT,
        isAddToBottom: false,
        isAddToBacklog: false,
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            ids: jasmine.arrayContaining(['existing1', 'existing2', 'new-task']),
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle concurrent task operations', () => {
      const testState = createStateWithExistingTasks(
        ['task1', 'task2'],
        [],
        ['task1', 'task2'],
      );

      // Simulate multiple operations that might happen concurrently
      const updateAction = TaskSharedActions.updateTask({
        task: { id: 'task1', changes: { title: 'Updated' } },
      });

      const intermediateState = metaReducer(testState, updateAction);

      const deleteAction = TaskSharedActions.deleteTask({
        task: {
          id: 'task2',
          tagIds: ['tag1'],
          subTasks: [],
        } as any,
      });

      metaReducer(intermediateState, deleteAction);

      // Both operations should be reflected
      expect(mockReducer).toHaveBeenCalledTimes(2);
    });

    it('should handle large numbers of tasks efficiently', () => {
      const manyTaskIds = Array.from({ length: 100 }, (_, i) => `task${i}`);
      const testState = createStateWithExistingTasks([], [], manyTaskIds);

      const action = TaskSharedActions.deleteTasks({
        taskIds: manyTaskIds.slice(0, 50), // Delete half
      });

      // Should complete without performance issues
      const startTime = Date.now();
      metaReducer(testState, action);
      const endTime = Date.now();

      expect(endTime - startTime).toBeLessThan(1000); // Should complete in under 1 second
      expect(mockReducer).toHaveBeenCalled();
    });
  });

  describe('parent/sub-task tag interaction', () => {
    describe('convertToMainTask action', () => {
      it('should keep parent tags when converting sub-task to main task with same tag', () => {
        // Setup: parent and sub-task exist, parent is in tag
        const testState = createStateWithExistingTasks(
          ['parent-task', 'sub-task'],
          [],
          ['parent-task'],
        );

        testState[TASK_FEATURE_NAME].entities['parent-task'] = createMockTask({
          id: 'parent-task',
          subTaskIds: ['sub-task'],
          tagIds: ['tag1'],
        });
        testState[TASK_FEATURE_NAME].entities['sub-task'] = createMockTask({
          id: 'sub-task',
          parentId: 'parent-task',
          tagIds: [],
        });

        const action = TaskSharedActions.convertToMainTask({
          task: testState[TASK_FEATURE_NAME].entities['sub-task'] as Task,
          parentTagIds: ['tag1'],
          isPlanForToday: false,
        });

        metaReducer(testState, action);

        expectStateUpdate(
          {
            ...expectTaskUpdate('parent-task', {
              tagIds: ['tag1'], // Parent keeps its tag
            }),
            ...expectTaskUpdate('sub-task', {
              parentId: undefined, // No longer a sub-task
              tagIds: ['tag1'], // Inherited parent's tag
            }),
            ...expectTagUpdate('tag1', {
              taskIds: ['sub-task', 'parent-task'], // Both tasks in tag
            }),
          },
          action,
          mockReducer,
          testState,
        );
      });
    });

    // Regression test for issue #7756 — parent and sub-task may share a tag.
    describe('issue #7756: parent and sub-task should share tags independently', () => {
      it('parent retains tag when sub-task gains the same tag', () => {
        // Step 1: parent in tag1 with sub-task that has no tags
        const initialState = createStateWithExistingTasks(
          ['parent-task', 'sub-task'],
          [],
          ['parent-task'],
        );
        initialState[TASK_FEATURE_NAME].entities['parent-task'] = createMockTask({
          id: 'parent-task',
          subTaskIds: ['sub-task'],
          tagIds: ['tag1'],
        });
        initialState[TASK_FEATURE_NAME].entities['sub-task'] = createMockTask({
          id: 'sub-task',
          parentId: 'parent-task',
          tagIds: [],
        });

        // Step 2: add tag1 to sub-task (simulates Automations plugin or manual add)
        const addTagToSub = TaskSharedActions.updateTask({
          task: { id: 'sub-task', changes: { tagIds: ['tag1'] } },
        });

        metaReducer(initialState, addTagToSub);

        expectStateUpdate(
          {
            ...expectTaskUpdate('parent-task', {
              tagIds: ['tag1'], // parent should KEEP its tag
            }),
            ...expectTaskUpdate('sub-task', {
              tagIds: ['tag1'],
            }),
            ...expectTagUpdate('tag1', {
              taskIds: jasmine.arrayContaining([
                'parent-task',
                'sub-task',
              ]) as unknown as string[],
            }),
          },
          addTagToSub,
          mockReducer,
          initialState,
        );
      });

      it('sub-task retains tag when parent gains the same tag', () => {
        // Step 3: sub-task in tag1, parent without tag1
        const initialState = createStateWithExistingTasks(
          ['parent-task', 'sub-task'],
          [],
          ['sub-task'],
        );
        initialState[TASK_FEATURE_NAME].entities['parent-task'] = createMockTask({
          id: 'parent-task',
          subTaskIds: ['sub-task'],
          tagIds: [],
        });
        initialState[TASK_FEATURE_NAME].entities['sub-task'] = createMockTask({
          id: 'sub-task',
          parentId: 'parent-task',
          tagIds: ['tag1'],
        });

        // Step 4: add tag1 to parent (user "adds the tag back")
        const addTagToParent = TaskSharedActions.updateTask({
          task: { id: 'parent-task', changes: { tagIds: ['tag1'] } },
        });

        metaReducer(initialState, addTagToParent);

        expectStateUpdate(
          {
            ...expectTaskUpdate('parent-task', {
              tagIds: ['tag1'],
            }),
            ...expectTaskUpdate('sub-task', {
              tagIds: ['tag1'], // sub-task should KEEP its tag
            }),
            ...expectTagUpdate('tag1', {
              taskIds: jasmine.arrayContaining([
                'parent-task',
                'sub-task',
              ]) as unknown as string[],
            }),
          },
          addTagToParent,
          mockReducer,
          initialState,
        );
      });

      it('addTask: parent retains tag when sub-task is created with the same tag', () => {
        // Mirrors the Automations-plugin flow: parent already in tag, sub-task
        // gets created (via addTask) and the automation immediately tags it.
        const initialState = createStateWithExistingTasks(
          ['parent-task'],
          [],
          ['parent-task'],
        );
        initialState[TASK_FEATURE_NAME].entities['parent-task'] = createMockTask({
          id: 'parent-task',
          subTaskIds: [],
          tagIds: ['tag1'],
        });

        const subTask = createMockTask({
          id: 'sub-task',
          parentId: 'parent-task',
          tagIds: ['tag1'],
        });
        const action = TaskSharedActions.addTask({
          task: subTask,
          workContextId: 'project1',
          workContextType: WorkContextType.PROJECT,
          isAddToBottom: false,
          isAddToBacklog: false,
        });

        metaReducer(initialState, action);

        expectStateUpdate(
          {
            ...expectTaskUpdate('parent-task', {
              tagIds: ['tag1'], // parent should KEEP its tag
            }),
            ...expectTagUpdate('tag1', {
              taskIds: jasmine.arrayContaining([
                'parent-task',
                'sub-task',
              ]) as unknown as string[],
            }),
          },
          action,
          mockReducer,
          initialState,
        );
      });
    });
  });

  describe('restoreDeletedTask action', () => {
    const createRestoreAction = (
      overrides: {
        taskOverrides?: Partial<Task>;
        projectContext?: {
          projectId: string;
          taskIdsForProject: string[];
          taskIdsForProjectBacklog: string[];
        };
        parentContext?: {
          parentTaskId: string;
          subTaskIds: string[];
        };
        tagTaskIdMap?: Record<string, string[]>;
        deletedTaskEntities?: Record<string, Task | undefined>;
      } = {},
    ) => {
      const task = createMockTask(overrides.taskOverrides);
      const taskWithSubTasks = {
        ...task,
        subTasks: [],
      };

      return TaskSharedActions.restoreDeletedTask({
        task: taskWithSubTasks as any,
        projectContext: overrides.projectContext,
        parentContext: overrides.parentContext,
        tagTaskIdMap: overrides.tagTaskIdMap || {},
        deletedTaskEntities: overrides.deletedTaskEntities || { [task.id]: task },
      });
    };

    it('should restore task entity with updated modified timestamp', () => {
      const oldTimestamp = Date.now() - 10000;
      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task', modified: oldTimestamp },
        deletedTaskEntities: {
          'restored-task': createMockTask({
            id: 'restored-task',
            modified: oldTimestamp,
          }),
        },
      });

      const beforeRestore = Date.now();
      metaReducer(baseState, action);

      const updatedState = mockReducer.calls.mostRecent().args[0];
      const restoredTask = updatedState[TASK_FEATURE_NAME].entities['restored-task'];

      expect(restoredTask).toBeDefined();
      expect(restoredTask.modified).toBeGreaterThanOrEqual(beforeRestore);
      expect(restoredTask.modified).not.toEqual(oldTimestamp);
    });

    it('should undo the calendar event dismissal when restoring a deleted task', () => {
      const testState = createBaseState();
      testState[TASK_FEATURE_NAME] = {
        ...testState[TASK_FEATURE_NAME],
        dismissedCalendarAutoImportEventIdsByProvider: {
          'calendar-provider': ['calendar-event'],
        },
      } as (typeof testState)[typeof TASK_FEATURE_NAME];
      const calendarTask = createMockTask({
        id: 'calendar-task',
        issueType: 'ICAL',
        issueProviderId: 'calendar-provider',
        issueId: 'calendar-event',
      });
      const action = createRestoreAction({
        taskOverrides: calendarTask,
        deletedTaskEntities: { 'calendar-task': calendarTask },
      });

      metaReducer(testState, action);

      const updatedState = mockReducer.calls.mostRecent().args[0];
      const taskState = updatedState[TASK_FEATURE_NAME] as unknown as {
        dismissedCalendarAutoImportEventIdsByProvider?: Record<string, string[]>;
      };
      expect(taskState.dismissedCalendarAutoImportEventIdsByProvider).toEqual({});
    });

    it('should restore task to project taskIds', () => {
      const testState = createStateWithExistingTasks(['existing-task'], [], [], []);
      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task', projectId: 'project1' },
        projectContext: {
          projectId: 'project1',
          taskIdsForProject: ['restored-task', 'existing-task'],
          taskIdsForProjectBacklog: [],
        },
        deletedTaskEntities: {
          'restored-task': createMockTask({
            id: 'restored-task',
            projectId: 'project1',
          }),
        },
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('restored-task'),
          ...expectProjectUpdate('project1', {
            taskIds: ['restored-task', 'existing-task'],
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should restore task to project backlogTaskIds', () => {
      const testState = createStateWithExistingTasks([], ['existing-backlog'], [], []);
      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task', projectId: 'project1' },
        projectContext: {
          projectId: 'project1',
          taskIdsForProject: [],
          taskIdsForProjectBacklog: ['restored-task', 'existing-backlog'],
        },
        deletedTaskEntities: {
          'restored-task': createMockTask({
            id: 'restored-task',
            projectId: 'project1',
          }),
        },
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('restored-task'),
          ...expectProjectUpdate('project1', {
            backlogTaskIds: ['restored-task', 'existing-backlog'],
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should restore task to tag taskIds', () => {
      const testState = createStateWithExistingTasks([], [], ['existing-task'], []);
      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task', tagIds: ['tag1'] },
        tagTaskIdMap: {
          tag1: ['restored-task', 'existing-task'],
        },
        deletedTaskEntities: {
          'restored-task': createMockTask({
            id: 'restored-task',
            tagIds: ['tag1'],
          }),
        },
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('restored-task'),
          ...expectTagUpdate('tag1', {
            taskIds: ['restored-task', 'existing-task'],
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should restore task to TODAY tag', () => {
      const testState = createStateWithExistingTasks([], [], [], ['existing-today']);
      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task' },
        tagTaskIdMap: {
          TODAY: ['restored-task', 'existing-today'],
        },
        deletedTaskEntities: {
          'restored-task': createMockTask({ id: 'restored-task' }),
        },
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('restored-task'),
          ...expectTagUpdate('TODAY', {
            taskIds: ['restored-task', 'existing-today'],
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    describe('time and estimate of the parent', () => {
      const day = '2026-01-05';
      const withTime = (id: string, minutes: number, rest: Partial<Task> = {}): Task =>
        createMockTask({
          id,
          timeSpent: minutes,
          timeSpentOnDay: minutes ? { [day]: minutes } : {},
          ...rest,
        });
      const restoreInto = (parent: Task, siblings: Task[], restored: Task): Task => {
        const testState = createBaseState();
        testState[TASK_FEATURE_NAME] = {
          ...testState[TASK_FEATURE_NAME],
          ids: [parent, ...siblings].map(({ id }) => id),
          entities: Object.fromEntries([parent, ...siblings].map((t) => [t.id, t])),
        };
        metaReducer(
          testState,
          createRestoreAction({
            taskOverrides: restored,
            parentContext: {
              parentTaskId: parent.id,
              subTaskIds: [...parent.subTaskIds, restored.id],
            },
            deletedTaskEntities: { [restored.id]: restored },
          }),
        );
        return mockReducer.calls.mostRecent().args[0][TASK_FEATURE_NAME].entities[
          parent.id
        ];
      };
      const restored = withTime('restored', 10, { parentId: 'parent', timeEstimate: 30 });

      it('should add the restored subtask to the totals of a parent with other subtasks', () => {
        const parent = restoreInto(
          withTime('parent', 75, { subTaskIds: ['other'], timeEstimate: 5 }),
          [withTime('other', 75, { parentId: 'parent', timeEstimate: 80 })],
          restored,
        );

        expect(parent.timeSpent).toBe(85);
        expect(parent.timeSpentOnDay).toEqual({ [day]: 85 });
        expect(parent.timeEstimate).toBe(25);
      });

      it('should keep time tracked on the parent while it had no subtasks', () => {
        // 10 copied from the deleted subtask, 5 tracked on the parent since.
        const parent = restoreInto(
          withTime('parent', 15, { subTaskIds: [], timeEstimate: 30 }),
          [],
          restored,
        );

        expect(parent.timeSpent).toBe(15);
        expect(parent.timeSpentOnDay).toEqual({ [day]: 15 });
        expect(parent.timeEstimate).toBe(20);
      });

      it('should add the time to a parent that was emptied without keeping it', () => {
        // Another device deleted or moved the other subtask before the undo arrived.
        const parent = restoreInto(
          withTime('parent', 0, { subTaskIds: [], timeEstimate: 0 }),
          [],
          restored,
        );

        expect(parent.timeSpent).toBe(10);
        expect(parent.timeSpentOnDay).toEqual({ [day]: 10 });
        expect(parent.timeEstimate).toBe(20);
      });
    });

    it('should restore subtask and parent relationship', () => {
      const testState = createStateWithExistingTasks(['parent-task'], [], [], []);
      testState[TASK_FEATURE_NAME].entities['parent-task'] = createMockTask({
        id: 'parent-task',
        subTaskIds: [], // Subtask was removed
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'sub-task', parentId: 'parent-task' },
        parentContext: {
          parentTaskId: 'parent-task',
          subTaskIds: ['sub-task'], // Restore the relationship
        },
        deletedTaskEntities: {
          'sub-task': createMockTask({
            id: 'sub-task',
            parentId: 'parent-task',
          }),
        },
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('sub-task'),
          ...expectTaskUpdate('parent-task', {
            subTaskIds: ['sub-task'],
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should restore task with subtasks', () => {
      const subTask1 = createMockTask({ id: 'sub1', parentId: 'parent-task' });
      const subTask2 = createMockTask({ id: 'sub2', parentId: 'parent-task' });
      const parentTask = createMockTask({
        id: 'parent-task',
        subTaskIds: ['sub1', 'sub2'],
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'parent-task', subTaskIds: ['sub1', 'sub2'] },
        deletedTaskEntities: {
          'parent-task': parentTask,
          sub1: subTask1,
          sub2: subTask2,
        },
        tagTaskIdMap: {
          tag1: ['parent-task'],
        },
      });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('parent-task'),
          ...expectTaskEntityExists('sub1'),
          ...expectTaskEntityExists('sub2'),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should skip project restoration if project no longer exists', () => {
      // Project does not exist in state
      const testState = {
        ...baseState,
        [PROJECT_FEATURE_NAME]: {
          ...baseState[PROJECT_FEATURE_NAME],
          entities: {}, // No projects
          ids: [],
        },
      };

      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task', projectId: 'deleted-project' },
        projectContext: {
          projectId: 'deleted-project',
          taskIdsForProject: ['restored-task'],
          taskIdsForProjectBacklog: [],
        },
        deletedTaskEntities: {
          'restored-task': createMockTask({
            id: 'restored-task',
            projectId: 'deleted-project',
          }),
        },
      });

      // Should not throw
      expect(() => metaReducer(testState, action)).not.toThrow();

      // Task should still be restored
      const updatedState = mockReducer.calls.mostRecent().args[0];
      expect(updatedState[TASK_FEATURE_NAME].entities['restored-task']).toBeDefined();
    });

    it('should skip tag restoration if tag no longer exists', () => {
      const testState = {
        ...baseState,
        [TAG_FEATURE_NAME]: {
          ...baseState[TAG_FEATURE_NAME],
          entities: {
            TODAY: baseState[TAG_FEATURE_NAME].entities.TODAY,
            // tag1 does not exist
          },
          ids: ['TODAY'],
        },
      };

      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task', tagIds: ['deleted-tag'] },
        tagTaskIdMap: {
          'deleted-tag': ['restored-task'], // Tag no longer exists
          TODAY: ['restored-task'],
        },
        deletedTaskEntities: {
          'restored-task': createMockTask({
            id: 'restored-task',
            tagIds: ['deleted-tag'],
          }),
        },
      });

      // Should not throw
      expect(() => metaReducer(testState, action)).not.toThrow();

      // Task should still be restored, only TODAY should be updated
      expectStateUpdate(
        {
          ...expectTaskEntityExists('restored-task'),
          ...expectTagUpdate('TODAY', { taskIds: ['restored-task'] }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should skip parent restoration if parent no longer exists', () => {
      // Parent task does not exist
      const action = createRestoreAction({
        taskOverrides: { id: 'sub-task', parentId: 'deleted-parent' },
        parentContext: {
          parentTaskId: 'deleted-parent',
          subTaskIds: ['sub-task'],
        },
        deletedTaskEntities: {
          'sub-task': createMockTask({
            id: 'sub-task',
            parentId: 'deleted-parent',
          }),
        },
      });

      // Should not throw
      expect(() => metaReducer(baseState, action)).not.toThrow();

      // Subtask should still be restored
      const updatedState = mockReducer.calls.mostRecent().args[0];
      expect(updatedState[TASK_FEATURE_NAME].entities['sub-task']).toBeDefined();
    });

    it('should handle restore without project context', () => {
      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task', projectId: '' },
        // No projectContext provided
        tagTaskIdMap: { tag1: ['restored-task'] },
        deletedTaskEntities: {
          'restored-task': createMockTask({ id: 'restored-task', projectId: '' }),
        },
      });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('restored-task'),
          ...expectTagUpdate('tag1', { taskIds: ['restored-task'] }),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should handle restore without parent context', () => {
      const action = createRestoreAction({
        taskOverrides: { id: 'main-task' },
        // No parentContext provided - this is a main task
        tagTaskIdMap: { tag1: ['main-task'] },
        deletedTaskEntities: {
          'main-task': createMockTask({ id: 'main-task' }),
        },
      });

      metaReducer(baseState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('main-task'),
        },
        action,
        mockReducer,
        baseState,
      );
    });

    it('should handle empty deletedTaskEntities gracefully', () => {
      const action = TaskSharedActions.restoreDeletedTask({
        task: { ...createMockTask(), subTasks: [] } as any,
        tagTaskIdMap: {},
        deletedTaskEntities: {},
      });

      // Should not throw
      expect(() => metaReducer(baseState, action)).not.toThrow();
    });

    it('should restore multiple tags simultaneously', () => {
      const testState = createStateWithExistingTasks([], [], [], []);
      testState[TAG_FEATURE_NAME].entities.tag2 = createMockTag({
        id: 'tag2',
        title: 'Tag 2',
        taskIds: [],
      });
      (testState[TAG_FEATURE_NAME].ids as string[]).push('tag2');

      const action = createRestoreAction({
        taskOverrides: { id: 'restored-task', tagIds: ['tag1', 'tag2'] },
        tagTaskIdMap: {
          tag1: ['restored-task'],
          tag2: ['restored-task'],
          TODAY: ['restored-task'],
        },
        deletedTaskEntities: {
          'restored-task': createMockTask({
            id: 'restored-task',
            tagIds: ['tag1', 'tag2'],
          }),
        },
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('restored-task'),
          ...expectTagUpdates({
            tag1: { taskIds: ['restored-task'] },
            tag2: { taskIds: ['restored-task'] },
            TODAY: { taskIds: ['restored-task'] },
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    it('should handle full restore scenario with all associations', () => {
      const testState = createStateWithExistingTasks(
        ['existing-task'],
        ['existing-backlog'],
        ['existing-tag'],
        ['existing-today'],
      );

      const subTask = createMockTask({ id: 'sub1', parentId: 'restored-task' });
      const mainTask = createMockTask({
        id: 'restored-task',
        projectId: 'project1',
        tagIds: ['tag1'],
        subTaskIds: ['sub1'],
      });

      const action = TaskSharedActions.restoreDeletedTask({
        task: { ...mainTask, subTasks: [subTask] } as any,
        projectContext: {
          projectId: 'project1',
          taskIdsForProject: ['restored-task', 'existing-task'],
          taskIdsForProjectBacklog: ['existing-backlog'],
        },
        tagTaskIdMap: {
          tag1: ['restored-task', 'existing-tag'],
          TODAY: ['restored-task', 'existing-today'],
        },
        deletedTaskEntities: {
          'restored-task': mainTask,
          sub1: subTask,
        },
      });

      metaReducer(testState, action);
      expectStateUpdate(
        {
          ...expectTaskEntityExists('restored-task'),
          ...expectTaskEntityExists('sub1'),
          ...expectProjectUpdate('project1', {
            taskIds: ['restored-task', 'existing-task'],
          }),
          ...expectTagUpdates({
            tag1: { taskIds: ['restored-task', 'existing-tag'] },
            TODAY: { taskIds: ['restored-task', 'existing-today'] },
          }),
        },
        action,
        mockReducer,
        testState,
      );
    });

    // ==========================================================================
    // MERGE BEHAVIOR TESTS - verify tasks added after delete are preserved
    // ==========================================================================

    it('should preserve new tasks in tag when restoring (MERGE not REPLACE)', () => {
      // Scenario: delete task1, then create task3, then undo delete task1
      // Expected: tag should have [task1, task3] (task3 is preserved)
      const testState = createStateWithExistingTasks([], [], [], []);

      // Current state has task3 (created after task1 was deleted)
      testState[TAG_FEATURE_NAME].entities.tag1 = createMockTag({
        id: 'tag1',
        taskIds: ['task3'], // New task added after delete
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'task1', tagIds: ['tag1'] },
        tagTaskIdMap: {
          // Captured at delete time: ['task1', 'task2']
          tag1: ['task1', 'task2'],
        },
        deletedTaskEntities: {
          task1: createMockTask({ id: 'task1', tagIds: ['tag1'] }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      // task1 should be restored at position 0, task3 should still be there
      expect(updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds).toContain('task1');
      expect(updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds).toContain('task3');
    });

    it('should preserve new tasks in project when restoring (MERGE not REPLACE)', () => {
      // Scenario: delete task1, then create task3, then undo delete task1
      const testState = createStateWithExistingTasks(['task3'], [], [], []);

      const action = createRestoreAction({
        taskOverrides: { id: 'task1', projectId: 'project1' },
        projectContext: {
          projectId: 'project1',
          // Captured at delete time
          taskIdsForProject: ['task1', 'task2'],
          taskIdsForProjectBacklog: [],
        },
        deletedTaskEntities: {
          task1: createMockTask({ id: 'task1', projectId: 'project1' }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      // Both task1 and task3 should be present
      expect(updatedState[PROJECT_FEATURE_NAME].entities.project1.taskIds).toContain(
        'task1',
      );
      expect(updatedState[PROJECT_FEATURE_NAME].entities.project1.taskIds).toContain(
        'task3',
      );
    });

    it('should preserve new subtasks when restoring parent relationship (MERGE)', () => {
      // Scenario: delete sub1, add sub3 to parent, undo delete sub1
      const testState = createStateWithExistingTasks(['parent-task'], [], [], []);
      testState[TASK_FEATURE_NAME].entities['parent-task'] = createMockTask({
        id: 'parent-task',
        subTaskIds: ['sub3'], // New subtask added after delete
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'sub1', parentId: 'parent-task' },
        parentContext: {
          parentTaskId: 'parent-task',
          // Captured at delete time
          subTaskIds: ['sub1', 'sub2'],
        },
        deletedTaskEntities: {
          sub1: createMockTask({ id: 'sub1', parentId: 'parent-task' }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      // Both sub1 and sub3 should be present
      const parentSubTaskIds =
        updatedState[TASK_FEATURE_NAME].entities['parent-task'].subTaskIds;
      expect(parentSubTaskIds).toContain('sub1');
      expect(parentSubTaskIds).toContain('sub3');
    });

    it('should restore task at original position in tag', () => {
      const testState = createStateWithExistingTasks([], [], [], []);
      testState[TAG_FEATURE_NAME].entities.tag1 = createMockTag({
        id: 'tag1',
        taskIds: ['task2', 'task3'], // Remaining tasks after delete
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'task1', tagIds: ['tag1'] },
        tagTaskIdMap: {
          // Captured: task1 was at position 0
          tag1: ['task1', 'task2', 'task3'],
        },
        deletedTaskEntities: {
          task1: createMockTask({ id: 'task1', tagIds: ['tag1'] }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      // task1 should be restored at position 0
      const taskIds = updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds;
      expect(taskIds[0]).toBe('task1');
    });

    it('should not duplicate task if already present (idempotent restore)', () => {
      // Scenario: restore action replayed during sync
      const testState = createStateWithExistingTasks([], [], [], []);
      testState[TAG_FEATURE_NAME].entities.tag1 = createMockTag({
        id: 'tag1',
        taskIds: ['task1', 'task2'], // task1 already restored
      });
      testState[TASK_FEATURE_NAME].entities.task1 = createMockTask({
        id: 'task1',
        tagIds: ['tag1'],
      });
      (testState[TASK_FEATURE_NAME].ids as string[]).push('task1');

      const action = createRestoreAction({
        taskOverrides: { id: 'task1', tagIds: ['tag1'] },
        tagTaskIdMap: {
          tag1: ['task1', 'task2'],
        },
        deletedTaskEntities: {
          task1: createMockTask({ id: 'task1', tagIds: ['tag1'] }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      // task1 should appear exactly once
      const taskIds = updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds;
      const task1Count = taskIds.filter((id: string) => id === 'task1').length;
      expect(task1Count).toBe(1);
    });

    it('should correctly restore multiple adjacent tasks to their original positions', () => {
      // Scenario: delete task1 and task2 (adjacent), then restore both
      // This tests that mergeTaskIdsAtPositions handles multiple inserts correctly
      const testState = createStateWithExistingTasks([], [], [], []);
      testState[TAG_FEATURE_NAME].entities.tag1 = createMockTag({
        id: 'tag1',
        taskIds: ['task3'], // Only task3 remains after deleting task1 and task2
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'task1', tagIds: ['tag1'] },
        tagTaskIdMap: {
          // Captured at delete time: task1 at 0, task2 at 1, task3 at 2
          tag1: ['task1', 'task2', 'task3'],
        },
        deletedTaskEntities: {
          task1: createMockTask({ id: 'task1', tagIds: ['tag1'] }),
          task2: createMockTask({ id: 'task2', tagIds: ['tag1'] }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      const taskIds = updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds;
      // All three tasks should be present
      expect(taskIds).toContain('task1');
      expect(taskIds).toContain('task2');
      expect(taskIds).toContain('task3');
      // task1 should be before task2 (original relative order preserved)
      expect(taskIds.indexOf('task1')).toBeLessThan(taskIds.indexOf('task2'));
    });

    it('should use current project state when restoring task to project', () => {
      // This test verifies that we read from the current state, not stale state
      const testState = createStateWithExistingTasks(['newTask'], [], [], []);

      const action = createRestoreAction({
        taskOverrides: { id: 'restoredTask', projectId: 'project1' },
        projectContext: {
          projectId: 'project1',
          // Captured at delete time (before newTask existed)
          taskIdsForProject: ['restoredTask', 'oldTask'],
          taskIdsForProjectBacklog: [],
        },
        deletedTaskEntities: {
          restoredTask: createMockTask({ id: 'restoredTask', projectId: 'project1' }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      const projectTaskIds = updatedState[PROJECT_FEATURE_NAME].entities.project1.taskIds;
      // Both restoredTask and newTask should be present (merge, not replace)
      expect(projectTaskIds).toContain('restoredTask');
      expect(projectTaskIds).toContain('newTask');
    });

    // ==========================================================================
    // DATA PRESERVATION TESTS - ensure all task data is preserved
    // ==========================================================================

    it('should preserve timeSpentOnDay data when restoring', () => {
      const timeSpentOnDay = {
        '2024-01-15': 3600000,
        '2024-01-16': 1800000,
      };
      const task = createMockTask({
        id: 'task-with-time',
        timeSpentOnDay,
        timeSpent: 5400000,
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'task-with-time' },
        deletedTaskEntities: { 'task-with-time': task },
      });

      metaReducer(baseState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];
      const restoredTask = updatedState[TASK_FEATURE_NAME].entities['task-with-time'];

      expect(restoredTask.timeSpentOnDay).toEqual(timeSpentOnDay);
      expect(restoredTask.timeSpent).toBe(5400000);
    });

    it('should preserve task attachments when restoring', () => {
      const attachments = [
        {
          id: 'att1',
          path: '/path/to/file.pdf',
          originalFileName: 'file.pdf',
          type: 'FILE',
        },
      ];
      const task = createMockTask({
        id: 'task-with-attachments',
        attachments: attachments as any,
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'task-with-attachments' },
        deletedTaskEntities: { 'task-with-attachments': task },
      });

      metaReducer(baseState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];
      const restoredTask =
        updatedState[TASK_FEATURE_NAME].entities['task-with-attachments'];

      expect(restoredTask.attachments).toEqual(attachments);
    });

    it('should preserve notes and other task properties when restoring', () => {
      const task = createMockTask({
        id: 'task-with-notes',
        notes: 'Important notes here',
        issueId: 'JIRA-123',
        issueType: 'JIRA',
        reminderId: 'reminder-1',
        dueWithTime: 1700000000000,
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'task-with-notes' },
        deletedTaskEntities: { 'task-with-notes': task },
      });

      metaReducer(baseState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];
      const restoredTask = updatedState[TASK_FEATURE_NAME].entities['task-with-notes'];

      expect(restoredTask.notes).toBe('Important notes here');
      expect(restoredTask.issueId).toBe('JIRA-123');
      expect(restoredTask.issueType).toBe('JIRA');
      expect(restoredTask.reminderId).toBe('reminder-1');
      expect(restoredTask.dueWithTime).toBe(1700000000000);
    });

    it('should not duplicate task in project if already present (idempotent)', () => {
      // Scenario: restore action replayed during sync - project already has task
      const testState = createStateWithExistingTasks(['task1', 'task2'], [], [], []);

      const action = createRestoreAction({
        taskOverrides: { id: 'task1', projectId: 'project1' },
        projectContext: {
          projectId: 'project1',
          taskIdsForProject: ['task1', 'task2'],
          taskIdsForProjectBacklog: [],
        },
        deletedTaskEntities: {
          task1: createMockTask({ id: 'task1', projectId: 'project1' }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      // task1 should appear exactly once in project taskIds
      const projectTaskIds = updatedState[PROJECT_FEATURE_NAME].entities.project1.taskIds;
      const task1Count = projectTaskIds.filter((id: string) => id === 'task1').length;
      expect(task1Count).toBe(1);
    });

    it('should restore task with subtasks where subtasks have their own tags', () => {
      const testState = createStateWithExistingTasks([], [], [], []);
      testState[TAG_FEATURE_NAME].entities.tag2 = createMockTag({
        id: 'tag2',
        title: 'SubTask Tag',
        taskIds: [],
      });
      (testState[TAG_FEATURE_NAME].ids as string[]).push('tag2');

      const subTask = createMockTask({
        id: 'sub1',
        parentId: 'parent-task',
        tagIds: ['tag2'], // Subtask has different tag
      });
      const parentTask = createMockTask({
        id: 'parent-task',
        subTaskIds: ['sub1'],
        tagIds: ['tag1'], // Parent has tag1
      });

      const action = TaskSharedActions.restoreDeletedTask({
        task: { ...parentTask, subTasks: [subTask] } as any,
        tagTaskIdMap: {
          tag1: ['parent-task'], // Parent in tag1
          tag2: ['sub1'], // Subtask in tag2
        },
        deletedTaskEntities: {
          'parent-task': parentTask,
          sub1: subTask,
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      // Parent should be in tag1
      expect(updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds).toContain(
        'parent-task',
      );
      // Subtask should be in tag2
      expect(updatedState[TAG_FEATURE_NAME].entities.tag2.taskIds).toContain('sub1');
      // Subtask should NOT be in tag1
      expect(updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds).not.toContain('sub1');
    });

    it('should handle restore of task from middle position in list', () => {
      // Task was at position 1 (middle), should be restored there
      const testState = createStateWithExistingTasks([], [], [], []);
      testState[TAG_FEATURE_NAME].entities.tag1 = createMockTag({
        id: 'tag1',
        taskIds: ['task0', 'task2'], // task1 was between these
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'task1', tagIds: ['tag1'] },
        tagTaskIdMap: {
          tag1: ['task0', 'task1', 'task2'], // Original order
        },
        deletedTaskEntities: {
          task1: createMockTask({ id: 'task1', tagIds: ['tag1'] }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      const taskIds = updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds;
      // task1 should be at index 1
      expect(taskIds.indexOf('task1')).toBe(1);
      expect(taskIds).toEqual(['task0', 'task1', 'task2']);
    });

    it('should handle restore when captured position exceeds current array length', () => {
      // Task was at position 5, but current array only has 2 items
      const testState = createStateWithExistingTasks([], [], [], []);
      testState[TAG_FEATURE_NAME].entities.tag1 = createMockTag({
        id: 'tag1',
        taskIds: ['taskA', 'taskB'], // Only 2 tasks now
      });

      const action = createRestoreAction({
        taskOverrides: { id: 'task-at-end', tagIds: ['tag1'] },
        tagTaskIdMap: {
          // Original had 6 tasks, restored task was at position 5
          tag1: ['t0', 't1', 't2', 't3', 't4', 'task-at-end'],
        },
        deletedTaskEntities: {
          'task-at-end': createMockTask({ id: 'task-at-end', tagIds: ['tag1'] }),
        },
      });

      metaReducer(testState, action);
      const updatedState = mockReducer.calls.mostRecent().args[0];

      const taskIds = updatedState[TAG_FEATURE_NAME].entities.tag1.taskIds;
      // Should be clamped to end of current array
      expect(taskIds).toContain('task-at-end');
      expect(taskIds.length).toBe(3);
    });
  });

  describe('other actions', () => {
    it('should pass through other actions to the reducer', () => {
      const action = { type: 'SOME_OTHER_ACTION' };
      metaReducer(baseState, action);

      expect(mockReducer).toHaveBeenCalledWith(baseState, action);
    });
  });
});
