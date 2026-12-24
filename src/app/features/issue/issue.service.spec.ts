import { Injector } from '@angular/core';
import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { MatSnackBar } from '@angular/material/snack-bar';
import { LOCAL_ACTIONS } from '../../util/local-actions.token';
import { handleIssueProviderHttpError$ } from './handle-issue-provider-http-error';
import { HttpClientTestingModule } from '@angular/common/http/testing';
import { IssueService } from './issue.service';
import { TaskService } from '../tasks/task.service';
import { TaskArchiveOrchestratorService } from '../tasks/task-archive-orchestrator.service';
import { TaskSchedulingService } from '../tasks/task-scheduling.service';
import { SnackService } from '../../core/snack/snack.service';
import { WorkContextService } from '../work-context/work-context.service';
import { WorkContextType } from '../work-context/work-context.model';
import { IssueProviderService } from './issue-provider.service';
import { ProjectService } from '../project/project.service';
import { CalendarIntegrationService } from '../calendar-integration/calendar-integration.service';
import { Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { GlobalProgressBarService } from '../../core-ui/global-progress-bar/global-progress-bar.service';
import { NavigateToTaskService } from '../../core-ui/navigate-to-task/navigate-to-task.service';
import { Task, TaskWithSubTasks } from '../tasks/task.model';
import { EMPTY, from, Observable, of } from 'rxjs';
import { T } from '../../t.const';
import { TODAY_TAG } from '../tag/tag.const';
import { ICalIssueReduced } from './providers/calendar/calendar.model';
import { PlainspaceIssue } from './providers/plainspace/plainspace-issue.model';
import { PlainspaceCommonInterfacesService } from './providers/plainspace/plainspace-common-interfaces.service';
import { PlainspaceApiService } from './providers/plainspace/plainspace-api.service';
import { SnackParams } from '../../core/snack/snack.model';
import { JiraCommonInterfacesService } from './providers/jira/jira-common-interfaces.service';
import { CalendarCommonInterfacesService } from './providers/calendar/calendar-common-interfaces.service';
import { PluginIssueProviderAdapterService } from '../../plugins/issue-provider/plugin-issue-provider-adapter.service';
import { PluginIssueProviderRegistryService } from '../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { GlobalConfigService } from '../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import { IssueData, IssueProvider } from './issue.model';
import { TagService } from '../tag/tag.service';
import { AddTaskBarIssueSearchService } from '../tasks/add-task-bar/add-task-bar-issue-search.service';
import { TaskReminderOptionId } from '../tasks/task.model';
import { Action } from '@ngrx/store';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { RootState } from '../../root-store/root-state';
import { TASK_FEATURE_NAME } from '../tasks/store/task.reducer';
import { selectAllTasksWithReminder } from '../tasks/store/task.selectors';
import { createCombinedTaskSharedMetaReducer } from '../../root-store/meta/task-shared-meta-reducers/test-helpers';
import { PendingRemoteIssueDeleteService } from './two-way-sync/pending-remote-issue-delete.service';
import { DateService } from '../../core/date/date.service';
import {
  createBaseState,
  createMockTask as createReducerTask,
} from '../../root-store/meta/task-shared-meta-reducers/test-utils';
import { ISSUE_PROVIDER_FEATURE_KEY } from './store/issue-provider.reducer';

describe('IssueService', () => {
  let service: IssueService;
  let taskServiceSpy: jasmine.SpyObj<TaskService>;
  let taskArchiveOrchestratorSpy: jasmine.SpyObj<TaskArchiveOrchestratorService>;
  let taskSchedulingServiceSpy: jasmine.SpyObj<TaskSchedulingService>;
  let snackServiceSpy: jasmine.SpyObj<SnackService>;
  let workContextServiceSpy: jasmine.SpyObj<WorkContextService>;
  let issueProviderServiceSpy: jasmine.SpyObj<IssueProviderService>;
  let projectServiceSpy: jasmine.SpyObj<ProjectService>;
  let calendarIntegrationServiceSpy: jasmine.SpyObj<CalendarIntegrationService>;
  let storeSpy: jasmine.SpyObj<Store>;
  let translateServiceSpy: jasmine.SpyObj<TranslateService>;
  let globalProgressBarServiceSpy: jasmine.SpyObj<GlobalProgressBarService>;
  let navigateToTaskServiceSpy: jasmine.SpyObj<NavigateToTaskService>;
  let pluginAdapterSpy: jasmine.SpyObj<PluginIssueProviderAdapterService>;
  let pluginRegistrySpy: jasmine.SpyObj<PluginIssueProviderRegistryService>;
  let commonInterfaceServiceSpy: jasmine.SpyObj<{
    getFreshDataForIssueTask: () => unknown;
    getFreshDataForIssueTasks: () => unknown;
  }>;

  const createMockTask = (overrides: Partial<Task> = {}): Task =>
    ({
      id: 'existing-task-123',
      title: 'Existing Calendar Event Task',
      issueId: 'cal-event-456',
      issueProviderId: 'calendar-provider-1',
      issueType: 'ICAL',
      dueWithTime: new Date('2025-01-20T14:00:00Z').getTime(),
      projectId: 'project-1',
      tagIds: [],
      ...overrides,
    }) as Task;

  // `allTasks$` is a property, not a method, so it is not covered by createSpyObj
  const setActiveTasks = (tasks: Task[]): void => {
    (taskServiceSpy as unknown as { allTasks$: Observable<Task[]> }).allTasks$ =
      of(tasks);
  };

  const createMockCalendarEvent = (
    overrides: Partial<ICalIssueReduced> = {},
  ): ICalIssueReduced => ({
    id: 'cal-event-456',
    calProviderId: 'calendar-provider-1',
    issueProviderKey: 'ICAL',
    title: 'Calendar Event',
    start: new Date('2025-01-20T14:00:00Z').getTime(),
    duration: 3600000,
    ...overrides,
  });

  beforeEach(() => {
    taskServiceSpy = jasmine.createSpyObj('TaskService', [
      'getByIdWithSubTaskData$',
      'moveToCurrentWorkContext',
      'add',
      'addSubTaskTo',
      'update',
      'remove',
      'removeMultipleTasks',
    ]);
    taskArchiveOrchestratorSpy = jasmine.createSpyObj('TaskArchiveOrchestratorService', [
      'restoreTask',
      'getAllIssueIdsForProviderEverywhere',
      'checkForTaskWithIssueEverywhere',
    ]);
    taskSchedulingServiceSpy = jasmine.createSpyObj('TaskSchedulingService', [
      'addAndSchedule',
    ]);
    snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);
    workContextServiceSpy = jasmine.createSpyObj('WorkContextService', [], {
      activeWorkContextId: TODAY_TAG.id,
      activeWorkContextType: WorkContextType.TAG,
    });
    issueProviderServiceSpy = jasmine.createSpyObj('IssueProviderService', [
      'getCfgOnce$',
    ]);
    projectServiceSpy = jasmine.createSpyObj('ProjectService', [
      'getByIdOnce$',
      'moveTaskToTodayList',
    ]);
    calendarIntegrationServiceSpy = jasmine.createSpyObj('CalendarIntegrationService', [
      'skipCalendarEvent',
    ]);
    storeSpy = jasmine.createSpyObj('Store', ['select', 'dispatch', 'pipe']);
    storeSpy.pipe.and.returnValue(of([]));
    translateServiceSpy = jasmine.createSpyObj('TranslateService', ['instant']);
    globalProgressBarServiceSpy = jasmine.createSpyObj('GlobalProgressBarService', [
      'countUp',
      'countDown',
    ]);
    navigateToTaskServiceSpy = jasmine.createSpyObj('NavigateToTaskService', [
      'navigate',
    ]);
    pluginAdapterSpy = jasmine.createSpyObj('PluginIssueProviderAdapterService', [
      'getAddTaskData',
      'getAddTaskDataForCfg',
    ]);
    pluginRegistrySpy = jasmine.createSpyObj('PluginIssueProviderRegistryService', [
      'hasProvider',
      'getSvgIcon',
      'getName',
      'getIssueStrings',
      'getPollIntervalMs',
      'getProvider',
    ]);
    pluginRegistrySpy.hasProvider.and.returnValue(false);

    // Default mock return values - use 'as any' to bypass strict type checking
    issueProviderServiceSpy.getCfgOnce$.and.returnValue(
      of({ defaultProjectId: 'project-1' } as any),
    );

    // Default mock for getByIdWithSubTaskData$ - needed when task already exists
    taskServiceSpy.getByIdWithSubTaskData$.and.returnValue(
      of({
        id: 'existing-task-123',
        title: 'Existing Task',
        subTasks: [],
      } as any),
    );

    // Default mock for projectService
    projectServiceSpy.getByIdOnce$.and.returnValue(of({ title: 'Project 1' } as any));

    setActiveTasks([]);

    // Create mock providers for all common interface services
    const mockCommonInterfaceService = jasmine.createSpyObj('CommonInterfaceService', [
      'isEnabled',
      'getAddTaskData',
      'getFreshDataForIssueTask',
      'getFreshDataForIssueTasks',
    ]);
    commonInterfaceServiceSpy = mockCommonInterfaceService;

    TestBed.configureTestingModule({
      imports: [HttpClientTestingModule],
      providers: [
        IssueService,
        { provide: TaskService, useValue: taskServiceSpy },
        { provide: TaskArchiveOrchestratorService, useValue: taskArchiveOrchestratorSpy },
        { provide: TaskSchedulingService, useValue: taskSchedulingServiceSpy },
        { provide: SnackService, useValue: snackServiceSpy },
        { provide: WorkContextService, useValue: workContextServiceSpy },
        { provide: IssueProviderService, useValue: issueProviderServiceSpy },
        { provide: ProjectService, useValue: projectServiceSpy },
        { provide: CalendarIntegrationService, useValue: calendarIntegrationServiceSpy },
        { provide: Store, useValue: storeSpy },
        { provide: TranslateService, useValue: translateServiceSpy },
        { provide: GlobalProgressBarService, useValue: globalProgressBarServiceSpy },
        { provide: NavigateToTaskService, useValue: navigateToTaskServiceSpy },
        { provide: JiraCommonInterfacesService, useValue: mockCommonInterfaceService },
        {
          provide: CalendarCommonInterfacesService,
          useValue: mockCommonInterfaceService,
        },
        { provide: PluginIssueProviderAdapterService, useValue: pluginAdapterSpy },
        { provide: PluginIssueProviderRegistryService, useValue: pluginRegistrySpy },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: () => ({
              reminder: { defaultTaskRemindOption: TaskReminderOptionId.AtStart },
            }),
          },
        },
      ],
    });
    service = TestBed.inject(IssueService);
  });

  describe('addTaskFromIssue - concurrent imports', () => {
    const options = {
      issueDataReduced: { id: 'JIRA-1', title: 'Synthetic issue' },
      issueProviderId: 'provider-1',
      issueProviderKey: 'JIRA' as const,
    };

    beforeEach(() => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      taskServiceSpy.add.and.returnValue('new-task-id');
      service.ISSUE_SERVICE_MAP['JIRA'].getAddTaskData = () => ({
        title: 'Synthetic issue',
      });
    });

    it('imports only once when the same issue is requested before archive lookup resolves', async () => {
      const results = await Promise.all([
        service.addTaskFromIssue(options),
        service.addTaskFromIssue(options),
      ]);
      expect(taskServiceSpy.add).toHaveBeenCalledTimes(1);
      expect(results).toEqual(['new-task-id', undefined]);
    });

    it('returns a pending background import ID to only the first foreground issue selection', fakeAsync(() => {
      const injector = Injector.create({
        parent: TestBed.inject(Injector),
        providers: [AddTaskBarIssueSearchService, { provide: TagService, useValue: {} }],
      });
      const issueSearch = injector.get(AddTaskBarIssueSearchService);
      const suggestion = {
        title: options.issueDataReduced.title,
        issueData: options.issueDataReduced as IssueData,
        issueType: options.issueProviderKey,
        issueProviderId: options.issueProviderId,
        projectId: 'project-1',
      };
      let releaseBackgroundLookup!: () => void;
      const backgroundLookup = new Promise<null>((resolve) => {
        releaseBackgroundLookup = () => resolve(null);
      });
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.returnValue(
        backgroundLookup,
      );

      const backgroundImport = service.addTaskFromIssue({
        ...options,
        isAutoImport: true,
        isAddToBacklog: true,
      });
      let results: unknown[] = [];
      Promise.all([
        backgroundImport,
        issueSearch.addTaskFromExistingTaskOrIssue(suggestion, false),
        issueSearch.addTaskFromExistingTaskOrIssue(suggestion, false),
      ]).then((added) => (results = added));
      flushMicrotasks();

      // Both foreground selections leave the lookup to the running import.
      expect(
        taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere,
      ).toHaveBeenCalledTimes(1);
      expect(taskServiceSpy.add).not.toHaveBeenCalled();
      releaseBackgroundLookup();
      flushMicrotasks();

      expect(taskServiceSpy.add).toHaveBeenCalledTimes(1);
      expect(taskServiceSpy.add.calls.mostRecent().args[1]).toBeTrue();
      // The Planner caller needs this ID to plan its selected day and emit
      // afterTaskAdd. A duplicate selection must not emit a second completion.
      expect(results).toEqual([
        'new-task-id',
        { taskId: 'new-task-id', isNewTask: true },
        undefined,
      ]);
      injector.destroy();
    }));

    it('keeps separate provider configurations independent', async () => {
      await Promise.all([
        service.addTaskFromIssue(options),
        service.addTaskFromIssue({ ...options, issueProviderId: 'provider-2' }),
      ]);
      expect(taskServiceSpy.add).toHaveBeenCalledTimes(2);
    });

    it('allows a retry after a failed lookup', async () => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.rejectWith(
        new Error('lookup'),
      );
      await expectAsync(service.addTaskFromIssue(options)).toBeRejected();
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      await expectAsync(service.addTaskFromIssue(options)).toBeResolvedTo('new-task-id');
      expect(taskServiceSpy.add).toHaveBeenCalledTimes(1);
    });
  });

  describe('automatic refresh feedback', () => {
    for (const delayMs of [0, 150]) {
      for (const updateCount of [1, 2]) {
        it(`keeps a ${delayMs ? 'displayed' : 'pending'} HTTP error when ${updateCount} tasks update`, fakeAsync(() => {
          const openFromComponent = jasmine
            .createSpy('openFromComponent')
            .and.returnValue({
              afterDismissed: () => EMPTY,
            });
          const injector = Injector.create({
            parent: TestBed.inject(Injector),
            providers: [
              SnackService,
              { provide: LOCAL_ACTIONS, useValue: EMPTY },
              { provide: MatSnackBar, useValue: { openFromComponent } },
            ],
          });
          const snackService = injector.get(SnackService);
          snackServiceSpy.open.and.callFake((params) => snackService.open(params));
          const tasks = Array.from({ length: updateCount }, (_, i) =>
            createMockTask({
              id: `task-${i}`,
              issueId: `issue-${i}`,
              issueType: 'JIRA',
            }),
          );
          const updates = tasks.map((task) => ({
            task,
            taskChanges: { title: `Updated ${task.id}`, issueWasUpdated: true },
            issue: { ...createMockCalendarEvent(), id: task.issueId! },
          }));
          commonInterfaceServiceSpy.getFreshDataForIssueTasks.and.callFake(() => {
            // The provider shows an HTTP error before returning its successful updates.
            from(
              handleIssueProviderHttpError$(
                'JIRA',
                snackService,
                new HttpErrorResponse({ status: 404 }),
              ),
            ).subscribe({ error: () => undefined });
            return new Promise((resolve) => setTimeout(() => resolve(updates), delayMs));
          });

          let completed = false;
          void service
            .refreshIssueTasks(tasks, {
              id: 'provider',
              issueProviderKey: 'JIRA',
            } as IssueProvider)
            .then(() => {
              completed = true;
            });
          tick(delayMs + 100);

          expect(completed).toBeTrue();
          expect(taskServiceSpy.update.calls.allArgs()).toEqual(
            updates.map(({ task, taskChanges }) => [task.id, taskChanges]),
          );
          expect(openFromComponent).toHaveBeenCalledTimes(1);
          expect(openFromComponent.calls.mostRecent().args[1].data.type).toBe('ERROR');
          injector.destroy();
        }));
      }
    }
  });

  describe('addTaskFromIssue - ICAL task already exists', () => {
    it('keeps the priority of an already imported task', async () => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: createMockTask({ priority: 1 }),
        subTasks: null,
        isFromArchive: false,
      });
      await service.addTaskFromIssue({
        issueDataReduced: createMockCalendarEvent(),
        issueProviderId: 'calendar-provider-1',
        issueProviderKey: 'ICAL',
      });
      expect(taskServiceSpy.add).not.toHaveBeenCalled();
      expect(taskServiceSpy.update).not.toHaveBeenCalled();
    });

    it('should NOT move existing ICAL task to current context when task already exists', async () => {
      const existingTask = createMockTask();
      const calendarEvent = createMockCalendarEvent();

      // Task already exists - checkForTaskWithIssueEverywhere returns the task
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });

      await service.addTaskFromIssue({
        issueDataReduced: calendarEvent,
        issueProviderId: 'calendar-provider-1',
        issueProviderKey: 'ICAL',
      });

      // Should NOT call moveToCurrentWorkContext - this is the key assertion
      expect(taskServiceSpy.moveToCurrentWorkContext).not.toHaveBeenCalled();
    });

    it('should show snackbar with Go to Task action when ICAL task already exists', async () => {
      const existingTask = createMockTask();
      const calendarEvent = createMockCalendarEvent();

      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });

      await service.addTaskFromIssue({
        issueDataReduced: calendarEvent,
        issueProviderId: 'calendar-provider-1',
        issueProviderKey: 'ICAL',
      });

      // Should show snackbar with task title and Go to Task action
      expect(snackServiceSpy.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.TASK.S.TASK_ALREADY_EXISTS,
          actionStr: T.F.TASK.S.GO_TO_TASK,
          actionFn: jasmine.any(Function),
        }),
      );
    });

    it('should navigate to task when Go to Task action is clicked', async () => {
      const existingTask = createMockTask();
      const calendarEvent = createMockCalendarEvent();

      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });

      await service.addTaskFromIssue({
        issueDataReduced: calendarEvent,
        issueProviderId: 'calendar-provider-1',
        issueProviderKey: 'ICAL',
      });

      // Get the actionFn from the snackbar call and execute it
      const snackCall = snackServiceSpy.open.calls.mostRecent();
      const snackParams = snackCall.args[0] as SnackParams;
      const actionFn = snackParams.actionFn;
      actionFn!();

      expect(navigateToTaskServiceSpy.navigate).toHaveBeenCalledWith(
        existingTask.id,
        false,
      );
    });

    it('should preserve original dueWithTime when ICAL task already exists', async () => {
      const originalDueWithTime = new Date('2025-01-25T10:00:00Z').getTime();
      const existingTask = createMockTask({ dueWithTime: originalDueWithTime });
      const calendarEvent = createMockCalendarEvent();

      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });

      await service.addTaskFromIssue({
        issueDataReduced: calendarEvent,
        issueProviderId: 'calendar-provider-1',
        issueProviderKey: 'ICAL',
      });

      // Should not modify the task at all - no moveToCurrentWorkContext
      expect(taskServiceSpy.moveToCurrentWorkContext).not.toHaveBeenCalled();
    });

    it('should return undefined when ICAL task already exists', async () => {
      const existingTask = createMockTask();
      const calendarEvent = createMockCalendarEvent();

      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });

      const result = await service.addTaskFromIssue({
        issueDataReduced: calendarEvent,
        issueProviderId: 'calendar-provider-1',
        issueProviderKey: 'ICAL',
      });

      expect(result).toBeUndefined();
    });
  });

  describe('addTaskFromIssue - non-ICAL issue types (unchanged behavior)', () => {
    it('should still move non-ICAL tasks to current context when found', async () => {
      const existingTask = createMockTask({ issueType: 'GITHUB' });
      const githubIssue = {
        id: 'github-issue-123',
        title: 'GitHub Issue',
      };

      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });
      taskServiceSpy.getByIdWithSubTaskData$.and.returnValue(
        of(existingTask as TaskWithSubTasks),
      );

      await service.addTaskFromIssue({
        issueDataReduced: githubIssue as any,
        issueProviderId: 'github-provider-1',
        issueProviderKey: 'GITHUB',
      });

      // For non-ICAL types, should still call moveToCurrentWorkContext
      expect(taskServiceSpy.moveToCurrentWorkContext).toHaveBeenCalled();
    });
  });

  describe('addOrReuseTaskFromIssue - existing task (#12810)', () => {
    for (const isFromArchive of [true, false]) {
      it(`returns the task it ${isFromArchive ? 'restored from the archive' : 'moved here'}`, async () => {
        const task = createMockTask({ issueType: 'GITHUB' });
        taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
          task,
          subTasks: null,
          isFromArchive,
        });
        taskServiceSpy.getByIdWithSubTaskData$.and.returnValue(
          of(task as TaskWithSubTasks),
        );

        expect(
          await service.addOrReuseTaskFromIssue({
            issueDataReduced: { id: '43', title: 'Fix login' },
            issueProviderId: 'github-provider-1',
            issueProviderKey: 'GITHUB',
          }),
        ).toEqual({ taskId: task.id, isNewTask: false });
        expect(taskServiceSpy.add).not.toHaveBeenCalled();
      });
    }
  });

  describe('addTaskFromIssue - getTaskDefaults', () => {
    const jiraIssue = { id: 'JIRA-1', title: 'Test Jira Issue' };

    const setupForNewTask = (): void => {
      // No existing task found
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      taskServiceSpy.add.and.returnValue('new-task-id');

      // Mock getAddTaskData
      (service.ISSUE_SERVICE_MAP['JIRA'] as any).getAddTaskData = () => ({
        title: 'Test Jira Issue',
      });
    };

    it('should filter out TODAY_TAG.id from defaultTagIds', async () => {
      setupForNewTask();
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({
          defaultProjectId: 'proj-1',
          defaultTagIds: ['tag-1', TODAY_TAG.id, 'tag-2'],
        } as any),
      );
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.PROJECT,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'proj-1',
      });

      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });

      const addCall = taskServiceSpy.add.calls.mostRecent();
      const taskData = addCall.args[2] as Partial<Task>;
      expect(taskData.tagIds).toEqual(['tag-1', 'tag-2']);
    });

    it('should merge provider tagIds with default tags', async () => {
      setupForNewTask();
      (service.ISSUE_SERVICE_MAP['JIRA'] as any).getAddTaskData = () => ({
        title: 'Test Jira Issue',
        tagIds: ['remote-tag'],
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({
          defaultProjectId: 'proj-1',
          defaultTagIds: ['default-tag'],
        } as any),
      );
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.PROJECT,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'proj-1',
      });

      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });

      const addCall = taskServiceSpy.add.calls.mostRecent();
      const taskData = addCall.args[2] as Partial<Task>;
      expect(taskData.tagIds).toEqual(['default-tag', 'remote-tag']);
    });

    it('should use plugin add task data with cfg so mapped tags are imported', async () => {
      const pluginIssue = {
        id: 'PLUGIN-1',
        title: 'Plugin Issue',
        labels: ['bug'],
      };
      pluginRegistrySpy.hasProvider.and.callFake((key) => key === 'plugin:test');
      pluginAdapterSpy.getAddTaskDataForCfg.and.returnValue({
        title: 'Plugin Issue',
        tagIds: ['remote-tag'],
        issueLastSyncedValues: { labels: ['bug'] },
      });
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      taskServiceSpy.add.and.returnValue('new-task-id');
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({
          id: 'plugin-provider-1',
          issueProviderKey: 'plugin:test',
          defaultProjectId: 'proj-1',
          defaultTagIds: ['default-tag'],
          pluginConfig: { twoWaySync: { tagIds: 'both' } },
        } as any),
      );
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.PROJECT,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'proj-1',
      });

      await service.addTaskFromIssue({
        issueDataReduced: pluginIssue as any,
        issueProviderId: 'plugin-provider-1',
        issueProviderKey: 'plugin:test' as any,
      });

      expect(pluginAdapterSpy.getAddTaskDataForCfg).toHaveBeenCalledWith(
        pluginIssue as any,
        jasmine.objectContaining({ issueProviderKey: 'plugin:test' }),
      );
      const addCall = taskServiceSpy.add.calls.mostRecent();
      const taskData = addCall.args[2] as Partial<Task>;
      expect(taskData.tagIds).toEqual(['default-tag', 'remote-tag']);
      expect(taskData.issueLastSyncedValues).toEqual({ labels: ['bug'] });
    });

    it('applies each provider default priority to new tasks', async () => {
      setupForNewTask();
      issueProviderServiceSpy.getCfgOnce$.and.callFake((id: string) =>
        of({
          defaultProjectId: 'proj-1',
          defaultTaskPriority: id === 'high-provider' ? 3 : 1,
        } as any),
      );

      for (const [id, priority] of [
        ['high-provider', 3],
        ['low-provider', 1],
      ] as const) {
        await service.addTaskFromIssue({
          issueDataReduced: { id, title: 'Test Jira Issue' } as any,
          issueProviderId: id,
          issueProviderKey: 'JIRA',
        });
        expect(
          (taskServiceSpy.add.calls.mostRecent().args[2] as Partial<Task>).priority,
        ).toBe(priority);
      }
    });

    it('applies the shared default independently to each calendar', async () => {
      setupForNewTask();
      (service.ISSUE_SERVICE_MAP['ICAL'] as any).getAddTaskData = () => ({
        title: 'Calendar Event',
      });
      issueProviderServiceSpy.getCfgOnce$.and.callFake((id: string) =>
        of({
          defaultProjectId: 'proj-1',
          defaultTaskPriority: id === 'work-calendar' ? 3 : 1,
        } as any),
      );

      for (const [id, priority] of [
        ['work-calendar', 3],
        ['personal-calendar', 1],
      ] as const) {
        await service.addTaskFromIssue({
          issueDataReduced: createMockCalendarEvent({ id }),
          issueProviderId: id,
          issueProviderKey: 'ICAL',
        });
        expect(
          (taskServiceSpy.add.calls.mostRecent().args[2] as Partial<Task>).priority,
        ).toBe(priority);
      }
    });

    it('applies the calendar default when auto-import creates a task', async () => {
      setupForNewTask();
      (service.ISSUE_SERVICE_MAP['ICAL'] as any).getAddTaskData = () => ({
        title: 'Calendar Event',
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({ defaultProjectId: 'proj-1', defaultTaskPriority: 3 } as any),
      );

      await service.addTaskFromIssue({
        issueDataReduced: createMockCalendarEvent({ id: 'auto-import-event' }),
        issueProviderId: 'calendar-provider-1',
        issueProviderKey: 'ICAL',
        isForceDefaultProject: true,
        isAutoImport: true,
      });

      expect(
        (taskServiceSpy.add.calls.mostRecent().args[2] as Partial<Task>).priority,
      ).toBe(3);
    });

    it('leaves priority unset without a configured default', async () => {
      setupForNewTask();
      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });
      expect(
        (taskServiceSpy.add.calls.mostRecent().args[2] as Partial<Task>).priority,
      ).toBeUndefined();
    });

    it('keeps a priority supplied by the provider over its configured default', async () => {
      setupForNewTask();
      (service.ISSUE_SERVICE_MAP['JIRA'] as any).getAddTaskData = () => ({
        title: 'Test Jira Issue',
        priority: 1,
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({ defaultProjectId: 'proj-1', defaultTaskPriority: 3 } as any),
      );
      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });
      expect(
        (taskServiceSpy.add.calls.mostRecent().args[2] as Partial<Task>).priority,
      ).toBe(1);
    });

    it('should set defaultNote when provider adapter does not set notes', async () => {
      setupForNewTask();
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({
          defaultProjectId: 'proj-1',
          defaultTagIds: [],
          defaultNote: 'Default note text',
        } as any),
      );
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.PROJECT,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'proj-1',
      });

      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });

      const addCall = taskServiceSpy.add.calls.mostRecent();
      const taskData = addCall.args[2] as Partial<Task>;
      expect(taskData.notes).toBe('Default note text');
    });

    it('should NOT override notes when provider adapter already sets notes', async () => {
      setupForNewTask();
      (service.ISSUE_SERVICE_MAP['JIRA'] as any).getAddTaskData = () => ({
        title: 'Test Jira Issue',
        notes: 'Provider-set notes',
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({
          defaultProjectId: 'proj-1',
          defaultTagIds: [],
          defaultNote: 'Default note text',
        } as any),
      );
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.PROJECT,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'proj-1',
      });

      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });

      const addCall = taskServiceSpy.add.calls.mostRecent();
      const taskData = addCall.args[2] as Partial<Task>;
      expect(taskData.notes).toBe('Provider-set notes');
    });
  });

  describe('addTaskFromIssue - auto-import tag inheritance (#8673)', () => {
    const jiraIssue = { id: 'JIRA-8673', title: 'Auto Import' };

    const setActiveTag = (tagId: string): void => {
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.TAG,
        configurable: true,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => tagId,
        configurable: true,
      });
    };

    beforeEach(() => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      taskServiceSpy.add.and.returnValue('new-task-id');
      (service.ISSUE_SERVICE_MAP['JIRA'] as any).getAddTaskData = () => ({
        title: 'Auto Import',
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({
          defaultProjectId: 'proj-1',
          defaultTagIds: ['default-tag'],
        } as any),
      );
      // Auto-imports always target the backlog; the leak only surfaces via the
      // non-PROJECT branch, i.e. while a non-Today tag is the active context.
      setActiveTag('errands-tag');
    });

    it('inherits the ambient tag for a foreground import (isAutoImport unset)', async () => {
      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
        isAddToBacklog: true,
      });

      const taskData = taskServiceSpy.add.calls.mostRecent().args[2] as Partial<Task>;
      expect(taskData.tagIds).toEqual(['errands-tag', 'default-tag']);
      expect(taskData.projectId).toBe('proj-1');
    });

    it('does NOT inherit the ambient tag for an automatic import', async () => {
      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
        isAddToBacklog: true,
        isAutoImport: true,
      });

      const taskData = taskServiceSpy.add.calls.mostRecent().args[2] as Partial<Task>;
      expect(taskData.tagIds).toEqual(['default-tag']);
      expect(taskData.projectId).toBe('proj-1');
    });
  });

  // Generic sub-task logic, run on a built-in key whose service is a spy.
  describe('addTaskFromIssue - sub-task / archived-parent path', () => {
    const caldavIssue = {
      id: 'child-uid',
      title: 'Child Task',
      related_to: 'parent-uid',
    };
    let caldavServiceMock: jasmine.SpyObj<JiraCommonInterfacesService>;

    beforeEach(() => {
      caldavServiceMock = service.ISSUE_SERVICE_MAP[
        'JIRA'
      ] as jasmine.SpyObj<JiraCommonInterfacesService>;
      (caldavServiceMock as any).getAddTaskData = () => ({
        title: 'Child Task',
        related_to: 'parent-uid',
      });
      (caldavServiceMock as any).getSubTasks = jasmine
        .createSpy('getSubTasks')
        .and.resolveTo([]);
      taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo([]);
      taskServiceSpy.add.and.returnValue('new-task-id');
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({ defaultProjectId: 'proj-1', defaultTagIds: [] } as any),
      );
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.PROJECT,
        configurable: true,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'proj-1',
        configurable: true,
      });
    });

    it('should add child as a top-level task when parent is archived', async () => {
      // child-uid: not in SP → returns null (so it gets added fresh)
      // parent-uid: in archive → _tryAddSubTask returns undefined → fallback to top-level
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.callFake(
        async (id: string) => {
          if (id === 'parent-uid') {
            return {
              task: { id: 'parent-task-id', parentId: null } as any,
              subTasks: null,
              isFromArchive: true,
            };
          }
          return null;
        },
      );

      await service.addTaskFromIssue({
        issueDataReduced: caldavIssue as any,
        issueProviderId: 'caldav-provider-1',
        issueProviderKey: 'JIRA',
      });

      expect(taskServiceSpy.add).toHaveBeenCalled();
      expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
    });

    it('should add child as top-level task when parent is not in SP yet', async () => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);

      await service.addTaskFromIssue({
        issueDataReduced: caldavIssue as any,
        issueProviderId: 'caldav-provider-1',
        issueProviderKey: 'JIRA',
      });

      expect(taskServiceSpy.add).toHaveBeenCalled();
      expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
    });

    it('stores the child of a sub-task, and its own children, below the root task', async () => {
      // parent-uid is itself a sub-task: the third level is only a link (#7307)
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.callFake(
        async (id: string) =>
          id === 'parent-uid'
            ? {
                task: createMockTask({ id: 'parent-task-id', parentId: 'root-task-id' }),
                subTasks: null,
                isFromArchive: false,
              }
            : null,
      );
      taskServiceSpy.addSubTaskTo.and.returnValue('sub-id');
      (caldavServiceMock as any).getSubTasks = jasmine
        .createSpy('getSubTasks')
        .and.resolveTo([{ id: 'grandchild-uid', title: 'Grandchild' }]);
      (caldavServiceMock as any).getAddTaskData = (data: any) => ({
        title: data.title,
        related_to: data.id === 'child-uid' ? 'parent-uid' : 'child-uid',
      });

      await service.addTaskFromIssue({
        issueDataReduced: caldavIssue as any,
        issueProviderId: 'caldav-provider-1',
        issueProviderKey: 'JIRA',
      });

      const calls = taskServiceSpy.addSubTaskTo.calls.allArgs();
      expect(
        calls.map(([parentId, task]) => [parentId, task?.issueId, task?.nestedUnderId]),
      ).toEqual([
        ['root-task-id', 'child-uid', 'parent-task-id'],
        ['root-task-id', 'grandchild-uid', 'sub-id'],
      ]);
      expect(taskServiceSpy.add).not.toHaveBeenCalled();
    });

    describe('several children at once', () => {
      const issue = (id: string, related_to?: string): any => ({
        id,
        title: id,
        related_to,
      });
      const addIssue = (issueDataReduced: any): Promise<string | undefined> =>
        service.addTaskFromIssue({
          issueDataReduced,
          issueProviderId: 'caldav-provider-1',
          issueProviderKey: 'JIRA',
        });
      const addedSubTaskIssueIds = (): (string | undefined)[] =>
        taskServiceSpy.addSubTaskTo.calls.allArgs().map(([, task]) => task?.issueId);
      const setSubTasks = (byParent: Record<string, any[]>): void => {
        (caldavServiceMock as any).getSubTasks = async (id: string) => byParent[id] ?? [];
      };

      beforeEach(() => {
        (caldavServiceMock as any).getAddTaskData = (data: any) => ({
          title: data.title,
          related_to: data.related_to,
          issueId: data.id,
        });
        taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
        taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo([]);
        taskServiceSpy.add.and.returnValue('parent-task-id');
        taskServiceSpy.addSubTaskTo.and.returnValue('sub-id');
      });

      it('shows a deeper descendant under its own parent, children of the task flat', async () => {
        setSubTasks({
          parent: [issue('child', 'parent'), issue('deep', 'child'), issue('loose')],
        });
        taskServiceSpy.addSubTaskTo.and.callFake((_, task) => `task-${task?.issueId}`);
        await addIssue(issue('parent'));
        expect(
          taskServiceSpy.addSubTaskTo.calls
            .allArgs()
            .map(([parentId, task]) => [parentId, task?.issueId, task?.nestedUnderId]),
        ).toEqual([
          ['parent-task-id', 'child', undefined],
          ['parent-task-id', 'deep', 'task-child'],
          ['parent-task-id', 'loose', undefined],
        ]);
      });

      it('adds a child once when the provider returns it twice', async () => {
        setSubTasks({ parent: [issue('child'), issue('child')] });
        await addIssue(issue('parent'));
        expect(addedSubTaskIssueIds()).toEqual(['child']);
      });

      it('skips a child that already has a task, active or archived', async () => {
        setSubTasks({ parent: [issue('existing'), issue('new')] });
        taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo([
          'existing',
        ]);
        await addIssue(issue('parent'));
        expect(addedSubTaskIssueIds()).toEqual(['new']);
      });

      // Its parent is a task of its own, maybe archived, so there is no subtask
      // to show it under. It stays visible instead of being left out.
      it('adds a child of a skipped todo without a nesting link', async () => {
        setSubTasks({
          parent: [issue('existing', 'parent'), issue('deep', 'existing')],
        });
        taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo([
          'existing',
        ]);
        await addIssue(issue('parent'));
        expect(
          taskServiceSpy.addSubTaskTo.calls
            .allArgs()
            .map(([parentId, task]) => [parentId, task?.issueId, task?.nestedUnderId]),
        ).toEqual([['parent-task-id', 'deep', undefined]]);
      });

      it('leaves a child to its own import when that is still running', async () => {
        setSubTasks({ parent: [issue('child'), issue('other')] });
        await Promise.all([addIssue(issue('parent')), addIssue(issue('child'))]);
        expect(taskServiceSpy.add.calls.allArgs().map(([title]) => title)).toEqual([
          'parent',
          'child',
        ]);
        expect(addedSubTaskIssueIds()).toEqual(['other']);
      });

      it('adds a descendant shared by two parents imported together once', async () => {
        setSubTasks({ root: [issue('leaf')], middle: [issue('leaf')] });
        await Promise.all([addIssue(issue('root')), addIssue(issue('middle'))]);
        expect(addedSubTaskIssueIds()).toEqual(['leaf']);
      });

      it('can add a child again after a failed attempt', async () => {
        setSubTasks({ parent: [issue('child')] });
        taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.rejectWith(
          new Error('archive not readable'),
        );
        await addIssue(issue('parent'));
        expect(addedSubTaskIssueIds()).toEqual([]);

        await addIssue(issue('child'));
        expect(taskServiceSpy.add.calls.mostRecent().args[0]).toBe('child');
      });
    });

    it('asks a plugin provider for subtasks only when the plugin has them', async () => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      taskServiceSpy.add.and.returnValue('parent-task-id');
      pluginRegistrySpy.hasProvider.and.returnValue(true);
      pluginAdapterSpy.getAddTaskDataForCfg.and.returnValue({ title: 'Parent Task' });
      const getSubTasks = jasmine.createSpy('getSubTasks').and.resolveTo([]);
      (pluginAdapterSpy as any).getSubTasks = getSubTasks;
      const add = (): Promise<string | undefined> =>
        service.addTaskFromIssue({
          issueDataReduced: { id: 'p1', title: 'Parent Task' } as any,
          issueProviderId: 'plugin-provider-1',
          issueProviderKey: 'plugin:x',
        });

      pluginRegistrySpy.getProvider.and.returnValue({ definition: {} } as any);
      await add();
      expect(getSubTasks).not.toHaveBeenCalled();

      taskServiceSpy.getByIdWithSubTaskData$.and.returnValue(of(undefined as any));
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      pluginRegistrySpy.getProvider.and.returnValue({
        definition: { getSubTasks: () => Promise.resolve([]) },
      } as any);
      await add();
      expect(getSubTasks).toHaveBeenCalled();
    });

    it('builds subtask data with the provider config (plugin field values)', async () => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      taskServiceSpy.add.and.returnValue('parent-task-id');
      const child = { id: 'child-uid', title: 'Child Task' };
      (caldavServiceMock as any).getSubTasks = jasmine
        .createSpy('getSubTasks')
        .and.resolveTo([child]);
      const getAddTaskDataForCfg = jasmine
        .createSpy('getAddTaskDataForCfg')
        .and.returnValue({ title: 'Child Task' });
      (caldavServiceMock as any).getAddTaskDataForCfg = getAddTaskDataForCfg;

      await service.addTaskFromIssue({
        issueDataReduced: { id: 'parent-uid', title: 'Parent Task' } as any,
        issueProviderId: 'caldav-provider-1',
        issueProviderKey: 'JIRA',
      });

      expect(getAddTaskDataForCfg).toHaveBeenCalledWith(
        child,
        jasmine.objectContaining({ defaultProjectId: 'proj-1' }),
      );
      delete (caldavServiceMock as any).getAddTaskDataForCfg;
    });
  });

  describe('addTaskFromIssue - isAddToBacklog skips default dueDay', () => {
    const jiraIssue = { id: 'JIRA-1', title: 'Test Jira Issue' };

    const setupForNewTask = (): void => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      taskServiceSpy.add.and.returnValue('new-task-id');
      (service.ISSUE_SERVICE_MAP['JIRA'] as any).getAddTaskData = () => ({
        title: 'Test Jira Issue',
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({ defaultProjectId: 'proj-1', defaultTagIds: [] } as any),
      );
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.PROJECT,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'proj-1',
      });
    };

    it('should NOT set dueDay when isAddToBacklog=true', async () => {
      setupForNewTask();

      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
        isAddToBacklog: true,
      });

      const addCall = taskServiceSpy.add.calls.mostRecent();
      const taskData = addCall.args[2] as Partial<Task>;
      expect(taskData.dueDay).toBeUndefined();
      // The key must be present: TaskService dates tasks that lack it while the
      // Today view is open (#12588).
      expect('dueDay' in taskData).toBe(true);
    });

    it('should set dueDay to today when isAddToBacklog is not set', async () => {
      setupForNewTask();

      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });

      const addCall = taskServiceSpy.add.calls.mostRecent();
      const taskData = addCall.args[2] as Partial<Task>;
      expect(taskData.dueDay).toBeDefined();
    });

    // Past midnight but before the configured start of the next day, Today
    // is still the previous day; the calendar date would plan it for tomorrow.
    it('should set dueDay to the logical today', async () => {
      setupForNewTask();
      spyOn(TestBed.inject(DateService), 'todayStr').and.returnValue('2026-01-05');

      await service.addTaskFromIssue({
        issueDataReduced: jiraIssue as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });

      const taskData = taskServiceSpy.add.calls.mostRecent().args[2] as Partial<Task>;
      expect(taskData.dueDay).toBe('2026-01-05');
    });
  });

  describe('addTaskFromIssue - short syntax', () => {
    const setupForNewTask = (key: 'JIRA' | 'PLAINSPACE'): void => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo(null);
      taskServiceSpy.add.and.returnValue('new-task-id');
      (service.ISSUE_SERVICE_MAP[key] as any).getAddTaskData = () => ({
        title: 'Fix login #bug 1h',
      });
      issueProviderServiceSpy.getCfgOnce$.and.returnValue(
        of({ defaultProjectId: 'proj-1', defaultTagIds: [] } as any),
      );
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextType', {
        get: () => WorkContextType.PROJECT,
      });
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'proj-1',
      });
    };

    // The title is shared and pushed back: a parsed title would strip
    // "#bug 1h" for everyone in the Space.
    it('is not parsed from a Plainspace title', async () => {
      setupForNewTask('PLAINSPACE');
      await service.addTaskFromIssue({
        issueDataReduced: { id: 'ps-1', title: 'Fix login #bug 1h' } as any,
        issueProviderId: 'ps-provider-1',
        issueProviderKey: 'PLAINSPACE',
      });
      expect(taskServiceSpy.add.calls.mostRecent().args[4]).toBe(true);
    });

    it("is still parsed from other providers' titles", async () => {
      setupForNewTask('JIRA');
      await service.addTaskFromIssue({
        issueDataReduced: { id: 'JIRA-1', title: 'Fix login #bug 1h' } as any,
        issueProviderId: 'jira-provider-1',
        issueProviderKey: 'JIRA',
      });
      expect(taskServiceSpy.add.calls.mostRecent().args[4]).toBe(false);
    });
  });

  describe('addTaskFromIssue - existing task already in project backlog', () => {
    const githubIssue = { id: 'github-issue-123', title: 'GitHub Issue' };

    beforeEach(() => {
      Object.defineProperty(workContextServiceSpy, 'activeWorkContextId', {
        get: () => 'project-1',
      });
    });

    it('should NOT move backlog task to Today list on re-import', async () => {
      const existingTask = createMockTask({
        issueType: 'GITHUB',
        projectId: 'project-1',
      });
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });
      projectServiceSpy.getByIdOnce$.and.returnValue(
        of({ backlogTaskIds: [existingTask.id] } as any),
      );

      await service.addTaskFromIssue({
        issueDataReduced: githubIssue as any,
        issueProviderId: 'github-provider-1',
        issueProviderKey: 'GITHUB',
      });

      expect(projectServiceSpy.moveTaskToTodayList).not.toHaveBeenCalled();
    });

    it('should show "already exists" snack with Go to Task action for backlog tasks', async () => {
      const existingTask = createMockTask({
        issueType: 'GITHUB',
        projectId: 'project-1',
      });
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });
      projectServiceSpy.getByIdOnce$.and.returnValue(
        of({ backlogTaskIds: [existingTask.id] } as any),
      );

      await service.addTaskFromIssue({
        issueDataReduced: githubIssue as any,
        issueProviderId: 'github-provider-1',
        issueProviderKey: 'GITHUB',
      });

      expect(snackServiceSpy.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.TASK.S.TASK_ALREADY_EXISTS,
          actionStr: T.F.TASK.S.GO_TO_TASK,
          actionFn: jasmine.any(Function),
        }),
      );
    });

    it('should still move task from Today-side to context when not in backlog', async () => {
      const existingTask = createMockTask({
        issueType: 'GITHUB',
        projectId: 'project-1',
      });
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: existingTask,
        subTasks: null,
        isFromArchive: false,
      });
      projectServiceSpy.getByIdOnce$.and.returnValue(of({ backlogTaskIds: [] } as any));

      await service.addTaskFromIssue({
        issueDataReduced: githubIssue as any,
        issueProviderId: 'github-provider-1',
        issueProviderKey: 'GITHUB',
      });

      expect(projectServiceSpy.moveTaskToTodayList).toHaveBeenCalledWith(
        existingTask.id,
        'project-1',
      );
      expect(snackServiceSpy.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.TASK.S.FOUND_MOVE_FROM_BACKLOG,
        }),
      );
    });
  });
  describe('poll-driven reschedule keeps remindAt in step with dueWithTime (#10047)', () => {
    const MIN_10 = 10 * 60 * 1000;
    const oldDue = new Date('2025-01-20T14:00:00Z').getTime();
    const newDue = new Date('2025-01-21T09:00:00Z').getTime();
    const caldavProvider = {
      id: 'caldav-provider-1',
      issueProviderKey: 'JIRA',
    } as IssueProvider;
    const createCaldavTask = (overrides: Partial<Task> = {}): Task =>
      createMockTask({
        id: 'caldav-task-1',
        issueId: 'caldav-issue-1',
        issueProviderId: 'caldav-provider-1',
        issueType: 'JIRA',
        dueWithTime: undefined,
        remindAt: undefined,
        ...overrides,
      });
    const changesOfLastUpdate = (): Partial<Task> =>
      taskServiceSpy.update.calls.mostRecent().args[1];

    it('bulk poll: a task scheduled remotely for the first time gets the default reminder', async () => {
      const task = createCaldavTask();
      commonInterfaceServiceSpy.getFreshDataForIssueTasks.and.returnValue(
        Promise.resolve([
          {
            task,
            taskChanges: { dueWithTime: newDue, issueWasUpdated: true },
            issue: {},
          },
        ]),
      );

      await service.refreshIssueTasks([task], caldavProvider);

      expect(taskServiceSpy.update).toHaveBeenCalledTimes(1);
      expect(changesOfLastUpdate().dueWithTime).toBe(newDue);
      expect(changesOfLastUpdate().remindAt).toBe(newDue);
    });

    it('bulk poll: a remote reschedule moves the reminder and keeps its offset', async () => {
      const task = createCaldavTask({ dueWithTime: oldDue, remindAt: oldDue - MIN_10 });
      commonInterfaceServiceSpy.getFreshDataForIssueTasks.and.returnValue(
        Promise.resolve([
          {
            task,
            taskChanges: { dueWithTime: newDue, issueWasUpdated: true },
            issue: {},
          },
        ]),
      );

      await service.refreshIssueTasks([task], caldavProvider);

      expect(changesOfLastUpdate().remindAt).toBe(newDue - MIN_10);
    });

    it('bulk poll: a remote unschedule clears the reminder via dismissReminderOnly, not via the update', async () => {
      const task = createCaldavTask({ dueWithTime: oldDue, remindAt: oldDue });
      commonInterfaceServiceSpy.getFreshDataForIssueTasks.and.returnValue(
        Promise.resolve([
          {
            task,
            taskChanges: { dueWithTime: null, dueDay: null, issueWasUpdated: true },
            issue: {},
          },
        ]),
      );

      await service.refreshIssueTasks([task], caldavProvider);

      expect(
        Object.prototype.hasOwnProperty.call(changesOfLastUpdate(), 'remindAt'),
      ).toBeFalse();
      expect(storeSpy.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.dismissReminderOnly({ id: task.id, isSkipSnack: true }),
      );
    });

    it('bulk poll: a reschedule of a task without a reminder does not dispatch a clear', async () => {
      const task = createCaldavTask({ dueWithTime: oldDue, remindAt: undefined });
      commonInterfaceServiceSpy.getFreshDataForIssueTasks.and.returnValue(
        Promise.resolve([
          {
            task,
            taskChanges: { dueWithTime: newDue, issueWasUpdated: true },
            issue: {},
          },
        ]),
      );

      await service.refreshIssueTasks([task], caldavProvider);

      expect(
        Object.prototype.hasOwnProperty.call(changesOfLastUpdate(), 'remindAt'),
      ).toBeFalse();
      expect(storeSpy.dispatch).not.toHaveBeenCalled();
    });

    it('bulk poll: an unchanged schedule leaves remindAt alone', async () => {
      const task = createCaldavTask({ dueWithTime: oldDue, remindAt: undefined });
      commonInterfaceServiceSpy.getFreshDataForIssueTasks.and.returnValue(
        Promise.resolve([
          {
            task,
            taskChanges: { dueWithTime: oldDue, title: 'renamed', issueWasUpdated: true },
            issue: {},
          },
        ]),
      );

      await service.refreshIssueTasks([task], caldavProvider);

      expect(
        Object.prototype.hasOwnProperty.call(changesOfLastUpdate(), 'remindAt'),
      ).toBeFalse();
    });

    it('single refresh: a remote reschedule moves the reminder too', async () => {
      const task = createCaldavTask({ dueWithTime: oldDue, remindAt: oldDue });
      commonInterfaceServiceSpy.getFreshDataForIssueTask.and.returnValue(
        Promise.resolve({
          taskChanges: { dueWithTime: newDue, issueWasUpdated: true },
          issue: {},
          issueTitle: 'x',
        }),
      );

      await service.refreshIssueTask(task, false, false);

      expect(changesOfLastUpdate().remindAt).toBe(newDue);
    });

    // Re-stamping `doneOn` would turn a won't-do task into a completed one.
    it('single refresh: does not write isDone again to a task that is already done', async () => {
      const task = createCaldavTask({ isDone: true, doneOn: 5, wontDoOn: 5 });
      commonInterfaceServiceSpy.getFreshDataForIssueTask.and.returnValue(
        Promise.resolve({
          taskChanges: { isDone: true, title: 'renamed', issueWasUpdated: true },
          issue: {},
          issueTitle: 'x',
        }),
      );

      await service.refreshIssueTask(task, false, false);

      expect('isDone' in changesOfLastUpdate()).toBeFalse();
      expect(changesOfLastUpdate().title).toBe('renamed');
    });

    it('single refresh: still writes isDone to an open task', async () => {
      const task = createCaldavTask({ isDone: false });
      commonInterfaceServiceSpy.getFreshDataForIssueTask.and.returnValue(
        Promise.resolve({
          taskChanges: { isDone: true, issueWasUpdated: true },
          issue: {},
          issueTitle: 'x',
        }),
      );

      await service.refreshIssueTask(task, false, false);

      expect(changesOfLastUpdate().isDone).toBeTrue();
    });

    describe('remote unschedule clears the reminder on every device (#9776 shape)', () => {
      let dispatched: Action[];

      beforeEach(() => {
        dispatched = [];
        storeSpy.dispatch.and.callFake(((action: Action): void => {
          dispatched.push(action);
        }) as Store['dispatch']);
        // Mirror of TaskService.update: for changes without projectId it
        // dispatches exactly this action (task.service.ts `update`).
        taskServiceSpy.update.and.callFake((id: string, changes: Partial<Task>) => {
          dispatched.push(TaskSharedActions.updateTask({ task: { id, changes } }));
        });
      });

      // The op-log serializes payloads with JSON, which drops undefined-valued
      // keys, so this is what every OTHER device replays.
      const replayOnRemoteDevice = (task: Task): Task => {
        const reducer = createCombinedTaskSharedMetaReducer((state) => state);
        const base = createBaseState();
        let state: RootState = {
          ...base,
          [TASK_FEATURE_NAME]: {
            ...base[TASK_FEATURE_NAME],
            ids: [task.id],
            entities: {
              [task.id]: createReducerTask({
                id: task.id,
                dueWithTime: task.dueWithTime,
                remindAt: task.remindAt,
              }),
            },
          },
        };
        for (const action of dispatched) {
          state = reducer(state, JSON.parse(JSON.stringify(action)));
        }
        return state[TASK_FEATURE_NAME].entities[task.id] as Task;
      };

      it('bulk poll: the replayed ops clear remindAt', async () => {
        const task = createCaldavTask({ dueWithTime: oldDue, remindAt: oldDue });
        commonInterfaceServiceSpy.getFreshDataForIssueTasks.and.returnValue(
          Promise.resolve([
            {
              task,
              taskChanges: { dueWithTime: null, dueDay: null, issueWasUpdated: true },
              issue: {},
            },
          ]),
        );

        await service.refreshIssueTasks([task], caldavProvider);

        const remoteTask = replayOnRemoteDevice(task);
        expect(typeof remoteTask.dueWithTime).not.toBe('number');
        expect(remoteTask.remindAt).toBeUndefined();
      });

      it('single refresh: the replayed ops clear remindAt', async () => {
        const task = createCaldavTask({ dueWithTime: oldDue, remindAt: oldDue });
        commonInterfaceServiceSpy.getFreshDataForIssueTask.and.returnValue(
          Promise.resolve({
            taskChanges: { dueWithTime: null, dueDay: null, issueWasUpdated: true },
            issue: {},
            issueTitle: 'x',
          }),
        );

        await service.refreshIssueTask(task, false, false);

        expect(replayOnRemoteDevice(task).remindAt).toBeUndefined();
      });
    });
  });

  // #10074: a recurring Plainspace item keeps one server id across occurrences,
  // so once the completed occurrence is archived its issue id would block every
  // later occurrence from being imported again.
  describe('checkAndImportNewIssuesToBacklogForProject - archived recurring Plainspace issue', () => {
    const PROVIDER_ID = 'ps-provider-1';
    const ISSUE_ID = 'ps-task-1';
    const ARCHIVED_TASK_ID = `ps_${PROVIDER_ID}_${ISSUE_ID}`;

    // The real provider service is used on purpose: `getAddTaskData` returns the
    // *import* shape (it omits `dueWithTime` when the issue is unscheduled), and
    // a hand-written double hid exactly that difference.
    let plainspaceService: PlainspaceCommonInterfacesService;
    let dispatched: Action[];

    const createPlainspaceIssue = (
      overrides: Partial<PlainspaceIssue> = {},
    ): PlainspaceIssue => ({
      id: ISSUE_ID,
      title: 'Water the plants',
      isDone: false,
      isRecurring: true,
      updatedAt: '2026-09-18T08:00:00.000Z',
      url: 'https://plainspace.example/space/item/ps-task-1',
      projectId: 'space-1',
      scheduledAt: '2026-09-19T08:00:00.000Z',
      ...overrides,
    });

    // Mirrors what mapTasksToArchiveFormat actually writes: done, no dueWithTime
    // and no dueDay, reminderId cleared — but remindAt left behind.
    const STALE_REMIND_AT = new Date('2026-09-18T07:45:00.000Z').getTime();
    const createArchivedTask = (overrides: Partial<Task> = {}): Task =>
      createReducerTask({
        id: ARCHIVED_TASK_ID,
        title: 'Water the plants',
        issueId: ISSUE_ID,
        issueType: 'PLAINSPACE',
        issueProviderId: PROVIDER_ID,
        isDone: true,
        doneOn: new Date('2026-09-18T09:00:00.000Z').getTime(),
        dueWithTime: undefined,
        dueDay: undefined,
        reminderId: undefined,
        remindAt: STALE_REMIND_AT,
        ...overrides,
      });

    const importForIssue = (
      issue: PlainspaceIssue,
      isBackgroundPoll = true,
    ): Promise<void> => {
      (plainspaceService.getNewIssuesToAddToBacklog as jasmine.Spy).and.resolveTo([
        issue,
      ]);
      // the issue is known: its task was imported before and then archived
      taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo([
        ISSUE_ID,
      ]);
      return service.checkAndImportNewIssuesToBacklogForProject(
        'PLAINSPACE',
        PROVIDER_ID,
        isBackgroundPoll,
      );
    };

    beforeEach(() => {
      dispatched = [];
      storeSpy.dispatch.and.callFake(((action: Action): void => {
        dispatched.push(action);
      }) as Store['dispatch']);
      plainspaceService = TestBed.inject(PlainspaceCommonInterfacesService);
      spyOn(plainspaceService, 'getNewIssuesToAddToBacklog').and.resolveTo([]);
      translateServiceSpy.instant.and.returnValue('issues');
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: createArchivedTask(),
        subTasks: null,
        isFromArchive: true,
      });
      taskArchiveOrchestratorSpy.restoreTask.and.callFake((task, subTasks) => {
        storeSpy.dispatch(TaskSharedActions.restoreTask({ task, subTasks }));
      });
      taskServiceSpy.update.and.callFake((id, changes) => {
        storeSpy.dispatch(TaskSharedActions.updateTask({ task: { id, changes } }));
      });
    });

    const restoredStates = (): RootState[] => {
      expect(storeSpy.dispatch).toHaveBeenCalledTimes(1);
      const action = dispatched[0];
      expect(action.type).toBe(TaskSharedActions.restoreTask.type);
      const reducer = createCombinedTaskSharedMetaReducer((state) => state);
      // createBaseState() omits the issueProvider slice; the app always registers
      // it. Seed the provider so normalizeRestoredTask keeps a valid link.
      const stateWithProvider = createBaseState();
      stateWithProvider[ISSUE_PROVIDER_FEATURE_KEY] = {
        ids: [PROVIDER_ID],
        entities: {
          [PROVIDER_ID]: {
            id: PROVIDER_ID,
            issueProviderKey: 'PLAINSPACE',
          } as IssueProvider,
        },
      };
      return [action, JSON.parse(JSON.stringify(action))].map((restoreAction) =>
        reducer(stateWithProvider, restoreAction),
      );
    };

    it('restores the next occurrence in one action locally and after JSON replay', async () => {
      const trackedDay = '2026-09-18';
      const archivedTask = createArchivedTask({
        notes: 'Keep these notes',
        timeSpent: 1800000,
        timeSpentOnDay: { [trackedDay]: 1800000 },
        timeEstimate: 1800000,
      });
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: archivedTask,
        subTasks: null,
        isFromArchive: true,
      });

      const issue = createPlainspaceIssue({ title: 'Fresh title' });
      await importForIssue(issue);

      for (const state of restoredStates()) {
        const task = state[TASK_FEATURE_NAME].entities[ARCHIVED_TASK_ID] as Task;
        expect(task).toEqual(
          jasmine.objectContaining({
            id: ARCHIVED_TASK_ID,
            title: issue.title,
            isDone: false,
            dueWithTime: new Date(issue.scheduledAt!).getTime(),
            remindAt: new Date(issue.scheduledAt!).getTime(),
            issueLastUpdated: new Date(issue.updatedAt).getTime(),
            issueLastSyncedValues:
              plainspaceService.getAddTaskData(issue).issueLastSyncedValues,
            notes: archivedTask.notes,
            timeSpent: archivedTask.timeSpent,
            timeSpentOnDay: archivedTask.timeSpentOnDay,
            timeEstimate: archivedTask.timeEstimate,
          }),
        );
        expect(task.doneOn).toBeUndefined();
      }
      expect(taskServiceSpy.update).not.toHaveBeenCalled();
      // never a second task — its deterministic id would collide with the archived one
      expect(taskServiceSpy.add).not.toHaveBeenCalled();
      expect(taskSchedulingServiceSpy.addAndSchedule).not.toHaveBeenCalled();
    });

    it('does NOT restore a non-recurring archived task', async () => {
      await importForIssue(createPlainspaceIssue({ isRecurring: false }));

      expect(taskArchiveOrchestratorSpy.restoreTask).not.toHaveBeenCalled();
      expect(
        taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere,
      ).not.toHaveBeenCalled();
    });

    it('does NOT restore while the remote occurrence is still done', async () => {
      await importForIssue(createPlainspaceIssue({ isDone: true }));

      expect(taskArchiveOrchestratorSpy.restoreTask).not.toHaveBeenCalled();
      expect(
        taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere,
      ).not.toHaveBeenCalled();
    });

    it('does NOT restore while the task is still active', async () => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: createArchivedTask({ isDone: false }),
        subTasks: null,
        isFromArchive: false,
      });

      await importForIssue(createPlainspaceIssue());

      expect(taskArchiveOrchestratorSpy.restoreTask).not.toHaveBeenCalled();
      expect(taskServiceSpy.update).not.toHaveBeenCalled();
    });

    it('unschedules and clears the stale reminder when the next occurrence has no time', async () => {
      await importForIssue(createPlainspaceIssue({ scheduledAt: null }));

      for (const state of restoredStates()) {
        const task = state[TASK_FEATURE_NAME].entities[ARCHIVED_TASK_ID] as Task;
        expect(task.dueWithTime).toBeUndefined();
        expect(task.remindAt).toBeUndefined();
        expect(selectAllTasksWithReminder.projector([task])).toEqual([]);
      }
    });

    it('restores a scheduled occurrence without a reminder when reminders are disabled', async () => {
      spyOn(TestBed.inject(GlobalConfigService), 'cfg').and.returnValue({
        ...DEFAULT_GLOBAL_CONFIG,
        reminder: {
          ...DEFAULT_GLOBAL_CONFIG.reminder,
          defaultTaskRemindOption: TaskReminderOptionId.DoNotRemind,
        },
      });
      const issue = createPlainspaceIssue();

      await importForIssue(issue);

      for (const state of restoredStates()) {
        const task = state[TASK_FEATURE_NAME].entities[ARCHIVED_TASK_ID] as Task;
        expect(task.dueWithTime).toBe(new Date(issue.scheduledAt!).getTime());
        expect(task.remindAt).toBeUndefined();
      }
    });

    it('keeps later edits when the restore is replayed again', async () => {
      await importForIssue(createPlainspaceIssue());

      const reducer = createCombinedTaskSharedMetaReducer((state) => state);
      for (const state of restoredStates()) {
        const edited = reducer(
          state,
          TaskSharedActions.updateTask({
            task: {
              id: ARCHIVED_TASK_ID,
              changes: { title: 'Later edit', isDone: true },
            },
          }),
        );
        const replayed = reducer(edited, JSON.parse(JSON.stringify(dispatched[0])));
        expect(replayed).toEqual(edited);
      }
    });

    it('preserves completed subtasks and clears stale reminders locally and after sync', async () => {
      taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere.and.resolveTo({
        task: createArchivedTask({ subTaskIds: ['sub-1'] }),
        subTasks: [
          createReducerTask({
            id: 'sub-1',
            parentId: ARCHIVED_TASK_ID,
            isDone: true,
            doneOn: STALE_REMIND_AT,
            dueWithTime: undefined,
            dueDay: undefined,
            reminderId: undefined,
            remindAt: STALE_REMIND_AT,
          }),
        ],
        isFromArchive: true,
      });

      await importForIssue(createPlainspaceIssue());

      for (const state of restoredStates()) {
        const restoredSubTask = state[TASK_FEATURE_NAME].entities['sub-1'] as Task;
        expect(restoredSubTask.isDone).toBe(true);
        expect(restoredSubTask.doneOn).toBe(STALE_REMIND_AT);
        expect(restoredSubTask.remindAt).toBeUndefined();
        expect(selectAllTasksWithReminder.projector([restoredSubTask])).toEqual([]);
      }
    });

    it('also keeps completed subtasks completed when an active task recurs', async () => {
      const task = createArchivedTask({ remindAt: undefined, subTaskIds: ['sub-1'] });
      const subTask = createReducerTask({
        id: 'sub-1',
        parentId: task.id,
        isDone: true,
        doneOn: STALE_REMIND_AT,
      });
      spyOn(TestBed.inject(PlainspaceApiService), 'getMyTasks$').and.returnValue(
        of([createPlainspaceIssue()]),
      );

      await service.refreshIssueTasks([task], {
        id: PROVIDER_ID,
        issueProviderKey: 'PLAINSPACE',
      } as IssueProvider);

      const base = createBaseState();
      const initialState: RootState = {
        ...base,
        [TASK_FEATURE_NAME]: {
          ...base[TASK_FEATURE_NAME],
          ids: [task.id, subTask.id],
          entities: { [task.id]: task, [subTask.id]: subTask },
        },
      };
      const reducer = createCombinedTaskSharedMetaReducer((state) => state);
      expect(dispatched.length).toBe(1);
      for (const action of [dispatched[0], JSON.parse(JSON.stringify(dispatched[0]))]) {
        const state = reducer(initialState, action);
        expect(state[TASK_FEATURE_NAME].entities[task.id].isDone).toBe(false);
        expect(state[TASK_FEATURE_NAME].entities[subTask.id]).toEqual(subTask);
      }
    });

    it('stays quiet on a background poll and snacks on a foreground one', async () => {
      await importForIssue(createPlainspaceIssue(), true);
      expect(snackServiceSpy.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.TASK.S.FOUND_RESTORE_FROM_ARCHIVE }),
      );

      await importForIssue(createPlainspaceIssue(), false);
      expect(snackServiceSpy.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.TASK.S.FOUND_RESTORE_FROM_ARCHIVE }),
      );
    });

    it('does NOT reactivate archived tasks of any other provider', async () => {
      const calendarService = service.ISSUE_SERVICE_MAP['ICAL'] as unknown as {
        getNewIssuesToAddToBacklog: jasmine.Spy;
      };
      // a recurring, not-done issue shape - only the provider gate may reject it
      calendarService.getNewIssuesToAddToBacklog = jasmine
        .createSpy('getNewIssuesToAddToBacklog')
        .and.resolveTo([
          { ...createPlainspaceIssue(), issueProviderKey: 'ICAL' } as unknown,
        ]);
      taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo([
        ISSUE_ID,
      ]);

      await service.checkAndImportNewIssuesToBacklogForProject('ICAL', PROVIDER_ID, true);

      expect(
        taskArchiveOrchestratorSpy.checkForTaskWithIssueEverywhere,
      ).not.toHaveBeenCalled();
      expect(taskArchiveOrchestratorSpy.restoreTask).not.toHaveBeenCalled();
    });

    // Review finding: a poll inside a delete's undo window found the item
    // still assigned and its task gone, and imported it again.
    it('does not import an issue whose remote delete is pending', async () => {
      const pending = TestBed.inject(PendingRemoteIssueDeleteService);
      const addSpy = spyOn(service, 'addTaskFromIssue').and.resolveTo(undefined);
      (plainspaceService.getNewIssuesToAddToBacklog as jasmine.Spy).and.resolveTo([
        createPlainspaceIssue({ isRecurring: false }),
      ]);
      taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo([]);
      const poll = (): Promise<void> =>
        service.checkAndImportNewIssuesToBacklogForProject(
          'PLAINSPACE',
          PROVIDER_ID,
          true,
        );

      pending.add(PROVIDER_ID, ISSUE_ID);
      await poll();
      expect(addSpy).not.toHaveBeenCalled();

      pending.remove(PROVIDER_ID, ISSUE_ID);
      await poll();
      expect(addSpy).toHaveBeenCalledTimes(1);
    });

    // Re-review finding: the remote delete completed while the list request
    // was in flight, so the list still had the item and nothing was pending.
    it('does not import an issue whose remote delete ends during the request', async () => {
      const pending = TestBed.inject(PendingRemoteIssueDeleteService);
      const addSpy = spyOn(service, 'addTaskFromIssue').and.resolveTo(undefined);
      (plainspaceService.getNewIssuesToAddToBacklog as jasmine.Spy).and.callFake(
        async () => {
          pending.remove(PROVIDER_ID, ISSUE_ID);
          return [createPlainspaceIssue({ isRecurring: false })];
        },
      );
      taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo([]);

      pending.add(PROVIDER_ID, ISSUE_ID);
      await service.checkAndImportNewIssuesToBacklogForProject(
        'PLAINSPACE',
        PROVIDER_ID,
        true,
      );

      expect(addSpy).not.toHaveBeenCalled();
    });
  });

  // #11223: the built-in OpenProject returned numeric work package ids while
  // task.issueId is stored as a string, so already imported work packages were
  // re-imported (and moved to the current context) on every poll. The string
  // comparison is generic, so it is pinned on a remaining built-in provider.
  describe('checkAndImportNewIssuesToBacklogForProject - numeric issue ids', () => {
    const PROVIDER_ID = 'op-provider-1';

    const pollWith = async (
      existingIssueIds: string[] | number[],
      workPackageId: number,
    ): Promise<jasmine.Spy> => {
      const addSpy = spyOn(service, 'addTaskFromIssue').and.resolveTo(undefined);
      const providerService = service.ISSUE_SERVICE_MAP['JIRA'] as unknown as {
        getNewIssuesToAddToBacklog: jasmine.Spy;
        getAddTaskData: jasmine.Spy;
      };
      providerService.getAddTaskData.and.returnValue({ title: 'Work package' });
      // the provider returns the id as a number
      providerService.getNewIssuesToAddToBacklog = jasmine
        .createSpy('getNewIssuesToAddToBacklog')
        .and.resolveTo([{ id: workPackageId, subject: 'Work package' } as unknown]);
      taskArchiveOrchestratorSpy.getAllIssueIdsForProviderEverywhere.and.resolveTo(
        existingIssueIds as string[],
      );
      translateServiceSpy.instant.and.returnValue('work packages');
      await service.checkAndImportNewIssuesToBacklogForProject('JIRA', PROVIDER_ID, true);
      return addSpy;
    };

    it('does not re-import a work package stored with a string issueId', async () => {
      const addSpy = await pollWith(['62'], 62);
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('does not re-import a work package stored with a numeric issueId', async () => {
      const addSpy = await pollWith([62], 62);
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('still imports a work package that is not yet imported', async () => {
      const addSpy = await pollWith(['62'], 63);
      expect(addSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('getPollInterval for plugin providers', () => {
    const provider = {
      id: 'p1',
      issueProviderKey: 'CALDAV',
      pluginConfig: { pollIntervalMinutes: 5 },
    } as unknown as IssueProvider;

    beforeEach(() => {
      pluginRegistrySpy.hasProvider.and.returnValue(true);
      pluginRegistrySpy.getPollIntervalMs.and.returnValue(600000);
    });

    it("uses the plugin's interval for the provider's own config", () => {
      const getPollIntervalMs = jasmine
        .createSpy('getPollIntervalMs')
        .and.callFake(
          (cfg: Record<string, unknown>) => Number(cfg['pollIntervalMinutes']) * 60000,
        );
      pluginRegistrySpy.getProvider.and.returnValue({
        definition: { getPollIntervalMs },
      } as any);
      expect(service.getPollInterval('CALDAV', provider)).toBe(300000);
      expect(getPollIntervalMs).toHaveBeenCalledWith({ pollIntervalMinutes: 5 });
    });

    it('clamps the interval to one minute .. one day', () => {
      for (const [ms, expected] of [
        [100, 60000],
        [2 ** 31, 24 * 60 * 60 * 1000],
      ]) {
        pluginRegistrySpy.getProvider.and.returnValue({
          definition: { getPollIntervalMs: () => ms },
        } as any);
        expect(service.getPollInterval('CALDAV', provider)).toBe(expected);
      }
    });

    it('falls back to the manifest interval for an unusable value', () => {
      for (const ms of [0, -1, NaN]) {
        pluginRegistrySpy.getProvider.and.returnValue({
          definition: { getPollIntervalMs: () => ms },
        } as any);
        expect(service.getPollInterval('CALDAV', provider)).toBe(600000);
      }
      pluginRegistrySpy.getProvider.and.returnValue({ definition: {} } as any);
      expect(service.getPollInterval('CALDAV', provider)).toBe(600000);
      expect(service.getPollInterval('CALDAV')).toBe(600000);
    });
  });
});
