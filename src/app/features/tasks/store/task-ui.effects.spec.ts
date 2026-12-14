import { PLAINSPACE_TYPE } from '../../issue/issue.const';
import { TestBed } from '@angular/core/testing';
import { defer, of, Subject, take } from 'rxjs';
import { TaskUiEffects } from './task-ui.effects';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { TaskService } from '../task.service';
import { SnackService } from '../../../core/snack/snack.service';
import { SnackParams } from '../../../core/snack/snack.model';
import { truncate } from '../../../util/truncate';
import { WorkContextService } from '../../work-context/work-context.service';
import { NavigateToTaskService } from '../../../core-ui/navigate-to-task/navigate-to-task.service';
import { NotifyService } from '../../../core/notify/notify.service';
import { BannerService } from '../../../core/banner/banner.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { Router } from '@angular/router';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  markAutoCompletedParentAction,
  markTaskNewlyCompletedForTest,
} from '../../../root-store/meta/undo-task-done.meta-reducer';
import { T } from '../../../t.const';
import { Task, TaskWithSubTasks } from '../task.model';
import { WorkContextType } from '../../work-context/work-context.model';
import { selectProjectById } from '../../project/store/project.selectors';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { LS } from '../../../core/persistence/storage-keys.const';
import { Action } from '@ngrx/store';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { DateService } from '../../../core/date/date.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import {
  selectTaskEntities,
  selectUnplannedDeadlineTasksForToday,
} from './task.selectors';
import { Banner } from '../../../core/banner/banner.model';
import { TaskMultiSelectService } from '../task-multi-select.service';

describe('TaskUiEffects', () => {
  let effects: TaskUiEffects;
  let actions$: Subject<Action>;
  let snackServiceMock: jasmine.SpyObj<SnackService>;
  let taskServiceMock: jasmine.SpyObj<TaskService>;
  let navigateToTaskServiceMock: jasmine.SpyObj<NavigateToTaskService>;
  let layoutServiceMock: jasmine.SpyObj<LayoutService>;
  let bannerServiceMock: jasmine.SpyObj<BannerService>;

  const createMockTask = (overrides: Partial<Task> = {}): Task =>
    ({
      id: 'task-123',
      title: 'Test Task',
      projectId: null,
      tagIds: [],
      subTaskIds: [],
      parentId: null,
      timeSpentOnDay: {},
      timeSpent: 0,
      timeEstimate: 0,
      isDone: false,
      notes: '',
      doneOn: null,
      plannedAt: null,
      reminderId: null,
      repeatCfgId: null,
      issueId: null,
      issueType: null,
      issueProviderId: null,
      issueWasUpdated: false,
      issueLastUpdated: null,
      issueTimeTracked: null,
      attachments: [],
      created: Date.now(),
      ...overrides,
    }) as Task;

  const createAddTaskAction = (
    task: Task,
  ): ReturnType<typeof TaskSharedActions.addTask> =>
    TaskSharedActions.addTask({
      task,
      workContextId: 'ctx-1',
      workContextType: WorkContextType.PROJECT,
      isAddToBacklog: false,
      isAddToBottom: false,
    });

  // overrideSelector pins values on the module-level selector via setResult().
  // Reset after each test so the override doesn't leak into other spec files.
  afterEach(() => {
    TestBed.inject(MockStore).resetSelectors();
  });

  describe('taskCreatedSnack$ with visible task', () => {
    beforeEach(() => {
      actions$ = new Subject<Action>();
      snackServiceMock = jasmine.createSpyObj('SnackService', ['open']);
      taskServiceMock = jasmine.createSpyObj('TaskService', ['setSelectedId']);
      navigateToTaskServiceMock = jasmine.createSpyObj('NavigateToTaskService', [
        'navigate',
      ]);
      layoutServiceMock = jasmine.createSpyObj('LayoutService', ['hideAddTaskBar']);

      const workContextServiceMock = {
        mainListTaskIds$: of(['existing-task-1', 'existing-task-2']),
      };

      TestBed.configureTestingModule({
        providers: [
          {
            provide: TaskMultiSelectService,
            useValue: { isBulkFeedbackSuppressed: () => false },
          },
          TaskUiEffects,
          { provide: LOCAL_ACTIONS, useValue: actions$ },
          provideMockStore({
            initialState: {},
            selectors: [{ selector: selectProjectById, value: null }],
          }),
          { provide: SnackService, useValue: snackServiceMock },
          { provide: TaskService, useValue: taskServiceMock },
          { provide: NavigateToTaskService, useValue: navigateToTaskServiceMock },
          { provide: LayoutService, useValue: layoutServiceMock },
          { provide: WorkContextService, useValue: workContextServiceMock },
          {
            provide: NotifyService,
            useValue: jasmine.createSpyObj('NotifyService', ['notify']),
          },
          {
            provide: BannerService,
            useValue: jasmine.createSpyObj('BannerService', ['open', 'dismiss']),
          },
          {
            provide: GlobalConfigService,
            useValue: { sound$: of({ doneSound: null }) },
          },
          { provide: Router, useValue: jasmine.createSpyObj('Router', ['navigate']) },
        ],
      });

      effects = TestBed.inject(TaskUiEffects);
    });

    it('should NOT show snack when task is visible on current page', (done) => {
      const task = createMockTask({ id: 'existing-task-1' });

      effects.taskCreatedSnack$.subscribe(() => {
        expect(snackServiceMock.open).not.toHaveBeenCalled();
        done();
      });

      actions$.next(createAddTaskAction(task));
    });
  });

  describe('taskCreatedSnack$ with non-visible task', () => {
    beforeEach(() => {
      localStorage.setItem(LS.ONBOARDING_HINTS_DONE, 'true');
      actions$ = new Subject<Action>();
      snackServiceMock = jasmine.createSpyObj('SnackService', ['open']);
      taskServiceMock = jasmine.createSpyObj('TaskService', ['setSelectedId']);
      navigateToTaskServiceMock = jasmine.createSpyObj('NavigateToTaskService', [
        'navigate',
      ]);
      layoutServiceMock = jasmine.createSpyObj('LayoutService', ['hideAddTaskBar']);

      const workContextServiceMock = {
        mainListTaskIds$: of(['existing-task-1', 'existing-task-2']),
      };

      TestBed.configureTestingModule({
        providers: [
          {
            provide: TaskMultiSelectService,
            useValue: { isBulkFeedbackSuppressed: () => false },
          },
          TaskUiEffects,
          { provide: LOCAL_ACTIONS, useValue: actions$ },
          provideMockStore({
            initialState: {},
            selectors: [
              {
                selector: selectProjectById,
                value: { id: 'project-1', title: 'Test Project' },
              },
            ],
          }),
          { provide: SnackService, useValue: snackServiceMock },
          { provide: TaskService, useValue: taskServiceMock },
          { provide: NavigateToTaskService, useValue: navigateToTaskServiceMock },
          { provide: LayoutService, useValue: layoutServiceMock },
          { provide: WorkContextService, useValue: workContextServiceMock },
          {
            provide: NotifyService,
            useValue: jasmine.createSpyObj('NotifyService', ['notify']),
          },
          {
            provide: BannerService,
            useValue: jasmine.createSpyObj('BannerService', ['open', 'dismiss']),
          },
          {
            provide: GlobalConfigService,
            useValue: { sound$: of({ doneSound: null }) },
          },
          { provide: Router, useValue: jasmine.createSpyObj('Router', ['navigate']) },
        ],
      });

      effects = TestBed.inject(TaskUiEffects);
    });

    it('should show snack with action button when task is NOT visible on current page', (done) => {
      const task = createMockTask({ id: 'new-task-456', projectId: 'project-1' });

      effects.taskCreatedSnack$.subscribe(() => {
        expect(snackServiceMock.open).toHaveBeenCalled();
        const snackParams = snackServiceMock.open.calls.mostRecent()
          .args[0] as SnackParams;
        expect(snackParams.actionStr).toBe(T.F.TASK.S.GO_TO_TASK);
        expect(snackParams.actionFn).toBeDefined();
        done();
      });

      actions$.next(createAddTaskAction(task));
    });

    it('should call navigateToTaskService.navigate when action clicked for non-visible task', (done) => {
      const task = createMockTask({ id: 'new-task-456', projectId: 'project-1' });

      effects.taskCreatedSnack$.subscribe(() => {
        const snackParams = snackServiceMock.open.calls.mostRecent()
          .args[0] as SnackParams;
        snackParams.actionFn!();
        expect(navigateToTaskServiceMock.navigate).toHaveBeenCalledWith(
          'new-task-456',
          false,
        );
        expect(taskServiceMock.setSelectedId).not.toHaveBeenCalled();
        done();
      });

      actions$.next(createAddTaskAction(task));
    });

    it('should show CREATED_FOR_PROJECT message for task in different project', (done) => {
      const task = createMockTask({ id: 'new-task-456', projectId: 'project-1' });

      effects.taskCreatedSnack$.subscribe(() => {
        const snackParams = snackServiceMock.open.calls.mostRecent()
          .args[0] as SnackParams;
        expect(snackParams.msg).toBe(T.F.TASK.S.CREATED_FOR_PROJECT);
        done();
      });

      actions$.next(createAddTaskAction(task));
    });

    it('should close add task bar when Go to task action is clicked', (done) => {
      const task = createMockTask({ id: 'new-task-456', projectId: 'project-1' });

      effects.taskCreatedSnack$.subscribe(() => {
        const snackParams = snackServiceMock.open.calls.mostRecent()
          .args[0] as SnackParams;
        snackParams.actionFn!();
        expect(layoutServiceMock.hideAddTaskBar).toHaveBeenCalled();
        done();
      });

      actions$.next(createAddTaskAction(task));
    });

    it('should NOT show snack when task has no title', (done) => {
      const task = createMockTask({
        id: 'new-task-456',
        projectId: 'project-1',
        title: '',
      });
      let emitted = false;

      effects.taskCreatedSnack$.subscribe(() => {
        emitted = true;
      });

      actions$.next(createAddTaskAction(task));

      setTimeout(() => {
        expect(emitted).toBe(false);
        expect(snackServiceMock.open).not.toHaveBeenCalled();
        done();
      }, 10);
    });

    afterEach(() => {
      localStorage.removeItem(LS.ONBOARDING_HINTS_DONE);
    });
  });

  describe('taskDoneSound$', () => {
    let doneCountSubscriptions: number;
    let doneSound: string | null;

    beforeEach(() => {
      doneCountSubscriptions = 0;
      doneSound = null;
      actions$ = new Subject<Action>();
      TestBed.configureTestingModule({
        providers: [
          {
            provide: TaskMultiSelectService,
            useValue: { isBulkFeedbackSuppressed: () => false },
          },
          TaskUiEffects,
          { provide: LOCAL_ACTIONS, useValue: actions$ },
          provideMockStore({
            initialState: {},
            selectors: [{ selector: selectTaskEntities, value: {} }],
          }),
          { provide: SnackService, useValue: {} },
          { provide: TaskService, useValue: {} },
          { provide: NavigateToTaskService, useValue: {} },
          { provide: LayoutService, useValue: {} },
          {
            provide: WorkContextService,
            useValue: {
              flatDoneTodayNr$: defer(() => {
                doneCountSubscriptions++;
                return of(3);
              }),
            },
          },
          { provide: NotifyService, useValue: {} },
          { provide: BannerService, useValue: {} },
          {
            provide: GlobalConfigService,
            useValue: { sound$: defer(() => of({ doneSound, volume: 0 })) },
          },
          { provide: Router, useValue: {} },
        ],
      });
      effects = TestBed.inject(TaskUiEffects);
    });

    // The count scans every task; holding it subscribed re-ran that scan on
    // every time-tracking tick even though only a done action reads it.
    it('does not subscribe to the done count unless a sound will play', () => {
      const sub = effects.taskDoneSound$.subscribe();
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task-123', changes: { isDone: true } },
        }),
      );

      expect(doneCountSubscriptions).toBe(0);
      sub.unsubscribe();
    });

    it('reads the done count once per done action when a sound plays', () => {
      doneSound = 'ding.mp3';
      const sub = effects.taskDoneSound$.subscribe();
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task-123', changes: { isDone: true } },
        }),
      );

      expect(doneCountSubscriptions).toBe(1);
      sub.unsubscribe();
    });
  });

  describe('snackDelete$', () => {
    const createMockTaskWithSubTasks = (
      overrides: Partial<TaskWithSubTasks> = {},
    ): TaskWithSubTasks => ({
      ...createMockTask(),
      subTasks: [],
      ...overrides,
    });

    let isSearchEnabled: boolean;

    beforeEach(() => {
      isSearchEnabled = true;
      actions$ = new Subject<Action>();
      snackServiceMock = jasmine.createSpyObj('SnackService', ['open']);
      taskServiceMock = jasmine.createSpyObj('TaskService', ['setSelectedId']);
      navigateToTaskServiceMock = jasmine.createSpyObj('NavigateToTaskService', [
        'navigate',
      ]);
      layoutServiceMock = jasmine.createSpyObj('LayoutService', ['hideAddTaskBar']);

      TestBed.configureTestingModule({
        providers: [
          {
            provide: TaskMultiSelectService,
            useValue: { isBulkFeedbackSuppressed: () => false },
          },
          TaskUiEffects,
          { provide: LOCAL_ACTIONS, useValue: actions$ },
          provideMockStore({
            initialState: {},
            selectors: [{ selector: selectProjectById, value: null }],
          }),
          { provide: SnackService, useValue: snackServiceMock },
          { provide: TaskService, useValue: taskServiceMock },
          { provide: NavigateToTaskService, useValue: navigateToTaskServiceMock },
          { provide: LayoutService, useValue: layoutServiceMock },
          { provide: WorkContextService, useValue: { mainListTaskIds$: of([]) } },
          {
            provide: NotifyService,
            useValue: jasmine.createSpyObj('NotifyService', ['notify']),
          },
          {
            provide: BannerService,
            useValue: jasmine.createSpyObj('BannerService', ['open', 'dismiss']),
          },
          {
            provide: GlobalConfigService,
            useValue: {
              sound$: of({ doneSound: null }),
              appFeatures: () => ({ isSearchEnabled }),
            },
          },
          { provide: Router, useValue: jasmine.createSpyObj('Router', ['navigate']) },
        ],
      });

      effects = TestBed.inject(TaskUiEffects);
    });

    it('should show the undo snack when deleting a task that has a title', () => {
      const sub = effects.snackDelete$.subscribe();
      actions$.next(
        TaskSharedActions.deleteTask({
          task: createMockTaskWithSubTasks({ title: 'Real task' }),
        }),
      );

      expect(snackServiceMock.open).toHaveBeenCalled();
      const snackParams = snackServiceMock.open.calls.mostRecent().args[0] as SnackParams;
      expect(snackParams.actionStr).toBe(T.G.UNDO);
      sub.unsubscribe();
    });

    it('should NOT show the undo snack when deleting a blank task', () => {
      const sub = effects.snackDelete$.subscribe();
      actions$.next(
        TaskSharedActions.deleteTask({
          task: createMockTaskWithSubTasks({ title: '' }),
        }),
      );

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should NOT show the undo snack when deleting a blank sub task', () => {
      const sub = effects.snackDelete$.subscribe();
      actions$.next(
        TaskSharedActions.deleteTask({
          task: createMockTaskWithSubTasks({ title: '  ', parentId: 'parent-1' }),
        }),
      );

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should show the undo snack when deleting a blank-titled task that has data', () => {
      const sub = effects.snackDelete$.subscribe();
      actions$.next(
        TaskSharedActions.deleteTask({
          task: createMockTaskWithSubTasks({ title: '', timeSpent: 5000 }),
        }),
      );

      expect(snackServiceMock.open).toHaveBeenCalled();
      sub.unsubscribe();
    });

    const deletedSnackMsg = (task: TaskWithSubTasks): string => {
      const sub = effects.snackDelete$.subscribe();
      actions$.next(TaskSharedActions.deleteTask({ task }));
      sub.unsubscribe();
      return (snackServiceMock.open.calls.mostRecent().args[0] as SnackParams)
        .msg as string;
    };

    it('points to Search, which still finds the deleted task', () => {
      expect(deletedSnackMsg(createMockTaskWithSubTasks({ title: 'Real task' }))).toBe(
        T.F.TASK.S.DELETED_FIND_IN_SEARCH,
      );
    });

    it('points to History when Search is turned off', () => {
      isSearchEnabled = false;
      expect(deletedSnackMsg(createMockTaskWithSubTasks({ title: 'Real task' }))).toBe(
        T.F.TASK.S.DELETED_FIND_IN_HISTORY,
      );
    });

    it('hints for a blank-titled parent kept by its subtasks (it is trashed)', () => {
      expect(
        deletedSnackMsg(
          createMockTaskWithSubTasks({
            title: '',
            subTasks: [createMockTask({ id: 'sub', title: 'Real subtask' })],
          }),
        ),
      ).toBe(T.F.TASK.S.DELETED_FIND_IN_SEARCH);
    });

    it('gives no trash hint for a Plainspace task, which is not trashed', () => {
      expect(
        deletedSnackMsg(
          createMockTaskWithSubTasks({ title: 'Shared', issueType: PLAINSPACE_TYPE }),
        ),
      ).toBe(T.F.TASK.S.DELETED);
    });
  });

  describe('goToProjectSnack$', () => {
    const createMockTaskWithSubTasks = (
      overrides: Partial<TaskWithSubTasks> = {},
    ): TaskWithSubTasks => ({
      ...createMockTask(),
      subTasks: [],
      ...overrides,
    });

    const setup = (): void => {
      actions$ = new Subject<Action>();
      snackServiceMock = jasmine.createSpyObj('SnackService', ['open']);
      taskServiceMock = jasmine.createSpyObj('TaskService', ['setSelectedId']);
      navigateToTaskServiceMock = jasmine.createSpyObj('NavigateToTaskService', [
        'navigate',
      ]);
      layoutServiceMock = jasmine.createSpyObj('LayoutService', ['hideAddTaskBar']);

      TestBed.configureTestingModule({
        providers: [
          {
            provide: TaskMultiSelectService,
            useValue: { isBulkFeedbackSuppressed: () => false },
          },
          TaskUiEffects,
          { provide: LOCAL_ACTIONS, useValue: actions$ },
          provideMockStore({
            initialState: {},
            selectors: [
              {
                selector: selectProjectById,
                value: { id: 'INBOX_PROJECT', title: 'Inbox' },
              },
            ],
          }),
          { provide: SnackService, useValue: snackServiceMock },
          { provide: TaskService, useValue: taskServiceMock },
          { provide: NavigateToTaskService, useValue: navigateToTaskServiceMock },
          { provide: LayoutService, useValue: layoutServiceMock },
          {
            provide: WorkContextService,
            // Active context is a project the moved task is not in, so only the
            // orphan-source guard decides whether the snack fires.
            useValue: {
              activeWorkContextId: 'some-other-project',
              mainListTaskIds$: of([]),
            },
          },
          {
            provide: NotifyService,
            useValue: jasmine.createSpyObj('NotifyService', ['notify']),
          },
          {
            provide: BannerService,
            useValue: jasmine.createSpyObj('BannerService', ['open', 'dismiss']),
          },
          {
            provide: GlobalConfigService,
            useValue: { sound$: of({ doneSound: null }) },
          },
          { provide: Router, useValue: jasmine.createSpyObj('Router', ['navigate']) },
        ],
      });

      effects = TestBed.inject(TaskUiEffects);
    };

    beforeEach(setup);

    it('should NOT show the "moved to project" snack when self-healing an orphan (no source project) into the Inbox (#8780)', () => {
      const sub = effects.goToProjectSnack$.subscribe();
      actions$.next(
        TaskSharedActions.moveToOtherProject({
          task: createMockTaskWithSubTasks({ id: 'orphan-1', projectId: '' }),
          targetProjectId: 'INBOX_PROJECT',
        }),
      );

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should show the "moved to project" snack for a real move of a task that had a source project into the Inbox', () => {
      const sub = effects.goToProjectSnack$.subscribe();
      actions$.next(
        TaskSharedActions.moveToOtherProject({
          task: createMockTaskWithSubTasks({ id: 'real-1', projectId: 'project-a' }),
          targetProjectId: 'INBOX_PROJECT',
        }),
      );

      expect(snackServiceMock.open).toHaveBeenCalled();
      const snackParams = snackServiceMock.open.calls.mostRecent().args[0] as SnackParams;
      expect(snackParams.msg).toBe(T.F.TASK.S.MOVED_TO_PROJECT);
      sub.unsubscribe();
    });

    it('should still show the snack for a project-less task assigned to a NON-Inbox project (quick-add default-project), since the suppression is scoped to Inbox filing', () => {
      const sub = effects.goToProjectSnack$.subscribe();
      actions$.next(
        TaskSharedActions.moveToOtherProject({
          task: createMockTaskWithSubTasks({ id: 'quick-1', projectId: '' }),
          targetProjectId: 'default-project',
        }),
      );

      expect(snackServiceMock.open).toHaveBeenCalled();
      sub.unsubscribe();
    });
  });

  describe('deadlineTodayBanner$', () => {
    let store: MockStore;

    beforeEach(() => {
      actions$ = new Subject<Action>();
      snackServiceMock = jasmine.createSpyObj('SnackService', ['open']);
      taskServiceMock = jasmine.createSpyObj('TaskService', ['setSelectedId', 'update']);
      navigateToTaskServiceMock = jasmine.createSpyObj('NavigateToTaskService', [
        'navigate',
      ]);
      layoutServiceMock = jasmine.createSpyObj('LayoutService', ['hideAddTaskBar']);
      bannerServiceMock = jasmine.createSpyObj('BannerService', ['open', 'dismiss']);
      const dateServiceMock = jasmine.createSpyObj('DateService', [
        'todayStr',
        'getStartOfNextDayDiffMs',
      ]);
      dateServiceMock.todayStr.and.returnValue('2024-06-14');
      dateServiceMock.getStartOfNextDayDiffMs.and.returnValue(60 * 60 * 1000);

      TestBed.configureTestingModule({
        providers: [
          {
            provide: TaskMultiSelectService,
            useValue: { isBulkFeedbackSuppressed: () => false },
          },
          TaskUiEffects,
          { provide: LOCAL_ACTIONS, useValue: actions$ },
          provideMockStore({
            selectors: [
              { selector: selectProjectById, value: null },
              {
                selector: selectUnplannedDeadlineTasksForToday,
                value: [createMockTask({ id: 'deadline-1' })],
              },
            ],
          }),
          { provide: SnackService, useValue: snackServiceMock },
          { provide: TaskService, useValue: taskServiceMock },
          { provide: NavigateToTaskService, useValue: navigateToTaskServiceMock },
          { provide: LayoutService, useValue: layoutServiceMock },
          {
            provide: WorkContextService,
            useValue: { mainListTaskIds$: of([]) },
          },
          {
            provide: NotifyService,
            useValue: jasmine.createSpyObj('NotifyService', ['notify']),
          },
          { provide: BannerService, useValue: bannerServiceMock },
          {
            provide: GlobalConfigService,
            useValue: { sound$: of({ doneSound: null }) },
          },
          { provide: Router, useValue: jasmine.createSpyObj('Router', ['navigate']) },
          { provide: DateService, useValue: dateServiceMock },
          {
            provide: HydrationStateService,
            useValue: jasmine.createSpyObj('HydrationStateService', {
              isApplyingRemoteOps: false,
            }),
          },
        ],
      });

      effects = TestBed.inject(TaskUiEffects);
      store = TestBed.inject(MockStore);
      spyOn(store, 'dispatch');
    });

    it('should dispatch planTasksForToday with replay date fields from banner action', (done) => {
      effects.deadlineTodayBanner$.pipe(take(1)).subscribe({
        next: () => {
          const bannerParams = bannerServiceMock.open.calls.mostRecent()
            .args[0] as Banner;

          bannerParams.action!.fn();

          expect(store.dispatch).toHaveBeenCalledWith(
            TaskSharedActions.planTasksForToday({
              taskIds: ['deadline-1'],
              today: '2024-06-14',
              startOfNextDayDiffMs: 60 * 60 * 1000,
            }),
          );
          done();
        },
        error: done.fail,
      });
    });
  });

  describe('taskDoneSnack$', () => {
    let store: MockStore;
    let isBulkFeedbackSuppressed: boolean;
    let isShowUndoOnDone: boolean | undefined;

    const dispatchNewlyCompleted = (
      id: string,
      triggerSubTaskId?: string,
    ): ReturnType<typeof TaskSharedActions.updateTask> => {
      const action = TaskSharedActions.updateTask({
        task: { id, changes: { isDone: true } },
      });
      markTaskNewlyCompletedForTest(action);
      if (triggerSubTaskId) {
        markAutoCompletedParentAction(action, triggerSubTaskId);
      }
      actions$.next(action);
      return action;
    };

    beforeEach(() => {
      isBulkFeedbackSuppressed = false;
      isShowUndoOnDone = true;
      actions$ = new Subject<Action>();
      snackServiceMock = jasmine.createSpyObj('SnackService', ['open']);
      taskServiceMock = jasmine.createSpyObj('TaskService', [
        'setSelectedId',
        'setUnDone',
      ]);
      navigateToTaskServiceMock = jasmine.createSpyObj('NavigateToTaskService', [
        'navigate',
      ]);
      layoutServiceMock = jasmine.createSpyObj('LayoutService', ['hideAddTaskBar']);

      TestBed.configureTestingModule({
        providers: [
          {
            provide: TaskMultiSelectService,
            useValue: { isBulkFeedbackSuppressed: () => isBulkFeedbackSuppressed },
          },
          TaskUiEffects,
          { provide: LOCAL_ACTIONS, useValue: actions$ },
          provideMockStore({
            initialState: {},
            selectors: [
              {
                selector: selectTaskEntities,
                value: {
                  task123: createMockTask({
                    id: 'task123',
                    title: 'Buy milk',
                    isDone: true,
                    doneOn: 1000,
                  }),
                  longTask: createMockTask({
                    id: 'longTask',
                    title:
                      'A very long task title that exceeds the default truncation length',
                    isDone: true,
                    doneOn: 1000,
                  }),
                  parentTask: createMockTask({
                    id: 'parentTask',
                    title: 'Parent task',
                    subTaskIds: ['sub1', 'sub2'],
                    isDone: true,
                    doneOn: 1000,
                  }),
                  sub1: createMockTask({
                    id: 'sub1',
                    parentId: 'parentTask',
                    title: 'Already done subtask',
                    isDone: true,
                    doneOn: 500,
                  }),
                  sub2: createMockTask({
                    id: 'sub2',
                    parentId: 'parentTask',
                    title: 'Last subtask',
                    isDone: true,
                    doneOn: 1000,
                  }),
                  wontDo1: createMockTask({
                    id: 'wontDo1',
                    title: 'Skipped task',
                    isDone: true,
                    doneOn: 1000,
                    wontDoOn: 1000,
                  }),
                },
              },
            ],
          }),
          { provide: SnackService, useValue: snackServiceMock },
          { provide: TaskService, useValue: taskServiceMock },
          { provide: NavigateToTaskService, useValue: navigateToTaskServiceMock },
          { provide: LayoutService, useValue: layoutServiceMock },
          { provide: WorkContextService, useValue: { mainListTaskIds$: of([]) } },
          {
            provide: NotifyService,
            useValue: jasmine.createSpyObj('NotifyService', ['notify']),
          },
          {
            provide: BannerService,
            useValue: jasmine.createSpyObj('BannerService', ['open', 'dismiss']),
          },
          {
            provide: GlobalConfigService,
            useValue: {
              sound$: of({ doneSound: null }),
              tasks: () => ({ isShowUndoOnDone }),
            },
          },
          { provide: Router, useValue: jasmine.createSpyObj('Router', ['navigate']) },
        ],
      });

      effects = TestBed.inject(TaskUiEffects);
      store = TestBed.inject(MockStore);
      expect(store).toBeTruthy();
    });

    it('should show undo snack and call setUnDone when Undo is clicked', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('task123');

      expect(snackServiceMock.open).toHaveBeenCalledTimes(1);
      const snackParams = snackServiceMock.open.calls.mostRecent().args[0] as SnackParams;
      expect(snackParams.type).toBe('SUCCESS');
      expect(snackParams.msg).toBe(T.F.TASK.S.TASK_DONE);
      expect(snackParams.translateParams).toEqual({ title: 'Buy milk' });
      expect(snackParams.actionStr).toBe(T.G.UNDO);

      snackParams.actionFn!();
      expect(taskServiceMock.setUnDone).toHaveBeenCalledWith('task123');
      sub.unsubscribe();
    });

    it('should NOT show snack when isShowUndoOnDone is disabled (default)', () => {
      isShowUndoOnDone = false;
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('task123');

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should NOT show snack when isShowUndoOnDone is undefined (legacy config)', () => {
      isShowUndoOnDone = undefined;
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('task123');

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should truncate long task titles in snackbar translateParams', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('longTask');

      const snackParams = snackServiceMock.open.calls.mostRecent().args[0] as SnackParams;
      const expected = truncate(
        'A very long task title that exceeds the default truncation length',
      );
      expect(snackParams.translateParams).toEqual({ title: expected });
      expect(expected).toContain('…');
      sub.unsubscribe();
    });

    it('should NOT show snack for a redundant updateTask({ isDone: true }) that was not a false -> true transition', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task123', changes: { isDone: true } },
        }),
      );

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should NOT show snack when isDone is false or omitted', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task123', changes: { isDone: false } },
        }),
      );
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'task123', changes: { title: 'Renamed' } },
        }),
      );

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should NOT show snack when bulk feedback is suppressed', () => {
      isBulkFeedbackSuppressed = true;
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('task123');

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should NOT show snack for a wont-do task', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('wontDo1');

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should NOT show snack when task entity is missing from store', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('missing-task');

      expect(snackServiceMock.open).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should NOT call setUnDone when task was deleted or archived before Undo is clicked', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('task123');

      const snackParams = snackServiceMock.open.calls.mostRecent().args[0] as SnackParams;

      store.overrideSelector(selectTaskEntities, {});
      store.refreshState();

      snackParams.actionFn!();
      expect(taskServiceMock.setUnDone).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('should restore both auto-completed parent and triggering subtask on Undo', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('sub2');
      dispatchNewlyCompleted('parentTask', 'sub2');

      const snackParams = snackServiceMock.open.calls.mostRecent().args[0] as SnackParams;
      expect(snackParams.translateParams).toEqual({ title: 'Parent task' });

      snackParams.actionFn!();
      expect(taskServiceMock.setUnDone.calls.allArgs()).toEqual([
        ['parentTask'],
        ['sub2'],
      ]);
      sub.unsubscribe();
    });

    it('should only restore surviving done tasks on Undo when triggering subtask was deleted', () => {
      const sub = effects.taskDoneSnack$.subscribe();
      dispatchNewlyCompleted('parentTask', 'sub2');

      const snackParams = snackServiceMock.open.calls.mostRecent().args[0] as SnackParams;

      store.overrideSelector(selectTaskEntities, {
        parentTask: createMockTask({
          id: 'parentTask',
          title: 'Parent task',
          subTaskIds: ['sub1'],
          isDone: true,
          doneOn: 1000,
        }),
      });
      store.refreshState();

      snackParams.actionFn!();
      expect(taskServiceMock.setUnDone.calls.allArgs()).toEqual([['parentTask']]);
      sub.unsubscribe();
    });
  });
});
