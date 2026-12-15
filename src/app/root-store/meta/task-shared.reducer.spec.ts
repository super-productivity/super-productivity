/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { createCombinedTaskSharedMetaReducer } from './task-shared-meta-reducers/test-helpers';
import { TaskSharedActions } from './task-shared.actions';
import { RootState } from '../root-state';
import { TASK_FEATURE_NAME } from '../../features/tasks/store/task.reducer';
import { TAG_FEATURE_NAME } from '../../features/tag/store/tag.reducer';
import { PROJECT_FEATURE_NAME } from '../../features/project/store/project.reducer';
import { DEFAULT_TASK, Task, TaskWithSubTasks } from '../../features/tasks/task.model';
import { Tag } from '../../features/tag/tag.model';
import { Project } from '../../features/project/project.model';
import { WorkContextType } from '../../features/work-context/work-context.model';
import { Action, ActionReducer } from '@ngrx/store';
import { getDbDateStr } from '../../util/get-db-date-str';
import { DEFAULT_PROJECT } from '../../features/project/project.const';
import { DEFAULT_TAG } from '../../features/tag/tag.const';
import { PlannerActions } from '../../features/planner/store/planner.actions';
import {
  plannerFeatureKey,
  plannerInitialState,
} from '../../features/planner/store/planner.reducer';
import { appStateFeatureKey } from '../app-state/app-state.reducer';
import { TODAY_TAG } from '../../features/tag/tag.const';

describe('taskSharedMetaReducer', () => {
  let mockReducer: jasmine.Spy;
  let metaReducer: ActionReducer<any, Action>;
  let baseState: RootState;

  // =============================================================================
  // TEST HELPERS
  // =============================================================================

  const createMockTask = (overrides: Partial<Task> = {}): Task => ({
    ...DEFAULT_TASK,
    id: 'task1',
    title: 'Test Task',
    tagIds: ['tag1'],
    projectId: 'project1',
    ...overrides,
  });

  const createMockProject = (overrides: Partial<Project> = {}): Project => ({
    ...DEFAULT_PROJECT,
    id: 'project1',
    title: 'Test Project',
    isEnableBacklog: true,
    ...overrides,
  });

  const createMockTag = (overrides: Partial<Tag> = {}): Tag => ({
    ...DEFAULT_TAG,
    id: 'tag1',
    title: 'Test Tag',
    ...overrides,
  });

  const createStateWithExistingTasks = (
    projectTaskIds: string[] = [],
    projectBacklogIds: string[] = [],
    tagTaskIds: string[] = [],
    todayTaskIds: string[] = [],
  ): RootState => {
    // Collect all unique task IDs
    const allTaskIds = [
      ...new Set([
        ...projectTaskIds,
        ...projectBacklogIds,
        ...tagTaskIds,
        ...todayTaskIds,
      ]),
    ];

    // Create task entities
    const taskEntities: Record<string, Task> = {};
    const taskIds: string[] = [];

    allTaskIds.forEach((taskId) => {
      taskEntities[taskId] = createMockTask({
        id: taskId,
        tagIds: tagTaskIds.includes(taskId) ? ['tag1'] : [],
        projectId:
          projectTaskIds.includes(taskId) || projectBacklogIds.includes(taskId)
            ? 'project1'
            : undefined,
      });
      taskIds.push(taskId);
    });

    return {
      ...baseState,
      [TASK_FEATURE_NAME]: {
        ...baseState[TASK_FEATURE_NAME],
        ids: taskIds,
        entities: taskEntities,
      },
      [PROJECT_FEATURE_NAME]: {
        ...baseState[PROJECT_FEATURE_NAME],
        entities: {
          ...baseState[PROJECT_FEATURE_NAME].entities,
          project1: {
            ...baseState[PROJECT_FEATURE_NAME].entities.project1,
            taskIds: projectTaskIds,
            backlogTaskIds: projectBacklogIds,
          } as Project,
        },
      },
      [TAG_FEATURE_NAME]: {
        ...baseState[TAG_FEATURE_NAME],
        entities: {
          ...baseState[TAG_FEATURE_NAME].entities,
          tag1: {
            ...baseState[TAG_FEATURE_NAME].entities.tag1,
            taskIds: tagTaskIds,
          } as Tag,
          TODAY: {
            ...baseState[TAG_FEATURE_NAME].entities.TODAY,
            taskIds: todayTaskIds,
          } as Tag,
        },
      },
    };
  };

  const expectStateUpdate = (
    expectedState: any,
    action: Action,
    testState: RootState = baseState,
  ) => {
    metaReducer(testState, action);
    expect(mockReducer).toHaveBeenCalledWith(
      jasmine.objectContaining(expectedState),
      action,
    );
  };

  const expectProjectUpdate = (projectId: string, changes: Partial<Project>) => ({
    [PROJECT_FEATURE_NAME]: jasmine.objectContaining({
      entities: jasmine.objectContaining({
        [projectId]: jasmine.objectContaining(changes),
      }),
    }),
  });

  const expectTagUpdate = (tagId: string, changes: Partial<Tag>) => ({
    [TAG_FEATURE_NAME]: jasmine.objectContaining({
      entities: jasmine.objectContaining({
        [tagId]: jasmine.objectContaining(changes),
      }),
    }),
  });

  const expectTagUpdates = (updates: Record<string, Partial<Tag>>) => ({
    [TAG_FEATURE_NAME]: jasmine.objectContaining({
      entities: jasmine.objectContaining(
        Object.fromEntries(
          Object.entries(updates).map(([tagId, changes]) => [
            tagId,
            jasmine.objectContaining(changes),
          ]),
        ),
      ),
    }),
  });

  const expectTaskUpdate = (taskId: string, changes: Partial<Task>) => ({
    [TASK_FEATURE_NAME]: jasmine.objectContaining({
      entities: jasmine.objectContaining({
        [taskId]: jasmine.objectContaining(changes),
      }),
    }),
  });

  // =============================================================================
  // SETUP
  // =============================================================================

  beforeEach(() => {
    mockReducer = jasmine.createSpy('reducer').and.callFake((state, action) => state);
    metaReducer = createCombinedTaskSharedMetaReducer(mockReducer);

    const mockProject = createMockProject();
    const mockTag = createMockTag();

    baseState = {
      [TASK_FEATURE_NAME]: {
        ids: [],
        entities: {},
        currentTaskId: null,
        selectedTaskId: null,
        taskDetailTargetPanel: null,
        lastCurrentTaskId: null,
        isDataLoaded: false,
      },
      [TAG_FEATURE_NAME]: {
        ids: ['tag1', 'TODAY'],
        entities: {
          tag1: mockTag,
          TODAY: {
            ...mockTag,
            id: 'TODAY',
            title: 'Today',
            taskIds: [],
          },
        },
      },
      [PROJECT_FEATURE_NAME]: {
        ids: ['project1'],
        entities: { project1: mockProject },
      },
      [plannerFeatureKey]: plannerInitialState,
      [appStateFeatureKey]: { todayStr: getDbDateStr(), startOfNextDayDiffMs: 0 },
    } as any as RootState;
  });

  // =============================================================================
  // TESTS
  // =============================================================================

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

    it('should auto-plan newly added tasks with a deadline today in the same action', () => {
      const today = getDbDateStr();
      const action = createAddTaskAction(
        { deadlineDay: today },
        { autoPlanToday: today, autoPlanStartOfNextDayDiffMs: 0 },
      );

      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', { deadlineDay: today, dueDay: today }),
          ...expectTagUpdate('TODAY', { taskIds: ['task1'] }),
        },
        action,
      );
    });

    it('should auto-plan the task when applyShortSyntax sets a deadline for today', () => {
      const today = getDbDateStr();
      const task = createMockTask({ id: 'task1', tagIds: [] });
      const testState = createStateWithExistingTasks(['task1'], [], [], []);
      const action = TaskSharedActions.applyShortSyntax({
        task,
        taskChanges: { deadlineDay: today },
        autoPlanToday: today,
        autoPlanStartOfNextDayDiffMs: 0,
      });
      expectStateUpdate(
        {
          ...expectTaskUpdate('task1', { deadlineDay: today, dueDay: today }),
          ...expectTagUpdate('TODAY', { taskIds: ['task1'] }),
        },
        action,
        testState,
      );
    });
  });

  describe('moveToArchive action', () => {
    // Helper to create TaskWithSubTasks from mock task
    const createTaskWithSubTasks = (
      taskOverrides: Partial<Task>,
      subTasks: Task[] = [],
    ): TaskWithSubTasks => ({
      ...createMockTask(taskOverrides),
      subTasks,
    });

    // Helper to create archive action with tasks
    const createArchiveAction = (tasks: TaskWithSubTasks[]) =>
      TaskSharedActions.moveToArchive({ tasks });

    it('should remove tasks and subtasks from all associated tags', () => {
      const testState = createStateWithExistingTasks(
        ['parent-task', 'subtask1', 'subtask2', 'keep-task'],
        [],
        ['parent-task', 'subtask1', 'subtask2', 'keep-task'],
        ['parent-task', 'subtask1', 'keep-task'],
      );

      // Add another tag
      testState[TAG_FEATURE_NAME].entities.tag2 = createMockTag({
        id: 'tag2',
        title: 'Tag 2',
        taskIds: ['subtask2', 'keep-task'],
      });
      (testState[TAG_FEATURE_NAME].ids as string[]) = [
        ...(testState[TAG_FEATURE_NAME].ids as string[]),
        'tag2',
      ];

      // Update task entities to match expected state (handleMoveToArchive reads from state)
      testState[TASK_FEATURE_NAME].entities['parent-task'] = {
        ...testState[TASK_FEATURE_NAME].entities['parent-task'],
        subTaskIds: ['subtask1', 'subtask2'],
      } as Task;
      testState[TASK_FEATURE_NAME].entities.subtask2 = {
        ...testState[TASK_FEATURE_NAME].entities.subtask2,
        tagIds: ['tag1', 'tag2'],
        parentId: 'parent-task',
      } as Task;
      testState[TASK_FEATURE_NAME].entities.subtask1 = {
        ...testState[TASK_FEATURE_NAME].entities.subtask1,
        parentId: 'parent-task',
      } as Task;

      const subtask1 = createMockTask({
        id: 'subtask1',
        projectId: 'project1',
        tagIds: ['tag1'],
        parentId: 'parent-task',
      });
      const subtask2 = createMockTask({
        id: 'subtask2',
        projectId: 'project1',
        tagIds: ['tag1', 'tag2'],
        parentId: 'parent-task',
      });

      const tasksToArchive: TaskWithSubTasks[] = [
        createTaskWithSubTasks(
          {
            id: 'parent-task',
            projectId: 'project1',
            tagIds: ['tag1'],
            subTaskIds: ['subtask1', 'subtask2'],
          },
          [subtask1, subtask2],
        ),
      ];

      const action = createArchiveAction(tasksToArchive);

      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', {
            taskIds: ['keep-task'],
          }),
          ...expectTagUpdates({
            tag1: { taskIds: ['keep-task'] },
            tag2: { taskIds: ['keep-task'] },
            TODAY: { taskIds: ['keep-task'] },
          }),
        },
        action,
        testState,
      );
    });

    it('should handle archiving tasks from multiple projects', () => {
      const testState = createStateWithExistingTasks(
        ['task1'],
        [],
        ['task1', 'task2'],
        [],
      );

      // Add second project
      testState[PROJECT_FEATURE_NAME].entities.project2 = createMockProject({
        id: 'project2',
        title: 'Project 2',
        taskIds: ['task2'],
      });
      (testState[PROJECT_FEATURE_NAME].ids as string[]) = [
        ...(testState[PROJECT_FEATURE_NAME].ids as string[]),
        'project2',
      ];

      // Update task2 entity to have correct projectId (createStateWithExistingTasks
      // only sets projectId for tasks in project1's taskIds/backlogTaskIds)
      testState[TASK_FEATURE_NAME].entities.task2 = {
        ...testState[TASK_FEATURE_NAME].entities.task2,
        projectId: 'project2',
      } as Task;

      const tasksToArchive: TaskWithSubTasks[] = [
        createTaskWithSubTasks({
          id: 'task1',
          projectId: 'project1',
          tagIds: ['tag1'],
        }),
        createTaskWithSubTasks({
          id: 'task2',
          projectId: 'project2',
          tagIds: ['tag1'],
        }),
      ];

      const action = createArchiveAction(tasksToArchive);

      expectStateUpdate(
        {
          ...expectProjectUpdate('project1', {
            taskIds: [],
          }),
          ...expectProjectUpdate('project2', {
            taskIds: [],
          }),
          ...expectTagUpdates({
            tag1: { taskIds: [] },
          }),
        },
        action,
        testState,
      );
    });
  });

  describe('restoreTask action', () => {
    const createRestoreAction = (
      taskOverrides: Partial<Task> = {},
      subTasks: Task[] = [],
    ) =>
      TaskSharedActions.restoreTask({
        task: createMockTask(taskOverrides),
        subTasks,
      });

    it('should atomically restore only the parent into captured Today', () => {
      const today = '2026-01-05';
      const subTasks = [
        createMockTask({
          id: 'subtask1',
          parentId: 'task1',
          dueDay: '2025-12-30',
          dueWithTime: new Date('2025-12-30T10:00:00Z').getTime(),
          remindAt: new Date('2025-12-30T09:55:00Z').getTime(),
          tagIds: [TODAY_TAG.id],
        }),
        createMockTask({
          id: 'subtask2',
          parentId: 'task1',
          dueDay: '2025-12-31',
          dueWithTime: new Date('2025-12-31T10:00:00Z').getTime(),
          remindAt: new Date('2025-12-31T09:55:00Z').getTime(),
          tagIds: [TODAY_TAG.id],
        }),
      ];
      const action = TaskSharedActions.restoreTask({
        task: createMockTask({
          dueDay: today,
          dueWithTime: Number.NaN,
          remindAt: new Date('2025-12-30T09:55:00Z').getTime(),
          subTaskIds: ['subtask1', 'subtask2'],
          tagIds: ['tag1', TODAY_TAG.id],
        }),
        subTasks,
        restoreToToday: {
          today,
          startOfNextDayDiffMs: 0,
        },
      });
      const replayState = {
        ...baseState,
        [appStateFeatureKey]: {
          todayStr: '2026-01-06',
          startOfNextDayDiffMs: 0,
        },
      } as RootState;

      metaReducer(replayState, action);

      const restoredState = mockReducer.calls.mostRecent().args[0] as RootState;
      const restoredParent = restoredState[TASK_FEATURE_NAME].entities.task1;
      const restoredSubTask1 = restoredState[TASK_FEATURE_NAME].entities.subtask1;
      const restoredSubTask2 = restoredState[TASK_FEATURE_NAME].entities.subtask2;
      expect(restoredParent?.dueDay).toBe(today);
      expect(restoredParent?.dueWithTime).toBeUndefined();
      expect(restoredParent?.remindAt).toBeUndefined();
      expect(restoredParent?.subTaskIds).toEqual(['subtask1', 'subtask2']);
      expect(restoredParent?.tagIds).not.toContain(TODAY_TAG.id);
      expect(restoredSubTask1?.parentId).toBe('task1');
      expect(restoredSubTask1?.dueDay).toBeUndefined();
      expect(restoredSubTask1?.dueWithTime).toBeUndefined();
      expect(restoredSubTask1?.remindAt).toBeUndefined();
      expect(restoredSubTask1?.tagIds).not.toContain(TODAY_TAG.id);
      expect(restoredSubTask2?.parentId).toBe('task1');
      expect(restoredSubTask2?.dueDay).toBeUndefined();
      expect(restoredSubTask2?.dueWithTime).toBeUndefined();
      expect(restoredSubTask2?.remindAt).toBeUndefined();
      expect(restoredSubTask2?.tagIds).not.toContain(TODAY_TAG.id);
      expect(restoredState[TAG_FEATURE_NAME].entities[TODAY_TAG.id]?.taskIds).toEqual([
        'task1',
      ]);
    });

    it('should keep markerless restore out of Today', () => {
      const action = createRestoreAction();

      metaReducer(baseState, action);

      const restoredState = mockReducer.calls.mostRecent().args[0] as RootState;
      expect(restoredState[TASK_FEATURE_NAME].entities.task1?.dueDay).toBeUndefined();
      expect(restoredState[TAG_FEATURE_NAME].entities[TODAY_TAG.id]?.taskIds).toEqual([]);
    });
  });

  describe('updateTask action', () => {
    const createUpdateTaskAction = (taskId: string, changes: Partial<Task>) =>
      TaskSharedActions.updateTask({
        task: { id: taskId, changes },
      });

    it('should handle isDone updates and set doneOn timestamp', () => {
      const testState = createStateWithExistingTasks(['task1'], [], ['task1']);
      const action = createUpdateTaskAction('task1', {
        isDone: true,
      });

      expectStateUpdate(
        {
          [TASK_FEATURE_NAME]: jasmine.objectContaining({
            entities: jasmine.objectContaining({
              task1: jasmine.objectContaining({
                isDone: true,
                doneOn: jasmine.any(Number), // Should set timestamp
              }),
            }),
          }),
        },
        action,
        testState,
      );
    });
  });

  describe('deleteProject action', () => {
    it('marks new project deletions with delete-wins conflict semantics', () => {
      const action = TaskSharedActions.deleteProject({
        projectId: 'project-1',
        noteIds: [],
        allTaskIds: [],
      });

      expect(action.projectDeleteWins).toBeTrue();
    });
  });

  describe('planTasksForToday action', () => {
    it('should add new tasks to the top of Today tag', () => {
      const testState = createStateWithExistingTasks([], [], [], ['existing-task']);
      // Add task entities that will be planned for today
      testState[TASK_FEATURE_NAME].entities['task1'] = createMockTask({
        id: 'task1',
        tagIds: [],
        projectId: undefined,
      });
      testState[TASK_FEATURE_NAME].entities['task2'] = createMockTask({
        id: 'task2',
        tagIds: [],
        projectId: undefined,
      });
      (testState[TASK_FEATURE_NAME].ids as string[]).push('task1', 'task2');
      const action = TaskSharedActions.planTasksForToday({
        taskIds: ['task1', 'task2'],
        parentTaskMap: {},
      });

      expectStateUpdate(
        expectTagUpdate('TODAY', { taskIds: ['task1', 'task2', 'existing-task'] }),
        action,
        testState,
      );
    });

    it('should not add tasks that are already in Today tag', () => {
      const testState = createStateWithExistingTasks(
        [],
        [],
        [],
        ['task1', 'existing-task'],
      );
      // Add task2 entity (task1 and existing-task already exist from createStateWithExistingTasks)
      testState[TASK_FEATURE_NAME].entities['task2'] = createMockTask({
        id: 'task2',
        tagIds: [],
        projectId: undefined,
      });
      (testState[TASK_FEATURE_NAME].ids as string[]).push('task2');
      const action = TaskSharedActions.planTasksForToday({
        taskIds: ['task1', 'task2'],
        parentTaskMap: {},
      });

      expectStateUpdate(
        expectTagUpdate('TODAY', { taskIds: ['task2', 'task1', 'existing-task'] }),
        action,
        testState,
      );
    });

    it('should handle parentTaskMap filtering', () => {
      const testState = createStateWithExistingTasks([], [], [], ['parent-task']);
      testState[TASK_FEATURE_NAME].entities['parent-task'] = createMockTask({
        id: 'parent-task',
        dueDay: getDbDateStr(),
        tagIds: [],
        projectId: undefined,
      });
      // Add task entities for subtask1 and task2
      testState[TASK_FEATURE_NAME].entities['subtask1'] = createMockTask({
        id: 'subtask1',
        parentId: 'parent-task',
        tagIds: [],
        projectId: undefined,
      });
      testState[TASK_FEATURE_NAME].entities['task2'] = createMockTask({
        id: 'task2',
        tagIds: [],
        projectId: undefined,
      });
      (testState[TASK_FEATURE_NAME].ids as string[]).push('subtask1', 'task2');
      const action = TaskSharedActions.planTasksForToday({
        taskIds: ['subtask1', 'task2'],
        parentTaskMap: { subtask1: 'parent-task' },
      });

      expectStateUpdate(
        expectTagUpdate('TODAY', { taskIds: ['task2', 'parent-task'] }),
        action,
        testState,
      );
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
  });

  describe('PlannerActions.planTaskForDay action', () => {
    const createPlanTaskForDayAction = (
      task: Task,
      day: string,
      isAddToTop: boolean = false,
    ) =>
      PlannerActions.planTaskForDay({
        task,
        day,
        isAddToTop,
      });

    it('should reorder task in Today tag when already in Today and planned for today', () => {
      const todayStr = getDbDateStr();
      const testState = createStateWithExistingTasks([], [], [], ['task1', 'other-task']);
      // Set task1.tagIds to already include TODAY for board-style consistency test
      (testState as any).tasks.entities['task1'].tagIds = ['TODAY'];
      const task = createMockTask({ id: 'task1', tagIds: ['TODAY'] });
      const action = createPlanTaskForDayAction(task, todayStr, false);

      // Task gets reordered to end of TODAY tag (isAddToTop=false)
      expectStateUpdate(
        expectTagUpdate('TODAY', { taskIds: ['other-task', 'task1'] }),
        action,
        testState,
      );
    });

    it('should update planner days but not Today tag when task is not in Today and planned for different day', () => {
      const testState = createStateWithExistingTasks([], [], [], ['other-task']);
      const task = createMockTask({ id: 'task1' });
      const action = createPlanTaskForDayAction(task, 'tomorrow', false);

      expectStateUpdate(
        {
          // Today tag should be unchanged
          ...expectTagUpdate('TODAY', { taskIds: ['other-task'] }),
          // Planner days should have the task added to 'tomorrow'
          [plannerFeatureKey]: jasmine.objectContaining({
            days: jasmine.objectContaining({
              tomorrow: ['task1'],
            }),
          }),
        },
        action,
        testState,
      );
    });
  });
});
