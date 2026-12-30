import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { ScannedActionsSubject } from '@ngrx/store';
import { TaskService } from './task.service';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { WorkContextService } from '../work-context/work-context.service';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { DateService } from '../../core/date/date.service';
import { Router } from '@angular/router';
import { TaskArchiveService } from '../archive/task-archive.service';
import { GlobalConfigService } from '../config/global-config.service';
import { MiscConfig } from '../config/global-config.model';
import { TaskFocusService } from './task-focus.service';
import { ImexViewService } from '../../imex/imex-meta/imex-view.service';
import { DEFAULT_TASK, Task, TaskWithSubTasks } from './task.model';
import { WorkContextType } from '../work-context/work-context.model';
import {
  moveTaskDownInTodayList,
  moveTaskUpInTodayList,
} from '../work-context/store/work-context-meta.actions';
import { of, Subject } from 'rxjs';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import {
  setCurrentTask,
  unsetCurrentTask,
  setSelectedTask,
  addSubTask,
  moveSubTaskToTop,
  moveSubTaskToBottom,
} from './store/task.actions';
import { TaskDetailTargetPanel } from './task.model';
import { TODAY_TAG } from '../tag/tag.const';
import { INBOX_PROJECT } from '../project/project.const';
import { signal, WritableSignal } from '@angular/core';
import { DeletedTaskIssueSidecarService } from '../issue/two-way-sync/deleted-task-issue-sidecar.service';
import { TaskTimeSyncService } from './task-time-sync.service';
import { selectTaskEntities } from './store/task.selectors';
import { RepeatSeriesOfferService } from '../task-repeat-cfg/repeat-series-offer.service';

describe('TaskService', () => {
  let service: TaskService;
  let store: MockStore;
  let repeatSeriesOfferSpy: jasmine.SpyObj<RepeatSeriesOfferService>;
  let deletedTaskIssueSidecar: DeletedTaskIssueSidecarService;
  let taskTimeSync: TaskTimeSyncService;
  let tickSubject: Subject<{ duration: number; date: string }>;
  let miscSignal: WritableSignal<Partial<MiscConfig> | undefined>;

  const createMockTask = (id: string, overrides: Partial<Task> = {}): Task =>
    ({
      ...DEFAULT_TASK,
      id,
      title: `Task ${id}`,
      created: Date.now(),
      projectId: 'test-project',
      ...overrides,
    }) as Task;

  const createMockTaskWithSubTasks = (
    task: Task,
    subTasks: Task[] = [],
  ): TaskWithSubTasks => ({
    ...task,
    subTasks,
  });

  beforeEach(() => {
    tickSubject = new Subject();

    const workContextServiceSpy = jasmine.createSpyObj('WorkContextService', [''], {
      activeWorkContextType: WorkContextType.PROJECT,
      activeWorkContextId: 'test-project',
      mainListTaskIds$: of(['task-1', 'task-2']),
      backlogTaskIds$: of([]),
      undoneTaskIds$: of([]),
      undoneBacklogTaskIds$: of([]),
      startableTasksForActiveContext$: of([]),
      activeWorkContext$: of({
        id: 'test-project',
        type: WorkContextType.PROJECT,
        taskIds: ['task-1', 'task-2'],
      }),
    });

    const globalTrackingIntervalServiceSpy = jasmine.createSpyObj(
      'GlobalTrackingIntervalService',
      [''],
      {
        tick$: tickSubject.asObservable(),
      },
    );

    const dateServiceSpy = jasmine.createSpyObj('DateService', [
      'todayStr',
      'getStartOfNextDayDiffMs',
    ]);
    dateServiceSpy.todayStr.and.returnValue('2026-01-05');
    dateServiceSpy.getStartOfNextDayDiffMs.and.returnValue(0);

    const routerSpy = jasmine.createSpyObj('Router', ['navigate']);
    routerSpy.navigate.and.returnValue(Promise.resolve(true));

    const taskArchiveServiceSpy = jasmine.createSpyObj('TaskArchiveService', [
      'load',
      'updateTask',
      'updateTasks',
      'getById',
      'roundTimeSpent',
    ]);
    taskArchiveServiceSpy.load.and.returnValue(
      Promise.resolve({ ids: [], entities: {} }),
    );
    taskArchiveServiceSpy.getById.and.returnValue(Promise.resolve(null));

    miscSignal = signal<Partial<MiscConfig> | undefined>({
      isShowProductivityTipLonger: false,
    });

    const globalConfigServiceSpy = jasmine.createSpyObj('GlobalConfigService', [''], {
      cfg: signal({
        tasks: { defaultProjectId: null },
        reminder: { defaultTaskRemindOption: 'AT_START' },
        appFeatures: { isTimeTrackingEnabled: true },
      }),
      misc: miscSignal,
      tasks: signal({ defaultProjectId: null }),
      appFeatures: signal({ isTimeTrackingEnabled: true }),
    });

    const taskFocusServiceSpy = jasmine.createSpyObj('TaskFocusService', [''], {
      lastFocusedTaskComponent: signal(null),
    });

    const imexViewServiceSpy = jasmine.createSpyObj('ImexViewService', [''], {
      isDataImportInProgress$: of(false),
    });

    repeatSeriesOfferSpy = jasmine.createSpyObj('RepeatSeriesOfferService', [
      'offerTagChange',
      'offerNotesChange',
    ]);

    TestBed.configureTestingModule({
      providers: [
        TaskService,
        ScannedActionsSubject,
        provideMockStore({
          initialState: {
            tasks: {
              ids: ['task-1', 'task-2'],
              entities: {
                ['task-1']: createMockTask('task-1'),
                ['task-2']: createMockTask('task-2'),
              },
              currentTaskId: null,
              selectedTaskId: null,
              taskDetailTargetPanel: null,
              isDataLoaded: true,
            },
          },
          selectors: [],
        }),
        { provide: WorkContextService, useValue: workContextServiceSpy },
        {
          provide: GlobalTrackingIntervalService,
          useValue: globalTrackingIntervalServiceSpy,
        },
        { provide: DateService, useValue: dateServiceSpy },
        { provide: Router, useValue: routerSpy },
        { provide: TaskArchiveService, useValue: taskArchiveServiceSpy },
        { provide: GlobalConfigService, useValue: globalConfigServiceSpy },
        { provide: TaskFocusService, useValue: taskFocusServiceSpy },
        { provide: ImexViewService, useValue: imexViewServiceSpy },
        { provide: RepeatSeriesOfferService, useValue: repeatSeriesOfferSpy },
      ],
    });

    service = TestBed.inject(TaskService);
    store = TestBed.inject(MockStore);
    deletedTaskIssueSidecar = TestBed.inject(DeletedTaskIssueSidecarService);
    taskTimeSync = TestBed.inject(TaskTimeSyncService);

    spyOn(store, 'dispatch').and.callThrough();
  });

  afterEach(() => {
    store.resetSelectors();
  });

  describe('setCurrentId', () => {
    it('should dispatch setCurrentTask when id is provided', () => {
      service.setCurrentId('task-1');

      expect(store.dispatch).toHaveBeenCalledWith(setCurrentTask({ id: 'task-1' }));
    });

    it('should dispatch unsetCurrentTask when id is null', () => {
      service.setCurrentId(null);

      expect(store.dispatch).toHaveBeenCalledWith(unsetCurrentTask());
    });
  });

  describe('setSelectedId', () => {
    it('should dispatch setSelectedTask with default panel', () => {
      service.setSelectedId('task-1');

      expect(store.dispatch).toHaveBeenCalledWith(
        setSelectedTask({
          id: 'task-1',
          taskDetailTargetPanel: TaskDetailTargetPanel.Default,
        }),
      );
    });

    it('should dispatch setSelectedTask with specified panel', () => {
      service.setSelectedId('task-1', TaskDetailTargetPanel.Attachments);

      expect(store.dispatch).toHaveBeenCalledWith(
        setSelectedTask({
          id: 'task-1',
          taskDetailTargetPanel: TaskDetailTargetPanel.Attachments,
        }),
      );
    });

    it('should handle null id', () => {
      service.setSelectedId(null);

      expect(store.dispatch).toHaveBeenCalledWith(
        setSelectedTask({
          id: null,
          taskDetailTargetPanel: TaskDetailTargetPanel.Default,
        }),
      );
    });
  });

  describe('setSelectedIdToParentAndSwitchContextIfNecessary', () => {
    // The open project lists task-1 and task-2.
    const openParent = async (
      parentId: string,
      shownParentId?: string,
    ): Promise<unknown> => {
      spyOn(service, 'getByIdOnce$').and.returnValue(
        of(createMockTask(parentId, { projectId: 'project-of-parent' })),
      );
      await service.setSelectedIdToParentAndSwitchContextIfNecessary(
        createMockTask('sub', { parentId }),
        shownParentId,
      );
      return TestBed.inject(Router).navigate;
    };
    const expectSelected = (id: string): void => {
      expect(store.dispatch).toHaveBeenCalledOnceWith(
        setSelectedTask({ id, taskDetailTargetPanel: TaskDetailTargetPanel.Default }),
      );
    };

    it('selects a parent that is listed here', async () => {
      expect(await openParent('task-1')).not.toHaveBeenCalled();
      expectSelected('task-1');
    });

    it('goes to the project of a parent that is not', async () => {
      expect(await openParent('elsewhere')).toHaveBeenCalledOnceWith([
        'project/project-of-parent/tasks',
      ]);
      expectSelected('elsewhere');
    });

    it('selects the middle task in the row of its stored parent', async () => {
      expect(await openParent('task-1', 'middle')).not.toHaveBeenCalled();
      expectSelected('middle');
    });

    // On Today, for example, where the stored parent may not be planned.
    it('stays where only the middle task is listed', async () => {
      expect(await openParent('elsewhere', 'task-2')).not.toHaveBeenCalled();
      expectSelected('task-2');
    });

    it('goes to the project of the stored parent where neither is listed', async () => {
      expect(await openParent('elsewhere', 'middle')).toHaveBeenCalledOnceWith([
        'project/project-of-parent/tasks',
      ]);
      expectSelected('middle');
    });
  });

  describe('pauseCurrent', () => {
    it('should dispatch unsetCurrentTask', () => {
      service.pauseCurrent();

      expect(store.dispatch).toHaveBeenCalledWith(unsetCurrentTask());
    });
  });

  describe('add', () => {
    it('should dispatch addTask with correct payload', () => {
      const id = service.add('New Task');

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: TaskSharedActions.addTask.type,
        }),
      );
      expect(id).toBeTruthy();
    });

    it('should create task with project context', () => {
      service.add('New Task');

      const dispatchCall = (store.dispatch as jasmine.Spy).calls.mostRecent();
      const action = dispatchCall.args[0] as ReturnType<typeof TaskSharedActions.addTask>;

      expect(action.task.projectId).toBe('test-project');
      expect(action.workContextType).toBe(WorkContextType.PROJECT);
    });

    it('should pass isAddToBacklog flag', () => {
      service.add('New Task', true);

      const dispatchCall = (store.dispatch as jasmine.Spy).calls.mostRecent();
      const action = dispatchCall.args[0] as ReturnType<typeof TaskSharedActions.addTask>;

      expect(action.isAddToBacklog).toBe(true);
    });

    it('should pass isAddToBottom flag', () => {
      service.add('New Task', false, {}, true);

      const dispatchCall = (store.dispatch as jasmine.Spy).calls.mostRecent();
      const action = dispatchCall.args[0] as ReturnType<typeof TaskSharedActions.addTask>;

      expect(action.isAddToBottom).toBe(true);
    });

    it('should merge additional fields', () => {
      service.add('New Task', false, { notes: 'Test notes' });

      const dispatchCall = (store.dispatch as jasmine.Spy).calls.mostRecent();
      const action = dispatchCall.args[0] as ReturnType<typeof TaskSharedActions.addTask>;

      expect(action.task.notes).toBe('Test notes');
    });

    it('should include auto-plan context when adding a task with a deadline today', () => {
      service.add('New Task', false, { deadlineDay: '2026-01-05' });

      const dispatchCall = (store.dispatch as jasmine.Spy).calls.mostRecent();
      const action = dispatchCall.args[0] as ReturnType<typeof TaskSharedActions.addTask>;

      expect(action.autoPlanToday).toBe('2026-01-05');
      expect(action.autoPlanStartOfNextDayDiffMs).toBe(0);
    });
  });

  describe('addToToday', () => {
    it('should dispatch planTasksForToday', () => {
      const task = createMockTaskWithSubTasks(createMockTask('task-1'));

      service.addToToday(task);

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.planTasksForToday({
          taskIds: ['task-1'],
          today: '2026-01-05',
          startOfNextDayDiffMs: 0,
        }),
      );
    });
  });

  describe('remove', () => {
    it('should dispatch deleteTask', () => {
      const task = createMockTaskWithSubTasks(createMockTask('task-1'));

      service.remove(task);

      expect(store.dispatch).toHaveBeenCalledWith(TaskSharedActions.deleteTask({ task }));
    });

    it('should clear pending time for the task and its subtasks', () => {
      const clearOneSpy = spyOn(taskTimeSync, 'clearOne');
      const subTask = createMockTask('subtask-1', { parentId: 'task-1' });
      const task = createMockTaskWithSubTasks(
        createMockTask('task-1', { subTaskIds: ['subtask-1'] }),
        [subTask],
      );

      service.remove(task);

      expect(clearOneSpy).toHaveBeenCalledWith('task-1');
      expect(clearOneSpy).toHaveBeenCalledWith('subtask-1');
    });

    // The payload also feeds "Recently deleted" and the calendar effects, so a
    // row listing only some subtasks must not shorten it.
    it('should dispatch all stored subtasks when the row lists only some', () => {
      const doneSub = createMockTask('done-sub', { parentId: 'parent', isDone: true });
      const openSub = createMockTask('open-sub', { parentId: 'parent' });
      const parent = createMockTask('parent', { subTaskIds: ['done-sub', 'open-sub'] });
      store.overrideSelector(selectTaskEntities, {
        parent,
        ['done-sub']: doneSub,
        ['open-sub']: openSub,
      });
      store.refreshState();

      service.remove(createMockTaskWithSubTasks(parent, [doneSub]));

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.deleteTask({
          task: { ...parent, subTasks: [doneSub, openSub] },
        }),
      );
    });

    // Regression: deleting a sub-task via keyboard shortcut (Backspace) passes the
    // raw Task entity, which has no `subTasks` array — remove() must not throw. #9280
    it('should still dispatch when removing a sub-task without a subTasks array', () => {
      const clearOneSpy = spyOn(taskTimeSync, 'clearOne');
      const subTask = createMockTask('subtask-1', {
        parentId: 'task-1',
      }) as TaskWithSubTasks;

      expect(() => service.remove(subTask)).not.toThrow();
      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.deleteTask({ task: subTask }),
      );
      expect(clearOneSpy).toHaveBeenCalledWith('subtask-1');
    });
  });

  describe('removeMultipleTasks', () => {
    it('should dispatch deleteTasks with snapshots for conflict recovery', () => {
      service.removeMultipleTasks(['task-1', 'task-2']);

      const action = (store.dispatch as jasmine.Spy).calls.mostRecent().args[0] as
        | (ReturnType<typeof TaskSharedActions.deleteTasks> & { tasks?: Task[] })
        | undefined;
      expect(action?.taskIds).toEqual(['task-1', 'task-2']);
      expect(action?.tasks?.map(({ id }) => id)).toEqual(['task-1', 'task-2']);
    });

    it('should populate sidecar with issue info before dispatch', () => {
      spyOn(deletedTaskIssueSidecar, 'set');
      service.removeMultipleTasks(['task-1', 'task-2']);

      expect(deletedTaskIssueSidecar.set).toHaveBeenCalledWith([]);
    });

    it('should include cascade-deleted subtasks in conflict-recovery snapshots', () => {
      const clearOneSpy = spyOn(taskTimeSync, 'clearOne');
      const parent = createMockTask('parent', { subTaskIds: ['subtask'] });
      const subtask = createMockTask('subtask', { parentId: 'parent' });
      store.overrideSelector(selectTaskEntities, { parent, subtask });
      store.refreshState();

      service.removeMultipleTasks(['parent']);

      const action = (store.dispatch as jasmine.Spy).calls.mostRecent().args[0] as
        | ReturnType<typeof TaskSharedActions.deleteTasks>
        | undefined;
      expect(action?.taskIds).toEqual(['parent']);
      expect(action?.tasks?.map(({ id }) => id)).toEqual(['parent', 'subtask']);
      expect(clearOneSpy.calls.allArgs()).toEqual([['parent'], ['subtask']]);
    });

    it('records a parent that keeps a subtask outside the delete', () => {
      const parent = createMockTask('parent', { subTaskIds: ['sub-1', 'sub-2'] });
      const sub1 = createMockTask('sub-1', { parentId: 'parent' });
      const sub2 = createMockTask('sub-2', { parentId: 'parent' });
      store.overrideSelector(selectTaskEntities, {
        parent,
        ['sub-1']: sub1,
        ['sub-2']: sub2,
      });
      store.refreshState();

      service.removeMultipleTasks(['sub-1']);

      const action = (store.dispatch as jasmine.Spy).calls.mostRecent().args[0] as
        | ReturnType<typeof TaskSharedActions.deleteTasks>
        | undefined;
      expect(action?.parentIdsKeepingSubTasks).toEqual(['parent']);
    });
  });

  describe('update', () => {
    it('should dispatch updateTask with changes', () => {
      service.update('task-1', { title: 'Updated Title' });

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { title: 'Updated Title' } },
        }),
      );
    });

    it('should mark the action to skip short syntax only when asked', () => {
      service.update('task-1', { title: 'Call Bob #work' }, true);

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { title: 'Call Bob #work' } },
          isIgnoreShortSyntax: true,
        }),
      );
    });

    it('should flush pending time before replacing timeSpentOnDay', () => {
      const flushOneSpy = spyOn(taskTimeSync, 'flushOne');

      service.update('task-1', {
        timeSpentOnDay: { ['2026-01-05']: 30000 },
      });

      expect(flushOneSpy).toHaveBeenCalledWith('task-1');
    });

    it('should not flush pending time for unrelated task updates', () => {
      const flushOneSpy = spyOn(taskTimeSync, 'flushOne');

      service.update('task-1', { title: 'Updated Title' });

      expect(flushOneSpy).not.toHaveBeenCalled();
    });

    it('should capture linked and reverse-linked subtasks for project moves', () => {
      const parent = createMockTask('parent', { subTaskIds: ['listed-subtask'] });
      const listedSubTask = createMockTask('listed-subtask', {
        parentId: 'parent',
      });
      const reverseLinkedSubTask = createMockTask('reverse-linked-subtask', {
        parentId: 'parent',
      });
      store.setState({
        tasks: {
          ids: ['parent', 'listed-subtask', 'reverse-linked-subtask'],
          entities: {
            parent,
            ['listed-subtask']: listedSubTask,
            ['reverse-linked-subtask']: reverseLinkedSubTask,
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
        },
      });
      store.refreshState();

      service.update('parent', { projectId: 'project-2', title: 'Moved' });

      const expectedAction = TaskSharedActions.updateTask({
        task: {
          id: 'parent',
          changes: { projectId: 'project-2', title: 'Moved' },
        },
        projectMoveSubTaskIds: ['listed-subtask', 'reverse-linked-subtask'],
      });
      expect(store.dispatch).toHaveBeenCalledWith(expectedAction);
      expect(expectedAction.meta.entityIds).toEqual([
        'parent',
        'listed-subtask',
        'reverse-linked-subtask',
      ]);
    });
  });

  describe('updateTags', () => {
    it('should dispatch updateTask with unique tagIds', () => {
      const task = createMockTask('task-1');

      service.updateTags(task, ['tag-1', 'tag-2', 'tag-1']);

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { tagIds: ['tag-1', 'tag-2'] } },
        }),
      );
    });

    it('should offer the edit to the repeat series before dispatching', () => {
      const task = createMockTask('task-1');
      repeatSeriesOfferSpy.offerTagChange.and.callFake(() =>
        expect(store.dispatch).not.toHaveBeenCalled(),
      );

      service.updateTags(task, ['tag-1']);

      expect(repeatSeriesOfferSpy.offerTagChange).toHaveBeenCalledOnceWith(task, [
        'tag-1',
      ]);
    });
  });

  describe('updateNotes', () => {
    it('should offer the edit to the repeat series before dispatching', () => {
      const task = createMockTask('task-1');
      repeatSeriesOfferSpy.offerNotesChange.and.callFake(() =>
        expect(store.dispatch).not.toHaveBeenCalled(),
      );

      service.updateNotes(task, 'New');

      expect(repeatSeriesOfferSpy.offerNotesChange).toHaveBeenCalledOnceWith(task, 'New');
      expect(store.dispatch).toHaveBeenCalledOnceWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { notes: 'New' } },
        }),
      );
    });
  });

  describe('moveToCurrentWorkContext', () => {
    // a move, not a tag edit of the occurrence
    it('should retag without offering to the repeat series', () => {
      const workContextService = TestBed.inject(WorkContextService);
      const getter = (
        prop: 'activeWorkContextType' | 'activeWorkContextId',
      ): jasmine.Spy =>
        Object.getOwnPropertyDescriptor(workContextService, prop)!.get as jasmine.Spy;
      getter('activeWorkContextType').and.returnValue(WorkContextType.TAG);
      getter('activeWorkContextId').and.returnValue('tag-x');

      service.moveToCurrentWorkContext(createMockTask('task-1', { tagIds: ['a'] }));

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { tagIds: ['tag-x'] } },
        }),
      );
      expect(repeatSeriesOfferSpy.offerTagChange).not.toHaveBeenCalled();
    });
  });

  describe('removeTagsForAllTask', () => {
    it('should dispatch removeTagsForAllTasks', () => {
      service.removeTagsForAllTask(['tag-1', 'tag-2']);

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.removeTagsForAllTasks({ tagIdsToRemove: ['tag-1', 'tag-2'] }),
      );
    });
  });

  describe('setDone', () => {
    it('should update task with isDone: true', () => {
      service.setDone('task-1');

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { isDone: true } },
        }),
      );
    });
  });

  describe('setUnDone', () => {
    it('should update task with isDone: false', () => {
      service.setUnDone('task-1');

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { isDone: false } },
        }),
      );
    });
  });

  describe('toggleDoneWithAnimation', () => {
    const mockReducedMotion = (matches: boolean): jasmine.Spy =>
      spyOn(globalThis, 'matchMedia').and.callFake(
        (query: string) =>
          ({
            matches: query === '(prefers-reduced-motion: reduce)' && matches,
          }) as MediaQueryList,
      );

    it('should delay setDone by 200ms when animations are enabled', fakeAsync(() => {
      mockReducedMotion(false);
      const setAnimation = jasmine.createSpy('setAnimation');

      service.toggleDoneWithAnimation('task-1', false, setAnimation);

      expect(setAnimation).toHaveBeenCalledWith(true);
      expect(store.dispatch).not.toHaveBeenCalled();

      tick(199);
      expect(store.dispatch).not.toHaveBeenCalled();

      tick(1);
      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { isDone: true } },
        }),
      );
    }));

    it('should mark task done immediately when OS prefers reduced motion', () => {
      mockReducedMotion(true);
      const setAnimation = jasmine.createSpy('setAnimation');

      service.toggleDoneWithAnimation('task-1', false, setAnimation);

      expect(setAnimation).toHaveBeenCalledWith(false);
      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { isDone: true } },
        }),
      );
    });

    it('should mark task done immediately when in-app animations are disabled', () => {
      const matchMediaSpy = mockReducedMotion(false);
      miscSignal.set({ isDisableAnimations: true });
      const setAnimation = jasmine.createSpy('setAnimation');

      service.toggleDoneWithAnimation('task-1', false, setAnimation);

      expect(matchMediaSpy).not.toHaveBeenCalled();
      expect(setAnimation).toHaveBeenCalledWith(false);
      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { isDone: true } },
        }),
      );
    });

    it('should mark task undone immediately without delay or media query', () => {
      const matchMediaSpy = mockReducedMotion(false);
      const setAnimation = jasmine.createSpy('setAnimation');

      service.toggleDoneWithAnimation('task-1', true, setAnimation);

      expect(matchMediaSpy).not.toHaveBeenCalled();
      expect(setAnimation).toHaveBeenCalledWith(false);
      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { isDone: false } },
        }),
      );
    });

    it('should fall back to 200ms delay when misc config is undefined', fakeAsync(() => {
      mockReducedMotion(false);
      miscSignal.set(undefined);
      const setAnimation = jasmine.createSpy('setAnimation');

      service.toggleDoneWithAnimation('task-1', false, setAnimation);

      expect(setAnimation).toHaveBeenCalledWith(true);
      tick(200);
      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { isDone: true } },
        }),
      );
    }));

    it('should fall back to 200ms delay when matchMedia is unavailable', fakeAsync(() => {
      const originalMatchMedia = globalThis.matchMedia;
      Object.defineProperty(globalThis, 'matchMedia', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      try {
        const setAnimation = jasmine.createSpy('setAnimation');

        service.toggleDoneWithAnimation('task-1', false, setAnimation);

        expect(setAnimation).toHaveBeenCalledWith(true);
        tick(200);
        expect(store.dispatch).toHaveBeenCalledWith(
          TaskSharedActions.updateTask({
            task: { id: 'task-1', changes: { isDone: true } },
          }),
        );
      } finally {
        Object.defineProperty(globalThis, 'matchMedia', {
          value: originalMatchMedia,
          configurable: true,
          writable: true,
        });
      }
    }));

    describe('while the checkmark animation is running', () => {
      const setAnimation = (): void => {};
      const doneAction = TaskSharedActions.updateTask({
        task: { id: 'task-1', changes: { isDone: true } },
      });
      const setTasks = (tasks: Task[]): void => {
        store.setState({
          tasks: {
            ids: tasks.map((t) => t.id),
            entities: Object.fromEntries(tasks.map((t) => [t.id, t])),
            currentTaskId: null,
            selectedTaskId: null,
            taskDetailTargetPanel: null,
            isDataLoaded: true,
          },
        });
        store.refreshState();
      };

      beforeEach(() => mockReducedMotion(false));

      it('should leave the task open when it is unticked', fakeAsync(() => {
        const setAnimationSpy = jasmine.createSpy('setAnimation');
        service.toggleDoneWithAnimation('task-1', false, setAnimationSpy);
        tick(100);
        service.toggleDoneWithAnimation('task-1', false, setAnimationSpy);
        tick(1000);

        expect(setAnimationSpy.calls.allArgs()).toEqual([[true], [false]]);
        expect(store.dispatch).not.toHaveBeenCalled();
      }));

      it('should complete once when it is unticked and ticked again', fakeAsync(() => {
        service.toggleDoneWithAnimation('task-1', false, setAnimation);
        tick(50);
        service.toggleDoneWithAnimation('task-1', false, setAnimation);
        tick(50);
        service.toggleDoneWithAnimation('task-1', false, setAnimation);
        tick(1000);

        expect(store.dispatch).toHaveBeenCalledOnceWith(doneAction);
      }));

      it('should complete each task when several are ticked', fakeAsync(() => {
        service.toggleDoneWithAnimation('task-1', false, setAnimation);
        service.toggleDoneWithAnimation('task-2', false, setAnimation);
        tick(1000);

        expect(store.dispatch).toHaveBeenCalledTimes(2);
      }));

      it('should not dispatch again when the task was completed elsewhere', fakeAsync(() => {
        service.toggleDoneWithAnimation('task-1', false, setAnimation);
        setTasks([createMockTask('task-1', { isDone: true })]);
        tick(1000);

        expect(store.dispatch).not.toHaveBeenCalled();
      }));

      it('should not dispatch when the task was deleted', fakeAsync(() => {
        service.toggleDoneWithAnimation('task-1', false, setAnimation);
        setTasks([createMockTask('task-2')]);
        tick(1000);

        expect(store.dispatch).not.toHaveBeenCalled();
      }));
    });
  });

  describe('markIssueUpdatesAsRead', () => {
    it('should update task with issueWasUpdated: false', () => {
      service.markIssueUpdatesAsRead('task-1');

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { issueWasUpdated: false } },
        }),
      );
    });
  });

  describe('moveUp and moveDown', () => {
    const workContext = { workContextId: 'test-project' };
    let list: HTMLElement;
    let row: HTMLElement;

    beforeEach(() => {
      // A section shows `IN_SECTION`, so the main list has no row for it.
      const ctxService = TestBed.inject(WorkContextService);
      (
        Object.getOwnPropertyDescriptor(ctxService, 'undoneTaskIds$')!.get as jasmine.Spy
      ).and.returnValue(of(['A', 'IN_SECTION', 'B']));
      list = document.createElement('task-list');
      list.innerHTML = '<task id="t-A"></task><task id="t-B"></task>';
      row = list.querySelector<HTMLElement>('#t-A')!;
    });

    it('should pass only tasks that the list of the row shows', async () => {
      await service.moveDown('A', undefined, false, row);
      await service.moveUp('A', undefined, false, row);

      const expected = {
        ...workContext,
        taskId: 'A',
        workContextType: WorkContextType.PROJECT,
        doneTaskIds: ['A', 'B'],
      };
      expect(store.dispatch).toHaveBeenCalledWith(moveTaskDownInTodayList(expected));
      expect(store.dispatch).toHaveBeenCalledWith(moveTaskUpInTodayList(expected));
    });

    it('should pass any open task without a row on screen', async () => {
      await service.moveDown('A', undefined, false);

      expect(store.dispatch).toHaveBeenCalledWith(
        moveTaskDownInTodayList({
          ...workContext,
          taskId: 'A',
          workContextType: WorkContextType.PROJECT,
          doneTaskIds: ['A', 'IN_SECTION', 'B'],
        }),
      );
    });
  });

  describe('moveToTop', () => {
    it('should dispatch moveSubTaskToTop for subtask', () => {
      service.moveToTop('subtask-1', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledWith(
        moveSubTaskToTop({ id: 'subtask-1', parentId: 'parent-1' }),
      );
    });
  });

  describe('moveToBottom', () => {
    it('should dispatch moveSubTaskToBottom for subtask', () => {
      service.moveToBottom('subtask-1', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledWith(
        moveSubTaskToBottom({ id: 'subtask-1', parentId: 'parent-1' }),
      );
    });
  });

  describe('addSubTaskTo', () => {
    it('should dispatch addSubTask', () => {
      const id = service.addSubTaskTo('parent-1', { title: 'Subtask' });

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: addSubTask.type,
          parentId: 'parent-1',
        }),
      );
      expect(id).toBeTruthy();
    });

    it('should keep a further subtask from taking over the parent times', () => {
      store.overrideSelector(selectTaskEntities, {
        ['parent-1']: createMockTask('parent-1', { subTaskIds: ['existing'] }),
      });
      store.refreshState();

      service.addSubTaskTo('parent-1', { title: 'Subtask' });

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({ type: addSubTask.type, isIgnoreParentTimes: true }),
      );
    });

    it('should not focus the new subtask when it already has a title', () => {
      spyOn(service, 'focusTaskById');

      service.addSubTaskTo('parent-1', { title: 'Subtask' });

      expect(service.focusTaskById).not.toHaveBeenCalled();
    });

    it('should focus the new subtask for editing when it is empty', () => {
      spyOn(service, 'focusTaskById');

      const id = service.addSubTaskTo('parent-1');

      expect(service.focusTaskById).toHaveBeenCalledWith(id, true);
    });
  });

  describe('moveToProject', () => {
    it('should dispatch moveToOtherProject', () => {
      const task = createMockTaskWithSubTasks(createMockTask('task-1'));

      service.moveToProject(task, 'new-project');

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.moveToOtherProject({
          task,
          targetProjectId: 'new-project',
        }),
      );
    });

    it('should throw error for subtask', () => {
      const subtask = createMockTaskWithSubTasks(
        createMockTask('subtask-1', { parentId: 'parent-1' }),
      );

      expect(() => service.moveToProject(subtask, 'new-project')).toThrowError(
        'Wrong task model',
      );
    });
  });

  describe('createNewTaskWithDefaults', () => {
    it('should create task with default values', () => {
      const task = service.createNewTaskWithDefaults({ title: 'Test Task' });

      expect(task.title).toBe('Test Task');
      expect(task.id).toBeTruthy();
      expect(task.created).toBeTruthy();
      expect(task.projectId).toBe('test-project');
    });

    it('should set projectId for project context', () => {
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        workContextType: WorkContextType.PROJECT,
        workContextId: 'my-project',
      });

      expect(task.projectId).toBe('my-project');
    });

    it('should set tagIds for tag context (non-TODAY)', () => {
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        workContextType: WorkContextType.TAG,
        workContextId: 'my-tag',
      });

      expect(task.tagIds).toContain('my-tag');
    });

    it('should NOT set tagIds for TODAY tag context', () => {
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        workContextType: WorkContextType.TAG,
        workContextId: TODAY_TAG.id,
      });

      expect(task.tagIds).not.toContain(TODAY_TAG.id);
    });

    it('should set dueDay for TODAY tag context', () => {
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        workContextType: WorkContextType.TAG,
        workContextId: TODAY_TAG.id,
      });

      expect(task.dueDay).toBeTruthy();
    });

    // With a start-of-next-day offset, 01:00 still belongs to yesterday: the
    // calendar date would hide the new task from Today until the next day
    it('should set the logical today, not the calendar day, for TODAY', () => {
      jasmine.clock().install();
      // calendar day 2026-01-06; the DateService mock's logical today is 2026-01-05
      jasmine.clock().mockDate(new Date(2026, 0, 6, 1));
      try {
        const task = service.createNewTaskWithDefaults({
          title: 'Test',
          workContextType: WorkContextType.TAG,
          workContextId: TODAY_TAG.id,
        });

        expect(task.dueDay).toBe('2026-01-05');
      } finally {
        jasmine.clock().uninstall();
      }
    });

    // The TODAY default is keyed on `'dueDay' in additional`, not on its value,
    // so a caller can opt out by passing the key as undefined. addSubTaskTo and
    // PluginBridgeService.addTask both rely on this to keep a task created
    // through an API from inheriting a due date from whichever view happens to
    // be active. Losing it would silently re-date every such task.
    it('should NOT set dueDay for TODAY tag context when the caller passes the key', () => {
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        additional: { dueDay: undefined },
        workContextType: WorkContextType.TAG,
        workContextId: TODAY_TAG.id,
      });

      expect(task.dueDay).toBeUndefined();
    });

    it('should use custom id if provided', () => {
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        id: 'custom-id',
      });

      expect(task.id).toBe('custom-id');
    });

    it('should merge additional fields', () => {
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        additional: {
          notes: 'Some notes',
          timeEstimate: 3600000,
        },
      });

      expect(task.notes).toBe('Some notes');
      expect(task.timeEstimate).toBe(3600000);
    });

    it('should use INBOX_PROJECT if no projectId available', () => {
      // Create a task with TAG context but no default project configured
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        workContextType: WorkContextType.TAG,
        workContextId: 'some-tag',
      });

      // Should fallback to INBOX_PROJECT since no default is configured
      expect(task.projectId).toBe(INBOX_PROJECT.id);
    });

    it('should use INBOX_PROJECT when cfg() returns undefined', () => {
      // Simulate config not being loaded yet (e.g., during early sync)
      const globalConfigService = TestBed.inject(GlobalConfigService) as any;
      globalConfigService.cfg.set(undefined);

      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        workContextType: WorkContextType.TAG,
        workContextId: 'some-tag',
      });

      expect(task.projectId).toBe(INBOX_PROJECT.id);
    });

    it('should use INBOX_PROJECT when cfg().tasks is undefined', () => {
      // Simulate partial/corrupted config during sync
      const globalConfigService = TestBed.inject(GlobalConfigService) as any;
      globalConfigService.cfg.set({ reminder: {}, appFeatures: {} });

      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        workContextType: WorkContextType.TAG,
        workContextId: 'some-tag',
      });

      expect(task.projectId).toBe(INBOX_PROJECT.id);
    });

    it('should clear invalid dueDay from additional fields', () => {
      // Prevent devError from throwing (it calls alert + confirm -> throws if true)
      if (!jasmine.isSpy(window.alert)) {
        spyOn(window, 'alert');
      }
      if (!jasmine.isSpy(window.confirm)) {
        spyOn(window, 'confirm').and.returnValue(false);
      } else {
        (window.confirm as jasmine.Spy).and.returnValue(false);
      }

      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        additional: { dueDay: '-/-/2026' as any },
      });

      expect(task.dueDay).toBeUndefined();
    });

    it('should clear invalid deadlineDay from additional fields', () => {
      // Prevent devError from throwing (it calls alert + confirm -> throws if true)
      if (!jasmine.isSpy(window.alert)) {
        spyOn(window, 'alert');
      }
      if (!jasmine.isSpy(window.confirm)) {
        spyOn(window, 'confirm').and.returnValue(false);
      } else {
        (window.confirm as jasmine.Spy).and.returnValue(false);
      }

      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        additional: { deadlineDay: '3/14/2026' as any },
      });

      expect(task.deadlineDay).toBeUndefined();
    });

    it('should preserve valid dueDay from additional fields', () => {
      const task = service.createNewTaskWithDefaults({
        title: 'Test',
        additional: { dueDay: '2026-03-21' },
      });

      expect(task.dueDay).toBe('2026-03-21');
    });
  });

  describe('getByIdOnce$', () => {
    it('should return observable that completes after one emission', (done) => {
      store.overrideSelector('selectTaskById', createMockTask('task-1'));

      let emissionCount = 0;
      service.getByIdOnce$('task-1').subscribe({
        next: (task) => {
          emissionCount++;
          expect(task).toBeTruthy();
        },
        complete: () => {
          expect(emissionCount).toBe(1);
          done();
        },
      });
    });
  });

  describe('addTimeSpent', () => {
    it('should dispatch addTimeSpent action', () => {
      const task = createMockTask('task-1');

      service.addTimeSpent(task, 60000);

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: '[TimeTracking] Add time spent',
          task,
          duration: 60000,
        }),
      );
    });

    it('should use provided date', () => {
      const task = createMockTask('task-1');

      service.addTimeSpent(task, 60000, '2026-01-01');

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          date: '2026-01-01',
        }),
      );
    });
  });

  describe('batched time sync', () => {
    it('captures a delta-only operation when the accumulator flushes', () => {
      const task = createMockTask('task-1', {
        timeSpentOnDay: { ['2026-01-05']: 300000 },
        timeSpent: 300000,
      });
      store.setState({
        tasks: {
          ids: ['task-1'],
          entities: { ['task-1']: task },
          currentTaskId: 'task-1',
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
        },
      });
      store.refreshState();
      TestBed.inject(TaskTimeSyncService).accumulate('task-1', 60000, '2026-01-05');

      service.flushAccumulatedTimeSpent();

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: '[TimeTracking] Sync time spent',
          taskId: 'task-1',
          date: '2026-01-05',
          duration: 60000,
        }),
      );
      const action = (store.dispatch as jasmine.Spy).calls
        .allArgs()
        .map(([dispatchedAction]) => dispatchedAction)
        .find(
          (dispatchedAction) =>
            dispatchedAction.type === '[TimeTracking] Sync time spent',
        ) as Record<string, unknown>;
      expect(action['timeSpentForDay']).toBeUndefined();
    });
  });

  describe('addTimeSpentAndSync', () => {
    it('should dispatch both addTimeSpent and syncTimeSpent', () => {
      const task = createMockTask('task-1', {
        timeSpentOnDay: { ['2026-01-05']: 120000 },
        timeSpent: 120000,
      });
      const flushOneSpy = spyOn(taskTimeSync, 'flushOne');

      service.addTimeSpentAndSync(task, 60000);

      expect(flushOneSpy).toHaveBeenCalledWith('task-1');
      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: '[TimeTracking] Add time spent',
          task,
          duration: 60000,
          date: '2026-01-05',
        }),
      );
      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: '[TimeTracking] Sync time spent',
          taskId: 'task-1',
          duration: 60000,
          date: '2026-01-05',
        }),
      );
    });

    it('should use same date for both dispatches', () => {
      const task = createMockTask('task-1');

      service.addTimeSpentAndSync(task, 5000);

      const calls = (store.dispatch as jasmine.Spy).calls.allArgs();
      const addCall = calls.find(
        ([a]: any) => a.type === '[TimeTracking] Add time spent',
      );
      const syncCall = calls.find(
        ([a]: any) => a.type === '[TimeTracking] Sync time spent',
      );

      expect(addCall).toBeTruthy();
      expect(syncCall).toBeTruthy();
      expect(addCall![0].date).toBe(syncCall![0].date);
    });

    it('should not mark time for today as back-filled', () => {
      const task = createMockTask('task-1');

      service.addTimeSpentAndSync(task, 5000, '2026-01-05');

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: '[TimeTracking] Add time spent',
          date: '2026-01-05',
          isBackfill: false,
        }),
      );
    });

    it('should add and sync time for a past day as back-filled', () => {
      const task = createMockTask('task-1');
      const flushOneSpy = spyOn(taskTimeSync, 'flushOne');

      service.addTimeSpentAndSync(task, 5000, '2026-01-02');

      expect(flushOneSpy).toHaveBeenCalledWith('task-1');
      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: '[TimeTracking] Add time spent',
          task,
          duration: 5000,
          date: '2026-01-02',
          isBackfill: true,
        }),
      );
      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: '[TimeTracking] Sync time spent',
          taskId: 'task-1',
          duration: 5000,
          date: '2026-01-02',
        }),
      );
    });

    it('should not dispatch when duration is zero', () => {
      const task = createMockTask('task-1');
      (store.dispatch as jasmine.Spy).calls.reset();

      service.addTimeSpentAndSync(task, 0);

      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('should not dispatch when duration is negative', () => {
      const task = createMockTask('task-1');
      (store.dispatch as jasmine.Spy).calls.reset();

      service.addTimeSpentAndSync(task, -1000);

      expect(store.dispatch).not.toHaveBeenCalled();
    });
  });

  describe('removeTimeSpent', () => {
    it('should dispatch removeTimeSpent action', () => {
      const flushOneSpy = spyOn(taskTimeSync, 'flushOne');

      service.removeTimeSpent('task-1', 30000);

      expect(flushOneSpy).toHaveBeenCalledWith('task-1');
      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: '[Task] Remove time spent',
          id: 'task-1',
          duration: 30000,
        }),
      );
    });
  });

  describe('toggleStartTask', () => {
    it('should dispatch toggleStart when time tracking is enabled', () => {
      service.toggleStartTask();

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({ type: '[Task] Toggle start' }),
      );
    });
  });

  // Note: convertToMainTask requires complex selector mocking that doesn't work well
  // with the current test setup. It's better tested via integration tests.

  describe('focusLastFocusedTask', () => {
    it('restores the same connected row even when another copy has the same id', () => {
      const original = document.createElement('task');
      const duplicate = document.createElement('task');
      original.id = duplicate.id = 't-focus-lifetime';
      original.tabIndex = duplicate.tabIndex = 0;
      document.body.append(original, duplicate);
      try {
        original.focus();
        original.blur();
        service.focusLastFocusedTask();
        expect(document.activeElement).toBe(original);
      } finally {
        original.remove();
        duplicate.remove();
      }
    });
  });

  describe('focusTaskById', () => {
    let created: HTMLElement[];

    const addTaskEl = (id: string, focusable: boolean): HTMLElement => {
      const el = document.createElement('div');
      el.id = `t-${id}`;
      if (focusable) {
        el.tabIndex = 0;
      } else {
        // display:none mirrors a copy inside a collapsed expansion panel: in the
        // DOM (matched by querySelectorAll) but unable to receive focus.
        el.style.display = 'none';
      }
      document.body.appendChild(el);
      created.push(el);
      return el;
    };

    beforeEach(() => {
      created = [];
      // Run the double requestAnimationFrame synchronously.
      spyOn(window, 'requestAnimationFrame').and.callFake(
        (cb: FrameRequestCallback): number => {
          cb(0);
          return 0;
        },
      );
    });

    afterEach(() => created.forEach((el) => el.remove()));

    it('focuses the last copy when it is focusable (in-panel preference, #7120)', () => {
      addTaskEl('X', true);
      const last = addTaskEl('X', true);

      service.focusTaskById('X', false);

      expect(document.activeElement).toBe(last);
    });

    it('falls back to an earlier copy when the last one cannot take focus', () => {
      const visible = addTaskEl('X', true);
      addTaskEl('X', false); // collapsed/hidden in-panel copy, last in DOM

      service.focusTaskById('X', false);

      expect(document.activeElement).toBe(visible);
    });

    it('does nothing when no element matches', () => {
      const active = document.activeElement;
      service.focusTaskById('missing', false);
      expect(document.activeElement).toBe(active);
    });
  });
});
