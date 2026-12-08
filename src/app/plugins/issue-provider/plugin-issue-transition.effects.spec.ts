import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Action } from '@ngrx/store';
import { of, ReplaySubject, Subject } from 'rxjs';
import type {
  PluginIssueTransition,
  PluginIssueTransitions,
} from '@super-productivity/plugin-api';
import { LOCAL_ACTIONS } from '../../util/local-actions.token';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { setCurrentTask } from '../../features/tasks/store/task.actions';
import { selectCurrentTaskParentOrCurrent } from '../../features/tasks/store/task.selectors';
import { TaskService } from '../../features/tasks/task.service';
import { createTask } from '../../features/tasks/task.test-helper';
import { Task } from '../../features/tasks/task.model';
import { IssueService } from '../../features/issue/issue.service';
import { selectIssueProviderState } from '../../features/issue/store/issue-provider.selectors';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { PluginIssueTransitionEffects } from './plugin-issue-transition.effects';
import { PluginIssueProviderRegistryService } from './plugin-issue-provider-registry.service';
import { PluginHttpService } from './plugin-http.service';
import type { DialogPluginIssueTransitionData } from './dialog-plugin-issue-transition/dialog-plugin-issue-transition.component';

describe('PluginIssueTransitionEffects', () => {
  let actions$: ReplaySubject<Action>;
  let store: MockStore;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let afterClosed$: Subject<PluginIssueTransition | undefined>;
  let transitions: jasmine.SpyObj<PluginIssueTransitions>;
  let getById: jasmine.Spy;
  let taskService: jasmine.SpyObj<TaskService>;
  let issueService: jasmine.SpyObj<IssueService>;
  let snackService: jasmine.SpyObj<SnackService>;
  let registry: jasmine.SpyObj<PluginIssueProviderRegistryService>;
  const http = { get: () => Promise.resolve() };
  const task: Task = createTask({
    id: 't1',
    title: '#42 Work package',
    issueId: '42',
    issueType: 'OPEN_PROJECT',
    issueProviderId: 'ip1',
  });

  const setProvider = (pluginConfig: Record<string, unknown>, isEnabled = true): void => {
    store.overrideSelector(selectIssueProviderState, {
      ids: ['ip1'],
      entities: {
        ip1: {
          id: 'ip1',
          isEnabled,
          issueProviderKey: 'OPEN_PROJECT',
          pluginId: 'open-project-issue-provider',
          pluginConfig,
        },
      },
    } as never);
    store.refreshState();
  };

  // the effect chain is async (store read, plugin promises, lazy dialog chunk)
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
  };

  const markDone = async (t: Task = task): Promise<void> => {
    taskService.getByIdOnce$.and.returnValue(of(t));
    actions$.next(
      TaskSharedActions.updateTask({ task: { id: t.id, changes: { isDone: true } } }),
    );
    await settle();
  };

  beforeEach(() => {
    actions$ = new ReplaySubject<Action>(1);
    afterClosed$ = new Subject();
    matDialog = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);
    matDialog.open.and.returnValue({ afterClosed: () => afterClosed$ } as never);
    transitions = jasmine.createSpyObj('transitions', [
      'getTransitions',
      'transitionIssue',
    ]);
    transitions.transitionIssue.and.resolveTo('Closed');
    transitions.getTransitions.and.resolveTo([
      { id: '7', name: 'In progress' },
      { id: '12', name: 'Closed' },
    ]);
    getById = jasmine.createSpy('getById').and.resolveTo({
      id: '42',
      title: '#42 Work package',
      state: 'New',
      assignee: 'Ada',
    });
    registry = jasmine.createSpyObj<PluginIssueProviderRegistryService>('Registry', [
      'getProvider',
      'getHumanReadableName',
    ]);
    registry.getProvider.and.returnValue({
      pluginId: 'open-project-issue-provider',
      icon: 'open_project',
      definition: { getById, getHeaders: () => ({}), transitions },
    } as never);
    registry.getHumanReadableName.and.returnValue('OpenProject');
    const pluginHttp = jasmine.createSpyObj<PluginHttpService>('PluginHttp', [
      'createHttpHelper',
    ]);
    pluginHttp.createHttpHelper.and.returnValue(http as never);
    taskService = jasmine.createSpyObj<TaskService>('TaskService', ['getByIdOnce$']);
    issueService = jasmine.createSpyObj<IssueService>('IssueService', [
      'refreshIssueTask',
    ]);
    issueService.refreshIssueTask.and.resolveTo();
    snackService = jasmine.createSpyObj<SnackService>('Snack', ['open']);

    TestBed.configureTestingModule({
      providers: [
        PluginIssueTransitionEffects,
        provideMockStore(),
        { provide: LOCAL_ACTIONS, useValue: actions$ },
        { provide: MatDialog, useValue: matDialog },
        { provide: TaskService, useValue: taskService },
        { provide: IssueService, useValue: issueService },
        { provide: PluginIssueProviderRegistryService, useValue: registry },
        { provide: PluginHttpService, useValue: pluginHttp },
        { provide: SnackService, useValue: snackService },
      ],
    });
    store = TestBed.inject(MockStore);
    store.overrideSelector(selectCurrentTaskParentOrCurrent, task);
    const effects = TestBed.inject(PluginIssueTransitionEffects);
    effects.transitionOnStart$.subscribe();
    effects.transitionOnDone$.subscribe();
  });

  afterEach(() => store.resetSelectors());

  it('moves the issue to the configured status when the task is done', async () => {
    const pluginConfig = { host: 'h', transitionOnDone: '12' };
    setProvider(pluginConfig);
    await markDone();

    expect(transitions.transitionIssue).toHaveBeenCalledWith(
      '42',
      '12',
      pluginConfig,
      http as never,
      { trigger: 'done' },
    );
    expect(snackService.open).toHaveBeenCalledWith({
      type: 'SUCCESS',
      msg: T.F.ISSUE.S.TRANSITION_SUCCESS,
      translateParams: {
        providerName: 'OpenProject',
        issueKey: '#42 Work package',
        statusName: 'Closed',
      },
    });
    expect(issueService.refreshIssueTask).toHaveBeenCalledWith(task, false, false);
  });

  it('moves the issue of the started task (or its parent) on start', async () => {
    const parent = createTask({
      id: 'parent',
      title: 'Parent',
      issueId: '7',
      issueType: 'OPEN_PROJECT',
      issueProviderId: 'ip1',
    });
    store.overrideSelector(selectCurrentTaskParentOrCurrent, parent);
    setProvider({ transitionOnStart: '7', transitionOnDone: '12' });
    actions$.next(setCurrentTask({ id: 'sub-of-parent' }));
    await settle();

    expect(transitions.transitionIssue).toHaveBeenCalledOnceWith(
      '7',
      '7',
      jasmine.anything(),
      jasmine.anything(),
      { trigger: 'start' },
    );
  });

  it('does nothing when the task is unset as current', async () => {
    setProvider({ transitionOnStart: '7' });
    actions$.next(setCurrentTask({ id: null }));
    await settle();

    expect(transitions.transitionIssue).not.toHaveBeenCalled();
  });

  it('shows no message when the issue already has the status', async () => {
    transitions.transitionIssue.and.resolveTo(null);
    setProvider({ transitionOnDone: '12' });
    await markDone();

    expect(transitions.transitionIssue).toHaveBeenCalled();
    expect(snackService.open).not.toHaveBeenCalled();
    expect(issueService.refreshIssueTask).not.toHaveBeenCalled();
  });

  for (const transitionOnDone of [undefined, '', 'DO_NOT']) {
    it(`does nothing for transitionOnDone ${JSON.stringify(transitionOnDone)}`, async () => {
      setProvider({ transitionOnDone });
      await markDone();

      expect(transitions.transitionIssue).not.toHaveBeenCalled();
      expect(matDialog.open).not.toHaveBeenCalled();
    });
  }

  it('does nothing for a disabled provider', async () => {
    setProvider({ transitionOnDone: '12' }, false);
    await markDone();

    expect(transitions.transitionIssue).not.toHaveBeenCalled();
  });

  it("does nothing for a won't-do task", async () => {
    setProvider({ transitionOnDone: '12' });
    await markDone({ ...task, isDone: true, doneOn: 1, wontDoOn: 1 });

    expect(transitions.transitionIssue).not.toHaveBeenCalled();
  });

  it('does nothing for a task without a linked issue', async () => {
    setProvider({ transitionOnDone: '12' });
    await markDone(createTask({ id: 't2' }));

    expect(transitions.transitionIssue).not.toHaveBeenCalled();
  });

  it('asks for the status and moves the issue to the chosen one', async () => {
    setProvider({ transitionOnDone: 'ALWAYS_ASK' });
    await markDone();

    const data = matDialog.open.calls.mostRecent().args[1]!
      .data as DialogPluginIssueTransitionData;
    expect(data).toEqual({
      taskTitle: '#42 Work package',
      providerName: 'OpenProject',
      icon: jasmine.any(String),
      status: 'New',
      assignee: 'Ada',
      transitions: [
        { id: '7', name: 'In progress' },
        { id: '12', name: 'Closed' },
      ],
    });
    afterClosed$.next({ id: '12', name: 'Closed' });
    afterClosed$.complete();
    await settle();

    expect(transitions.transitionIssue).toHaveBeenCalledWith(
      '42',
      '12',
      jasmine.anything(),
      jasmine.anything(),
      { trigger: 'done' },
    );
  });

  it('does not move the issue when the dialog is cancelled', async () => {
    setProvider({ transitionOnDone: 'ALWAYS_ASK' });
    await markDone();
    afterClosed$.next(undefined);
    afterClosed$.complete();
    await settle();

    expect(transitions.transitionIssue).not.toHaveBeenCalled();
  });

  it('does not push back a done state a refresh pulled from the issue', async () => {
    setProvider({ transitionOnDone: '12' });
    taskService.getByIdOnce$.and.returnValue(of(task));
    actions$.next(
      TaskSharedActions.updateTask({
        task: { id: task.id, changes: { isDone: true, issueWasUpdated: true } },
      }),
    );
    await settle();

    expect(transitions.transitionIssue).not.toHaveBeenCalled();
  });

  it('refreshes the task as it is after the dialog closed', async () => {
    setProvider({ transitionOnDone: 'ALWAYS_ASK' });
    await markDone();
    const editedMeanwhile = { ...task, title: 'Edited while the dialog was open' };
    taskService.getByIdOnce$.and.returnValue(of(editedMeanwhile));
    afterClosed$.next({ id: '12', name: 'Closed' });
    afterClosed$.complete();
    await settle();

    expect(issueService.refreshIssueTask).toHaveBeenCalledOnceWith(
      editedMeanwhile,
      false,
      false,
    );
  });

  it('ignores a provider that is not a plugin provider (e.g. Jira)', async () => {
    store.overrideSelector(selectIssueProviderState, {
      ids: ['ip1'],
      entities: {
        ip1: {
          id: 'ip1',
          isEnabled: true,
          issueProviderKey: 'JIRA',
          transitionOnDone: '12',
        },
      },
    } as never);
    store.refreshState();
    await markDone();

    expect(registry.getProvider).not.toHaveBeenCalled();
    expect(transitions.transitionIssue).not.toHaveBeenCalled();
  });

  it('does nothing while the plugin is not registered', async () => {
    registry.getProvider.and.returnValue(undefined);
    setProvider({ transitionOnDone: '12' });
    await markDone();

    expect(transitions.transitionIssue).not.toHaveBeenCalled();
    expect(snackService.open).not.toHaveBeenCalled();
  });

  it('does nothing for a plugin without transitions', async () => {
    registry.getProvider.and.returnValue({
      pluginId: 'open-project-issue-provider',
      icon: 'open_project',
      definition: { getById, getHeaders: () => ({}) },
    } as never);
    setProvider({ transitionOnDone: '12', transitionOnStart: '7' });
    await markDone();
    actions$.next(setCurrentTask({ id: task.id }));
    await settle();

    expect(transitions.transitionIssue).not.toHaveBeenCalled();
    expect(matDialog.open).not.toHaveBeenCalled();
  });

  it('keeps handling later transitions when reading the provider throws', async () => {
    setProvider({ host: 'h', transitionOnDone: '12' });
    const provider = registry.getProvider('OPEN_PROJECT');
    registry.getProvider.and.throwError('registry not ready');
    await markDone();
    expect(transitions.transitionIssue).not.toHaveBeenCalled();

    registry.getProvider.and.returnValue(provider);
    await markDone();
    expect(transitions.transitionIssue).toHaveBeenCalledTimes(1);
  });

  it('reports a failed transition and keeps handling later ones', async () => {
    transitions.transitionIssue.and.rejectWith(new Error('422 not allowed'));
    setProvider({ transitionOnDone: '12' });
    await markDone();

    expect(snackService.open).toHaveBeenCalledWith(
      jasmine.objectContaining({
        type: 'ERROR',
        msg: T.F.ISSUE.S.ERR_GENERIC,
      }),
    );

    transitions.transitionIssue.and.resolveTo('Closed');
    await markDone();

    expect(issueService.refreshIssueTask).toHaveBeenCalled();
  });
});
