import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideMockActions } from '@ngrx/effects/testing';
import { Action } from '@ngrx/store';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of, Subject } from 'rxjs';
import { SnackService } from '../../../../core/snack/snack.service';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { T } from '../../../../t.const';
import { LOCAL_ACTIONS } from '../../../../util/local-actions.token';
import { setCurrentTask } from '../../../tasks/store/task.actions';
import { selectCurrentTaskParentOrCurrent } from '../../../tasks/store/task.selectors';
import { IssueLocalState, IssueProvider, IssueProviderJira } from '../../issue.model';
import { IssueProviderService } from '../../issue-provider.service';
import { IssueService } from '../../issue.service';
import { JIRA_TYPE } from '../../issue.const';
import { IssueProviderActions } from '../../store/issue-provider.actions';
import { selectAll as selectAllIssueProviders } from '../../store/issue-provider.selectors';
import { JiraOriginalStatus, JiraOriginalTransition } from './jira-api-responses';
import { JiraApiService } from './jira-api.service';
import { DEFAULT_JIRA_CFG } from './jira.const';
import { haveJiraAuthSettingsChanged, JiraIssueEffects } from './jira-issue.effects';
import { JiraIssueReduced } from './jira-issue.model';
import { DEFAULT_TASK, Task } from '../../../tasks/task.model';
import { TaskService } from '../../../tasks/task.service';

describe('JiraIssueEffects', () => {
  let actions$: Subject<Action>;
  let store: MockStore;
  let jiraApiService: jasmine.SpyObj<JiraApiService>;
  let issueProviderService: jasmine.SpyObj<IssueProviderService>;
  let issueService: jasmine.SpyObj<IssueService>;
  let snackService: jasmine.SpyObj<SnackService>;
  let taskService: jasmine.SpyObj<TaskService>;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let jiraCfg: IssueProviderJira;
  let task: Task;

  const createStatus = (id: string, name: string): JiraOriginalStatus => ({
    self: `https://jira.example.com/status/${id}`,
    id,
    name,
    description: '',
    iconUrl: '',
    statusCategory: {
      self: `https://jira.example.com/statuscategory/${id}`,
      id,
      key: name.toLowerCase().replace(/\s+/g, '-'),
      colorName: 'blue-gray',
      name,
    },
  });

  const createTransition = (
    id: string,
    name: string,
    targetStatus: JiraOriginalStatus,
  ): JiraOriginalTransition => ({
    id,
    name,
    to: {
      ...targetStatus,
      statusCategory: {
        ...targetStatus.statusCategory,
        id: Number(targetStatus.id),
      },
    },
    hasScreen: false,
    isGlobal: false,
    isInitial: false,
    isConditional: false,
    fields: {},
  });

  const createIssue = (status: JiraOriginalStatus): JiraIssueReduced => ({
    key: 'SP-1',
    id: 'issue-1',
    summary: 'Jira issue',
    components: [],
    timeestimate: 0,
    timespent: 0,
    description: null,
    updated: '2026-06-08T00:00:00.000+0000',
    status,
    attachments: [],
    assignee: null,
    comments: [],
  });

  const emitDoneUpdate = (): void => {
    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: task.id, changes: { isDone: true } },
      }),
    );
  };

  const setupTransition = (
    transition: JiraOriginalTransition,
    issue: JiraIssueReduced,
  ): void => {
    jiraCfg = {
      ...jiraCfg,
      transitionConfig: {
        ...jiraCfg.transitionConfig,
        [IssueLocalState.DONE]: transition,
      },
    };

    issueProviderService.getCfgOnce$.and.returnValue(of(jiraCfg));
    jiraApiService.getReducedIssueById$.and.returnValue(of(issue));
    jiraApiService.transitionIssue$.and.returnValue(of({}));
    issueService.refreshIssueTask.and.returnValue(Promise.resolve());
  };

  beforeEach(() => {
    actions$ = new Subject<Action>();
    jiraApiService = jasmine.createSpyObj<JiraApiService>('JiraApiService', [
      'getCurrentUser$',
      'getReducedIssueById$',
      'transitionIssue$',
      'unblockAccess',
      'updateAssignee$',
      'updateIssueFields$',
    ]);
    issueProviderService = jasmine.createSpyObj<IssueProviderService>(
      'IssueProviderService',
      ['getCfgOnce$'],
    );
    issueService = jasmine.createSpyObj<IssueService>('IssueService', [
      'refreshIssueTask',
    ]);
    snackService = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    taskService = jasmine.createSpyObj<TaskService>('TaskService', ['getByIdOnce$']);
    matDialog = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);
    matDialog.open.and.returnValue({
      afterClosed: () => of(undefined),
    } as ReturnType<MatDialog['open']>);

    task = {
      ...DEFAULT_TASK,
      id: 'task-1',
      projectId: 'project-1',
      issueType: JIRA_TYPE,
      issueId: 'issue-1',
      issueProviderId: 'jira-provider-1',
    };
    jiraCfg = {
      ...DEFAULT_JIRA_CFG,
      id: 'jira-provider-1',
      issueProviderKey: 'JIRA',
      isEnabled: true,
      isTransitionIssuesEnabled: true,
    };

    taskService.getByIdOnce$.and.returnValue(of(task));

    TestBed.configureTestingModule({
      providers: [
        JiraIssueEffects,
        provideMockActions(() => actions$),
        provideMockStore(),
        { provide: JiraApiService, useValue: jiraApiService },
        { provide: IssueProviderService, useValue: issueProviderService },
        { provide: IssueService, useValue: issueService },
        { provide: SnackService, useValue: snackService },
        { provide: TaskService, useValue: taskService },
        { provide: MatDialog, useValue: matDialog },
        { provide: LOCAL_ACTIONS, useValue: actions$ },
      ],
    });
    store = TestBed.inject(MockStore);
    store.overrideSelector(selectCurrentTaskParentOrCurrent, task);
    store.overrideSelector(selectAllIssueProviders, []);
  });

  it('does not transition when the issue is already in the transition target status', fakeAsync(() => {
    const targetStatus = createStatus('3', 'Work in Progress');
    const transition = createTransition('11', 'Start progress', targetStatus);
    setupTransition(transition, createIssue(targetStatus));

    TestBed.inject(JiraIssueEffects).checkForDoneTransition$.subscribe();
    emitDoneUpdate();
    tick();

    expect(jiraApiService.getReducedIssueById$).toHaveBeenCalledWith('issue-1', jiraCfg);
    expect(jiraApiService.transitionIssue$).not.toHaveBeenCalled();
    expect(issueService.refreshIssueTask).not.toHaveBeenCalled();
    expect(snackService.open).not.toHaveBeenCalled();
  }));

  it('matches the target status by id when the status name differs', fakeAsync(() => {
    const targetStatus = createStatus('3', 'Done');
    const localizedStatus = createStatus('3', 'Erledigt');
    const transition = createTransition('21', 'Resolve Issue', targetStatus);
    setupTransition(transition, createIssue(localizedStatus));

    TestBed.inject(JiraIssueEffects).checkForDoneTransition$.subscribe();
    emitDoneUpdate();
    tick();

    expect(jiraApiService.transitionIssue$).not.toHaveBeenCalled();
    expect(issueService.refreshIssueTask).not.toHaveBeenCalled();
    expect(snackService.open).not.toHaveBeenCalled();
  }));

  it('transitions and refreshes the task when the issue is not in the target status', fakeAsync(() => {
    const targetStatus = createStatus('3', 'Done');
    const transition = createTransition('21', 'Resolve Issue', targetStatus);
    setupTransition(transition, createIssue(createStatus('1', 'To Do')));

    TestBed.inject(JiraIssueEffects).checkForDoneTransition$.subscribe();
    emitDoneUpdate();
    tick();

    expect(jiraApiService.transitionIssue$).toHaveBeenCalledWith(
      'issue-1',
      '21',
      jiraCfg,
    );
    expect(snackService.open).toHaveBeenCalled();
    expect(issueService.refreshIssueTask).toHaveBeenCalledWith(task, false, false);
  }));

  describe('syncDeadlineToJira$', () => {
    const setupDeadlineSync = (taskChanges: Partial<Task>): void => {
      task = { ...task, ...taskChanges };
      taskService.getByIdOnce$.and.returnValue(of(task));
      jiraCfg = { ...jiraCfg, isSyncDeadlineToJira: true };
      issueProviderService.getCfgOnce$.and.returnValue(of(jiraCfg));
      jiraApiService.updateIssueFields$.and.returnValue(of({}));
      issueService.refreshIssueTask.and.resolveTo();
      TestBed.inject(JiraIssueEffects).syncDeadlineToJira$.subscribe();
    };

    it('sets the Jira due date when a deadline day is set', fakeAsync(() => {
      setupDeadlineSync({ deadlineDay: '2026-10-05' });

      actions$.next(
        TaskSharedActions.setDeadline({ taskId: task.id, deadlineDay: '2026-10-05' }),
      );
      tick();

      expect(jiraApiService.updateIssueFields$).toHaveBeenCalledWith(
        'issue-1',
        { duedate: '2026-10-05' },
        jiraCfg,
      );
    }));

    it('refreshes the task after writing the due date', fakeAsync(() => {
      setupDeadlineSync({ deadlineDay: '2026-10-05' });

      actions$.next(
        TaskSharedActions.setDeadline({ taskId: task.id, deadlineDay: '2026-10-05' }),
      );
      tick();

      expect(issueService.refreshIssueTask).toHaveBeenCalledWith(task, false, false);
    }));

    it('reduces a deadline with a time to its day', fakeAsync(() => {
      const deadlineWithTime = new Date(2026, 9, 5, 17, 30).getTime();
      setupDeadlineSync({ deadlineWithTime });

      actions$.next(TaskSharedActions.setDeadline({ taskId: task.id, deadlineWithTime }));
      tick();

      expect(jiraApiService.updateIssueFields$).toHaveBeenCalledWith(
        'issue-1',
        { duedate: '2026-10-05' },
        jiraCfg,
      );
    }));

    it('clears the Jira due date when the deadline is removed', fakeAsync(() => {
      setupDeadlineSync({ deadlineDay: null, deadlineWithTime: null });

      actions$.next(TaskSharedActions.removeDeadline({ taskId: task.id }));
      tick();

      expect(jiraApiService.updateIssueFields$).toHaveBeenCalledWith(
        'issue-1',
        { duedate: null },
        jiraCfg,
      );
    }));

    it('does nothing when the option is off', fakeAsync(() => {
      setupDeadlineSync({ deadlineDay: '2026-10-05' });
      jiraCfg = { ...jiraCfg, isSyncDeadlineToJira: false };
      issueProviderService.getCfgOnce$.and.returnValue(of(jiraCfg));

      actions$.next(
        TaskSharedActions.setDeadline({ taskId: task.id, deadlineDay: '2026-10-05' }),
      );
      tick();

      expect(jiraApiService.updateIssueFields$).not.toHaveBeenCalled();
    }));

    it('ignores tasks that are not linked to a Jira issue', fakeAsync(() => {
      setupDeadlineSync({
        deadlineDay: '2026-10-05',
        issueType: undefined,
        issueId: undefined,
      });

      actions$.next(
        TaskSharedActions.setDeadline({ taskId: task.id, deadlineDay: '2026-10-05' }),
      );
      tick();

      expect(issueProviderService.getCfgOnce$).not.toHaveBeenCalled();
      expect(jiraApiService.updateIssueFields$).not.toHaveBeenCalled();
    }));
  });

  it('transitions on task start when IN_PROGRESS transition is configured', fakeAsync(() => {
    const targetStatus = createStatus('3', 'In Progress');
    const transition = createTransition('11', 'Start progress', targetStatus);
    jiraCfg = {
      ...jiraCfg,
      transitionConfig: {
        ...jiraCfg.transitionConfig,
        [IssueLocalState.IN_PROGRESS]: transition,
      },
    };
    issueProviderService.getCfgOnce$.and.returnValue(of(jiraCfg));
    jiraApiService.getReducedIssueById$.and.returnValue(
      of(createIssue(createStatus('1', 'To Do'))),
    );
    jiraApiService.transitionIssue$.and.returnValue(of({}));
    issueService.refreshIssueTask.and.returnValue(Promise.resolve());

    const sub = TestBed.inject(JiraIssueEffects).checkForStartTransition$.subscribe();
    actions$.next(setCurrentTask({ id: 'task-1' }));
    tick();

    expect(jiraApiService.transitionIssue$).toHaveBeenCalledWith(
      'issue-1',
      '11',
      jiraCfg,
    );
    expect(snackService.open).toHaveBeenCalledWith({
      type: 'SUCCESS',
      msg: T.F.JIRA.S.TRANSITION_SUCCESS,
      translateParams: {
        issueKey: 'SP-1',
        chosenTransition: 'Start progress',
      },
    });
    expect(issueService.refreshIssueTask).toHaveBeenCalledWith(task, false, false);
    sub.unsubscribe();
  }));

  it('opens transition dialog when configured as ALWAYS_ASK', async () => {
    jiraCfg = {
      ...jiraCfg,
      transitionConfig: {
        ...jiraCfg.transitionConfig,
        [IssueLocalState.DONE]: 'ALWAYS_ASK',
      },
    };
    issueProviderService.getCfgOnce$.and.returnValue(of(jiraCfg));
    jiraApiService.getReducedIssueById$.and.returnValue(
      of(createIssue(createStatus('1', 'To Do'))),
    );

    const dialogOpened = new Promise<void>((resolve) => {
      matDialog.open.and.callFake(() => {
        resolve();
        return { afterClosed: () => of(undefined) } as ReturnType<MatDialog['open']>;
      });
    });

    const sub = TestBed.inject(JiraIssueEffects).checkForDoneTransition$.subscribe();
    emitDoneUpdate();

    await dialogOpened;
    expect(matDialog.open).toHaveBeenCalled();
    expect(jiraApiService.transitionIssue$).not.toHaveBeenCalled();
    sub.unsubscribe();
  });

  it('shows error snack and fetches issue after 2000ms for invalid transition fallback', fakeAsync(() => {
    jiraCfg = {
      ...jiraCfg,
      transitionConfig: {
        ...jiraCfg.transitionConfig,
        [IssueLocalState.DONE]: 'INVALID_OPTION',
      },
    };
    issueProviderService.getCfgOnce$.and.returnValue(of(jiraCfg));
    jiraApiService.getReducedIssueById$.and.returnValue(
      of(createIssue(createStatus('1', 'To Do'))),
    );

    const sub = TestBed.inject(JiraIssueEffects).checkForDoneTransition$.subscribe();
    emitDoneUpdate();

    expect(snackService.open).toHaveBeenCalledWith({
      msg: T.F.JIRA.S.NO_VALID_TRANSITION,
      type: 'ERROR',
    });
    expect(jiraApiService.getReducedIssueById$).not.toHaveBeenCalled();
    tick(2000);
    expect(jiraApiService.getReducedIssueById$).toHaveBeenCalledWith('issue-1', jiraCfg);
    sub.unsubscribe();
  }));

  describe('haveJiraAuthSettingsChanged', () => {
    it('returns false when auth settings are unchanged or differ only by undefined vs false', () => {
      const prev: IssueProviderJira = {
        ...jiraCfg,
        allowFetchFallback: undefined,
        host: 'https://jira.example.com',
        userName: 'user',
        password: 'secret',
      };
      const curr: IssueProviderJira = {
        ...prev,
        allowFetchFallback: false,
        searchJqlQuery: 'project = OTHER',
        isEnabled: false,
      };
      expect(haveJiraAuthSettingsChanged(prev, curr)).toBeFalse();
    });

    it('detects changes to every auth and connection field', () => {
      const base: IssueProviderJira = {
        ...jiraCfg,
        host: 'https://jira.example.com',
        userName: 'user',
        password: 'secret',
        usePAT: false,
        allowFetchFallback: false,
        isAllowSelfSignedCertificate: false,
      };

      expect(
        haveJiraAuthSettingsChanged(base, {
          ...base,
          host: 'https://other.example.com',
        }),
      ).toBeTrue();
      expect(
        haveJiraAuthSettingsChanged(base, { ...base, userName: 'other-user' }),
      ).toBeTrue();
      expect(
        haveJiraAuthSettingsChanged(base, { ...base, password: 'new-secret' }),
      ).toBeTrue();
      expect(haveJiraAuthSettingsChanged(base, { ...base, usePAT: true })).toBeTrue();
      expect(
        haveJiraAuthSettingsChanged(base, { ...base, allowFetchFallback: true }),
      ).toBeTrue();
      expect(
        haveJiraAuthSettingsChanged(base, {
          ...base,
          isAllowSelfSignedCertificate: true,
        }),
      ).toBeTrue();
    });
  });

  describe('unblockAccessOnCredentialsChange$', () => {
    const emitProviders = (providers: IssueProvider[]): void => {
      store.overrideSelector(selectAllIssueProviders, providers);
      store.refreshState();
    };

    const makeJira = (overrides: Partial<IssueProviderJira> = {}): IssueProviderJira => ({
      ...jiraCfg,
      host: 'https://jira.example.com',
      userName: 'user',
      password: 'old-password',
      usePAT: false,
      allowFetchFallback: false,
      isAllowSelfSignedCertificate: false,
      ...overrides,
    });

    it('does not unblock on initial hydration', () => {
      const sub =
        TestBed.inject(JiraIssueEffects).unblockAccessOnCredentialsChange$.subscribe();

      emitProviders([makeJira()]);

      expect(jiraApiService.unblockAccess).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('unblocks when an existing Jira provider credential or connection setting changes', () => {
      const initial = makeJira();
      emitProviders([initial]);
      const sub =
        TestBed.inject(JiraIssueEffects).unblockAccessOnCredentialsChange$.subscribe();

      emitProviders([makeJira({ password: 'new-password' })]);
      emitProviders([makeJira({ password: 'new-password', userName: 'new-user' })]);
      emitProviders([
        makeJira({
          password: 'new-password',
          userName: 'new-user',
          host: 'https://jira-2.example.com',
        }),
      ]);
      emitProviders([
        makeJira({
          password: 'new-password',
          userName: 'new-user',
          host: 'https://jira-2.example.com',
          usePAT: true,
        }),
      ]);
      emitProviders([
        makeJira({
          password: 'new-password',
          userName: 'new-user',
          host: 'https://jira-2.example.com',
          usePAT: true,
          allowFetchFallback: true,
        }),
      ]);
      emitProviders([
        makeJira({
          password: 'new-password',
          userName: 'new-user',
          host: 'https://jira-2.example.com',
          usePAT: true,
          allowFetchFallback: true,
          isAllowSelfSignedCertificate: true,
        }),
      ]);

      expect(jiraApiService.unblockAccess).toHaveBeenCalledTimes(6);
      sub.unsubscribe();
    });

    it('does not unblock when only non-auth Jira settings change', () => {
      emitProviders([makeJira()]);
      const sub =
        TestBed.inject(JiraIssueEffects).unblockAccessOnCredentialsChange$.subscribe();

      emitProviders([makeJira({ searchJqlQuery: 'project = NEW' })]);
      emitProviders([makeJira({ searchJqlQuery: 'project = NEW', isEnabled: false })]);

      expect(jiraApiService.unblockAccess).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('does not unblock when a non-Jira provider changes', () => {
      const ical = {
        id: 'ical-1',
        issueProviderKey: 'ICAL',
        isEnabled: true,
        icalUrl: 'https://example.com/a.ics',
      } as unknown as IssueProvider;
      emitProviders([makeJira(), ical]);
      const sub =
        TestBed.inject(JiraIssueEffects).unblockAccessOnCredentialsChange$.subscribe();

      emitProviders([
        makeJira(),
        { ...ical, icalUrl: 'https://example.com/b.ics' } as unknown as IssueProvider,
      ]);

      expect(jiraApiService.unblockAccess).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('unblocks on addIssueProvider for Jira only', () => {
      const sub =
        TestBed.inject(JiraIssueEffects).unblockAccessOnCredentialsChange$.subscribe();

      const nonJira = {
        id: 'ical-2',
        issueProviderKey: 'ICAL',
        isEnabled: true,
      } as unknown as IssueProvider;
      actions$.next(IssueProviderActions.addIssueProvider({ issueProvider: nonJira }));
      expect(jiraApiService.unblockAccess).not.toHaveBeenCalled();

      actions$.next(
        IssueProviderActions.addIssueProvider({
          issueProvider: makeJira({ id: 'jira-provider-2' }),
        }),
      );
      expect(jiraApiService.unblockAccess).toHaveBeenCalledTimes(1);
      sub.unsubscribe();
    });
  });
});
