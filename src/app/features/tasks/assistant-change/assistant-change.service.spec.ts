import { TestBed } from '@angular/core/testing';
import { Action, provideStore, Store } from '@ngrx/store';
import { ASSISTANT_CHANGES_PER_DAY } from '../../../../../electron/shared-with-frontend/assistant-access.model';
import { DateService } from '../../../core/date/date.service';
import { LS } from '../../../core/persistence/storage-keys.const';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { OperationCaptureService } from '../../../op-log/capture/operation-capture.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { appStateFeature } from '../../../root-store/app-state/app-state.reducer';
import { createCombinedTaskSharedMetaReducer } from '../../../root-store/meta/task-shared-meta-reducers/test-helpers';
import {
  createMockProject,
  createMockTag,
  createMockTask,
} from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { GlobalConfigService } from '../../config/global-config.service';
import { CONFIG_FEATURE_NAME } from '../../config/store/global-config.reducer';
import { IssueProvider } from '../../issue/issue.model';
import { issueProvidersFeature } from '../../issue/store/issue-provider.reducer';
import { PlannerActions } from '../../planner/store/planner.actions';
import { plannerFeature } from '../../planner/store/planner.reducer';
import {
  PROJECT_FEATURE_NAME,
  projectReducer,
} from '../../project/store/project.reducer';
import { TAG_FEATURE_NAME, tagReducer } from '../../tag/store/tag.reducer';
import { taskReducer } from '../store/task.reducer';
import { Task } from '../task.model';
import { TaskService } from '../task.service';
import { AssistantChange, parseAssistantChange } from './assistant-change.model';
import { AssistantChangeService } from './assistant-change.service';

const NOW = new Date(2026, 11, 27, 10, 0);
const TODAY = '2026-12-27';
const TOMORROW = '2026-12-28';
const at = (day: number, hours: number, minutes = 0): number =>
  new Date(2026, 11, day, hours, minutes).getTime();

const toState = <T extends { id: string }>(
  items: T[],
): { ids: string[]; entities: Record<string, T> } => ({
  ids: items.map(({ id }) => id),
  entities: Object.fromEntries(items.map((item) => [item.id, item])),
});

describe('AssistantChangeService', () => {
  let service: AssistantChangeService;
  let store: Store;
  let dispatched: Action[];
  let hydrationState: jasmine.SpyObj<HydrationStateService>;
  let operationCapture: jasmine.SpyObj<OperationCaptureService>;
  let writeFlush: jasmine.SpyObj<OperationWriteFlushService>;

  // The real reducers, so a change is judged by what it did to the state.
  const setup = (
    tasks: Partial<Task>[],
    opts: {
      providers?: object[];
      currentTaskId?: string;
      isAutoMarkParentAsDone?: boolean;
    } = {},
  ): void => {
    hydrationState = jasmine.createSpyObj('HydrationStateService', [
      'isApplyingRemoteOps',
    ]);
    hydrationState.isApplyingRemoteOps.and.returnValue(false);
    operationCapture = jasmine.createSpyObj('OperationCaptureService', [
      'hasUnrecoveredPersistFailure',
    ]);
    operationCapture.hasUnrecoveredPersistFailure.and.returnValue(false);
    writeFlush = jasmine.createSpyObj('OperationWriteFlushService', [
      'flushPendingWrites',
    ]);
    writeFlush.flushPendingWrites.and.resolveTo();

    const all = tasks.map((task) => createMockTask({ tagIds: [], ...task }));
    const config = {
      ...DEFAULT_GLOBAL_CONFIG,
      tasks: {
        ...DEFAULT_GLOBAL_CONFIG.tasks,
        isAutoMarkParentAsDone: !!opts.isAutoMarkParentAsDone,
      },
    };
    const state = {
      tasks: {
        ...toState(all),
        currentTaskId: opts.currentTaskId ?? null,
        selectedTaskId: null,
        taskDetailTargetPanel: null,
        lastCurrentTaskId: null,
        isDataLoaded: true,
      },
      [PROJECT_FEATURE_NAME]: toState([
        createMockProject({ taskIds: all.filter((t) => !t.parentId).map((t) => t.id) }),
        createMockProject({ id: 'project2', title: 'Two' }),
        createMockProject({ id: 'old', title: 'Old', isArchived: true }),
      ]),
      [TAG_FEATURE_NAME]: toState([
        createMockTag(),
        createMockTag({ id: 'tag2' }),
        createMockTag({ id: 'TODAY', taskIds: [] }),
      ]),
      [plannerFeature.name]: { days: {}, addPlannedTasksDialogLastShown: undefined },
      [appStateFeature.name]: { todayStr: TODAY, startOfNextDayDiffMs: 0 },
      [issueProvidersFeature.name]: toState((opts.providers ?? []) as IssueProvider[]),
      [CONFIG_FEATURE_NAME]: config,
    };
    TestBed.configureTestingModule({
      providers: [
        provideStore(
          {
            tasks: taskReducer,
            [PROJECT_FEATURE_NAME]: projectReducer,
            [TAG_FEATURE_NAME]: tagReducer,
            [plannerFeature.name]: plannerFeature.reducer,
            [appStateFeature.name]: appStateFeature.reducer,
            [issueProvidersFeature.name]: issueProvidersFeature.reducer,
            [CONFIG_FEATURE_NAME]: (s = config) => s,
          },
          {
            initialState: state as never,
            metaReducers: [createCombinedTaskSharedMetaReducer],
          },
        ),
        {
          provide: TaskService,
          // TaskService's own one-liners, without its many dependencies.
          useFactory: () => {
            const update = (
              id: string,
              changes: Partial<Task>,
              isIgnore?: boolean,
            ): void =>
              store.dispatch(
                TaskSharedActions.updateTask({
                  task: { id, changes },
                  ...(isIgnore && { isIgnoreShortSyntax: true }),
                }),
              );
            return {
              update,
              updateTags: ({ id }: Task, tagIds: string[]) => update(id, { tagIds }),
              setDone: (id: string) => update(id, { isDone: true }),
              setUnDone: (id: string) => update(id, { isDone: false }),
              moveToProject: (task: never, targetProjectId: string) =>
                store.dispatch(
                  TaskSharedActions.moveToOtherProject({ task, targetProjectId }),
                ),
            };
          },
        },
        { provide: GlobalConfigService, useValue: { cfg: () => config } },
        { provide: HydrationStateService, useValue: hydrationState },
        { provide: OperationCaptureService, useValue: operationCapture },
        { provide: OperationWriteFlushService, useValue: writeFlush },
        {
          provide: DateService,
          useValue: {
            todayStr: () => TODAY,
            isToday: (ts: number) => ts >= at(27, 0) && ts < at(28, 0),
            getStartOfNextDayDiffMs: () => 0,
          },
        },
      ],
    });
    store = TestBed.inject(Store);
    service = TestBed.inject(AssistantChangeService);
    dispatched = [];
    const dispatch = store.dispatch.bind(store) as (action: Action) => void;
    spyOn(store, 'dispatch').and.callFake(((action: Action) => {
      dispatched.push(action);
      dispatch(action);
    }) as never);
  };

  const getTask = (id: string): Task =>
    store.selectSignal((s: object) => (s as { tasks: { entities: object } }).tasks)()
      .entities[id as never];
  const types = (): string[] => dispatched.map(({ type }) => type);
  const change = async (c: AssistantChange): Promise<string | string[]> => {
    const result = await service.change(c);
    return result.status === 'ok' ? result.changed : result.status;
  };

  beforeEach(() => {
    localStorage.removeItem(LS.ASSISTANT_CHANGES);
    jasmine.clock().install();
    jasmine.clock().mockDate(NOW);
  });
  afterEach(() => {
    jasmine.clock().uninstall();
    localStorage.removeItem(LS.ASSISTANT_CHANGES);
  });

  describe('changes', () => {
    it('renames literally and estimates', async () => {
      setup([{ id: 'a' }]);
      const input = { id: 'a', title: ' Call #tag1 @tomorrow ', estimateMinutes: 30 };
      expect(await change(input)).toEqual(['title', 'estimateMinutes']);
      expect(dispatched[0]).toEqual(
        TaskSharedActions.updateTask({
          task: { id: 'a', changes: { title: 'Call #tag1 @tomorrow' } },
          isIgnoreShortSyntax: true,
        }),
      );
      expect(getTask('a').timeEstimate).toBe(1800000);
    });

    it('adds and removes tags and keeps the others', async () => {
      setup([{ id: 'a', tagIds: ['tag1'] }]);
      expect(await change({ id: 'a', addTagIds: ['tag2'] })).toEqual(['tags']);
      expect(getTask('a').tagIds).toEqual(['tag1', 'tag2']);
      expect(await change({ id: 'a', removeTagIds: ['tag1'] })).toEqual(['tags']);
      expect(getTask('a').tagIds).toEqual(['tag2']);
    });

    it('moves a task with its subtasks to another project', async () => {
      setup([
        { id: 'a', subTaskIds: ['s'] },
        { id: 's', parentId: 'a' },
      ]);
      expect(await change({ id: 'a', projectId: 'project2' })).toEqual(['projectId']);
      expect(getTask('a').projectId).toBe('project2');
      expect(getTask('s').projectId).toBe('project2');
    });

    it('plans for a day, for today, at a time, and removes the plan', async () => {
      setup([{ id: 'a' }]);
      expect(await change({ id: 'a', dueDate: TOMORROW })).toEqual(['dueDate']);
      expect(getTask('a').dueDay).toBe(TOMORROW);
      expect(await change({ id: 'a', dueDate: TODAY })).toEqual(['dueDate']);
      expect(getTask('a').dueDay).toBe(TODAY);
      const timed = { id: 'a', dueDate: TOMORROW, dueTime: '15:00' };
      expect(await change(timed)).toEqual(['dueDate', 'dueTime']);
      expect(getTask('a').dueWithTime).toBe(at(28, 15));
      await change({ id: 'a', dueDate: null });
      expect(getTask('a').dueWithTime).toBeFalsy();
      expect(getTask('a').dueDay).toBeFalsy();
      expect(types()).toEqual([
        PlannerActions.planTaskForDay.type,
        TaskSharedActions.planTasksForToday.type,
        TaskSharedActions.scheduleTaskWithTime.type,
        TaskSharedActions.unscheduleTask.type,
      ]);
    });

    it('keeps the time and the reminder choice of a timed task', async () => {
      setup([{ id: 'a', dueWithTime: at(26, 9) }]);
      await change({ id: 'a', dueDate: TOMORROW });
      expect(getTask('a').dueWithTime).toBe(at(28, 9));

      TestBed.resetTestingModule();
      setup([{ id: 'a', dueWithTime: at(28, 9) }]);
      const later = { id: 'a', dueDate: TOMORROW, dueTime: '10:00' };
      expect(await change(later)).toEqual(['dueTime']);
      expect(getTask('a').remindAt).toBeFalsy();
    });

    it('finishes and reopens', async () => {
      setup([{ id: 'a' }]);
      expect(await change({ id: 'a', isDone: true })).toEqual(['isDone']);
      expect(getTask('a').isDone).toBe(true);
      expect(await change({ id: 'a', isDone: false })).toEqual(['isDone']);
      expect(getTask('a').isDone).toBe(false);
    });

    it('carries the changes of earlier steps in later actions', async () => {
      setup([{ id: 'a' }]);
      await change({ id: 'a', title: 'New', projectId: 'project2', dueDate: TOMORROW });
      expect(getTask('a')).toEqual(
        jasmine.objectContaining({
          title: 'New',
          projectId: 'project2',
          dueDay: TOMORROW,
        }),
      );
      expect((dispatched[2] as unknown as { task: Task }).task.projectId).toBe(
        'project2',
      );
    });

    it('dispatches and counts nothing when all is as asked already', async () => {
      setup([{ id: 'a', title: 'T', isDone: true, dueWithTime: at(28, 9) }]);
      const input = { id: 'a', title: 'T', isDone: true, dueDate: TOMORROW };
      expect(await change(input)).toEqual([]);
      expect(await change({ ...input, dueTime: '09:00' })).toEqual([]);
      expect(dispatched).toEqual([]);
      expect(localStorage.getItem(LS.ASSISTANT_CHANGES)).toBeNull();
    });

    it('does not report a subtask as planned that shows in Today with its parent', async () => {
      setup([
        { id: 'a', subTaskIds: ['s'], dueDay: TODAY },
        { id: 's', parentId: 'a', dueDay: '2026-12-26' },
      ]);
      const result = { status: 'ok' as const, changed: [], notChanged: ['dueDate'] };
      expect(await service.change({ id: 's', dueDate: TODAY })).toEqual(result);
    });
  });

  describe('refusals', () => {
    const expectRefused = async (c: AssistantChange, status: string): Promise<void> => {
      expect(await change(c)).toBe(status);
      expect(dispatched).toEqual([]);
    };
    const EVERY_CHANGE: AssistantChange[] = [
      { id: 'a', title: 'x' },
      { id: 'a', dueDate: TOMORROW },
      { id: 'a', dueDate: null },
      { id: 'a', estimateMinutes: 5 },
      { id: 'a', addTagIds: ['tag1'] },
      { id: 'a', projectId: 'project2' },
      { id: 'a', isDone: true },
    ];
    const calendar = (pluginConfig: object): object[] => [
      { id: 'c', isEnabled: true, issueProviderKey: 'plugin:cal', pluginConfig },
    ];

    it('any change of a task linked to an issue', async () => {
      setup([{ id: 'a', issueId: '1', dueDay: TODAY }]);
      for (const c of EVERY_CHANGE) await expectRefused(c, 'TASK_LINKED');
    });

    it('any change of a task with a calendar event', async () => {
      setup([{ id: 'a', dueWithTime: at(27, 12) }], {
        providers: calendar({ isAutoTimeBlock: true }),
      });
      for (const c of EVERY_CHANGE) await expectRefused(c, 'TASK_IN_CALENDAR');
    });

    it('a time, or with all-day events a day, that would add a calendar event', async () => {
      setup([{ id: 'a' }], { providers: calendar({ isAutoTimeBlock: true }) });
      await expectRefused(
        { id: 'a', dueDate: TOMORROW, dueTime: '10:00' },
        'TASK_IN_CALENDAR',
      );
      expect(await change({ id: 'a', dueDate: TOMORROW })).toEqual(['dueDate']);

      TestBed.resetTestingModule();
      const pluginConfig = { isAutoTimeBlock: true, isAutoTimeBlockAllDay: true };
      setup([{ id: 'a' }], { providers: calendar(pluginConfig) });
      await expectRefused({ id: 'a', dueDate: TOMORROW }, 'TASK_IN_CALENDAR');
      expect(await change({ id: 'a', title: 'x' })).toEqual(['title']);
    });

    it('a new title for the tracked task when sessions go to a calendar', async () => {
      setup([{ id: 'a' }, { id: 'b' }], {
        providers: calendar({ isLogWorkSessions: true }),
        currentTaskId: 'a',
      });
      await expectRefused({ id: 'a', title: 'x' }, 'TASK_IN_CALENDAR');
      expect(await change({ id: 'b', title: 'x' })).toEqual(['title']);
    });

    // Its title could end up as the prefilled comment of the issue's worklog.
    it('a new title, estimate or done state for a subtask of a linked task', async () => {
      setup([
        { id: 'a', issueId: '1', subTaskIds: ['s1', 's2'] },
        { id: 's1', parentId: 'a' },
        { id: 's2', parentId: 'a' },
      ]);
      await expectRefused({ id: 's1', title: 'x' }, 'TASK_LINKED');
      await expectRefused({ id: 's1', estimateMinutes: 5 }, 'TASK_LINKED');
      await expectRefused({ id: 's1', isDone: true }, 'TASK_LINKED');
      const harmless = { id: 's1', dueDate: TOMORROW, addTagIds: ['tag1'] };
      expect(await change(harmless)).toEqual(['tags', 'dueDate']);
    });

    it('finishing the subtask that finishes a parent with a calendar event', async () => {
      const tasks = [
        { id: 'a', dueWithTime: at(27, 12), subTaskIds: ['s1', 's2'] },
        { id: 's1', parentId: 'a' },
        { id: 's2', parentId: 'a' },
      ];
      const providers = calendar({ isAutoTimeBlock: true });
      setup(tasks, { isAutoMarkParentAsDone: true, providers });
      expect(await change({ id: 's1', isDone: true })).toEqual(['isDone']);
      dispatched = [];
      await expectRefused({ id: 's2', isDone: true }, 'TASK_IN_CALENDAR');
    });

    it('moving a linked subtask along with its parent', async () => {
      setup([
        { id: 'a', subTaskIds: ['s'] },
        { id: 's', parentId: 'a', issueId: '1' },
      ]);
      await expectRefused({ id: 'a', projectId: 'project2' }, 'TASK_LINKED');
    });

    it('a move the app would ask about or cannot do', async () => {
      setup(
        [
          { id: 'a', subTaskIds: ['s'] },
          { id: 's', parentId: 'a' },
          { id: 'r', repeatCfgId: 'cfg' },
        ],
        {
          providers: [
            {
              id: 'p',
              isEnabled: true,
              issueProviderKey: 'PLAINSPACE',
              defaultProjectId: 'project2',
            },
          ],
        },
      );
      await expectRefused({ id: 'a', projectId: 'project2' }, 'PROJECT_SHARED');
      await expectRefused({ id: 's', projectId: 'project2' }, 'IS_SUBTASK');
      await expectRefused({ id: 'r', projectId: 'project2' }, 'IS_REPEATING');
      await expectRefused({ id: 'a', projectId: 'old' }, 'PROJECT_NOT_FOUND');
      await expectRefused({ id: 'a', projectId: 'constructor' }, 'PROJECT_NOT_FOUND');
    });

    // Its issue may just be created, with the title the task has by then.
    [
      { issueProviderKey: 'PLAINSPACE' },
      { issueProviderKey: 'GITHUB', pluginConfig: { isAutoCreateIssues: true } },
    ].forEach((provider) => {
      it(`renaming or moving where ${provider.issueProviderKey} gets new tasks`, async () => {
        const bound = { id: 'p', isEnabled: true, defaultProjectId: 'project1' };
        setup([{ id: 'a' }, { id: 'b', projectId: 'project2' }], {
          providers: [{ ...bound, ...provider }],
        });
        await expectRefused({ id: 'a', title: 'x' }, 'PROJECT_SHARED');
        await expectRefused({ id: 'a', projectId: 'project2' }, 'PROJECT_SHARED');
        await expectRefused({ id: 'b', projectId: 'project1' }, 'PROJECT_SHARED');
        expect(await change({ id: 'a', dueDate: TOMORROW })).toEqual(['dueDate']);
      });
    });

    it('tasks and tags that are not there, all or nothing', async () => {
      setup([{ id: 'a' }, { id: 'hidden', projectId: 'old' }]);
      await expectRefused({ id: 'constructor', title: 'x' }, 'TASK_NOT_FOUND');
      await expectRefused({ id: 'hidden', title: 'x' }, 'TASK_NOT_FOUND');
      await expectRefused({ id: 'a', title: 'x', addTagIds: ['no'] }, 'TAG_NOT_FOUND');
      await expectRefused({ id: 'a', addTagIds: ['TODAY'] }, 'TAG_NOT_FOUND');
      await expectRefused({ id: 'a', removeTagIds: ['TODAY'] }, 'TAG_NOT_FOUND');
    });

    it('an estimate for a task with subtasks', async () => {
      setup([
        { id: 'a', subTaskIds: ['s'] },
        { id: 's', parentId: 'a' },
      ]);
      await expectRefused({ id: 'a', estimateMinutes: 5 }, 'HAS_SUBTASKS');
    });

    it('a change while a sync is applied or saving is broken', async () => {
      setup([{ id: 'a' }]);
      hydrationState.isApplyingRemoteOps.and.returnValue(true);
      await expectRefused({ id: 'a', title: 'x' }, 'APP_BUSY');
      hydrationState.isApplyingRemoteOps.and.returnValue(false);
      operationCapture.hasUnrecoveredPersistFailure.and.returnValue(true);
      await expectRefused({ id: 'a', title: 'x' }, 'PERSIST_DEGRADED');
    });

    it('more than the daily number of changes, until the next day', async () => {
      setup([{ id: 'a' }]);
      for (let i = 0; i < ASSISTANT_CHANGES_PER_DAY; i++) {
        expect(await change({ id: 'a', title: `T${i}` })).toEqual(['title']);
      }
      dispatched = [];
      await expectRefused({ id: 'a', title: 'x' }, 'DAILY_LIMIT');
      const stored = { day: '2026-12-26', count: ASSISTANT_CHANGES_PER_DAY };
      localStorage.setItem(LS.ASSISTANT_CHANGES, JSON.stringify(stored));
      expect(await change({ id: 'a', title: 'x' })).toEqual(['title']);
    });
  });

  describe('unknown outcome', () => {
    it('when saving fails, is not confirmed, or the app throws half-way', async () => {
      setup([{ id: 'a' }]);
      writeFlush.flushPendingWrites.and.rejectWith(new Error('timeout'));
      expect(await change({ id: 'a', title: '1' })).toBe('OUTCOME_UNKNOWN');
      writeFlush.flushPendingWrites.and.resolveTo();
      operationCapture.hasUnrecoveredPersistFailure.and.returnValues(false, true);
      expect(await change({ id: 'a', title: '2' })).toBe('OUTCOME_UNKNOWN');
      (store.dispatch as jasmine.Spy).and.throwError('boom');
      expect(await change({ id: 'a', title: '3' })).toBe('OUTCOME_UNKNOWN');
    });
  });

  describe('parseAssistantChange', () => {
    it('accepts its fields and nothing else', () => {
      const valid = {
        id: 'a',
        title: 'x',
        dueDate: TODAY,
        dueTime: '09:30',
        estimateMinutes: 5,
        addTagIds: ['t'],
        removeTagIds: ['u'],
        projectId: 'p',
        isDone: true,
      };
      expect(parseAssistantChange(valid)).toEqual(valid);
      expect(parseAssistantChange({ id: 'a', dueDate: null })).toBeDefined();
      for (const bad of [
        null,
        [],
        { title: 'x' },
        { id: 'a', notes: '' },
        { id: 'a', issueId: '1' },
        { id: 'a', constructor: 'x' },
        { id: 'a', title: ' ' },
        { id: 'a', title: 'x'.repeat(501) },
        { id: 'a', dueDate: '2026-02-30' },
        { id: 'a', dueTime: '09:30' },
        { id: 'a', dueDate: null, dueTime: '09:30' },
        { id: 'a', estimateMinutes: 0 },
        { id: 'a', addTagIds: 't' },
        { id: 'a', isDone: 'yes' },
      ]) {
        expect(parseAssistantChange(bad))
          .withContext(JSON.stringify(bad))
          .toBeUndefined();
      }
    });
  });
});
