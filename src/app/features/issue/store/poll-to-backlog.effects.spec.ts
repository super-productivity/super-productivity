import { TestBed, discardPeriodicTasks, fakeAsync, tick } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { IssueLog } from '../../../core/log';
import { provideMockActions } from '@ngrx/effects/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject, Observable, of, Subject } from 'rxjs';
import { PollToBacklogEffects } from './poll-to-backlog.effects';
import { IssueService } from '../issue.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { WorkContextType } from '../../work-context/work-context.model';
import { setActiveWorkContext } from '../../work-context/store/work-context.actions';
import { selectEnabledIssueProviders } from './issue-provider.selectors';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { SnackService } from '../../../core/snack/snack.service';
import { JIRA_TYPE } from '../issue.const';
import { IssueProvider } from '../issue.model';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { IS_ONLINE$ } from '../../../util/is-online.token';

describe('PollToBacklogEffects', () => {
  let effects: PollToBacklogEffects;
  let actions$: Observable<any>;
  let store: MockStore;
  let issueServiceSpy: jasmine.SpyObj<IssueService>;
  let workContextServiceSpy: jasmine.SpyObj<WorkContextService>;
  let snackServiceSpy: jasmine.SpyObj<SnackService>;
  let isInSyncWindow: boolean;
  let isInitialSyncDone: boolean;
  let isActiveProject$: BehaviorSubject<boolean>;
  let isOnline$: BehaviorSubject<boolean>;

  const createMockIssueProvider = (
    overrides: Partial<IssueProvider> = {},
  ): IssueProvider =>
    ({
      id: 'provider-1',
      issueProviderKey: JIRA_TYPE,
      isEnabled: true,
      isAutoPoll: true,
      isAutoAddToBacklog: true,
      isIntegratedAddTaskBar: false,
      defaultProjectId: 'project-1',
      pinnedSearch: null,
      ...overrides,
    }) as IssueProvider;

  beforeEach(() => {
    issueServiceSpy = jasmine.createSpyObj('IssueService', [
      'getPollInterval',
      'checkAndImportNewIssuesToBacklogForProject',
    ]);

    issueServiceSpy.getPollInterval.and.returnValue(300000); // 5 minutes
    issueServiceSpy.checkAndImportNewIssuesToBacklogForProject.and.returnValue(
      Promise.resolve(),
    );

    isActiveProject$ = new BehaviorSubject(true);
    workContextServiceSpy = jasmine.createSpyObj('WorkContextService', [], {
      isActiveWorkContextProject$: isActiveProject$,
      activeWorkContextId$: of('project-1'),
    });

    snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);

    isInSyncWindow = false;
    isInitialSyncDone = true;
    isOnline$ = new BehaviorSubject<boolean>(true);

    TestBed.configureTestingModule({
      providers: [
        PollToBacklogEffects,
        provideMockActions(() => actions$),
        provideMockStore({
          selectors: [{ selector: selectEnabledIssueProviders, value: [] }],
        }),
        { provide: IssueService, useValue: issueServiceSpy },
        { provide: WorkContextService, useValue: workContextServiceSpy },
        {
          provide: SyncTriggerService,
          useValue: {
            afterInitialSyncDoneAndDataLoadedInitially$: of(true),
            isInitialSyncDoneSync: () => isInitialSyncDone,
          },
        },
        {
          provide: HydrationStateService,
          useValue: { isInSyncWindow: () => isInSyncWindow },
        },
        {
          provide: SnackService,
          useValue: snackServiceSpy,
        },
        { provide: IS_ONLINE$, useValue: isOnline$ },
      ],
    });

    effects = TestBed.inject(PollToBacklogEffects);
    store = TestBed.inject(MockStore);
  });

  afterEach(() => {
    store.resetSelectors();
  });

  describe('pollNewIssuesToBacklog$', () => {
    it('should start polling when Linear registers after the project is activated', fakeAsync(() => {
      const pluginRegistry = TestBed.inject(PluginIssueProviderRegistryService);
      const provider = createMockIssueProvider({
        id: 'linear-1',
        issueProviderKey: 'LINEAR',
        defaultProjectId: 'project-1',
      });

      issueServiceSpy.getPollInterval.and.callFake((key) =>
        pluginRegistry.getPollIntervalMs(key),
      );
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      const subscription = effects.pollNewIssuesToBacklog$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(300000);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();

      pluginRegistry.register({
        pluginId: 'linear-issue-provider',
        issueProviderKey: 'LINEAR',
        name: 'Linear',
        humanReadableName: 'Linear',
        icon: 'linear',
        pollIntervalMs: 300000,
        issueStrings: { singular: 'Issue', plural: 'Issues' },
        definition: {
          configFields: [],
          getHeaders: () => ({}),
          searchIssues: () => Promise.resolve([]),
          getById: () => Promise.resolve({ id: '1', title: '', body: '', url: '' }),
          getIssueLink: () => '',
          issueDisplay: [],
        },
      });

      tick(10001);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledWith('LINEAR', 'linear-1', false);

      tick(300000);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(2);

      subscription.unsubscribe();
    }));

    it('should poll when active project matches provider defaultProjectId', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-1',
        isAutoAddToBacklog: true,
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollNewIssuesToBacklog$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledWith(JIRA_TYPE, 'jira-1', false);
    }));

    it('should not restart polling for a project left for a tag on a registration change', fakeAsync(() => {
      const pluginRegistry = TestBed.inject(PluginIssueProviderRegistryService);
      store.overrideSelector(selectEnabledIssueProviders, [
        createMockIssueProvider({ id: 'jira-1', defaultProjectId: 'project-1' }),
      ]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      const subscription = effects.pollNewIssuesToBacklog$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );
      tick(10001);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(1);

      isActiveProject$.next(false);
      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.TAG,
          activeId: 'TODAY',
        }),
      );
      pluginRegistry.register({
        pluginId: 'linear-issue-provider',
        issueProviderKey: 'LINEAR',
        name: 'Linear',
        humanReadableName: 'Linear',
        icon: 'linear',
        pollIntervalMs: 300000,
        issueStrings: { singular: 'Issue', plural: 'Issues' },
        definition: {
          configFields: [],
          getHeaders: () => ({}),
          searchIssues: () => Promise.resolve([]),
          getById: () => Promise.resolve({ id: '1', title: '', body: '', url: '' }),
          getIssueLink: () => '',
          issueDisplay: [],
        },
      });

      tick(310001);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(1);

      subscription.unsubscribe();
    }));

    it('should NOT poll providers with pollingMode always (handled by separate effect)', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-1',
        isAutoAddToBacklog: true,
        pollingMode: 'always',
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollNewIssuesToBacklog$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();
    }));

    it('should NOT poll when active project does not match provider', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-2', // Different from active project
        isAutoAddToBacklog: true,
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollNewIssuesToBacklog$.subscribe();

      actionsSubject.next(
        setActiveWorkContext({
          activeType: WorkContextType.PROJECT,
          activeId: 'project-1',
        }),
      );

      tick(10001);

      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();
    }));
  });

  describe('pollNewIssuesToBacklogAlways$', () => {
    it('should start polling when Linear registers after initial sync', fakeAsync(() => {
      const pluginRegistry = TestBed.inject(PluginIssueProviderRegistryService);
      const provider = createMockIssueProvider({
        id: 'linear-1',
        issueProviderKey: 'LINEAR',
        pollingMode: 'always',
      });

      issueServiceSpy.getPollInterval.and.callFake((key) =>
        pluginRegistry.getPollIntervalMs(key),
      );
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const subscription = effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(300000);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();

      pluginRegistry.register({
        pluginId: 'linear-issue-provider',
        issueProviderKey: 'LINEAR',
        name: 'Linear',
        humanReadableName: 'Linear',
        icon: 'linear',
        pollIntervalMs: 300000,
        issueStrings: { singular: 'Issue', plural: 'Issues' },
        definition: {
          configFields: [],
          getHeaders: () => ({}),
          searchIssues: () => Promise.resolve([]),
          getById: () => Promise.resolve({ id: '1', title: '', body: '', url: '' }),
          getIssueLink: () => '',
          issueDisplay: [],
        },
      });

      tick(10001);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledWith('LINEAR', 'linear-1', true);

      tick(300000);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(2);

      subscription.unsubscribe();
    }));

    it('should poll providers with pollingMode always after sync without context switch', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-2',
        isAutoAddToBacklog: true,
        pollingMode: 'always',
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      // No need to set up actions$ — effect triggers on afterInitialSyncDone$, not on actions
      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(10001);

      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledWith(JIRA_TYPE, 'jira-1', true);
    }));

    it("should poll at the provider's own interval from the first timer (#11815)", fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'caldav-1',
        issueProviderKey: 'CALDAV',
        defaultProjectId: 'project-2',
        isAutoAddToBacklog: true,
        pollingMode: 'always',
        pluginId: 'caldav-issue-provider',
        pluginConfig: { pollIntervalMinutes: 2 },
      } as Partial<IssueProvider>);
      // The CalDAV plugin only knows the interval from the provider it is
      // given; without one it falls back to 10 minutes.
      issueServiceSpy.getPollInterval.and.callFake((_key, p) => {
        const minutes = (
          p as { pluginConfig?: { pollIntervalMinutes?: number } } | undefined
        )?.pluginConfig?.pollIntervalMinutes;
        return minutes ? minutes * 60 * 1000 : 10 * 60 * 1000;
      });
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();
      actions$ = new Subject<any>().asObservable();

      const subscription = effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(10001);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(1);

      tick(2 * 60 * 1000);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(2);

      subscription.unsubscribe();
      discardPeriodicTasks();
    }));

    it('should skip polls while offline and poll once the connection is back', fakeAsync(() => {
      store.overrideSelector(selectEnabledIssueProviders, [
        createMockIssueProvider({ id: 'jira-1', pollingMode: 'always' }),
      ]);
      store.refreshState();
      actions$ = new Subject<any>().asObservable();
      isOnline$.next(false);

      const sub = effects.pollNewIssuesToBacklogAlways$.subscribe();
      tick(10001);
      tick(300000);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).not.toHaveBeenCalled();

      isOnline$.next(true);
      tick(7999);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();
      tick(1);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(1);

      sub.unsubscribe();
      discardPeriodicTasks();
    }));

    it('should poll a local Jira provider while offline', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        host: 'http://192.168.1.10',
        altPublicLinkHost: 'https://jira.example.com',
        pollingMode: 'always',
      });
      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();
      actions$ = new Subject<any>().asObservable();
      isOnline$.next(false);

      const subscription = effects.pollNewIssuesToBacklogAlways$.subscribe();
      tick(10001);

      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledOnceWith(JIRA_TYPE, 'jira-1', true);
      subscription.unsubscribe();
      discardPeriodicTasks();
    }));

    it('should NOT poll always-mode providers without isAutoAddToBacklog', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-2',
        isAutoAddToBacklog: false,
        pollingMode: 'always',
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(10001);

      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();
    }));

    it('should NOT poll always-mode providers without defaultProjectId', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: null,
        isAutoAddToBacklog: true,
        pollingMode: 'always',
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(10001);

      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();
    }));

    it('should NOT poll non-always providers in the always effect', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-2',
        isAutoAddToBacklog: true,
        pollingMode: 'whenProjectOpen',
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(10001);

      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();
    }));

    it('should continue polling after a transient error', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-2',
        isAutoAddToBacklog: true,
        pollingMode: 'always',
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      let callCount = 0;
      issueServiceSpy.checkAndImportNewIssuesToBacklogForProject.and.callFake(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.reject(new Error('Network error'));
        }
        return Promise.resolve();
      });

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      effects.pollNewIssuesToBacklogAlways$.subscribe();

      // First poll — should fail but not kill the stream
      tick(10001);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(1);
      expect(snackServiceSpy.open).toHaveBeenCalledTimes(1);

      // Second poll — should succeed (timer continues)
      tick(300000);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledTimes(2);
    }));

    // Log history is exportable: an HTTP error carries the provider's URL.
    it('logs only the status of a failed request', fakeAsync(() => {
      store.overrideSelector(selectEnabledIssueProviders, [
        createMockIssueProvider({
          id: 'jira-1',
          defaultProjectId: 'project-2',
          isAutoAddToBacklog: true,
          pollingMode: 'always',
        }),
      ]);
      store.refreshState();
      issueServiceSpy.checkAndImportNewIssuesToBacklogForProject.and.rejectWith(
        new HttpErrorResponse({ status: 500, url: 'https://private.example/api' }),
      );
      const logSpy = spyOn(IssueLog, 'err');
      actions$ = new Subject<any>().asObservable();
      effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(10001);

      expect(logSpy).toHaveBeenCalledOnceWith(jasmine.any(String), { status: 500 });
      discardPeriodicTasks();
    }));

    it('should NOT poll on a tick that falls inside the sync window, but poll on the next tick', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-2',
        isAutoAddToBacklog: true,
        pollingMode: 'always',
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      isInSyncWindow = true;
      effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(10001);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();

      // window closed -> the next tick must retry
      isInSyncWindow = false;
      tick(300000);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).toHaveBeenCalledWith(JIRA_TYPE, 'jira-1', true);
    }));

    it('should NOT poll while the initial sync is not done yet', fakeAsync(() => {
      const provider = createMockIssueProvider({
        id: 'jira-1',
        defaultProjectId: 'project-2',
        isAutoAddToBacklog: true,
        pollingMode: 'always',
      });

      store.overrideSelector(selectEnabledIssueProviders, [provider]);
      store.refreshState();

      const actionsSubject = new Subject<any>();
      actions$ = actionsSubject.asObservable();

      isInitialSyncDone = false;
      effects.pollNewIssuesToBacklogAlways$.subscribe();

      tick(10001);
      expect(
        issueServiceSpy.checkAndImportNewIssuesToBacklogForProject,
      ).not.toHaveBeenCalled();
    }));
  });
});
