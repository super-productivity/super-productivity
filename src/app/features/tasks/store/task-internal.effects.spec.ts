import { TestBed } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { Action } from '@ngrx/store';
import { BehaviorSubject, Subject } from 'rxjs';
import { TaskInternalEffects } from './task-internal.effects';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  addSubTask,
  setCurrentTask,
  toggleStart,
  unsetCurrentTask,
} from './task.actions';
import { selectTaskFeatureState } from './task.selectors';
import {
  selectConfigFeatureState,
  selectTasksConfig,
} from '../../config/store/global-config.reducer';
import { DEFAULT_TASK, Task, TaskState } from '../task.model';
import { WorkContextService } from '../../work-context/work-context.service';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { GlobalConfigState, TasksConfig } from '../../config/global-config.model';
import { WorkContextType } from '../../work-context/work-context.model';
import { selectTodayTaskIds } from '../../work-context/store/work-context.selectors';
import { DateService } from '../../../core/date/date.service';
import { IN_PROGRESS_TAG, TODAY_TAG } from '../../tag/tag.const';
import { isAutomaticAction } from '../../calendar-integration/time-block/automatic-actions';
import { BatchOperation } from '@super-productivity/plugin-api';

describe('TaskInternalEffects', () => {
  let effects: TaskInternalEffects;
  let actions$: Subject<any>;
  let store: MockStore;
  let mainListTaskIds$: BehaviorSubject<string[]>;
  let dateService: jasmine.SpyObj<DateService>;
  let workContextServiceMock: {
    mainListTaskIds$: BehaviorSubject<string[]>;
    activeWorkContextId: string;
  };

  const createTask = (id: string, partial: Partial<Task> = {}): Task => ({
    ...DEFAULT_TASK,
    id,
    title: `Task ${id}`,
    projectId: 'project-1',
    created: Date.now(),
    ...partial,
  });

  const createTaskState = (
    tasks: Task[],
    currentTaskId: string | null = null,
    lastCurrentTaskId: string | null = null,
  ): TaskState => {
    const entities: { [id: string]: Task } = {};
    const ids: string[] = [];
    for (const task of tasks) {
      entities[task.id] = task;
      ids.push(task.id);
    }
    return {
      ids,
      entities,
      currentTaskId,
      selectedTaskId: null,
      taskDetailTargetPanel: null,
      lastCurrentTaskId,
      isDataLoaded: true,
    };
  };

  const createConfigState = (
    partial: Partial<GlobalConfigState> = {},
  ): GlobalConfigState => ({
    ...DEFAULT_GLOBAL_CONFIG,
    ...partial,
  });

  const createTasksConfig = (partial: Partial<TasksConfig> = {}): TasksConfig => ({
    ...DEFAULT_GLOBAL_CONFIG.tasks,
    ...partial,
  });

  const createAddTaskAction = (
    task: Task,
  ): ReturnType<typeof TaskSharedActions.addTask> =>
    TaskSharedActions.addTask({
      task,
      workContextId: 'project-1',
      workContextType: WorkContextType.PROJECT,
      isAddToBacklog: false,
      isAddToBottom: false,
    });

  beforeEach(() => {
    actions$ = new Subject<any>();
    mainListTaskIds$ = new BehaviorSubject<string[]>([]);
    dateService = jasmine.createSpyObj<DateService>('DateService', [
      'todayStr',
      'getStartOfNextDayDiffMs',
    ]);
    dateService.todayStr.and.returnValue('2026-01-05');
    dateService.getStartOfNextDayDiffMs.and.returnValue(0);

    workContextServiceMock = {
      mainListTaskIds$,
      activeWorkContextId: 'project-1',
    };

    TestBed.configureTestingModule({
      providers: [
        TaskInternalEffects,
        provideMockActions(() => actions$),
        provideMockStore({
          selectors: [
            {
              selector: selectTasksConfig,
              value: createTasksConfig({ isAutoMarkParentAsDone: true }),
            },
            { selector: selectTaskFeatureState, value: createTaskState([]) },
            { selector: selectConfigFeatureState, value: createConfigState() },
            { selector: selectTodayTaskIds, value: [] },
          ],
        }),
        { provide: WorkContextService, useValue: workContextServiceMock },
        { provide: LOCAL_ACTIONS, useValue: actions$ },
        { provide: DateService, useValue: dateService },
      ],
    });

    effects = TestBed.inject(TaskInternalEffects);
    store = TestBed.inject(MockStore);
  });

  afterEach(() => {
    store.resetSelectors();
  });

  describe('reassertOwnTagsAfterConvert$', () => {
    it('should re-assert kept tags after convertToSubTask (#9651)', (done) => {
      // State reflects the post-reducer result: task nested, own tags kept
      const parentTask = createTask('parent', { subTaskIds: ['task1'] });
      const task = createTask('task1', { parentId: 'parent', tagIds: ['tag1'] });
      store.overrideSelector(selectTaskFeatureState, createTaskState([parentTask, task]));
      store.refreshState();

      effects.reassertOwnTagsAfterConvert$.subscribe((action) => {
        expect(action.type).toBe(TaskSharedActions.updateTask.type);
        expect((action as any).task.id).toBe('task1');
        expect((action as any).task.changes.tagIds).toEqual(['tag1']);
        done();
      });

      actions$.next(
        TaskSharedActions.convertToSubTask({
          taskId: 'task1',
          targetParentId: 'parent',
          afterTaskId: null,
        }),
      );
    });

    it('should filter the virtual TODAY tag out of re-asserted tagIds (legacy-dirty data)', (done) => {
      const parentTask = createTask('parent', { subTaskIds: ['task1'] });
      const task = createTask('task1', {
        parentId: 'parent',
        tagIds: ['TODAY', 'tag1'],
      });
      store.overrideSelector(selectTaskFeatureState, createTaskState([parentTask, task]));
      store.refreshState();

      effects.reassertOwnTagsAfterConvert$.subscribe((action) => {
        expect((action as any).task.changes.tagIds).toEqual(['tag1']);
        done();
      });

      actions$.next(
        TaskSharedActions.convertToSubTask({
          taskId: 'task1',
          targetParentId: 'parent',
          afterTaskId: null,
        }),
      );
    });

    it('should NOT emit when tagIds contains only the virtual TODAY tag', (done) => {
      const parentTask = createTask('parent', { subTaskIds: ['task1'] });
      const task = createTask('task1', { parentId: 'parent', tagIds: ['TODAY'] });
      store.overrideSelector(selectTaskFeatureState, createTaskState([parentTask, task]));
      store.refreshState();

      let emitted = false;
      effects.reassertOwnTagsAfterConvert$.subscribe(() => {
        emitted = true;
      });

      actions$.next(
        TaskSharedActions.convertToSubTask({
          taskId: 'task1',
          targetParentId: 'parent',
          afterTaskId: null,
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should NOT emit for convertToSubTask when the task has no tags', (done) => {
      const parentTask = createTask('parent', { subTaskIds: ['task1'] });
      const task = createTask('task1', { parentId: 'parent', tagIds: [] });
      store.overrideSelector(selectTaskFeatureState, createTaskState([parentTask, task]));
      store.refreshState();

      let emitted = false;
      effects.reassertOwnTagsAfterConvert$.subscribe(() => {
        emitted = true;
      });

      actions$.next(
        TaskSharedActions.convertToSubTask({
          taskId: 'task1',
          targetParentId: 'parent',
          afterTaskId: null,
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should NOT emit when the convertToSubTask op was rejected by the guard', (done) => {
      // Post-reducer state unchanged: task still top-level with tags
      const task = createTask('task1', { tagIds: ['tag1'] });
      const otherTask = createTask('other', {});
      store.overrideSelector(selectTaskFeatureState, createTaskState([task, otherTask]));
      store.refreshState();

      let emitted = false;
      effects.reassertOwnTagsAfterConvert$.subscribe(() => {
        emitted = true;
      });

      actions$.next(
        TaskSharedActions.convertToSubTask({
          taskId: 'task1',
          targetParentId: 'other',
          afterTaskId: null,
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should re-assert own tags after convertToMainTask (#9651)', (done) => {
      // Post-reducer state: promoted with own tags kept
      const task = createTask('task1', { parentId: undefined, tagIds: ['tag2'] });
      store.overrideSelector(selectTaskFeatureState, createTaskState([task]));
      store.refreshState();

      effects.reassertOwnTagsAfterConvert$.subscribe((action) => {
        expect(action.type).toBe(TaskSharedActions.updateTask.type);
        expect((action as any).task.id).toBe('task1');
        expect((action as any).task.changes.tagIds).toEqual(['tag2']);
        done();
      });

      actions$.next(
        TaskSharedActions.convertToMainTask({
          task: createTask('task1', { parentId: 'parent', tagIds: ['tag2'] }),
          parentTagIds: ['tag1'],
        }),
      );
    });

    it('should emit for convertToMainTask when the payload is a stub without tagIds (drag path)', (done) => {
      const parentTask = createTask('parent', { tagIds: ['tag1'] });
      const task = createTask('task1', { parentId: undefined, tagIds: ['tag2'] });
      store.overrideSelector(selectTaskFeatureState, createTaskState([parentTask, task]));
      store.refreshState();

      effects.reassertOwnTagsAfterConvert$.subscribe((action) => {
        expect((action as any).task.changes.tagIds).toEqual(['tag2']);
        done();
      });

      actions$.next(
        TaskSharedActions.convertToMainTask({
          task: { id: 'task1', parentId: 'parent' } as Task,
        }),
      );
    });

    it('should NOT emit for convertToMainTask when own tags equal the parent tags', (done) => {
      const parentTask = createTask('parent', { tagIds: ['tag1'] });
      const task = createTask('task1', { parentId: undefined, tagIds: ['tag1'] });
      store.overrideSelector(selectTaskFeatureState, createTaskState([parentTask, task]));
      store.refreshState();

      let emitted = false;
      effects.reassertOwnTagsAfterConvert$.subscribe(() => {
        emitted = true;
      });

      actions$.next(
        TaskSharedActions.convertToMainTask({
          task: createTask('task1', { parentId: 'parent', tagIds: ['tag1'] }),
          parentTagIds: ['tag1'],
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should NOT emit for convertToMainTask when the task had no own tags (inherit fallback)', (done) => {
      // Post-reducer state: promoted with inherited parent tags
      const task = createTask('task1', { parentId: undefined, tagIds: ['tag1'] });
      store.overrideSelector(selectTaskFeatureState, createTaskState([task]));
      store.refreshState();

      let emitted = false;
      effects.reassertOwnTagsAfterConvert$.subscribe(() => {
        emitted = true;
      });

      actions$.next(
        TaskSharedActions.convertToMainTask({
          task: createTask('task1', { parentId: 'parent', tagIds: [] }),
          parentTagIds: ['tag1'],
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });
  });

  describe('onAllSubTasksDone$', () => {
    it('should mark parent as done when all subtasks are done and config enabled', (done) => {
      const parentTask = createTask('parent', {
        subTaskIds: ['sub1', 'sub2'],
        isDone: false,
      });
      const subTask1 = createTask('sub1', {
        parentId: 'parent',
        isDone: true,
      });
      // Note: State must reflect the RESULT of the action (sub2 is already done)
      // because withLatestFrom gets state AFTER reducer processes the action
      const subTask2 = createTask('sub2', {
        parentId: 'parent',
        isDone: true, // Already done in state when effect runs
      });

      store.overrideSelector(
        selectTasksConfig,
        createTasksConfig({ isAutoMarkParentAsDone: true }),
      );
      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parentTask, subTask1, subTask2]),
      );
      store.refreshState();

      effects.onAllSubTasksDone$.subscribe((action) => {
        expect(action.type).toBe(TaskSharedActions.updateTask.type);
        expect((action as any).task.id).toBe('parent');
        expect((action as any).task.changes.isDone).toBe(true);
        done();
      });

      // The action triggers the effect - state already has sub2 as done
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'sub2', changes: { isDone: true } },
        }),
      );
    });

    it('should NOT mark parent as done when config is disabled', (done) => {
      const parentTask = createTask('parent', {
        subTaskIds: ['sub1'],
        isDone: false,
      });
      const subTask1 = createTask('sub1', {
        parentId: 'parent',
        isDone: false,
      });

      store.overrideSelector(
        selectTasksConfig,
        createTasksConfig({ isAutoMarkParentAsDone: false }),
      );
      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parentTask, subTask1]),
      );
      store.refreshState();

      let emitted = false;
      effects.onAllSubTasksDone$.subscribe(() => {
        emitted = true;
      });

      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'sub1', changes: { isDone: true } },
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should NOT mark parent as done when not all subtasks are done', (done) => {
      const parentTask = createTask('parent', {
        subTaskIds: ['sub1', 'sub2'],
        isDone: false,
      });
      const subTask1 = createTask('sub1', {
        parentId: 'parent',
        isDone: false,
      });
      const subTask2 = createTask('sub2', {
        parentId: 'parent',
        isDone: false,
      });

      store.overrideSelector(
        selectTasksConfig,
        createTasksConfig({ isAutoMarkParentAsDone: true }),
      );
      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parentTask, subTask1, subTask2]),
      );
      store.refreshState();

      let emitted = false;
      effects.onAllSubTasksDone$.subscribe(() => {
        emitted = true;
      });

      // Mark only one subtask as done
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'sub1', changes: { isDone: true } },
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should mark parent as done when one subtask was completed and one is wont do', (done) => {
      const parentTask = createTask('parent', {
        subTaskIds: ['sub1', 'sub2'],
        isDone: false,
      });
      const subTask1 = createTask('sub1', { parentId: 'parent', isDone: true });
      const subTask2 = createTask('sub2', {
        parentId: 'parent',
        isDone: true,
        doneOn: 5,
        wontDoOn: 5,
      });

      store.overrideSelector(
        selectTasksConfig,
        createTasksConfig({ isAutoMarkParentAsDone: true }),
      );
      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parentTask, subTask1, subTask2]),
      );
      store.refreshState();

      effects.onAllSubTasksDone$.subscribe((action) => {
        expect((action as any).task.id).toBe('parent');
        expect((action as any).task.changes).toEqual({ isDone: true });
        done();
      });

      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'sub2', changes: { isDone: true, doneOn: 5, wontDoOn: 5 } },
        }),
      );
    });

    it('should NOT mark a parent done again when it already is', (done) => {
      const parentTask = createTask('parent', {
        subTaskIds: ['sub1'],
        isDone: true,
        doneOn: 5,
        wontDoOn: 5,
      });
      const subTask1 = createTask('sub1', { parentId: 'parent', isDone: true });

      store.overrideSelector(
        selectTasksConfig,
        createTasksConfig({ isAutoMarkParentAsDone: true }),
      );
      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parentTask, subTask1]),
      );
      store.refreshState();

      let emitted = false;
      effects.onAllSubTasksDone$.subscribe(() => {
        emitted = true;
      });

      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'sub1', changes: { isDone: true } },
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should NOT mark parent as done when all subtasks are wont do', (done) => {
      const parentTask = createTask('parent', {
        subTaskIds: ['sub1', 'sub2'],
        isDone: false,
      });
      const subTask1 = createTask('sub1', {
        parentId: 'parent',
        isDone: true,
        doneOn: 5,
        wontDoOn: 5,
      });
      const subTask2 = createTask('sub2', {
        parentId: 'parent',
        isDone: true,
        doneOn: 5,
        wontDoOn: 5,
      });

      store.overrideSelector(
        selectTasksConfig,
        createTasksConfig({ isAutoMarkParentAsDone: true }),
      );
      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parentTask, subTask1, subTask2]),
      );
      store.refreshState();

      let emitted = false;
      effects.onAllSubTasksDone$.subscribe(() => {
        emitted = true;
      });

      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'sub2', changes: { isDone: true, doneOn: 5, wontDoOn: 5 } },
        }),
      );

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });
  });

  describe('setDefaultEstimateIfNonGiven$', () => {
    it('should set default estimate for new task without estimate', (done) => {
      const newTask = createTask('new-task', { timeEstimate: 0 });
      const configState = createConfigState({
        timeTracking: {
          ...DEFAULT_GLOBAL_CONFIG.timeTracking,
          defaultEstimate: 3600000, // 1 hour
          defaultEstimateSubTasks: 1800000, // 30 min
        },
      });

      store.overrideSelector(selectConfigFeatureState, configState);
      store.refreshState();

      effects.setDefaultEstimateIfNonGiven$.subscribe((action) => {
        expect(action.type).toBe(TaskSharedActions.updateTask.type);
        expect((action as any).task.id).toBe('new-task');
        expect((action as any).task.changes.timeEstimate).toBe(3600000);
        done();
      });

      actions$.next(createAddTaskAction(newTask));
    });

    it('should set subtask-specific default estimate for new subtask', (done) => {
      const newSubTask = createTask('new-subtask', {
        timeEstimate: 0,
        parentId: 'parent',
      });
      const configState = createConfigState({
        timeTracking: {
          ...DEFAULT_GLOBAL_CONFIG.timeTracking,
          defaultEstimate: 3600000, // 1 hour
          defaultEstimateSubTasks: 1800000, // 30 min
        },
      });

      store.overrideSelector(selectConfigFeatureState, configState);
      store.refreshState();

      effects.setDefaultEstimateIfNonGiven$.subscribe((action) => {
        expect(action.type).toBe(TaskSharedActions.updateTask.type);
        expect((action as any).task.id).toBe('new-subtask');
        expect((action as any).task.changes.timeEstimate).toBe(1800000);
        done();
      });

      actions$.next(createAddTaskAction(newSubTask));
    });

    it('should mark the default estimate of a new task or subtask as automatic', () => {
      store.overrideSelector(
        selectConfigFeatureState,
        createConfigState({
          timeTracking: {
            ...DEFAULT_GLOBAL_CONFIG.timeTracking,
            defaultEstimate: 3600000,
            defaultEstimateSubTasks: 1800000,
          },
        }),
      );
      store.refreshState();
      const emitted: Action[] = [];
      effects.setDefaultEstimateIfNonGiven$.subscribe((action) => emitted.push(action));

      actions$.next(createAddTaskAction(createTask('new-task', { timeEstimate: 0 })));
      const task = createTask('new-subtask', { timeEstimate: 0 });
      actions$.next(addSubTask({ task, parentId: 'parent' }));

      expect(emitted.map(isAutomaticAction)).toEqual([true, true]);
    });

    it('should NOT set default estimate when task already has estimate', (done) => {
      const newTask = createTask('new-task', { timeEstimate: 7200000 }); // 2 hours
      const configState = createConfigState({
        timeTracking: {
          ...DEFAULT_GLOBAL_CONFIG.timeTracking,
          defaultEstimate: 3600000,
        },
      });

      store.overrideSelector(selectConfigFeatureState, configState);
      store.refreshState();

      let emitted = false;
      effects.setDefaultEstimateIfNonGiven$.subscribe(() => {
        emitted = true;
      });

      actions$.next(createAddTaskAction(newTask));

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should NOT set default estimate when default is 0', (done) => {
      const newTask = createTask('new-task', { timeEstimate: 0 });
      const configState = createConfigState({
        timeTracking: {
          ...DEFAULT_GLOBAL_CONFIG.timeTracking,
          defaultEstimate: 0,
        },
      });

      store.overrideSelector(selectConfigFeatureState, configState);
      store.refreshState();

      let emitted = false;
      effects.setDefaultEstimateIfNonGiven$.subscribe(() => {
        emitted = true;
      });

      actions$.next(createAddTaskAction(newTask));

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });
  });

  describe('reopenStartedDoneTask$', () => {
    it('should emit a persistent updateTask re-opening a started done task', (done) => {
      const task = createTask('task1', { isDone: true, doneOn: 1234 });

      store.overrideSelector(selectTaskFeatureState, createTaskState([task], 'task1'));
      store.refreshState();

      effects.reopenStartedDoneTask$.subscribe((action) => {
        expect(action).toEqual(
          TaskSharedActions.updateTask({
            task: { id: 'task1', changes: { isDone: false } },
          }),
        );
        expect(action.meta.isPersistent).toBe(true);
        done();
      });

      actions$.next(setCurrentTask({ id: 'task1' }));
    });

    it('should emit nothing when the started task is not done', () => {
      const task = createTask('task1', { isDone: false });

      store.overrideSelector(selectTaskFeatureState, createTaskState([task], 'task1'));
      store.refreshState();

      let emitted = false;
      effects.reopenStartedDoneTask$.subscribe(() => {
        emitted = true;
      });

      actions$.next(setCurrentTask({ id: 'task1' }));

      expect(emitted).toBe(false);
    });

    it('should emit nothing when no task ends up current', () => {
      const task = createTask('task1', { isDone: true });

      store.overrideSelector(selectTaskFeatureState, createTaskState([task], null));
      store.refreshState();

      let emitted = false;
      effects.reopenStartedDoneTask$.subscribe(() => {
        emitted = true;
      });

      actions$.next(setCurrentTask({ id: null }));

      expect(emitted).toBe(false);
    });

    it('should re-open the subtask that actually got started, not the parent from the action', (done) => {
      const parent = createTask('parent', { subTaskIds: ['sub1'], isDone: false });
      const subTask = createTask('sub1', { parentId: 'parent', isDone: true });

      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parent, subTask], 'sub1'),
      );
      store.refreshState();

      effects.reopenStartedDoneTask$.subscribe((action) => {
        expect(action.task).toEqual({ id: 'sub1', changes: { isDone: false } });
        done();
      });

      actions$.next(setCurrentTask({ id: 'parent' }));
    });

    it('should re-open the first subtask when a parent with only done subtasks is started', (done) => {
      const parent = createTask('parent', {
        subTaskIds: ['sub1', 'sub2'],
        isDone: false,
      });
      const sub1 = createTask('sub1', { parentId: 'parent', isDone: true });
      const sub2 = createTask('sub2', { parentId: 'parent', isDone: true });

      // The reducer falls back to subTaskIds[0] when every subtask is done.
      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parent, sub1, sub2], 'sub1'),
      );
      store.refreshState();

      effects.reopenStartedDoneTask$.subscribe((action) => {
        expect(action.task).toEqual({ id: 'sub1', changes: { isDone: false } });
        done();
      });

      actions$.next(setCurrentTask({ id: 'parent' }));
    });
  });

  describe('planStartedTaskForToday$', () => {
    it('should plan the started task for today when it is not in today', (done) => {
      const task = createTask('task1', { isDone: false });

      store.overrideSelector(selectTaskFeatureState, createTaskState([task], 'task1'));
      store.overrideSelector(selectTodayTaskIds, []);
      store.refreshState();

      effects.planStartedTaskForToday$.subscribe((action) => {
        expect(action).toEqual(
          TaskSharedActions.planTasksForToday({
            taskIds: ['task1'],
            today: '2026-01-05',
            startOfNextDayDiffMs: 0,
            parentTaskMap: { task1: undefined },
          }),
        );
        done();
      });

      actions$.next(setCurrentTask({ id: 'task1' }));
    });

    it('should not plan the started task when auto-add worked-on tasks is disabled', () => {
      const task = createTask('task1', { isDone: false });

      store.overrideSelector(
        selectTasksConfig,
        createTasksConfig({ isAutoAddWorkedOnToToday: false }),
      );
      store.overrideSelector(selectTaskFeatureState, createTaskState([task], 'task1'));
      store.overrideSelector(selectTodayTaskIds, []);
      store.refreshState();

      let emitted = false;
      effects.planStartedTaskForToday$.subscribe(() => {
        emitted = true;
      });

      actions$.next(setCurrentTask({ id: 'task1' }));

      expect(emitted).toBe(false);
    });

    it('should not move a task with an existing due day to today when started', () => {
      const task = createTask('task1', {
        isDone: false,
        dueDay: '2026-01-06',
      });

      store.overrideSelector(selectTaskFeatureState, createTaskState([task], 'task1'));
      store.overrideSelector(selectTodayTaskIds, []);
      store.refreshState();

      let emitted = false;
      effects.planStartedTaskForToday$.subscribe(() => {
        emitted = true;
      });

      actions$.next(setCurrentTask({ id: 'task1' }));

      expect(emitted).toBe(false);
    });

    it('should not move a task with a scheduled time to today when started', () => {
      const task = createTask('task1', {
        isDone: false,
        dueWithTime: new Date('2026-01-06T09:00:00Z').getTime(),
      });

      store.overrideSelector(selectTaskFeatureState, createTaskState([task], 'task1'));
      store.overrideSelector(selectTodayTaskIds, []);
      store.refreshState();

      let emitted = false;
      effects.planStartedTaskForToday$.subscribe(() => {
        emitted = true;
      });

      actions$.next(setCurrentTask({ id: 'task1' }));

      expect(emitted).toBe(false);
    });

    it('should not plan the started task again when it is already in today', (done) => {
      const task = createTask('task1', { isDone: false, dueDay: '2026-01-05' });

      store.overrideSelector(selectTaskFeatureState, createTaskState([task], 'task1'));
      store.overrideSelector(selectTodayTaskIds, ['task1']);
      store.refreshState();

      let emitted = false;
      effects.planStartedTaskForToday$.subscribe(() => {
        emitted = true;
      });

      actions$.next(setCurrentTask({ id: 'task1' }));

      setTimeout(() => {
        expect(emitted).toBe(false);
        done();
      }, 50);
    });

    it('should plan the actual started subtask when a parent task start selects it', (done) => {
      const parent = createTask('parent', {
        subTaskIds: ['sub1'],
        isDone: false,
      });
      const subTask = createTask('sub1', {
        parentId: 'parent',
        isDone: false,
      });

      store.overrideSelector(
        selectTaskFeatureState,
        createTaskState([parent, subTask], 'sub1'),
      );
      store.overrideSelector(selectTodayTaskIds, []);
      store.refreshState();

      effects.planStartedTaskForToday$.subscribe((action) => {
        expect(action).toEqual(
          TaskSharedActions.planTasksForToday({
            taskIds: ['sub1'],
            today: '2026-01-05',
            startOfNextDayDiffMs: 0,
            parentTaskMap: { sub1: 'parent' },
          }),
        );
        done();
      });

      actions$.next(setCurrentTask({ id: 'parent' }));
    });
  });

  describe('autoSetNextTask$', () => {
    it('should find next task on toggleStart when no current task', (done) => {
      const task1 = createTask('task1', { isDone: false });
      const task2 = createTask('task2', { isDone: false });
      const taskState = createTaskState([task1, task2], null);

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, createConfigState());
      mainListTaskIds$.next(['task1', 'task2']);
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(setCurrentTask.type);
        expect((action as any).id).toBe('task1');
        done();
      });

      actions$.next(toggleStart());
    });

    it('should resume undone lastCurrentTaskId on toggleStart even when another task is in-progress', (done) => {
      const task1 = createTask('task1', { isDone: false });
      const inProgress = createTask('inProgress', {
        isDone: false,
        tagIds: [IN_PROGRESS_TAG.id],
      });
      const taskState = createTaskState([task1, inProgress], null, 'task1');

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, createConfigState());
      mainListTaskIds$.next(['task1', 'inProgress']);
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(setCurrentTask.type);
        expect((action as any).id).toBe('task1');
        done();
      });

      actions$.next(toggleStart());
    });

    it('should prefer first undone in-progress task on toggleStart when no lastCurrentTaskId is set', (done) => {
      const task1 = createTask('task1', { isDone: false });
      const inProgress1 = createTask('inProgress1', {
        isDone: false,
        tagIds: [IN_PROGRESS_TAG.id],
      });
      const inProgress2 = createTask('inProgress2', {
        isDone: false,
        tagIds: [IN_PROGRESS_TAG.id],
      });
      const taskState = createTaskState([task1, inProgress1, inProgress2], null);

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, createConfigState());
      mainListTaskIds$.next(['task1', 'inProgress1', 'inProgress2']);
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(setCurrentTask.type);
        expect((action as any).id).toBe('inProgress1');
        done();
      });

      actions$.next(toggleStart());
    });

    it('should pick in-progress task on toggleStart when lastCurrentTaskId is done', (done) => {
      const lastTask = createTask('lastTask', { isDone: true });
      const task1 = createTask('task1', { isDone: false });
      const inProgress = createTask('inProgress', {
        isDone: false,
        tagIds: [IN_PROGRESS_TAG.id],
      });
      const taskState = createTaskState([lastTask, task1, inProgress], null, 'lastTask');

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, createConfigState());
      mainListTaskIds$.next(['lastTask', 'task1', 'inProgress']);
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(setCurrentTask.type);
        expect((action as any).id).toBe('inProgress');
        done();
      });

      actions$.next(toggleStart());
    });

    it('should ignore done in-progress tasks and fall back to first undone task on toggleStart', (done) => {
      const doneInProgress = createTask('doneInProgress', {
        isDone: true,
        tagIds: [IN_PROGRESS_TAG.id],
      });
      const task1 = createTask('task1', { isDone: false });
      const task2 = createTask('task2', { isDone: false });
      const taskState = createTaskState([doneInProgress, task1, task2], null);

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, createConfigState());
      mainListTaskIds$.next(['doneInProgress', 'task1', 'task2']);
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(setCurrentTask.type);
        expect((action as any).id).toBe('task1');
        done();
      });

      actions$.next(toggleStart());
    });

    it('should pick first undone subtask of an in-progress parent task on toggleStart', (done) => {
      const task1 = createTask('task1', { isDone: false });
      const parent = createTask('parent', {
        isDone: false,
        tagIds: [IN_PROGRESS_TAG.id],
        subTaskIds: ['sub1', 'sub2'],
      });
      const sub1 = createTask('sub1', { parentId: 'parent', isDone: true });
      const sub2 = createTask('sub2', { parentId: 'parent', isDone: false });
      const taskState = createTaskState([task1, parent, sub1, sub2], null);

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, createConfigState());
      mainListTaskIds$.next(['task1', 'parent']);
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(setCurrentTask.type);
        expect((action as any).id).toBe('sub2');
        done();
      });

      actions$.next(toggleStart());
    });

    describe('after a plugin batch update', () => {
      const runBatch = (
        tasks: Task[],
        currentTaskId: string | null,
        operations: BatchOperation[],
        isAutoStartNextTask = false,
      ): Action[] => {
        store.overrideSelector(
          selectTaskFeatureState,
          createTaskState(tasks, currentTaskId),
        );
        store.overrideSelector(
          selectConfigFeatureState,
          createConfigState({
            timeTracking: { ...DEFAULT_GLOBAL_CONFIG.timeTracking, isAutoStartNextTask },
          }),
        );
        mainListTaskIds$.next(tasks.map((task) => task.id));
        store.refreshState();

        const emitted: Action[] = [];
        effects.autoSetNextTask$.subscribe((action) => emitted.push(action));
        actions$.next(
          TaskSharedActions.batchUpdateForProject({
            projectId: 'project-1',
            operations,
            createdTaskIds: {},
          }),
        );
        return emitted;
      };
      const doneOp = (taskId: string): BatchOperation => ({
        type: 'update',
        taskId,
        updates: { isDone: true },
      });

      it('should stop the timer when the batch completes the tracked task', () => {
        const tasks = [createTask('task1', { isDone: true }), createTask('task2')];

        expect(runBatch(tasks, 'task1', [doneOp('task1')])).toEqual([unsetCurrentTask()]);
      });

      it('should start the next task when that is switched on', () => {
        const tasks = [createTask('task1', { isDone: true }), createTask('task2')];

        expect(runBatch(tasks, 'task1', [doneOp('task1')], true)).toEqual([
          setCurrentTask({ id: 'task2' }),
        ]);
      });

      it('should stop the timer when the batch deletes the tracked task', () => {
        const tasks = [createTask('task2')];

        expect(runBatch(tasks, 'task1', [{ type: 'delete', taskId: 'task1' }])).toEqual([
          unsetCurrentTask(),
        ]);
      });

      it('should leave the timer alone when the batch changes other tasks', () => {
        const tasks = [createTask('task1'), createTask('task2', { isDone: true })];

        expect(runBatch(tasks, 'task1', [doneOp('task2')])).toEqual([]);
        expect(runBatch(tasks, null, [doneOp('task2')])).toEqual([]);
      });

      // e.g. the reducer refuses the whole batch when it does not know the project
      it('should leave the timer alone when the tracked task did not get completed', () => {
        expect(runBatch([createTask('task1')], 'task1', [doneOp('task1')])).toEqual([]);
      });

      // A large batch goes out in parts, and a part can list a subtask that a
      // later part creates.
      it('should start the next task while a listed subtask does not exist yet', () => {
        const tasks = [
          createTask('task1', { isDone: true }),
          createTask('parent', { subTaskIds: ['not-created-yet'] }),
          createTask('task2'),
        ];

        expect(runBatch(tasks, 'task1', [doneOp('task1')], true)).toEqual([
          setCurrentTask({ id: 'task2' }),
        ]);
      });
    });

    describe('with appointments later today', () => {
      const at = (hour: number): number => new Date(2026, 0, 5, hour).getTime();

      const getNextId = (
        tasks: Task[],
        mainListIds: string[],
        action: Action = toggleStart(),
        currentTaskId: string | null = null,
        lastCurrentTaskId: string | null = null,
      ): string | undefined => {
        const config = createConfigState({
          timeTracking: {
            ...DEFAULT_GLOBAL_CONFIG.timeTracking,
            isAutoStartNextTask: true,
          },
        });
        store.overrideSelector(
          selectTaskFeatureState,
          createTaskState(tasks, currentTaskId, lastCurrentTaskId),
        );
        store.overrideSelector(selectConfigFeatureState, config);
        mainListTaskIds$.next(mainListIds);
        store.refreshState();
        let nextId: string | undefined;
        effects.autoSetNextTask$.subscribe((a) => {
          nextId = (a as ReturnType<typeof setCurrentTask>).id ?? undefined;
        });
        actions$.next(action);
        return nextId;
      };

      beforeEach(() => {
        jasmine.clock().install();
        jasmine.clock().mockDate(new Date(at(15)));
        workContextServiceMock.activeWorkContextId = TODAY_TAG.id;
      });

      afterEach(() => {
        jasmine.clock().uninstall();
      });

      const later = createTask('later', { dueWithTime: at(20) });
      const task1 = createTask('task1');

      it('should start the first task of the main list instead', () => {
        expect(getNextId([later, task1], ['later', 'task1'])).toBe('task1');
      });

      it('should start an appointment whose time has come', () => {
        const started = createTask('started', { dueWithTime: at(14) });
        expect(getNextId([started, task1], ['started', 'task1'])).toBe('started');
      });

      it('should skip a parent that is listed there for its subtask', () => {
        const parent = createTask('parent', { subTaskIds: ['subA', 'subB'] });
        const subA = createTask('subA', { parentId: 'parent' });
        const subB = createTask('subB', { parentId: 'parent', dueWithTime: at(20) });
        expect(getNextId([parent, subA, subB, task1], ['parent', 'task1'])).toBe('task1');
      });

      it('should start the appointment when nothing else is left', () => {
        const done = createTask('done', { isDone: true });
        expect(getNextId([later, done], ['later', 'done'])).toBe('later');
      });

      it('should demote a last tracked upcoming appointment when other work is available', () => {
        expect(
          getNextId([later, task1], ['later', 'task1'], toggleStart(), null, 'later'),
        ).toBe('task1');
      });

      it('should fall back to a last tracked upcoming appointment when nothing else is left', () => {
        const done = createTask('done', { isDone: true });
        expect(
          getNextId([later, done], ['later', 'done'], toggleStart(), null, 'later'),
        ).toBe('later');
      });

      it('should still prefer an appointment tagged as in progress', () => {
        const inProgress = { ...later, tagIds: [IN_PROGRESS_TAG.id] };
        expect(getNextId([task1, inProgress], ['task1', 'later'])).toBe('later');
      });

      it('should keep the list order outside of Today', () => {
        workContextServiceMock.activeWorkContextId = 'project-1';
        expect(getNextId([later, task1], ['later', 'task1'])).toBe('later');
      });

      it('should skip it when the next task starts after completing one', () => {
        const old = createTask('old', { isDone: true });
        const action = TaskSharedActions.updateTask({
          task: { id: 'old', changes: { isDone: true } },
        });
        expect(
          getNextId([old, later, task1], ['old', 'later', 'task1'], action, 'old'),
        ).toBe('task1');
      });
    });

    it('should unset current task on toggleStart when there is a current task', (done) => {
      const task1 = createTask('task1', { isDone: false });
      const taskState = createTaskState([task1], 'task1');

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, createConfigState());
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(unsetCurrentTask.type);
        done();
      });

      actions$.next(toggleStart());
    });

    it('should select next task when current task is marked done with autoStart enabled', (done) => {
      const task1 = createTask('task1', { isDone: true });
      const task2 = createTask('task2', { isDone: false });
      const taskState = createTaskState([task1, task2], 'task1');

      const configState = createConfigState({
        timeTracking: {
          ...DEFAULT_GLOBAL_CONFIG.timeTracking,
          isAutoStartNextTask: true,
        },
      });

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, configState);
      mainListTaskIds$.next(['task1', 'task2']);
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(setCurrentTask.type);
        expect((action as any).id).toBe('task2');
        done();
      });

      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task1', changes: { isDone: true } },
        }),
      );
    });

    it('should unset current task when task is marked done without autoStart', (done) => {
      const task1 = createTask('task1', { isDone: true });
      const task2 = createTask('task2', { isDone: false });
      const taskState = createTaskState([task1, task2], 'task1');

      const configState = createConfigState({
        timeTracking: {
          ...DEFAULT_GLOBAL_CONFIG.timeTracking,
          isAutoStartNextTask: false,
        },
      });

      store.overrideSelector(selectTaskFeatureState, taskState);
      store.overrideSelector(selectConfigFeatureState, configState);
      store.refreshState();

      effects.autoSetNextTask$.subscribe((action) => {
        expect(action.type).toBe(unsetCurrentTask.type);
        done();
      });

      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task1', changes: { isDone: true } },
        }),
      );
    });

    it('should keep the current task when other tasks are archived', () => {
      const task2 = createTask('task2');
      store.overrideSelector(selectTaskFeatureState, createTaskState([task2], 'task2'));
      store.refreshState();

      const emitted: string[] = [];
      effects.autoSetNextTask$.subscribe((action) => emitted.push(action.type));

      actions$.next(
        TaskSharedActions.moveToArchive({
          tasks: [{ ...createTask('task1', { isDone: true }), subTasks: [] }],
        }),
      );

      expect(emitted).toEqual([]);
    });

    it('should unset the current task when the archive removed it', () => {
      store.overrideSelector(selectTaskFeatureState, createTaskState([], null));
      store.refreshState();

      const emitted: string[] = [];
      effects.autoSetNextTask$.subscribe((action) => emitted.push(action.type));

      actions$.next(
        TaskSharedActions.moveToArchive({
          tasks: [{ ...createTask('task1', { isDone: true }), subTasks: [] }],
        }),
      );

      expect(emitted).toEqual([unsetCurrentTask.type]);
    });
  });
});
