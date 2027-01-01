import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { NavigateToTaskService } from './navigate-to-task.service';
import { TaskService } from '../../features/tasks/task.service';
import { TaskArchiveOrchestratorService } from '../../features/tasks/task-archive-orchestrator.service';
import { SnackService } from '../../core/snack/snack.service';
import { DateService } from '../../core/date/date.service';
import { LayoutService } from '../layout/layout.service';
import { HideSubTasksMode, Task } from '../../features/tasks/task.model';
import { INBOX_PROJECT } from '../../features/project/project.const';
import { Project } from '../../features/project/project.model';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { PROJECT_FEATURE_NAME } from '../../features/project/store/project.reducer';
import { TASK_FEATURE_NAME } from '../../features/tasks/store/task.reducer';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';

const TODAY_STR = '2026-07-06';

const createTask = (partial: Partial<Task>): Task =>
  ({
    id: 'task-1',
    title: 'A task',
    projectId: undefined,
    parentId: undefined,
    tagIds: [],
    dueDay: undefined,
    dueWithTime: undefined,
    timeSpentOnDay: {},
    created: Date.parse('2020-01-01'),
    ...partial,
  }) as unknown as Task;

describe('NavigateToTaskService', () => {
  let service: NavigateToTaskService;
  let taskService: jasmine.SpyObj<TaskService>;
  let taskArchiveOrchestrator: jasmine.SpyObj<TaskArchiveOrchestratorService>;
  let router: jasmine.SpyObj<Router> & { url: string };
  let layoutService: jasmine.SpyObj<LayoutService>;
  let store: MockStore;

  const createProject = (
    id: string,
    taskIds: string[] = [],
    backlogTaskIds: string[] = [],
  ): Project => ({
    ...INBOX_PROJECT,
    id,
    title: `Project ${id}`,
    taskIds,
    backlogTaskIds,
  });

  // The service reads project/task membership straight from the store, so the
  // store IS the fixture — there is no second mock to keep in sync.
  const setStoreState = (
    tasks: Task[],
    projects: Project[],
    currentTaskId: string | null = null,
  ): void => {
    store.setState({
      [TASK_FEATURE_NAME]: {
        ids: tasks.map(({ id }) => id),
        entities: Object.fromEntries(tasks.map((task) => [task.id, task])),
        currentTaskId,
        selectedTaskId: null,
        taskDetailTargetPanel: null,
        isDataLoaded: true,
      },
      [PROJECT_FEATURE_NAME]: {
        ids: projects.map(({ id }) => id),
        entities: Object.fromEntries(projects.map((project) => [project.id, project])),
      },
    });
    store.refreshState();
  };

  const setNavigatedTask = (task: Task, projects: Project[] = [INBOX_PROJECT]): void => {
    setStoreState([task], projects);
    taskArchiveOrchestrator.getByIdFromEverywhere.and.resolveTo(task);
    taskArchiveOrchestrator.getArchivedTasks.and.resolveTo([task]);
  };

  beforeEach(() => {
    taskService = jasmine.createSpyObj('TaskService', ['update', 'showSubTasks']);
    taskArchiveOrchestrator = jasmine.createSpyObj('TaskArchiveOrchestratorService', [
      'getByIdFromEverywhere',
      'getArchivedTasks',
    ]);
    const snackService = jasmine.createSpyObj('SnackService', ['open']);
    const dateService = jasmine.createSpyObj('DateService', ['isToday', 'todayStr']);
    dateService.todayStr.and.returnValue(TODAY_STR);
    dateService.isToday.and.returnValue(false);
    layoutService = jasmine.createSpyObj('LayoutService', [
      'focusTaskInViewIfPossible',
      'highlightTaskBriefly',
    ]);

    const routerSpy = jasmine.createSpyObj('Router', ['navigate']);
    routerSpy.navigate.and.resolveTo(true);
    // A row on screen by default; the hidden-row specs return `null`.
    layoutService.focusTaskInViewIfPossible.and.returnValue(
      document.createElement('div'),
    );
    routerSpy.url = '/schedule';
    router = routerSpy;

    TestBed.configureTestingModule({
      providers: [
        NavigateToTaskService,
        provideMockStore({
          initialState: {
            [TASK_FEATURE_NAME]: {
              ids: [],
              entities: {},
              currentTaskId: null,
              selectedTaskId: null,
              taskDetailTargetPanel: null,
              isDataLoaded: true,
            },
            [PROJECT_FEATURE_NAME]: {
              ids: [INBOX_PROJECT.id],
              entities: { [INBOX_PROJECT.id]: INBOX_PROJECT },
            },
          },
        }),
        { provide: TaskService, useValue: taskService },
        { provide: TaskArchiveOrchestratorService, useValue: taskArchiveOrchestrator },
        { provide: SnackService, useValue: snackService },
        { provide: DateService, useValue: dateService },
        { provide: LayoutService, useValue: layoutService },
        { provide: Router, useValue: router },
      ],
    });
    service = TestBed.inject(NavigateToTaskService);
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch').and.callThrough();
  });

  const expectNoStateChange = (): void => {
    expect(taskService.update).not.toHaveBeenCalled();
    expect(store.dispatch).not.toHaveBeenCalled();
    // showSubTasks emits a synced updateTaskUi op, so navigating must not call
    // it unless the target is genuinely hidden by its parent. (#8780)
    expect(taskService.showSubTasks).not.toHaveBeenCalled();
  };

  it('self-heals an orphan task (no project, no tags, not due today) into the Inbox and navigates there (#8780)', async () => {
    // Empty-string projectId is the real-world case: it survives hydration
    // (passes typia validation, unlike `undefined`). With no tags and no due
    // date, the task's id is in no project's or tag's `taskIds` array and it is
    // not overdue/due-today, so it renders in no reachable list. It must be
    // re-homed into the Inbox to become focusable.
    const task = createTask({ id: 't1', projectId: '', tagIds: [] });
    setNavigatedTask(task);

    await service.navigate('t1');

    expect(taskService.update).toHaveBeenCalledWith('t1', {
      projectId: INBOX_PROJECT.id,
    });
    expect(router.navigate).toHaveBeenCalledWith(
      [`/project/${INBOX_PROJECT.id}/tasks`],
      jasmine.objectContaining({
        queryParams: jasmine.objectContaining({ focusItem: 't1' }),
      }),
    );
    // Must NOT be short-circuited into the "same context" focus-only path.
    expect(layoutService.focusTaskInViewIfPossible).not.toHaveBeenCalled();
  });

  it('navigates to the project list for a listed project task without touching state', async () => {
    const task = createTask({ id: 't2', projectId: 'p1', tagIds: [] });
    setNavigatedTask(task, [createProject('p1', ['t2'])]);

    await service.navigate('t2');

    expect(router.navigate).toHaveBeenCalledWith(
      ['/project/p1/tasks'],
      jasmine.anything(),
    );
    expectNoStateChange();
  });

  describe('return value', () => {
    beforeEach(() => {
      setNavigatedTask(createTask({ id: 't2', projectId: 'p1', tagIds: [] }), [
        createProject('p1', ['t2']),
      ]);
    });

    it('reports true once the route change has landed', async () => {
      expect(await service.navigate('t2')).toBeTrue();
    });

    it('reports false when the route change is cancelled or superseded', async () => {
      // e.g. FocusOverlayOpenGuard blocking the project/tag routes.
      router.navigate.and.resolveTo(false);

      expect(await service.navigate('t2')).toBeFalse();
    });

    it('reports false and shows the error snack when the route change throws', async () => {
      const snackService = TestBed.inject(SnackService) as jasmine.SpyObj<SnackService>;
      router.navigate.and.rejectWith(new Error('nav failed'));

      expect(await service.navigate('t2')).toBeFalse();
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ type: 'ERROR' }),
      );
    });
  });

  it('navigates to the tag list for a tagged task with no project WITHOUT re-homing it', async () => {
    // Tag membership is task.tagIds (tag.taskIds only stores ordering), so this
    // task already renders at /tag/tag-a/tasks. Navigating to it must not write.
    const task = createTask({ id: 't3', projectId: undefined, tagIds: ['tag-a'] });
    setNavigatedTask(task);

    await service.navigate('t3');

    expect(router.navigate).toHaveBeenCalledWith(
      ['/tag/tag-a/tasks'],
      jasmine.anything(),
    );
    expectNoStateChange();
  });

  it('navigates to the Today list for a due-today task with no project WITHOUT re-homing it', async () => {
    // Today membership is dueDay/dueWithTime, so this task already renders there.
    const task = createTask({
      id: 't4',
      projectId: undefined,
      tagIds: [],
      dueDay: TODAY_STR,
    });
    setNavigatedTask(task);

    await service.navigate('t4');

    expect(router.navigate).toHaveBeenCalledWith(
      ['/tag/TODAY/tasks'],
      jasmine.anything(),
    );
    expectNoStateChange();
  });

  it('leaves a due-today task alone even when it is missing from its project lists', async () => {
    // Reachable via Today regardless of the broken project membership, so a
    // read-only navigation must not trigger a synced write to repair it.
    const task = createTask({
      id: 'due-today-unlisted',
      projectId: 'p1',
      tagIds: [],
      dueDay: TODAY_STR,
    });
    setNavigatedTask(task, [createProject('p1', [])]);

    await service.navigate('due-today-unlisted');

    expect(router.navigate).toHaveBeenCalledWith(
      ['/tag/TODAY/tasks'],
      jasmine.anything(),
    );
    expectNoStateChange();
  });

  it('shows the error snack for a task that no longer exists', async () => {
    const snackService = TestBed.inject(SnackService) as jasmine.SpyObj<SnackService>;
    router.url = '/project/p1/tasks';
    taskArchiveOrchestrator.getByIdFromEverywhere.and.resolveTo(
      undefined as unknown as Task,
    );

    expect(await service.navigate('gone')).toBeFalse();

    expect(router.navigate).not.toHaveBeenCalled();
    expect(snackService.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ type: 'ERROR' }),
    );
  });

  describe('row hidden in the current view', () => {
    let snackService: jasmine.SpyObj<SnackService>;

    beforeEach(() => {
      snackService = TestBed.inject(SnackService) as jasmine.SpyObj<SnackService>;
      layoutService.focusTaskInViewIfPossible.and.returnValue(null);
    });

    it('routes so the view opens the closed backlog, without an error', async () => {
      router.url = '/project/p1/tasks';
      const task = createTask({ id: 'h1', projectId: 'p1' });
      setNavigatedTask(task, [createProject('p1', [], ['h1'])]);

      expect(await service.navigate('h1')).toBeTrue();

      expect(router.navigate).toHaveBeenCalledOnceWith(['/project/p1/tasks'], {
        queryParams: { focusItem: 'h1', isInBacklog: true },
        replaceUrl: false,
      });
      expect(snackService.open).not.toHaveBeenCalled();
    });

    it('sends the day of another archived task of the same project', async () => {
      router.url = '/project/p1/history?focusItem=other&dateStr=2026-03-03';
      const task = createTask({
        id: 'h2',
        projectId: 'p1',
        timeSpentOnDay: { ['2026-02-10']: 1000 },
      });
      setNavigatedTask(task, [createProject('p1')]);

      expect(await service.navigate('h2', true)).toBeTrue();

      expect(router.navigate).toHaveBeenCalledOnceWith(['/project/p1/history'], {
        queryParams: { focusItem: 'h2', dateStr: '2026-02-10' },
        replaceUrl: false,
      });
      expect(snackService.open).not.toHaveBeenCalled();
    });

    describe('archived family', () => {
      const setArchive = (tasks: Task[]): void => {
        taskArchiveOrchestrator.getArchivedTasks.and.resolveTo(tasks);
        taskArchiveOrchestrator.getByIdFromEverywhere.and.callFake(
          async (id) => tasks.find((task) => task.id === id)!,
        );
      };
      // The parent's time on the 10th was all tracked on the child.
      const createFamily = (
        projectId: string,
        childPartial: Partial<Task>,
      ): [Task, Task] => [
        createTask({
          id: 'parent',
          projectId,
          tagIds: ['tag-a'],
          subTaskIds: ['child'],
          timeSpentOnDay: { ['2026-02-10']: 1000, ['2026-02-11']: 2000 },
        }),
        createTask({
          id: 'child',
          parentId: 'parent',
          projectId,
          subTaskIds: [],
          timeSpentOnDay: { ['2026-02-10']: 1000 },
          ...childPartial,
        }),
      ];
      const expectJump = async (
        taskId: string,
        location: string,
        dateStr: string,
      ): Promise<void> => {
        expect(await service.navigate(taskId, true, { isFromSearch: true })).toBeTrue();
        expect(router.navigate).toHaveBeenCalledOnceWith([location], {
          queryParams: { focusItem: taskId, isFromSearch: true, dateStr },
          replaceUrl: false,
        });
      };

      it('skips a day tag History hides because its time belongs to another tag', async () => {
        setArchive(createFamily('', { tagIds: ['tag-b'] }));
        await expectJump('parent', '/tag/tag-a/history', '2026-02-11');
      });

      it('keeps the first tracked day when the subtask inherits the tag', async () => {
        setArchive(createFamily('', { tagIds: [] }));
        await expectJump('parent', '/tag/tag-a/history', '2026-02-10');
      });

      it('keeps the first tracked day in project History', async () => {
        setArchive(createFamily('p1', { tagIds: ['tag-b'] }));
        await expectJump('parent', '/project/p1/history', '2026-02-10');
      });

      it("opens a subtask's own tag, on its own done day when untracked", async () => {
        const doneOn = new Date(2026, 1, 13, 12).getTime();
        setArchive(createFamily('', { tagIds: ['tag-b'], timeSpentOnDay: {}, doneOn }));
        await expectJump('child', '/tag/tag-b/history', '2026-02-13');
      });

      it('keeps the calendar day of a subtask done before the next logical day starts', async () => {
        const dateService = TestBed.inject(DateService) as jasmine.SpyObj<DateService>;
        dateService.todayStr.and.returnValue('2026-02-12');
        const doneOn = new Date(2026, 1, 13, 1).getTime();
        setArchive(createFamily('', { tagIds: ['tag-b'], timeSpentOnDay: {}, doneOn }));
        await expectJump('child', '/tag/tag-b/history', '2026-02-13');
      });

      it('skips a subtask day whose time was set to zero', async () => {
        const timeSpentOnDay = { ['2026-02-10']: 0, ['2026-02-11']: 500 };
        setArchive(createFamily('p1', { timeSpentOnDay }));
        await expectJump('child', '/project/p1/history', '2026-02-11');
      });
    });

    // The worklog lists an untracked task under the day it was done, a subtask
    // under its parent's.
    it('sends the done day of an archived task without tracked time', async () => {
      router.url = '/project/p1/history';
      const task = createTask({
        id: 'untracked',
        projectId: 'p1',
        created: new Date(2026, 1, 9, 12).getTime(),
        doneOn: new Date(2026, 1, 11, 12).getTime(),
      });
      setNavigatedTask(task, [createProject('p1')]);

      await service.navigate('untracked', true);

      expect(router.navigate).toHaveBeenCalledOnceWith(['/project/p1/history'], {
        queryParams: { focusItem: 'untracked', dateStr: '2026-02-11' },
        replaceUrl: false,
      });
    });

    it('sends the parent done day of an archived subtask without tracked time', async () => {
      router.url = '/project/p1/history';
      const parent = createTask({
        id: 'untracked-parent',
        projectId: 'p1',
        created: new Date(2026, 1, 9, 12).getTime(),
        doneOn: new Date(2026, 1, 12, 12).getTime(),
      });
      const child = createTask({
        id: 'untracked-child',
        projectId: 'p1',
        parentId: parent.id,
        doneOn: new Date(2026, 1, 11, 12).getTime(),
      });
      taskArchiveOrchestrator.getByIdFromEverywhere.and.callFake(async (id) =>
        id === child.id ? child : parent,
      );
      taskArchiveOrchestrator.getArchivedTasks.and.resolveTo([parent, child]);

      await service.navigate(child.id, true);

      expect(router.navigate).toHaveBeenCalledOnceWith(['/project/p1/history'], {
        queryParams: { focusItem: child.id, dateStr: '2026-02-12' },
        replaceUrl: false,
      });
    });

    it('drops the query params first when the URL already focuses the task', async () => {
      router.url = '/project/p1/tasks?focusItem=h3&isInBacklog=true';
      const task = createTask({ id: 'h3', projectId: 'p1' });
      setNavigatedTask(task, [createProject('p1', [], ['h3'])]);

      expect(await service.navigate('h3')).toBeTrue();

      expect(router.navigate.calls.allArgs()).toEqual([
        [['/project/p1/tasks'], { replaceUrl: true }],
        [
          ['/project/p1/tasks'],
          { queryParams: { focusItem: 'h3', isInBacklog: true }, replaceUrl: true },
        ],
      ]);
    });

    it('stops when another navigation takes over while dropping the params', async () => {
      router.url = '/project/p1/tasks?focusItem=h4';
      const task = createTask({ id: 'h4', projectId: 'p1' });
      setNavigatedTask(task, [createProject('p1', ['h4'])]);
      router.navigate.and.resolveTo(false);

      expect(await service.navigate('h4')).toBeFalse();

      expect(router.navigate).toHaveBeenCalledTimes(1);
    });
  });

  it('heals an orphan before revealing it when already on the Inbox (same-context)', async () => {
    // Already on the Inbox, so navigate() takes the same-context branch — but the
    // heal must still fire first so the task is added to the Inbox list.
    router.url = `/project/${INBOX_PROJECT.id}/tasks`;
    const task = createTask({ id: 't6', projectId: '', tagIds: [] });
    setNavigatedTask(task);
    // A task that was in no list has no row yet.
    layoutService.focusTaskInViewIfPossible.and.returnValue(null);

    await service.navigate('t6');

    expect(taskService.update).toHaveBeenCalledWith('t6', {
      projectId: INBOX_PROJECT.id,
    });
    expect(taskService.update).toHaveBeenCalledBefore(router.navigate);
    expect(router.navigate).toHaveBeenCalledOnceWith(
      [`/project/${INBOX_PROJECT.id}/tasks`],
      jasmine.objectContaining({
        queryParams: jasmine.objectContaining({ focusItem: 't6' }),
      }),
    );
  });

  it('repairs a task missing from its project list before navigating (#8780)', async () => {
    const task = createTask({
      id: 'unlisted-inbox-task',
      projectId: INBOX_PROJECT.id,
      tagIds: [],
      subTaskIds: ['child'],
    });
    const child = createTask({
      id: 'child',
      projectId: INBOX_PROJECT.id,
      parentId: task.id,
    });
    setStoreState([task, child], [createProject(INBOX_PROJECT.id)]);
    taskArchiveOrchestrator.getByIdFromEverywhere.and.resolveTo(task);

    await service.navigate('unlisted-inbox-task');

    // projectMoveSubTaskIds is deliberately OMITTED, not `[]`: omitting keeps
    // meta.entityIds unset (still a single-entity op) and leaves the synced move
    // footprint undefined so replaying clients derive the task family from their
    // own state. `[]` would mint a one-element "relocate the root alone"
    // footprint and strand `child` in the old project.
    const repairAction = TaskSharedActions.updateTask({
      task: {
        id: task.id,
        changes: { projectId: INBOX_PROJECT.id },
      },
    });
    expect(store.dispatch).toHaveBeenCalledWith(repairAction);
    expect(repairAction.meta.entityIds).toBeUndefined();
    expect(taskService.update).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(
      [`/project/${INBOX_PROJECT.id}/tasks`],
      jasmine.objectContaining({
        queryParams: jasmine.objectContaining({ focusItem: 'unlisted-inbox-task' }),
      }),
    );
  });

  it('does not repair a task that is listed in its project backlog', async () => {
    const task = createTask({ id: 'backlogged', projectId: 'p1', tagIds: [] });
    setNavigatedTask(task, [createProject('p1', [], ['backlogged'])]);

    await service.navigate('backlogged');

    expectNoStateChange();
    expect(router.navigate).toHaveBeenCalledWith(
      ['/project/p1/tasks'],
      jasmine.objectContaining({
        queryParams: jasmine.objectContaining({ isInBacklog: true }),
      }),
    );
  });

  it('does not repair an archive-only task that is absent from the live store', async () => {
    // Archived tasks are legitimately absent from project lists; the resolver
    // reads the LIVE entity, so it must not mistake that for a broken shape.
    const archived = createTask({ id: 'archived-task', projectId: 'p1', tagIds: [] });
    setStoreState([], [createProject('p1', [])]);
    taskArchiveOrchestrator.getByIdFromEverywhere.and.resolveTo(archived);

    await service.navigate('archived-task');

    expectNoStateChange();
    expect(router.navigate).toHaveBeenCalledWith(
      ['/project/p1/tasks'],
      jasmine.anything(),
    );
  });

  it('repairs a dangling project reference into the Inbox before navigating (#8780)', async () => {
    const task = createTask({
      id: 'dangling-task',
      projectId: 'deleted-project',
      tagIds: [],
    });
    setNavigatedTask(task);

    await service.navigate('dangling-task');

    expect(taskService.update).toHaveBeenCalledWith('dangling-task', {
      projectId: INBOX_PROJECT.id,
    });
    expect(router.navigate).toHaveBeenCalledWith(
      [`/project/${INBOX_PROJECT.id}/tasks`],
      jasmine.anything(),
    );
  });

  // Asserts the param only; e2e/tests/navigation/navigate-to-hidden-task.spec.ts
  // covers the backlog actually opening. (#8780)
  it('sends isInBacklog when navigating to a subtask whose parent is in the backlog', async () => {
    const parent = createTask({
      id: 'backlog-parent',
      projectId: 'p1',
      subTaskIds: ['backlog-child'],
    });
    const child = createTask({
      id: 'backlog-child',
      parentId: parent.id,
      projectId: parent.projectId,
    });
    setStoreState([parent, child], [createProject('p1', [], [parent.id])]);
    taskArchiveOrchestrator.getByIdFromEverywhere.and.callFake((id: string) =>
      Promise.resolve(id === child.id ? child : parent),
    );

    await service.navigate(child.id);

    expectNoStateChange();
    expect(router.navigate).toHaveBeenCalledWith(
      ['/project/p1/tasks'],
      jasmine.objectContaining({
        queryParams: jasmine.objectContaining({
          focusItem: child.id,
          isInBacklog: true,
        }),
      }),
    );
  });

  it('does NOT repair an orphaned subtask whose parent cannot be loaded', async () => {
    // The subtask itself resolves; its parent lookup returns undefined, so the
    // context task stays the subtask. It routes to the Inbox but must NOT be
    // repaired as a top-level task (which would corrupt the parent/child link).
    const sub = createTask({
      id: 'sub-1',
      parentId: 'missing-parent',
      projectId: '',
      tagIds: [],
    });
    setStoreState([sub], [INBOX_PROJECT]);
    taskArchiveOrchestrator.getByIdFromEverywhere.and.callFake((id: string) =>
      Promise.resolve(id === 'sub-1' ? sub : (undefined as unknown as Task)),
    );

    await service.navigate('sub-1');

    expectNoStateChange();
    expect(router.navigate).toHaveBeenCalledWith(
      [`/project/${INBOX_PROJECT.id}/tasks`],
      jasmine.anything(),
    );
  });

  /**
   * The attention highlight is scoped to navigations the user asked for, i.e.
   * global search. Every other caller of `navigate()` — the tracked-task pill,
   * the "go to task" snack actions, issue creation and the calendar banner —
   * must keep the plain focus behavior. (#5476)
   */
  describe('search intent (#5476)', () => {
    it('carries isFromSearch into the route-change query params when set', async () => {
      const task = createTask({ id: 's1', projectId: 'p1', tagIds: [] });
      setNavigatedTask(task, [createProject('p1', ['s1'])]);

      await service.navigate('s1', false, { isFromSearch: true });

      expect(router.navigate).toHaveBeenCalledWith(
        ['/project/p1/tasks'],
        jasmine.objectContaining({
          queryParams: jasmine.objectContaining({ focusItem: 's1', isFromSearch: true }),
        }),
      );
    });

    it('omits isFromSearch for every other caller', async () => {
      const task = createTask({ id: 's2', projectId: 'p1', tagIds: [] });
      setNavigatedTask(task, [createProject('p1', ['s2'])]);

      await service.navigate('s2');

      const queryParams = (
        router.navigate.calls.mostRecent().args[1] as {
          queryParams: Record<string, unknown>;
        }
      ).queryParams;
      expect(queryParams.focusItem).toBe('s2');
      expect('isFromSearch' in queryParams).toBeFalse();
    });

    it('routes a search jump that starts in the task context, so the view can reveal the row', async () => {
      // Search opens over the current view; only the route change makes
      // WorkViewComponent open a closed backlog, section or done panel.
      router.url = '/project/p1/tasks';
      const task = createTask({ id: 's5', projectId: 'p1', tagIds: [] });
      setNavigatedTask(task, [createProject('p1', ['s5'])]);

      await service.navigate('s5', false, { isFromSearch: true });

      expect(router.navigate).toHaveBeenCalledWith(
        ['/project/p1/tasks'],
        jasmine.objectContaining({
          queryParams: jasmine.objectContaining({ focusItem: 's5', isFromSearch: true }),
        }),
      );
      expect(layoutService.focusTaskInViewIfPossible).not.toHaveBeenCalled();
    });

    it('highlights the row in place when the URL already focuses it', async () => {
      // The router ignores a navigation to the same URL, so a second search jump
      // to the same task would otherwise do nothing.
      router.url = '/project/p1/tasks?focusItem=s3&isFromSearch=true';
      const task = createTask({ id: 's3', projectId: 'p1', tagIds: [] });
      setNavigatedTask(task, [createProject('p1', ['s3'])]);
      const el = document.createElement('div');
      layoutService.focusTaskInViewIfPossible.and.returnValue(el);

      await service.navigate('s3', false, { isFromSearch: true });

      expect(router.navigate).not.toHaveBeenCalled();
      expect(layoutService.highlightTaskBriefly).toHaveBeenCalledOnceWith(el);
    });

    describe('current view', () => {
      const lastLocation = (): string =>
        (router.navigate.calls.mostRecent().args[0] as string[])[0];

      it('stays in the current tag when it lists the task', async () => {
        router.url = '/tag/t1/tasks';
        const task = createTask({ id: 'c1', projectId: 'p1', tagIds: ['t1'] });
        setNavigatedTask(task, [createProject('p1', ['c1'])]);

        await service.navigate('c1', false, { isFromSearch: true });

        expect(lastLocation()).toBe('/tag/t1/tasks');
      });

      it('stays in the current tag when the parent of a subtask carries it', async () => {
        router.url = '/tag/t1/tasks';
        const parent = createTask({
          id: 'c2p',
          projectId: 'p1',
          tagIds: ['t1'],
          subTaskIds: ['c2'],
        });
        const sub = createTask({
          id: 'c2',
          projectId: 'p1',
          parentId: 'c2p',
          tagIds: [],
        });
        setStoreState([parent, sub], [createProject('p1', ['c2p'])]);
        taskArchiveOrchestrator.getByIdFromEverywhere.and.callFake(async (id) =>
          id === 'c2p' ? parent : sub,
        );

        await service.navigate('c2', false, { isFromSearch: true });

        expect(lastLocation()).toBe('/tag/t1/tasks');
      });

      it('stays in the current project for a task due today', async () => {
        router.url = '/project/p1/tasks';
        const task = createTask({
          id: 'c3',
          projectId: 'p1',
          tagIds: [],
          dueDay: TODAY_STR,
        });
        setNavigatedTask(task, [createProject('p1', ['c3'])]);

        await service.navigate('c3', false, { isFromSearch: true });

        expect(lastLocation()).toBe('/project/p1/tasks');
      });

      it('goes to the task home when the current view does not list it', async () => {
        router.url = '/tag/t2/tasks';
        const task = createTask({ id: 'c4', projectId: 'p1', tagIds: ['t1'] });
        setNavigatedTask(task, [createProject('p1', ['c4'])]);

        await service.navigate('c4', false, { isFromSearch: true });

        expect(lastLocation()).toBe('/project/p1/tasks');
      });

      it('goes to the task home when the current project lost track of it', async () => {
        // The home target repairs the listing; staying would show nothing.
        router.url = '/project/p1/tasks';
        const task = createTask({ id: 'c5', projectId: 'p1', tagIds: [] });
        setNavigatedTask(task, [createProject('p1', [])]);

        await service.navigate('c5', false, { isFromSearch: true });

        expect(lastLocation()).toBe('/project/p1/tasks');
        expect(store.dispatch).toHaveBeenCalled();
      });

      it('keeps the task home for every other caller', async () => {
        router.url = '/tag/t1/tasks';
        const task = createTask({ id: 'c6', projectId: 'p1', tagIds: ['t1'] });
        setNavigatedTask(task, [createProject('p1', ['c6'])]);

        await service.navigate('c6');

        expect(lastLocation()).toBe('/project/p1/tasks');
      });
    });

    it('does not highlight a same-context jump from any other caller', async () => {
      router.url = '/project/p1/tasks';
      const task = createTask({ id: 's4', projectId: 'p1', tagIds: [] });
      setNavigatedTask(task, [createProject('p1', ['s4'])]);
      const el = document.createElement('div');
      layoutService.focusTaskInViewIfPossible.and.returnValue(el);

      await service.navigate('s4');

      expect(layoutService.focusTaskInViewIfPossible).toHaveBeenCalled();
      expect(layoutService.highlightTaskBriefly).not.toHaveBeenCalled();
    });
  });

  describe('collapsed parent (#8780)', () => {
    /**
     * A collapsed parent renders no row for its subtasks, so without expanding
     * it the reveal step polls for an element that can never appear and gives up
     * silently — the failure in the reporter's 2026-08-11 trace.
     */
    const setUpSubTask = (
      parentChanges: Partial<Task>,
      childChanges: Partial<Task> = {},
      currentTaskId: string | null = null,
    ): Task => {
      const parent = createTask({
        id: 'parent-1',
        projectId: 'p1',
        subTaskIds: ['child-1'],
        ...parentChanges,
      });
      const child = createTask({
        id: 'child-1',
        parentId: parent.id,
        projectId: parent.projectId,
        ...childChanges,
      });
      setStoreState([parent, child], [createProject('p1', [parent.id])], currentTaskId);
      taskArchiveOrchestrator.getByIdFromEverywhere.and.callFake((id: string) =>
        Promise.resolve(id === child.id ? child : parent),
      );
      return child;
    };

    it('expands a parent hiding ALL subtasks before navigating', async () => {
      const child = setUpSubTask({ _hideSubTasksMode: HideSubTasksMode.HideAll });

      await service.navigate(child.id);

      expect(taskService.showSubTasks).toHaveBeenCalledOnceWith('parent-1');
      expect(router.navigate).toHaveBeenCalledWith(
        ['/project/p1/tasks'],
        jasmine.objectContaining({
          queryParams: jasmine.objectContaining({ focusItem: child.id }),
        }),
      );
    });

    it('expands a parent hiding DONE subtasks when the target is done', async () => {
      const child = setUpSubTask(
        { _hideSubTasksMode: HideSubTasksMode.HideDone },
        { isDone: true },
      );

      await service.navigate(child.id);

      expect(taskService.showSubTasks).toHaveBeenCalledOnceWith('parent-1');
    });

    it('leaves a HideDone parent alone when the target is not done', async () => {
      // The row already renders, so expanding would emit a synced op for nothing.
      const child = setUpSubTask(
        { _hideSubTasksMode: HideSubTasksMode.HideDone },
        { isDone: false },
      );

      await service.navigate(child.id);

      expect(taskService.showSubTasks).not.toHaveBeenCalled();
    });

    it('leaves a HideAll parent alone when the target is the TRACKED task', async () => {
      // filterDoneTasks exempts the tracked task from HideAll, so its row is
      // already on screen. The tracked-task pill navigates to exactly this task,
      // so without the guard every pill click would emit a synced op and destroy
      // the user's collapse state on every device.
      const child = setUpSubTask(
        { _hideSubTasksMode: HideSubTasksMode.HideAll },
        {},
        'child-1',
      );

      await service.navigate(child.id);

      expect(taskService.showSubTasks).not.toHaveBeenCalled();
    });

    it('still expands for a NON-tracked sibling under a HideAll parent', async () => {
      const child = setUpSubTask(
        { _hideSubTasksMode: HideSubTasksMode.HideAll },
        {},
        'some-other-task',
      );

      await service.navigate(child.id);

      expect(taskService.showSubTasks).toHaveBeenCalledOnceWith('parent-1');
    });

    it('expands for an out-of-enum hide mode, which the template still hides', async () => {
      // The template binds `isHideAll="!!t._hideSubTasksMode"`, so ANY truthy
      // value hides the subtask. A strict `=== HideAll` check would miss legacy
      // or corrupt values and leave the reveal failing exactly as it did before.
      const child = setUpSubTask({
        _hideSubTasksMode: 99 as unknown as HideSubTasksMode,
      });

      await service.navigate(child.id);

      expect(taskService.showSubTasks).toHaveBeenCalledWith('parent-1');
    });

    it('expands the parent when starting in the task context too', async () => {
      // The row renders only after the expansion, so the route change reveals it.
      layoutService.focusTaskInViewIfPossible.and.returnValue(null);
      router.url = '/project/p1/tasks';
      const child = setUpSubTask({ _hideSubTasksMode: HideSubTasksMode.HideAll });

      await service.navigate(child.id);

      expect(taskService.showSubTasks).toHaveBeenCalledWith('parent-1');
      expect(router.navigate).toHaveBeenCalledTimes(1);
    });

    it('leaves an already expanded parent alone', async () => {
      const child = setUpSubTask({ _hideSubTasksMode: undefined });

      await service.navigate(child.id);

      expectNoStateChange();
    });

    it('does not touch live task UI state when navigating into the archive', async () => {
      const child = setUpSubTask({ _hideSubTasksMode: HideSubTasksMode.HideAll });
      taskArchiveOrchestrator.getArchivedTasks.and.resolveTo([]);

      await service.navigate(child.id, true);

      expect(taskService.showSubTasks).not.toHaveBeenCalled();
    });
  });

  describe('nested subtask (display-only third level)', () => {
    // R stores [M, G]; G shows under M (`nestedUnderId`).
    const setUpNested = (
      changes: { r?: Partial<Task>; m?: Partial<Task>; g?: Partial<Task> },
      currentTaskId: string | null = null,
    ): Task => {
      const r = createTask({
        id: 'R',
        projectId: 'p1',
        subTaskIds: ['M', 'G'],
        ...changes.r,
      });
      const m = createTask({ id: 'M', parentId: 'R', projectId: 'p1', ...changes.m });
      const g = createTask({
        id: 'G',
        parentId: 'R',
        projectId: 'p1',
        nestedUnderId: 'M',
        ...changes.g,
      });
      setStoreState([r, m, g], [createProject('p1', ['R'])], currentTaskId);
      taskArchiveOrchestrator.getByIdFromEverywhere.and.resolveTo(g);
      return g;
    };

    it('expands the parent, then the middle task', async () => {
      const g = setUpNested({
        r: { _hideSubTasksMode: HideSubTasksMode.HideAll },
        m: { _hideSubTasksMode: HideSubTasksMode.HideAll },
      });

      await service.navigate(g.id);

      expect(taskService.showSubTasks.calls.allArgs()).toEqual([['R'], ['M']]);
    });

    it('expands only the middle task when it hides the done target', async () => {
      const g = setUpNested({
        m: { _hideSubTasksMode: HideSubTasksMode.HideDone },
        g: { isDone: true },
      });

      await service.navigate(g.id);

      expect(taskService.showSubTasks).toHaveBeenCalledOnceWith('M');
    });

    it('leaves a HideDone parent alone when the done middle task has an open child', async () => {
      const g = setUpNested({
        r: { _hideSubTasksMode: HideSubTasksMode.HideDone },
        m: { isDone: true },
      });

      await service.navigate(g.id);

      expect(taskService.showSubTasks).not.toHaveBeenCalled();
    });

    it('leaves both alone for the tracked target, shown flat in a collapsed parent', async () => {
      const g = setUpNested(
        {
          r: { _hideSubTasksMode: HideSubTasksMode.HideAll },
          m: { _hideSubTasksMode: HideSubTasksMode.HideAll },
        },
        'G',
      );

      await service.navigate(g.id);

      expect(taskService.showSubTasks).not.toHaveBeenCalled();
    });
  });
});
