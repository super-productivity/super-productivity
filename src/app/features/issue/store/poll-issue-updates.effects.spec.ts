import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject, Observable, of, Subject } from 'rxjs';
import { PollIssueUpdatesEffects } from './poll-issue-updates.effects';
import { IssueService } from '../issue.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { WorkContextType } from '../../work-context/work-context.model';
import { setActiveWorkContext } from '../../work-context/store/work-context.actions';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { selectEnabledIssueProviders } from './issue-provider.selectors';
import { IssueProviderActions } from './issue-provider.actions';
import {
  selectAllCalendarIssueTasks,
  selectAllTasks,
} from '../../tasks/store/task.selectors';
import { ICAL_TYPE, GITHUB_TYPE, JIRA_TYPE } from '../issue.const';
import { Task, TaskWithSubTasks } from '../../tasks/task.model';
import { IssueProvider } from '../issue.model';
import { HttpErrorResponse } from '@angular/common/http';
import { IssueLog } from '../../../core/log';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { IS_ONLINE$ } from '../../../util/is-online.token';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';

describe('PollIssueUpdatesEffects', () => {
  let effects: PollIssueUpdatesEffects;
  let actions$: Observable<any>;
  let store: MockStore;
  let issueServiceSpy: jasmine.SpyObj<IssueService>;
  let workContextServiceSpy: jasmine.SpyObj<WorkContextService>;
  let initialSyncDone$: Subject<boolean>;
  let isOnline$: BehaviorSubject<boolean>;
  let registrationChanges$: BehaviorSubject<number>;
  let getProviderSpy: jasmine.Spy;

  const createMockTask = (overrides: Partial<Task> = {}): Task =>
    ({
      id: 'task-1',
      title: 'Test Task',
      projectId: 'project-1',
      tagIds: [],
      subTaskIds: [],
      timeSpentOnDay: {},
      timeSpent: 0,
      timeEstimate: 0,
      isDone: false,
      created: Date.now(),
      attachments: [],
      ...overrides,
    }) as Task;

  const createMockIssueProvider = (
    overrides: Partial<IssueProvider> = {},
  ): IssueProvider =>
    ({
      id: 'provider-1',
      issueProviderKey: ICAL_TYPE,
      isEnabled: true,
      isAutoPoll: true,
      isAutoAddToBacklog: false,
      isIntegratedAddTaskBar: false,
      defaultProjectId: null,
      pinnedSearch: null,
      ...overrides,
    }) as IssueProvider;

  beforeEach(() => {
    initialSyncDone$ = new Subject<boolean>();
    isOnline$ = new BehaviorSubject<boolean>(true);
    registrationChanges$ = new BehaviorSubject(0);
    getProviderSpy = jasmine.createSpy('getProvider').and.returnValue(undefined);
    issueServiceSpy = jasmine.createSpyObj('IssueService', [
      'getPollInterval',
      'refreshIssueTasks',
    ]);
    issueServiceSpy.refreshIssueTasks.and.returnValue(Promise.resolve());
    workContextServiceSpy = jasmine.createSpyObj('WorkContextService', [], {
      allTasksForCurrentContext$: of([]),
    });

    // Default: calendar poll interval is 10 minutes
    issueServiceSpy.getPollInterval.and.callFake((providerKey: string) => {
      if (providerKey === ICAL_TYPE) return 600000; // 10 minutes
      if (providerKey === GITHUB_TYPE) return 300000; // 5 minutes
      return 0;
    });

    TestBed.configureTestingModule({
      providers: [
        PollIssueUpdatesEffects,
        provideMockActions(() => actions$),
        provideMockStore({
          selectors: [
            { selector: selectEnabledIssueProviders, value: [] },
            { selector: selectAllCalendarIssueTasks, value: [] },
            { selector: selectAllTasks, value: [] },
          ],
        }),
        { provide: IssueService, useValue: issueServiceSpy },
        { provide: WorkContextService, useValue: workContextServiceSpy },
        {
          provide: SyncTriggerService,
          useValue: { afterInitialSyncDoneStrict$: initialSyncDone$ },
        },
        { provide: IS_ONLINE$, useValue: isOnline$ },
        {
          provide: PluginIssueProviderRegistryService,
          useValue: { registrationChanges$, getProvider: getProviderSpy },
        },
      ],
    });

    effects = TestBed.inject(PollIssueUpdatesEffects);
    store = TestBed.inject(MockStore);
  });

  afterEach(() => {
    store.resetSelectors();
  });

  describe('pollIssueChangesForCurrentContext$', () => {
    // Calendars are polled by pollIssueChangesAlways$: GitHub stands in for a
    // provider whose updates follow the active context.
    const setUpContextProvider = (): {
      provider: IssueProvider;
      task: TaskWithSubTasks;
    } => {
      const provider = createMockIssueProvider({
        id: 'github-provider-1',
        issueProviderKey: GITHUB_TYPE,
      });
      const task: TaskWithSubTasks = {
        ...createMockTask({
          id: 'github-task-1',
          issueId: 'issue-1',
          issueType: GITHUB_TYPE,
          issueProviderId: provider.id,
        }),
        subTasks: [],
      };
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      Object.defineProperty(workContextServiceSpy, 'allTasksForCurrentContext$', {
        get: () => of([task]),
      });
      store.refreshState();
      return { provider, task };
    };

    it('stops a running timer when the provider is disabled and restarts when enabled', fakeAsync(() => {
      const { provider } = setUpContextProvider();
      const enabled = store.overrideSelector(selectEnabledIssueProviders, [provider]);
      const actionsSubject = new Subject<ReturnType<typeof setActiveWorkContext>>();
      actions$ = actionsSubject;
      const sub = effects.pollIssueChangesForCurrentContext$.subscribe();
      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );
      tick(10001);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);
      enabled.setResult([]);
      store.refreshState();
      tick(600001);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);
      enabled.setResult([provider]);
      store.refreshState();
      tick(10001);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(2);
      sub.unsubscribe();
    }));

    it('should start polling when a plugin provider registers after the context switch', fakeAsync(() => {
      let linearInterval = 0;
      issueServiceSpy.getPollInterval.and.callFake(() => linearInterval);
      const provider = createMockIssueProvider({
        id: 'linear-1',
        issueProviderKey: 'LINEAR',
        pollingMode: 'whenProjectOpen',
      });
      const task = createMockTask({
        issueId: 'LIN-1',
        issueType: 'LINEAR',
        issueProviderId: 'linear-1',
      });
      Object.defineProperty(workContextServiceSpy, 'allTasksForCurrentContext$', {
        value: of([task]),
      });
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();
      const subscription = effects.pollIssueChangesForCurrentContext$.subscribe();
      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(300000);
      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();

      // The plugin registers: its poll interval becomes known.
      linearInterval = 300000;
      registrationChanges$.next(1);
      tick(10001);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith([task], provider);

      subscription.unsubscribe();
    }));

    it('should trigger polling when setActiveWorkContext action is dispatched', fakeAsync(() => {
      const { provider, task } = setUpContextProvider();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      // Subscribe to the effect
      effects.pollIssueChangesForCurrentContext$.subscribe();

      // Dispatch the action
      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      // Wait for the delay before polling starts (default is 10 seconds)
      tick(10001);

      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith([task], provider);
    }));

    it('should not poll calendar providers (pollIssueChangesAlways$ does)', fakeAsync(() => {
      const calendarProvider = createMockIssueProvider({
        id: 'cal-provider-1',
        issueProviderKey: ICAL_TYPE,
      });
      store.overrideSelector(selectEnabledIssueProviders, [calendarProvider]);
      store.overrideSelector(selectAllCalendarIssueTasks, [
        createMockTask({
          issueId: 'cal-event-123',
          issueType: ICAL_TYPE,
          issueProviderId: 'cal-provider-1',
        }),
      ]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();
      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );
      actionsSubject.next(loadAllData({ appDataComplete: {} as any }));
      tick(610001);

      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
    }));

    it('should use current context tasks for non-ICAL providers like GITHUB', fakeAsync(() => {
      const githubProvider = createMockIssueProvider({
        id: 'github-provider-1',
        issueProviderKey: GITHUB_TYPE,
      });

      const githubTaskCurrentContext = createMockTask({
        id: 'github-task-1',
        projectId: 'project-1',
        issueId: 'issue-123',
        issueType: GITHUB_TYPE,
        issueProviderId: 'github-provider-1',
      });

      const currentContextTasks: TaskWithSubTasks[] = [
        { ...githubTaskCurrentContext, subTasks: [] },
      ];

      store.overrideSelector(selectEnabledIssueProviders, [githubProvider]);
      store.overrideSelector(selectAllCalendarIssueTasks, []); // No calendar tasks
      store.refreshState();

      Object.defineProperty(workContextServiceSpy, 'allTasksForCurrentContext$', {
        get: () => of(currentContextTasks),
      });

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      // For GITHUB provider, should use current context tasks
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalled();
      const callArgs = issueServiceSpy.refreshIssueTasks.calls.mostRecent().args;
      // Verify the task has the expected properties (subTasks may be added by stream)
      expect(callArgs[0][0].id).toBe('github-task-1');
      expect(callArgs[0][0].issueType).toBe(GITHUB_TYPE);
      expect(callArgs[0][0].issueProviderId).toBe('github-provider-1');
      expect(callArgs[1]).toEqual(githubProvider);
    }));

    it('should not poll providers with isAutoPoll set to false', fakeAsync(() => {
      const { provider } = setUpContextProvider();
      store.overrideSelector(selectEnabledIssueProviders, [
        { ...provider, isAutoPoll: false },
      ]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      // Should NOT call refreshIssueTasks since auto-poll is disabled
      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
    }));

    it('should not poll providers with 0 poll interval', fakeAsync(() => {
      const calendarProvider = createMockIssueProvider({
        id: 'cal-provider-1',
        issueProviderKey: JIRA_TYPE, // JIRA returns 0 poll interval
      });

      // Override to return 0 for JIRA
      issueServiceSpy.getPollInterval.and.callFake((providerKey: string) => {
        if (providerKey === JIRA_TYPE) return 0;
        return 600000;
      });

      store.overrideSelector(selectEnabledIssueProviders, [calendarProvider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      // Should NOT call refreshIssueTasks since poll interval is 0
      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
    }));

    it('should handle empty providers array gracefully', fakeAsync(() => {
      store.overrideSelector(selectEnabledIssueProviders, []);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      // Should NOT call refreshIssueTasks since no providers
      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
    }));

    it('should continue polling after an error occurs', fakeAsync(() => {
      setUpContextProvider();

      // First call rejects, second succeeds
      let callCount = 0;
      issueServiceSpy.refreshIssueTasks.and.callFake(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.reject(new Error('Network error'));
        }
        return Promise.resolve();
      });

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      // First poll (should fail but not crash)
      tick(10001);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);

      // Second poll (should succeed)
      tick(300000); // 5 minutes, the GitHub poll interval
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(2);
    }));

    // Log history is exportable: an HTTP error carries the provider's URL.
    it('logs only the status of a failed request', fakeAsync(() => {
      setUpContextProvider();
      issueServiceSpy.refreshIssueTasks.and.rejectWith(
        new HttpErrorResponse({ status: 0, url: 'https://private.example/issues' }),
      );
      const logSpy = spyOn(IssueLog, 'error');
      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();
      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );
      tick(10001);

      expect(logSpy).toHaveBeenCalledOnceWith(jasmine.any(String), { status: 0 });
    }));

    it('should skip polls while offline and poll once the connection is back', fakeAsync(() => {
      setUpContextProvider();
      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();
      isOnline$.next(false);

      const sub = effects.pollIssueChangesForCurrentContext$.subscribe();
      actionsSubject.next(loadAllData({ appDataComplete: {} as any }));
      tick(10001);
      tick(600000);
      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();

      isOnline$.next(true);
      tick(8000);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);

      sub.unsubscribe();
    }));

    it('should poll a local plugin provider while offline', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'gitlab-provider-1',
        issueProviderKey: 'plugin:gitlab-issue-provider',
        pluginConfig: { gitlabBaseUrl: 'http://192.168.1.5' },
      });
      issueServiceSpy.getPollInterval.and.returnValue(300000);
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.overrideSelector(selectAllCalendarIssueTasks, [
        createMockTask({
          issueId: 'GITLAB-1',
          issueType: provider.issueProviderKey,
          issueProviderId: provider.id,
        }),
      ]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();
      isOnline$.next(false);

      const subscription = effects.pollIssueChangesForCurrentContext$.subscribe();
      actionsSubject.next(loadAllData({ appDataComplete: {} as any }));
      tick(10001);

      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);
      subscription.unsubscribe();
    }));

    it('should NOT poll providers with pollingMode always (handled by separate effect)', fakeAsync(() => {
      const jiraProvider = createMockIssueProvider({
        id: 'jira-provider-1',
        issueProviderKey: JIRA_TYPE,
        pollingMode: 'always',
      });

      issueServiceSpy.getPollInterval.and.callFake((providerKey: string) => {
        if (providerKey === JIRA_TYPE) return 300000;
        return 600000;
      });

      store.overrideSelector(selectEnabledIssueProviders, [jiraProvider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
    }));

    it('should use current context tasks for providers without pollingMode always', fakeAsync(() => {
      const jiraProvider = createMockIssueProvider({
        id: 'jira-provider-1',
        issueProviderKey: JIRA_TYPE,
        pollingMode: 'whenProjectOpen',
      });

      issueServiceSpy.getPollInterval.and.callFake((providerKey: string) => {
        if (providerKey === JIRA_TYPE) return 300000;
        return 600000;
      });

      const taskProject1 = createMockTask({
        id: 'jira-task-1',
        projectId: 'project-1',
        issueId: 'JIRA-1',
        issueType: JIRA_TYPE,
        issueProviderId: 'jira-provider-1',
      });

      const taskProject2 = createMockTask({
        id: 'jira-task-2',
        projectId: 'project-2',
        issueId: 'JIRA-2',
        issueType: JIRA_TYPE,
        issueProviderId: 'jira-provider-1',
      });

      // Current context only has project-1 tasks
      const currentContextTasks: TaskWithSubTasks[] = [{ ...taskProject1, subTasks: [] }];

      store.overrideSelector(selectEnabledIssueProviders, [jiraProvider]);
      store.overrideSelector(selectAllTasks, [taskProject1, taskProject2]);
      store.refreshState();

      Object.defineProperty(workContextServiceSpy, 'allTasksForCurrentContext$', {
        get: () => of(currentContextTasks),
      });

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      // Should only poll tasks in current context (project-1)
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalled();
      const callArgs = issueServiceSpy.refreshIssueTasks.calls.mostRecent().args;
      expect(callArgs[0].length).toBe(1);
      expect(callArgs[0][0].id).toBe('jira-task-1');
    }));

    it('should default to whenProjectOpen when pollingMode is undefined', fakeAsync(() => {
      const jiraProvider = createMockIssueProvider({
        id: 'jira-provider-1',
        issueProviderKey: JIRA_TYPE,
        // pollingMode not set (undefined) — should behave as 'whenProjectOpen'
      });

      issueServiceSpy.getPollInterval.and.callFake((providerKey: string) => {
        if (providerKey === JIRA_TYPE) return 300000;
        return 600000;
      });

      const taskProject1 = createMockTask({
        id: 'jira-task-1',
        projectId: 'project-1',
        issueId: 'JIRA-1',
        issueType: JIRA_TYPE,
        issueProviderId: 'jira-provider-1',
      });

      const taskProject2 = createMockTask({
        id: 'jira-task-2',
        projectId: 'project-2',
        issueId: 'JIRA-2',
        issueType: JIRA_TYPE,
        issueProviderId: 'jira-provider-1',
      });

      const currentContextTasks: TaskWithSubTasks[] = [{ ...taskProject1, subTasks: [] }];

      store.overrideSelector(selectEnabledIssueProviders, [jiraProvider]);
      store.overrideSelector(selectAllTasks, [taskProject1, taskProject2]);
      store.refreshState();

      Object.defineProperty(workContextServiceSpy, 'allTasksForCurrentContext$', {
        get: () => of(currentContextTasks),
      });

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      // Should only poll tasks in current context (default = whenProjectOpen)
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalled();
      const callArgs = issueServiceSpy.refreshIssueTasks.calls.mostRecent().args;
      expect(callArgs[0].length).toBe(1);
      expect(callArgs[0][0].id).toBe('jira-task-1');
    }));

    it('should trigger polling on loadAllData action', fakeAsync(() => {
      const { provider, task } = setUpContextProvider();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesForCurrentContext$.subscribe();

      // Use loadAllData instead of setActiveWorkContext
      actionsSubject.next(loadAllData({ appDataComplete: {} as any }));

      tick(10001);

      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith([task], provider);
    }));
  });

  describe('pollIssueChangesAlways$', () => {
    it('should start polling when a plugin provider registers after the initial sync', fakeAsync(() => {
      let linearInterval = 0;
      issueServiceSpy.getPollInterval.and.callFake(() => linearInterval);
      const provider = createMockIssueProvider({
        id: 'linear-1',
        issueProviderKey: 'LINEAR',
        pollingMode: 'always',
      });
      const task = createMockTask({
        issueId: 'LIN-1',
        issueType: 'LINEAR',
        issueProviderId: 'linear-1',
      });
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.overrideSelector(selectAllTasks, [task]);
      store.refreshState();

      const subscription = effects.pollIssueChangesAlways$.subscribe();
      initialSyncDone$.next(true);

      tick(300000);
      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();

      // The plugin registers: its poll interval becomes known.
      linearInterval = 300000;
      registrationChanges$.next(1);
      tick(10001);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith([task], provider);

      subscription.unsubscribe();
    }));

    it('should poll ALL tasks for providers with pollingMode always', fakeAsync(() => {
      const jiraProvider = createMockIssueProvider({
        id: 'jira-provider-1',
        issueProviderKey: JIRA_TYPE,
        pollingMode: 'always',
      });

      issueServiceSpy.getPollInterval.and.callFake((providerKey: string) => {
        if (providerKey === JIRA_TYPE) return 300000;
        return 600000;
      });

      // Tasks across different projects
      const taskProject1 = createMockTask({
        id: 'jira-task-1',
        projectId: 'project-1',
        issueId: 'JIRA-1',
        issueType: JIRA_TYPE,
        issueProviderId: 'jira-provider-1',
      });

      const taskProject2 = createMockTask({
        id: 'jira-task-2',
        projectId: 'project-2',
        issueId: 'JIRA-2',
        issueType: JIRA_TYPE,
        issueProviderId: 'jira-provider-1',
      });

      const unrelatedTask = createMockTask({
        id: 'other-task',
        projectId: 'project-1',
        issueId: 'OTHER-1',
        issueType: JIRA_TYPE,
        issueProviderId: 'other-provider',
      });

      store.overrideSelector(selectEnabledIssueProviders, [jiraProvider]);
      store.overrideSelector(selectAllTasks, [taskProject1, taskProject2, unrelatedTask]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesAlways$.subscribe();

      // The initial sync (and data load) starts the always-polling
      initialSyncDone$.next(true);

      tick(10001);

      // Should poll ALL tasks for this provider, not just current context
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith(
        [taskProject1, taskProject2],
        jiraProvider,
      );
    }));

    it('should default to whenProjectOpen when pollingMode is undefined', fakeAsync(() => {
      const jiraProvider = createMockIssueProvider({
        id: 'jira-provider-1',
        issueProviderKey: JIRA_TYPE,
        // pollingMode not set (undefined) -- should NOT be picked up by always effect
      });

      issueServiceSpy.getPollInterval.and.callFake((providerKey: string) => {
        if (providerKey === JIRA_TYPE) return 300000;
        return 600000;
      });

      store.overrideSelector(selectEnabledIssueProviders, [jiraProvider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesAlways$.subscribe();

      initialSyncDone$.next(true);

      tick(10001);

      // Provider with undefined pollingMode should NOT be in the always effect
      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
    }));

    it('should NOT restart timers on subsequent context switches', fakeAsync(() => {
      const jiraProvider = createMockIssueProvider({
        id: 'jira-provider-1',
        issueProviderKey: JIRA_TYPE,
        pollingMode: 'always',
      });

      issueServiceSpy.getPollInterval.and.callFake((providerKey: string) => {
        if (providerKey === JIRA_TYPE) return 300000;
        return 600000;
      });

      const task = createMockTask({
        id: 'jira-task-1',
        issueId: 'JIRA-1',
        issueType: JIRA_TYPE,
        issueProviderId: 'jira-provider-1',
      });

      store.overrideSelector(selectEnabledIssueProviders, [jiraProvider]);
      store.overrideSelector(selectAllTasks, [task]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollIssueChangesAlways$.subscribe();

      initialSyncDone$.next(true);

      tick(10001);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);

      // A context switch does not restart the timer
      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-2',
        }),
      );

      // Wait for what would be a second initial poll if timers restarted
      tick(10001);

      // Should still be 1 — no restart happened
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);
    }));

    describe('calendars', () => {
      const startAlwaysPolling = (): void => {
        effects.pollIssueChangesAlways$.subscribe();
        initialSyncDone$.next(true);
        tick(10001);
      };

      it('polls calendar providers whatever their polling mode', fakeAsync(() => {
        const providers = [
          createMockIssueProvider({ id: 'cal-provider-1', issueProviderKey: ICAL_TYPE }),
          createMockIssueProvider({
            id: 'cal-provider-2',
            issueProviderKey: ICAL_TYPE,
            pollingMode: 'whenProjectOpen',
          }),
        ];
        const tasks = providers.map((provider, i) =>
          createMockTask({
            id: `cal-task-${i}`,
            issueId: `cal-event-${i}`,
            issueType: ICAL_TYPE,
            issueProviderId: provider.id,
          }),
        );
        store.overrideSelector(selectEnabledIssueProviders, providers);
        store.overrideSelector(selectAllCalendarIssueTasks, tasks);
        store.refreshState();

        startAlwaysPolling();

        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith(
          [tasks[0]],
          providers[0],
        );
        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith(
          [tasks[1]],
          providers[1],
        );
      }));

      it('does not poll a calendar provider with isAutoPoll false', fakeAsync(() => {
        store.overrideSelector(selectEnabledIssueProviders, [
          createMockIssueProvider({
            id: 'cal-provider-1',
            issueProviderKey: ICAL_TYPE,
            isAutoPoll: false,
          }),
        ]);
        store.overrideSelector(selectAllCalendarIssueTasks, [
          createMockTask({
            issueId: 'cal-event-123',
            issueType: ICAL_TYPE,
            issueProviderId: 'cal-provider-1',
          }),
        ]);
        store.refreshState();

        startAlwaysPolling();
        tick(600000);

        expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
      }));

      // Each refresh downloads and parses the whole feed.
      it('does not refresh calendars again when the work context changes', fakeAsync(() => {
        const calendarProvider = createMockIssueProvider({
          id: 'cal-provider-1',
          issueProviderKey: ICAL_TYPE,
        });
        store.overrideSelector(selectEnabledIssueProviders, [calendarProvider]);
        store.overrideSelector(selectAllCalendarIssueTasks, [
          createMockTask({
            issueId: 'cal-event-123',
            issueType: ICAL_TYPE,
            issueProviderId: 'cal-provider-1',
          }),
        ]);
        store.refreshState();
        const actionsSubject = new Subject<any>();
        actions$ = actionsSubject.asObservable();
        effects.pollIssueChangesForCurrentContext$.subscribe();

        startAlwaysPolling();
        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);

        actionsSubject.next(
          setActiveWorkContext({
            activeType: WorkContextType.PROJECT,
            activeId: 'project-2',
          }),
        );
        tick(10001);
        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);

        // The 10 minute calendar poll interval still applies.
        tick(600000);
        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(2);
      }));

      it('should use selectAllCalendarIssueTasks for ICAL providers instead of current context', fakeAsync(() => {
        // Setup: Calendar provider and tasks in DIFFERENT projects
        const calendarProvider = createMockIssueProvider({
          id: 'cal-provider-1',
          issueProviderKey: ICAL_TYPE,
        });

        // Calendar tasks from multiple projects
        const calTaskProject1 = createMockTask({
          id: 'cal-task-1',
          projectId: 'project-1',
          issueId: 'cal-event-1',
          issueType: ICAL_TYPE,
          issueProviderId: 'cal-provider-1',
        });

        const calTaskProject2 = createMockTask({
          id: 'cal-task-2',
          projectId: 'project-2', // Different project
          issueId: 'cal-event-2',
          issueType: ICAL_TYPE,
          issueProviderId: 'cal-provider-1',
        });

        const calTaskProject3 = createMockTask({
          id: 'cal-task-3',
          projectId: 'project-3', // Third project
          issueId: 'cal-event-3',
          issueType: ICAL_TYPE,
          issueProviderId: 'cal-provider-1',
        });

        // Current context only has tasks from project-1
        const currentContextTasks: TaskWithSubTasks[] = [
          { ...calTaskProject1, subTasks: [] },
        ];

        // But selectAllCalendarIssueTasks returns tasks from ALL projects
        const allCalendarTasks = [calTaskProject1, calTaskProject2, calTaskProject3];

        store.overrideSelector(selectEnabledIssueProviders, [calendarProvider]);
        store.overrideSelector(selectAllCalendarIssueTasks, allCalendarTasks);
        store.refreshState();

        // Mock current context to only return project-1 tasks
        Object.defineProperty(workContextServiceSpy, 'allTasksForCurrentContext$', {
          get: () => of(currentContextTasks),
        });

        startAlwaysPolling();

        // Should call refreshIssueTasks with ALL calendar tasks, not just current context
        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith(
          allCalendarTasks,
          calendarProvider,
        );

        // Verify it's NOT using current context tasks (which would only have 1 task)
        const callArgs = issueServiceSpy.refreshIssueTasks.calls.mostRecent().args;
        expect(callArgs[0].length).toBe(3); // All 3 calendar tasks
      }));

      it('should filter calendar tasks by provider ID', fakeAsync(() => {
        const calendarProvider1 = createMockIssueProvider({
          id: 'cal-provider-1',
          issueProviderKey: ICAL_TYPE,
        });

        const calendarProvider2 = createMockIssueProvider({
          id: 'cal-provider-2',
          issueProviderKey: ICAL_TYPE,
        });

        const calTaskProvider1 = createMockTask({
          id: 'cal-task-1',
          issueId: 'cal-event-1',
          issueType: ICAL_TYPE,
          issueProviderId: 'cal-provider-1',
        });

        const calTaskProvider2 = createMockTask({
          id: 'cal-task-2',
          issueId: 'cal-event-2',
          issueType: ICAL_TYPE,
          issueProviderId: 'cal-provider-2',
        });

        store.overrideSelector(selectEnabledIssueProviders, [
          calendarProvider1,
          calendarProvider2,
        ]);
        store.overrideSelector(selectAllCalendarIssueTasks, [
          calTaskProvider1,
          calTaskProvider2,
        ]);
        store.refreshState();

        startAlwaysPolling();

        // Should be called twice - once for each provider
        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(2);

        // First call should only have tasks for provider 1
        const firstCall = issueServiceSpy.refreshIssueTasks.calls.argsFor(0);
        expect(firstCall[0]).toEqual([calTaskProvider1]);
        expect(firstCall[1]).toEqual(calendarProvider1);

        // Second call should only have tasks for provider 2
        const secondCall = issueServiceSpy.refreshIssueTasks.calls.argsFor(1);
        expect(secondCall[0]).toEqual([calTaskProvider2]);
        expect(secondCall[1]).toEqual(calendarProvider2);
      }));

      it('should not call refreshIssueTasks when no tasks match the provider', fakeAsync(() => {
        const calendarProvider = createMockIssueProvider({
          id: 'cal-provider-1',
          issueProviderKey: ICAL_TYPE,
        });

        // Return empty array - no tasks match this provider
        store.overrideSelector(selectEnabledIssueProviders, [calendarProvider]);
        store.overrideSelector(selectAllCalendarIssueTasks, []);
        store.refreshState();

        startAlwaysPolling();

        // Should NOT call refreshIssueTasks since no tasks match
        expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
      }));

      it('should filter out tasks without issueId', fakeAsync(() => {
        const calendarProvider = createMockIssueProvider({
          id: 'cal-provider-1',
          issueProviderKey: ICAL_TYPE,
        });

        const validTask = createMockTask({
          id: 'cal-task-1',
          issueId: 'cal-event-123',
          issueType: ICAL_TYPE,
          issueProviderId: 'cal-provider-1',
        });

        // Task without issueId (corrupted data)
        const invalidTask = createMockTask({
          id: 'cal-task-2',
          issueId: undefined as any, // Missing issueId
          issueType: ICAL_TYPE,
          issueProviderId: 'cal-provider-1',
        });

        store.overrideSelector(selectEnabledIssueProviders, [calendarProvider]);
        store.overrideSelector(selectAllCalendarIssueTasks, [validTask, invalidTask]);
        store.refreshState();

        startAlwaysPolling();

        // Should only call with valid task (the one with issueId)
        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith(
          [validTask],
          calendarProvider,
        );
      }));
    });

    describe('start', () => {
      const setUpAlwaysProvider = (): void => {
        const jiraProvider = createMockIssueProvider({
          id: 'jira-provider-1',
          issueProviderKey: JIRA_TYPE,
          pollingMode: 'always',
        });
        issueServiceSpy.getPollInterval.and.returnValue(300000);
        store.overrideSelector(selectEnabledIssueProviders, [jiraProvider]);
        store.overrideSelector(selectAllTasks, [
          createMockTask({
            id: 'jira-task-1',
            issueId: 'JIRA-1',
            issueType: JIRA_TYPE,
            issueProviderId: 'jira-provider-1',
          }),
        ]);
        store.refreshState();
      };

      it('polls without any context switch or loadAllData', fakeAsync(() => {
        setUpAlwaysProvider();
        actions$ = new Subject<any>().asObservable();
        effects.pollIssueChangesAlways$.subscribe();

        initialSyncDone$.next(true);
        tick(10001);

        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);
      }));

      it('does not poll before the initial sync is done, whatever is dispatched', fakeAsync(() => {
        setUpAlwaysProvider();
        const actionsSubject = new Subject<any>();
        actions$ = actionsSubject.asObservable();
        effects.pollIssueChangesAlways$.subscribe();

        actionsSubject.next(
          setActiveWorkContext({
            activeType: WorkContextType.PROJECT,
            activeId: 'project-1',
          }),
        );
        actionsSubject.next(loadAllData({ appDataComplete: {} as any }));
        tick(10001);
        expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();

        initialSyncDone$.next(true);
        tick(10001);
        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);
      }));

      it('runs one timer for a later loadAllData', fakeAsync(() => {
        setUpAlwaysProvider();
        const actionsSubject = new Subject<any>();
        actions$ = actionsSubject.asObservable();
        effects.pollIssueChangesAlways$.subscribe();

        initialSyncDone$.next(true);
        actionsSubject.next(loadAllData({ appDataComplete: {} as any }));
        tick(10001);

        expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);
      }));
    });
  });

  describe('backfillTagsOnPullEnabled$', () => {
    const createTagPluginProvider = (
      tagDir: 'off' | 'pullOnly' | 'pushOnly' | 'both',
      overrides: Partial<IssueProvider> = {},
    ): IssueProvider =>
      createMockIssueProvider({
        id: 'gitlab-1',
        issueProviderKey: 'GITLAB' as any,
        isAutoPoll: false,
        pollingMode: 'whenProjectOpen',
        pluginConfig: { twoWaySync: { tagIds: tagDir } },
        ...overrides,
      } as any);

    const registerTagProviderDef = (
      defaultDirection: 'off' | 'pullOnly' = 'off',
    ): void => {
      getProviderSpy.and.returnValue({
        definition: {
          fieldMappings: [
            {
              taskField: 'tagIds',
              issueField: 'labels',
              defaultDirection,
              toIssueValue: (v: unknown) => v,
              toTaskValue: (v: unknown) => v,
            },
          ],
        },
      });
    };

    it('refreshes linked tasks missing the labels baseline when tagIds switches to pullOnly', fakeAsync(() => {
      registerTagProviderDef('off');
      const provider = createTagPluginProvider('pullOnly');
      const missingBaselineTask = createMockTask({
        id: 'task-missing',
        projectId: 'other-project',
        issueProviderId: provider.id,
        issueId: '10',
        issueLastSyncedValues: { title: 'Existing' },
      });
      const seededTask = createMockTask({
        id: 'task-seeded',
        issueProviderId: provider.id,
        issueId: '11',
        issueLastSyncedValues: { title: 'Existing', labels: ['bug'] },
      });
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.overrideSelector(selectAllTasks, [missingBaselineTask, seededTask]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();
      const sub = effects.backfillTagsOnPullEnabled$.subscribe();

      actionsSubject.next(
        IssueProviderActions.updateIssueProvider({
          issueProvider: {
            id: provider.id,
            changes: { pluginConfig: { twoWaySync: { tagIds: 'pullOnly' } } } as any,
          },
        }),
      );
      tick();

      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledTimes(1);
      expect(issueServiceSpy.refreshIssueTasks).toHaveBeenCalledWith(
        [missingBaselineTask],
        provider,
      );
      sub.unsubscribe();
    }));

    it('does not refresh when tagIds direction is off or pushOnly', fakeAsync(() => {
      registerTagProviderDef('off');
      const provider = createTagPluginProvider('pushOnly');
      const task = createMockTask({
        id: 'task-missing',
        issueProviderId: provider.id,
        issueId: '10',
        issueLastSyncedValues: {},
      });
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.overrideSelector(selectAllTasks, [task]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();
      const sub = effects.backfillTagsOnPullEnabled$.subscribe();

      actionsSubject.next(
        IssueProviderActions.updateIssueProvider({
          issueProvider: {
            id: provider.id,
            changes: { pluginConfig: { twoWaySync: { tagIds: 'pushOnly' } } } as any,
          },
        }),
      );
      tick();

      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
      sub.unsubscribe();
    }));

    it('does not refresh when all linked tasks already have a labels baseline', fakeAsync(() => {
      registerTagProviderDef('off');
      const provider = createTagPluginProvider('both');
      const seededTask = createMockTask({
        id: 'task-seeded',
        issueProviderId: provider.id,
        issueId: '11',
        issueLastSyncedValues: { labels: [] },
      });
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.overrideSelector(selectAllTasks, [seededTask]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();
      const sub = effects.backfillTagsOnPullEnabled$.subscribe();

      actionsSubject.next(
        IssueProviderActions.updateIssueProvider({
          issueProvider: {
            id: provider.id,
            changes: { pluginConfig: { twoWaySync: { tagIds: 'both' } } } as any,
          },
        }),
      );
      tick();

      expect(issueServiceSpy.refreshIssueTasks).not.toHaveBeenCalled();
      sub.unsubscribe();
    }));
  });
});
