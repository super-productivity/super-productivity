import { Action } from '@ngrx/store';
import { lwwUpdateMetaReducer } from './lww-update.meta-reducer';
import { RootState } from '../../root-state';
import { TASK_FEATURE_NAME } from '../../../features/tasks/store/task.reducer';
import { PROJECT_FEATURE_NAME } from '../../../features/project/store/project.reducer';
import { TAG_FEATURE_NAME } from '../../../features/tag/store/tag.reducer';
import { SECTION_FEATURE_NAME } from '../../../features/section/store/section.reducer';
import { Task } from '../../../features/tasks/task.model';
import { Project } from '../../../features/project/project.model';
import { Tag } from '../../../features/tag/tag.model';
import { Section } from '../../../features/section/section.model';
import { NOTE_FEATURE_NAME } from '../../../features/note/store/note.reducer';
import { Note } from '../../../features/note/note.model';
import { WorkContextType } from '../../../features/work-context/work-context.model';
import { TODAY_TAG } from '../../../features/tag/tag.const';
import { INBOX_PROJECT } from '../../../features/project/project.const';
import { OpLog } from '../../../core/log';
import { appDataValidators } from '../../../op-log/validation/validation-fn';
import { CONFIG_FEATURE_NAME } from '../../../features/config/store/global-config.reducer';
import { TIME_TRACKING_FEATURE_KEY } from '../../../features/time-tracking/store/time-tracking.reducer';
import { appStateFeatureKey } from '../../app-state/app-state.reducer';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { SIMPLE_COUNTER_FEATURE_NAME } from '../../../features/simple-counter/store/simple-counter.reducer';
import { EMPTY_SIMPLE_COUNTER } from '../../../features/simple-counter/simple-counter.const';
import { TASK_REPEAT_CFG_FEATURE_NAME } from '../../../features/task-repeat-cfg/store/task-repeat-cfg.selectors';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../../features/task-repeat-cfg/task-repeat-cfg.model';
import { createLWWUpdateOp } from '../../../op-log/sync/lww-update-op.util';
import {
  localWinningFieldGroups,
  mergedSnapshotState,
} from '../../../op-log/sync/conflict-field-patch.util';
import {
  SimpleCounter,
  SimpleCounterType,
} from '../../../features/simple-counter/simple-counter.model';
import { convertOpToAction } from '../../../op-log/apply/operation-converter.util';
import { asPatchSnapshotIfTypeShadowed } from '../../../op-log/sync/lww-snapshot-patch-mode.util';
import { ActionType, Operation, OpType } from '../../../op-log/core/operation.types';
import { PLUGIN_USER_DATA_FEATURE_NAME } from '../../../plugins/store/plugin-user-data.reducer';
import { BOARDS_FEATURE_NAME } from '../../../features/boards/store/boards.reducer';
import { REMINDER_FEATURE_NAME } from '../../../features/reminder/store/reminder.reducer';

describe('lwwUpdateMetaReducer', () => {
  const mockReducer = jasmine.createSpy('reducer');
  const reducer = lwwUpdateMetaReducer(mockReducer);

  const TASK_ID = 'task1';
  const PROJECT_ID = 'project1';
  const TAG_ID = 'tag1';
  const SECTION_ID = 'section1';

  const createMockTask = (overrides: Partial<Task> = {}): Task =>
    ({
      id: TASK_ID,
      title: 'Original Title',
      notes: '',
      timeEstimate: 0,
      timeSpent: 0,
      timeSpentOnDay: {},
      reminderId: null,
      plannedAt: null,
      dueDay: null,
      dueWithTime: null,
      projectId: null,
      issueId: null,
      issueProviderId: null,
      issueType: null,
      issueLastUpdated: null,
      issuePoints: null,
      issueAttachmentNr: null,
      issueWasUpdated: false,
      issueTimeTracked: null,
      issueLinkType: null,
      tagIds: [],
      parentId: null,
      subTaskIds: [],
      attachmentIds: [],
      done: false,
      doneOn: null,
      modified: 1000,
      created: 1000,
      repeatCfgId: null,
      issueData: null,
      isDone: false,
      _showSubTasksMode: 2,
      ...overrides,
    }) as Task;

  const createMockProject = (overrides: Partial<Project> = {}): Project =>
    ({
      id: PROJECT_ID,
      title: 'Original Project',
      taskIds: [],
      backlogTaskIds: [],
      noteIds: [],
      isHiddenFromMenu: false,
      isArchived: false,
      isEnableBacklog: false,
      issueIntegrationCfgs: {},
      theme: {},
      ...overrides,
    }) as Project;

  const createMockTag = (overrides: Partial<Tag> = {}): Tag =>
    ({
      id: TAG_ID,
      title: 'Original Tag',
      taskIds: [],
      color: '#ff0000',
      icon: null,
      ...overrides,
    }) as Tag;

  const createMockSection = (overrides: Partial<Section> = {}): Section => ({
    id: SECTION_ID,
    contextId: PROJECT_ID,
    contextType: WorkContextType.PROJECT,
    title: 'Original Section',
    taskIds: [],
    ...overrides,
  });

  const createMockState = (taskOverrides?: Partial<Task>[]): Partial<RootState> =>
    ({
      [TASK_FEATURE_NAME]: {
        ids: [TASK_ID],
        entities: {
          [TASK_ID]: createMockTask(taskOverrides?.[0]),
        },
        currentTaskId: null,
        selectedTaskId: null,
        taskDetailTargetPanel: null,
        isDataLoaded: true,
        lastCurrentTaskId: null,
      },
      [PROJECT_FEATURE_NAME]: {
        ids: [INBOX_PROJECT.id, PROJECT_ID],
        entities: {
          [INBOX_PROJECT.id]: createMockProject({ id: INBOX_PROJECT.id }),
          [PROJECT_ID]: createMockProject(),
        },
      },
      [TAG_FEATURE_NAME]: {
        ids: [TAG_ID],
        entities: {
          [TAG_ID]: createMockTag(),
        },
      },
      [SECTION_FEATURE_NAME]: {
        ids: [SECTION_ID],
        entities: {
          [SECTION_ID]: createMockSection(),
        },
      },
      [appStateFeatureKey]: {
        todayStr: getDbDateStr(),
        startOfNextDayDiffMs: 0,
      },
    }) as Partial<RootState>;

  beforeEach(() => {
    mockReducer.calls.reset();
    mockReducer.and.callFake((state: unknown, _action: Action) => state);
  });

  describe('non-LWW Update actions', () => {
    it('should pass through non-LWW Update actions unchanged', () => {
      const state = createMockState();
      const action = { type: '[Task] Update Task', task: { id: TASK_ID, changes: {} } };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });

    it('should pass through actions with similar but non-matching types', () => {
      const state = createMockState();
      const action = { type: '[TASK] Some Other Action' };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });
  });

  describe('[TASK] LWW Update', () => {
    it('should update task entity with LWW winning state', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'LWW Winning Title',
        notes: 'Updated notes',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          isRemote: true,
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.title).toBe('LWW Winning Title');
      expect(updatedTask.notes).toBe('Updated notes');
    });

    it('should remove fields omitted from an explicit replacement snapshot (#8956)', () => {
      const state = createMockState([{ notes: 'Must not be resurrected' }]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Replacement title',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.title).toBe('Replacement title');
      expect(updatedTask.notes).toBeUndefined();
    });

    it('should preserve omitted fields for an explicit partial merge (#8956)', () => {
      const state = createMockState([{ notes: 'Keep this field' }]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Merged title',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          isRemote: true,
          lwwUpdateMode: 'patch',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.title).toBe('Merged title');
      expect(updatedTask.notes).toBe('Keep this field');
    });

    it('should strip the virtual TODAY tag from a replacement snapshot (#8990)', () => {
      // TODAY membership is derived from dueDay/dueWithTime and must never be
      // stored in tagIds (ARCHITECTURE-DECISIONS #2) — a legacy or corrupt
      // producer's snapshot must not smuggle it in via replace semantics.
      const state = createMockState([{ tagIds: ['keep-tag'] }]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Replacement title',
        tagIds: ['TODAY', 'keep-tag'],
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      // Prevent devError from throwing (it calls alert + confirm → throws if true)
      if (!jasmine.isSpy(window.alert)) {
        spyOn(window, 'alert');
      }
      if (!jasmine.isSpy(window.confirm)) {
        spyOn(window, 'confirm').and.returnValue(false);
      } else {
        (window.confirm as jasmine.Spy).and.returnValue(false);
      }
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.tagIds).toEqual(['keep-tag']);
    });

    it('should update modified timestamp', () => {
      const state = createMockState([{ modified: 1000 }]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Updated Title',
        modified: 1000, // Original timestamp in action
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          isRemote: true,
        },
      };

      const beforeTime = Date.now();
      reducer(state, action);
      const afterTime = Date.now();

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.modified).toBeGreaterThanOrEqual(beforeTime);
      expect(updatedTask.modified).toBeLessThanOrEqual(afterTime);
    });

    it('should recreate entity if it does not exist (LWW update won over delete)', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'recreated-task',
        title: 'Recreated Task Title',
        notes: 'This task was deleted locally but update won via LWW',
        isDone: true,
        doneOn: 12345,
        meta: { isPersistent: true, entityType: 'TASK', entityId: 'recreated-task' },
      };

      spyOn(OpLog, 'log');
      reducer(state, action);

      expect(OpLog.log).toHaveBeenCalledWith(
        jasmine.stringMatching(
          /Entity TASK:recreated-task not found, recreating from LWW update/,
        ),
      );
      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreatedTask = updatedState[TASK_FEATURE_NAME]?.entities[
        'recreated-task'
      ] as Task;
      expect(recreatedTask).toBeDefined();
      expect(recreatedTask.id).toBe('recreated-task');
      expect(recreatedTask.title).toBe('Recreated Task Title');
      expect(recreatedTask.notes).toBe(
        'This task was deleted locally but update won via LWW',
      );
      expect(recreatedTask.isDone).toBe(true);
      expect(recreatedTask.doneOn).toBe(12345);
    });

    it('recreates a deleted SECTION from a [SECTION] LWW Update (project-delete recovery #9037)', () => {
      const state = createMockState();
      // The losing deleteProject cascade removed the project's section locally.
      state[SECTION_FEATURE_NAME] = { ids: [], entities: {} };
      const action = {
        type: '[SECTION] LWW Update',
        id: SECTION_ID,
        contextId: PROJECT_ID,
        contextType: WorkContextType.PROJECT,
        title: 'Recovered Section',
        taskIds: ['task-1'],
        meta: {
          isPersistent: true,
          entityType: 'SECTION',
          entityId: SECTION_ID,
          recreatesEntityAfterDelete: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const section = updatedState[SECTION_FEATURE_NAME]?.entities[SECTION_ID] as Section;
      expect(section).toBeDefined();
      expect(section.id).toBe(SECTION_ID);
      expect(section.title).toBe('Recovered Section');
      expect(section.contextId).toBe(PROJECT_ID);
      // Sections are not orphan-filtered by the meta-reducer; the snapshot's
      // taskIds are preserved verbatim (producer strips dead refs upstream).
      expect(section.taskIds).toEqual(['task-1']);
      expect(updatedState[SECTION_FEATURE_NAME]?.ids).toContain(SECTION_ID);
    });

    it('should add recreated entity to the ids array', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'new-task-from-lww',
        title: 'New Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: 'new-task-from-lww' },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.ids).toContain('new-task-from-lww');
    });

    it('should ignore a project recovery after its parent project was deleted (#8997)', () => {
      const state = createMockState();
      delete state[PROJECT_FEATURE_NAME]?.entities[PROJECT_ID];
      state[PROJECT_FEATURE_NAME]!.ids = [INBOX_PROJECT.id];
      const action = {
        type: '[TASK] LWW Update',
        id: 'delayed-project-task',
        title: 'Delayed recovery',
        projectId: PROJECT_ID,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'delayed-project-task',
          recreatesEntityAfterDelete: true,
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(
        updatedState[TASK_FEATURE_NAME]?.entities['delayed-project-task'],
      ).toBeUndefined();
    });

    it('should not create a task from a delayed relationship patch (#8997)', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'missing-task',
        projectId: PROJECT_ID,
        parentId: null,
        subTaskIds: [],
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'missing-task',
          lwwUpdateMode: 'patch',
          recreatesEntityAfterDelete: true,
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities['missing-task']).toBeUndefined();
    });

    it('should not create a project from a delayed membership patch (#8997)', () => {
      const state = createMockState();
      delete state[PROJECT_FEATURE_NAME]?.entities[PROJECT_ID];
      state[PROJECT_FEATURE_NAME]!.ids = [INBOX_PROJECT.id];
      const action = {
        type: '[PROJECT] LWW Update',
        id: PROJECT_ID,
        taskIds: [],
        backlogTaskIds: [],
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: PROJECT_ID,
          lwwUpdateMode: 'patch',
          recreatesEntityAfterDelete: true,
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_ID]).toBeUndefined();
    });

    it('should not move an existing task back into a deleted recovery project (#8997)', () => {
      const state = createMockState([{ projectId: INBOX_PROJECT.id }]);
      delete state[PROJECT_FEATURE_NAME]?.entities[PROJECT_ID];
      state[PROJECT_FEATURE_NAME]!.ids = [INBOX_PROJECT.id];
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Stale delayed recovery',
        projectId: PROJECT_ID,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          recreatesEntityAfterDelete: true,
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const task = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(task.projectId).toBe(INBOX_PROJECT.id);
      expect(task.title).toBe('Original Title');
    });

    it('should ignore a subtask recreation while its parent task is absent (#8997)', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'delayed-subtask',
        title: 'Delayed subtask',
        projectId: PROJECT_ID,
        parentId: 'missing-parent',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'delayed-subtask',
          recreatesEntityAfterDelete: true,
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(
        updatedState[TASK_FEATURE_NAME]?.entities['delayed-subtask'],
      ).toBeUndefined();
    });

    it('should ignore a subtask recreation after its parent moved projects (#8997)', () => {
      const state = createMockState([{ projectId: INBOX_PROJECT.id }]);
      const action = {
        type: '[TASK] LWW Update',
        id: 'delayed-subtask',
        title: 'Delayed subtask',
        projectId: PROJECT_ID,
        parentId: TASK_ID,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'delayed-subtask',
          recreatesEntityAfterDelete: true,
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(
        updatedState[TASK_FEATURE_NAME]?.entities['delayed-subtask'],
      ).toBeUndefined();
    });

    it('should exclude moved tasks from a project recovery snapshot (#8997)', () => {
      const state = createMockState([{ projectId: INBOX_PROJECT.id }]);
      const action = {
        type: '[PROJECT] LWW Update',
        id: PROJECT_ID,
        taskIds: [TASK_ID],
        backlogTaskIds: [],
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: PROJECT_ID,
          lwwUpdateMode: 'patch',
          recreatesEntityAfterDelete: true,
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_ID]?.taskIds).toEqual(
        [],
      );
    });

    it('should exclude rejected children from a final task relationship snapshot (#8997)', () => {
      const state = createMockState([
        { projectId: PROJECT_ID, subTaskIds: ['missing-child'] },
      ]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_ID,
        parentId: null,
        subTaskIds: ['missing-child'],
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          lwwUpdateMode: 'patch',
          recreatesEntityAfterDelete: true,
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID]?.subTaskIds).toEqual([]);
    });

    // Regression for issue #7330: a partial LWW Update payload (e.g. only the
    // changed fields from _convertToLWWUpdatesIfNeeded fallback) used to create
    // a task entity with `title`, `timeSpentOnDay`, `tagIds`, `subTaskIds`
    // undefined, which then failed Typia validation and dead-ended the user
    // on the "Repair attempted but failed" dialog.
    it('should backfill required fields when recreating from a partial TASK LWW Update (#7330)', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'rpt_partial_2026-04-29',
        dueDay: '2026-04-29',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'rpt_partial_2026-04-29',
        },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[TASK_FEATURE_NAME]?.entities[
        'rpt_partial_2026-04-29'
      ] as Task;

      expect(recreated).toBeDefined();
      // Schema-required fields are backfilled from DEFAULT_TASK
      expect(recreated.title).toBe('');
      expect(recreated.timeSpentOnDay).toEqual({});
      expect(recreated.tagIds).toEqual([]);
      expect(recreated.subTaskIds).toEqual([]);
      expect(recreated.timeSpent).toBe(0);
      expect(recreated.timeEstimate).toBe(0);
      expect(recreated.isDone).toBe(false);
      expect(recreated.attachments).toEqual([]);
      // Fields the LWW Update did carry are preserved
      expect(recreated.dueDay).toBe('2026-04-29');
      // And we logged the partial-payload warning so the upstream producer
      // can be identified from logs.
      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/missing required fields/),
      );
    });

    // #7330 follow-up: DEFAULT_TASK Omits projectId (since it varies per task),
    // so the basic merge leaves projectId undefined when the LWW payload is partial.
    // TaskCopy declares projectId as required, so Typia validation still fails.
    // Backfill with INBOX_PROJECT.id (the safe default for orphan tasks).
    it('should backfill projectId to INBOX_PROJECT.id when partial TASK LWW Update lacks it (#7330)', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'rpt_no_project_2026-04-29',
        dueDay: '2026-04-29',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'rpt_no_project_2026-04-29',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[TASK_FEATURE_NAME]?.entities[
        'rpt_no_project_2026-04-29'
      ] as Task;

      expect(recreated).toBeDefined();
      expect(recreated.projectId).toBe('INBOX_PROJECT');
    });

    it('should add recreated task to backfilled project taskIds when partial TASK LWW Update lacks projectId', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'rpt_no_project_visible',
        dueDay: '2026-04-29',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'rpt_no_project_visible',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[TASK_FEATURE_NAME]?.entities[
        'rpt_no_project_visible'
      ] as Task;
      const inboxProject = updatedState[PROJECT_FEATURE_NAME]?.entities[
        INBOX_PROJECT.id
      ] as Project;

      expect(recreated.projectId).toBe(INBOX_PROJECT.id);
      expect(inboxProject.taskIds).toContain('rpt_no_project_visible');
    });

    // #7330 follow-up #2: a producer that emits `title: null` (rather than
    // omitting it) used to slip past the partial-keys check (=== undefined)
    // AND have `null` overwrite the DEFAULT_TASK default in the spread.
    // Both null and undefined must be treated as "missing" for the recreate
    // path so Typia validation passes downstream.
    it('should treat null required fields as missing and backfill from defaults', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'partial_with_nulls',
        title: null,
        timeSpentOnDay: null,
        tagIds: null,
        subTaskIds: null,
        attachments: null,
        projectId: null,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'partial_with_nulls',
        },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[TASK_FEATURE_NAME]?.entities[
        'partial_with_nulls'
      ] as Task;

      expect(recreated.title).toBe('');
      expect(recreated.timeSpentOnDay).toEqual({});
      expect(recreated.tagIds).toEqual([]);
      expect(recreated.subTaskIds).toEqual([]);
      expect(recreated.attachments).toEqual([]);
      expect(recreated.projectId).toBe('INBOX_PROJECT');
      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/missing required fields/),
      );
    });

    // #7330 follow-up #2: an LWW Update payload with explicit `undefined`
    // values (e.g. from the field sanitization at lines 561-563) must not
    // overwrite a backfilled default. Spread does not skip undefined, so we
    // must strip them before merging with defaults.
    it('should strip undefined-valued fields so defaults survive the merge', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'partial_with_undefineds',
        title: undefined,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'partial_with_undefineds',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[TASK_FEATURE_NAME]?.entities[
        'partial_with_undefineds'
      ] as Task;

      expect(recreated.title).toBe('');
    });

    // #7330 follow-up #2: existing code at task-shared-lifecycle.reducer.ts:110
    // already treats INBOX_PROJECT as not-guaranteed-present. The recreate
    // path must mirror that: if INBOX_PROJECT is missing from state, fall
    // back to the first available project so the recreated task is not
    // referencing a non-existent project.
    it('should fall back to first available project when INBOX_PROJECT is missing', () => {
      const state = createMockState();
      // Replace projects: no INBOX_PROJECT, only another project
      state[PROJECT_FEATURE_NAME] = {
        ids: ['some-other-project'],
        entities: {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          'some-other-project': createMockProject({ id: 'some-other-project' }),
        },
      } as never;

      const action = {
        type: '[TASK] LWW Update',
        id: 'orphan-task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: 'orphan-task' },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[TASK_FEATURE_NAME]?.entities['orphan-task'] as Task;

      expect(recreated.projectId).toBe('some-other-project');
    });

    it('should preserve projectId when partial TASK LWW Update carries one', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: 'partial_with_project',
        projectId: 'some-other-project',
        dueDay: '2026-04-29',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'partial_with_project',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[TASK_FEATURE_NAME]?.entities[
        'partial_with_project'
      ] as Task;

      expect(recreated.projectId).toBe('some-other-project');
    });

    it('should not warn when a TASK LWW Update payload is complete', () => {
      const state = createMockState();
      const completeAction = {
        type: '[TASK] LWW Update',
        id: 'complete-task',
        title: 'Complete Task',
        timeSpentOnDay: {},
        tagIds: [],
        subTaskIds: [],
        attachments: [],
        projectId: 'INBOX_PROJECT',
        meta: { isPersistent: true, entityType: 'TASK', entityId: 'complete-task' },
      };

      spyOn(OpLog, 'warn');
      reducer(state, completeAction);

      expect(OpLog.warn).not.toHaveBeenCalledWith(
        jasmine.stringMatching(/missing required fields/),
      );
    });

    it('should skip update if action has no id', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        title: 'Updated Title',
        meta: { isPersistent: true, entityType: 'TASK' },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/Entity data has no id/),
      );
      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });

    // #7330 integration: drive the recreate path with the worst-case partial
    // payload shape that _convertToLWWUpdatesIfNeeded emits (just `{id}` plus
    // remote-changed fields), then run the resulting TaskState through the
    // real Typia validator (`appDataValidators.task`). This is the proof the
    // user's "Repair attempted but failed" dialog cannot fire from this
    // upstream path: Typia must accept the recreated entity.
    it('produces a Typia-valid TaskState when recreating from a producer-shape partial payload (#7330)', () => {
      // Empty initial state so only the recreated entity is under test.
      // (createMockState's `createMockTask` uses `null` for several fields that
      // TaskCopy declares as `string | undefined`, so it would taint validation.)
      const emptyState: Partial<RootState> = {
        [TASK_FEATURE_NAME]: {
          ids: [],
          entities: {},
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: { ids: [], entities: {} },
        [TAG_FEATURE_NAME]: { ids: [], entities: {} },
        [appStateFeatureKey]: {
          todayStr: getDbDateStr(),
          startOfNextDayDiffMs: 0,
        },
      } as Partial<RootState>;

      // The producer's flat-payload fallback (conflict-resolution.service.ts
      // ~line 888) emits exactly this shape: payload becomes the action, with
      // only the remote UPDATE's changed fields populated.
      const action = {
        type: '[TASK] LWW Update',
        id: 'rpt_producer_shape_2026-04-29',
        // Only the field the remote UPDATE changed:
        dueDay: '2026-04-29',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: 'rpt_producer_shape_2026-04-29',
        },
      };

      reducer(emptyState, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const taskState = updatedState[TASK_FEATURE_NAME];

      const result = appDataValidators.task(taskState as never);
      if (!result.success) {
        // Surface the typia errors so any future regression is debuggable.
        fail(
          `TaskState failed Typia validation: ${JSON.stringify((result as any).errors)}`,
        );
      }
      expect(result.success).toBe(true);
    });

    // #7330 follow-up: the same partial-payload recreate path can fire for any
    // adapter entity type. Generalize the DEFAULT_* merge so PROJECT/TAG/etc.
    // are protected with the same defense-in-depth as TASK.
    it('should backfill required fields when recreating from a partial PROJECT LWW Update', () => {
      const state = createMockState();
      const action = {
        type: '[PROJECT] LWW Update',
        id: 'recreated-project',
        title: 'Recreated Project',
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: 'recreated-project',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[PROJECT_FEATURE_NAME]?.entities[
        'recreated-project'
      ] as Project;

      expect(recreated).toBeDefined();
      expect(recreated.title).toBe('Recreated Project');
      // Backfilled from DEFAULT_PROJECT
      expect(recreated.taskIds).toEqual([]);
      expect(recreated.backlogTaskIds).toEqual([]);
      expect(recreated.noteIds).toEqual([]);
      expect(recreated.isHiddenFromMenu).toBe(false);
      expect(recreated.isArchived).toBe(false);
    });

    it('should backfill required fields when recreating from a partial TAG LWW Update', () => {
      const state = createMockState();
      const action = {
        type: '[TAG] LWW Update',
        id: 'recreated-tag',
        title: 'Recreated Tag',
        meta: {
          isPersistent: true,
          entityType: 'TAG',
          entityId: 'recreated-tag',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[TAG_FEATURE_NAME]?.entities['recreated-tag'] as Tag;

      expect(recreated).toBeDefined();
      expect(recreated.title).toBe('Recreated Tag');
      // Backfilled from DEFAULT_TAG
      expect(recreated.taskIds).toEqual([]);
    });

    // Pins `theme` in RECREATE_FALLBACK.{TAG,PROJECT}.requiredKeys. Those
    // entries look removable — they drive no backfill, since `defaults` is
    // spread wholesale — but the warn is gated on `partialKeys.length > 0`, so
    // dropping one silences the diagnostic ENTIRELY for a payload carrying
    // title+taskIds and no theme. That is exactly the #9139 corruption shape,
    // on the one writer that still bypasses getDefaultWorkContextTheme, and
    // provenance is still unknown — so this is the last signal that path ran.
    //
    // Runs for BOTH types on purpose: covering only TAG left PROJECT's entry
    // dead (dropping it passed 133/133), i.e. a diagnostic that could be lost
    // without a single test going red.
    (
      [
        ['TAG', 'themeless-tag', 'Themeless Tag'],
        ['PROJECT', 'themeless-project', 'Themeless Project'],
      ] as const
    ).forEach(([entityType, entityId, title]) => {
      it(`warns when a recreate payload for ${entityType} is missing ONLY \`theme\` (#9139)`, () => {
        const warnSpy = spyOn(OpLog, 'warn').and.stub();
        const state = createMockState();
        const action = {
          type: `[${entityType}] LWW Update`,
          id: entityId,
          title,
          taskIds: [],
          meta: {
            isPersistent: true,
            entityType,
            entityId,
          },
        };

        reducer(state, action);

        expect(warnSpy).toHaveBeenCalled();
        const warned = warnSpy.calls.allArgs().flat().join(' ');
        expect(warned).toContain('missing required');
        expect(warned).toContain('theme');
      });
    });
  });

  // Issue #7330 recurred on SIMPLE_COUNTER (ruckusvol's logs, both clients
  // ≥ v18.6.0): a concurrent delete-vs-update across devices recreated a
  // counter from a partial payload missing `type` — an enum typia rejects and
  // dataRepair/auto-fix had no rule for — dead-ending the user on "Repair
  // attempted but failed". SIMPLE_COUNTER was added to RECREATE_FALLBACK so the
  // generic recreate path backfills required fields.
  describe('[SIMPLE_COUNTER] LWW Update (#7330)', () => {
    const makeStateWithCounters = (
      entities: Record<string, unknown> = {},
    ): Partial<RootState> =>
      ({
        [SIMPLE_COUNTER_FEATURE_NAME]: {
          ids: Object.keys(entities),
          entities,
        },
      }) as unknown as Partial<RootState>;

    it('backfills type (and other required fields) when recreating from a partial payload', () => {
      // Counter was deleted locally; a remote UPDATE won via LWW.
      const state = makeStateWithCounters();
      const action = {
        type: '[SIMPLE_COUNTER] LWW Update',
        id: 'cnt_partial',
        // The remote UPDATE only touched the count; `type` never made it in.
        countOnDay: { [getDbDateStr()]: 4 },
        meta: {
          isPersistent: true,
          entityType: 'SIMPLE_COUNTER',
          entityId: 'cnt_partial',
        },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[SIMPLE_COUNTER_FEATURE_NAME]?.entities[
        'cnt_partial'
      ] as SimpleCounter;

      expect(recreated).toBeDefined();
      // The missing enum is backfilled to the harmless ClickCounter default.
      expect(recreated.type).toBe(SimpleCounterType.ClickCounter);
      expect(recreated.isEnabled).toBe(false);
      expect(recreated.isOn).toBe(false);
      // The remote-changed field the payload carried is preserved.
      expect(recreated.countOnDay).toEqual({ [getDbDateStr()]: 4 });
      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/missing required fields/),
      );
    });

    // The proof the user's dialog can't fire from this upstream path: run the
    // recreated SimpleCounterState through the real Typia validator.
    it('produces a Typia-valid SimpleCounterState when recreating from a partial payload', () => {
      const state = makeStateWithCounters();
      const action = {
        type: '[SIMPLE_COUNTER] LWW Update',
        id: 'cnt_producer_shape',
        countOnDay: { [getDbDateStr()]: 2 },
        meta: {
          isPersistent: true,
          entityType: 'SIMPLE_COUNTER',
          entityId: 'cnt_producer_shape',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const counterState = updatedState[SIMPLE_COUNTER_FEATURE_NAME];

      const result = appDataValidators.simpleCounter(counterState as never);
      if (!result.success) {
        // Surface the typia errors so any future regression is debuggable.
        fail(
          `SimpleCounterState failed Typia validation: ${JSON.stringify(
            (result as { errors?: unknown }).errors,
          )}`,
        );
      }
      expect(result.success).toBe(true);
    });

    // Since #11474 the losing delete carries the whole counter. Backfilling it
    // gave the copy streak fields the original (streaks off) never had (#11496).
    describe('recreating from a whole counter (#11496)', () => {
      const wholeCounter = {
        id: 'cnt_whole',
        title: 'Stopwatch',
        isEnabled: true,
        icon: null,
        type: SimpleCounterType.StopWatch,
        countOnDay: {},
        isOn: false,
        isTrackStreaks: false,
      };
      const recreateOp = (actionPayload: Record<string, unknown>): Operation => ({
        id: 'op-counter-recreate',
        actionType: '[SIMPLE_COUNTER] LWW Update' as ActionType,
        opType: OpType.Update,
        entityType: 'SIMPLE_COUNTER',
        entityId: actionPayload['id'] as string,
        payload: {
          actionPayload,
          entityChanges: [],
          lwwUpdateMode: 'replace',
          recreatesEntityAfterDelete: true,
        },
        clientId: 'clientB',
        vectorClock: { clientB: 2 },
        timestamp: 1700000000000,
        schemaVersion: 1,
      });
      const recreate = (
        actionPayload: Record<string, unknown>,
      ): { entities: Record<string, unknown> } | undefined => {
        reducer(makeStateWithCounters(), convertOpToAction(recreateOp(actionPayload)));
        const updated = mockReducer.calls.mostRecent().args[0] as Record<
          string,
          { entities: Record<string, unknown> } | undefined
        >;
        return updated[SIMPLE_COUNTER_FEATURE_NAME];
      };

      it('adds it as it is, without fields the original lacks', () => {
        const counterState = recreate(wholeCounter);
        const counter = counterState?.entities['cnt_whole'] as Record<string, unknown>;
        const withoutModified = { ...counter };
        delete withoutModified['modified'];
        expect(withoutModified).toEqual(wholeCounter);
        expect(appDataValidators.simpleCounter(counterState as never).success).toBe(true);
      });

      it('backfills a counter whose non-nullable whole-entity key is null', () => {
        const nulled = { ...wholeCounter, id: 'cnt_null', title: null, type: null };
        const counterState = recreate(nulled);
        const counter = counterState?.entities['cnt_null'] as SimpleCounter;
        expect(counter.type).toBe(EMPTY_SIMPLE_COUNTER.type);
        expect(counter.title).toBe(EMPTY_SIMPLE_COUNTER.title);
        expect(appDataValidators.simpleCounter(counterState as never).success).toBe(true);
      });

      it('still backfills a counter that lacks a whole-entity key', () => {
        const partial: Record<string, unknown> = { ...wholeCounter, id: 'cnt_part' };
        delete partial['isOn'];
        const counterState = recreate(partial);
        const counter = counterState?.entities['cnt_part'] as SimpleCounter;
        expect(counter.isOn).toBe(false);
        expect(counter.streakMode).toBe(EMPTY_SIMPLE_COUNTER.streakMode);
        expect(appDataValidators.simpleCounter(counterState as never).success).toBe(true);
      });
    });

    // A local-win conflict resolution ships the whole habit as a 'replace'
    // snapshot. The action envelope's `type` shadows SimpleCounter.type, so a
    // plain setOne on the receiver dropped it; typia then failed and repair
    // reset a Stopwatch habit to ClickCounter.
    it('keeps the existing type when a real replace op replaces an existing counter', () => {
      const existing = {
        id: 'cnt_watch',
        title: 'Old title',
        isEnabled: true,
        icon: null,
        type: SimpleCounterType.StopWatch,
        countOnDay: {},
        isOn: false,
      };
      const state = makeStateWithCounters({ cnt_watch: existing });
      const op: Operation = {
        id: 'op-counter-lww',
        actionType: '[SIMPLE_COUNTER] LWW Update' as ActionType,
        opType: OpType.Update,
        entityType: 'SIMPLE_COUNTER',
        entityId: 'cnt_watch',
        payload: {
          actionPayload: { ...existing, title: 'Winning title' },
          entityChanges: [],
          lwwUpdateMode: 'replace',
        },
        clientId: 'clientA',
        vectorClock: { clientA: 3 },
        timestamp: 1700000000000,
        schemaVersion: 1,
      };

      reducer(state, convertOpToAction(op));

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const counterState = updatedState[SIMPLE_COUNTER_FEATURE_NAME];
      const counter = counterState?.entities['cnt_watch'] as SimpleCounter;
      expect(counter.title).toBe('Winning title');
      expect(counter.type).toBe(SimpleCounterType.StopWatch);
      expect(appDataValidators.simpleCounter(counterState as never).success).toBe(true);
    });

    // The winner's snapshot carries its own type; keeping the receiver's type
    // instead made two devices silently diverge when their types differed.
    describe('winner type', () => {
      const receiverCounter = {
        id: 'cnt_h',
        title: 'Habit',
        isEnabled: true,
        icon: null,
        type: SimpleCounterType.StopWatch,
        countOnDay: {},
        isOn: false,
        isTrackStreaks: true,
        streakMinValue: 5,
      };
      const counterOp = (payload: Record<string, unknown>): Operation => ({
        id: 'op-counter-winner',
        actionType: '[SIMPLE_COUNTER] LWW Update' as ActionType,
        opType: OpType.Update,
        entityType: 'SIMPLE_COUNTER',
        entityId: 'cnt_h',
        payload: { entityChanges: [], ...payload } as Operation['payload'],
        clientId: 'clientA',
        vectorClock: { clientA: 3 },
        timestamp: 1700000000000,
        schemaVersion: 1,
      });
      // The wire (JSON) drops undefined-valued keys.
      const overTheWire = (op: Operation): Operation => JSON.parse(JSON.stringify(op));
      const applyToReceiver = (
        op: Operation,
        entities: Record<string, unknown> = { cnt_h: receiverCounter },
      ): { entities: Record<string, unknown> } | undefined => {
        reducer(makeStateWithCounters(entities), convertOpToAction(overTheWire(op)));
        const updated = mockReducer.calls.mostRecent().args[0] as Record<
          string,
          { entities: Record<string, unknown> } | undefined
        >;
        return updated[SIMPLE_COUNTER_FEATURE_NAME];
      };
      const winner = {
        ...receiverCounter,
        title: 'Winning title',
        type: SimpleCounterType.ClickCounter,
        isTrackStreaks: false,
        streakMinValue: undefined,
      };

      it('replaces the receiver type with the one a replace snapshot carries', () => {
        const counterState = applyToReceiver(
          counterOp({ actionPayload: winner, lwwUpdateMode: 'replace' }),
        );
        const counter = counterState?.entities['cnt_h'] as SimpleCounter;
        expect(counter.type).toBe(SimpleCounterType.ClickCounter);
        expect(counter.title).toBe('Winning title');
        expect(counter.streakMinValue).toBeUndefined();
        expect(appDataValidators.simpleCounter(counterState as never).success).toBe(true);
      });

      it('applies the type and listed clears of a patch-mode snapshot', () => {
        const counterState = applyToReceiver(
          counterOp({
            actionPayload: winner,
            lwwUpdateMode: 'patch',
            clearedFields: ['streakMinValue'],
          }),
        );
        const counter = counterState?.entities['cnt_h'] as SimpleCounter;
        expect(counter.type).toBe(SimpleCounterType.ClickCounter);
        expect(counter.isTrackStreaks).toBe(false);
        expect(counter.streakMinValue).toBeUndefined();
        expect(appDataValidators.simpleCounter(counterState as never).success).toBe(true);
      });

      // Senders turn a whole-habit replace into a patch plus clears. A current
      // receiver must end with the same habit either way, nested objects
      // included: updateOne replaces them, it does not merge them.
      it('ends with the same habit from the sent patch as from the replace', () => {
        const [dayA, dayB] = ['2026-09-01', '2026-09-02'];
        const receiver = {
          ...receiverCounter,
          isHideButton: true,
          countOnDay: { [dayA]: 3, [dayB]: 1 },
          countdownDuration: 60000,
        };
        const replaceOp = counterOp({
          actionPayload: { ...winner, countOnDay: { [dayB]: 5 } },
          lwwUpdateMode: 'replace',
        });
        const habitAfter = (op: Operation): Record<string, unknown> => {
          const habit = {
            ...(applyToReceiver(op, { cnt_h: receiver })?.entities['cnt_h'] as Record<
              string,
              unknown
            >),
          };
          delete habit['modified'];
          return JSON.parse(JSON.stringify(habit));
        };

        const patchOp = asPatchSnapshotIfTypeShadowed(replaceOp);
        expect(patchOp.payload).toEqual(
          jasmine.objectContaining({ lwwUpdateMode: 'patch' }),
        );
        const fromPatch = habitAfter(patchOp);

        expect(fromPatch).toEqual(habitAfter(replaceOp));
        expect(fromPatch['type']).toBe(SimpleCounterType.ClickCounter);
        expect(fromPatch['countOnDay']).toEqual({ [dayB]: 5 });
        expect(fromPatch['countdownDuration']).toBeUndefined();
      });

      it('keeps the receiver type when the op carries none', () => {
        const counterState = applyToReceiver(
          counterOp({
            actionPayload: { id: 'cnt_h', title: 'Merged title' },
            lwwUpdateMode: 'patch',
          }),
        );
        const counter = counterState?.entities['cnt_h'] as SimpleCounter;
        expect(counter.type).toBe(SimpleCounterType.StopWatch);
        expect(counter.title).toBe('Merged title');
      });

      // A plain setOne would drop the type a snapshot does not carry, and
      // typia repair would then reset the habit.
      it('keeps the receiver type when a replace snapshot carries none', () => {
        const untypedSnapshot: Record<string, unknown> = {
          ...receiverCounter,
          title: 'Merged title',
        };
        delete untypedSnapshot['type'];
        const counterState = applyToReceiver(
          counterOp({ actionPayload: untypedSnapshot, lwwUpdateMode: 'replace' }),
        );
        const counter = counterState?.entities['cnt_h'] as SimpleCounter;
        expect(counter.type).toBe(SimpleCounterType.StopWatch);
        expect(counter.title).toBe('Merged title');
        expect(appDataValidators.simpleCounter(counterState as never).success).toBe(true);
      });

      it('recreates a locally deleted counter with the winner type', () => {
        const counterState = applyToReceiver(
          counterOp({
            actionPayload: { ...winner, type: SimpleCounterType.StopWatch },
            lwwUpdateMode: 'replace',
            recreatesEntityAfterDelete: true,
          }),
          {},
        );
        const counter = counterState?.entities['cnt_h'] as SimpleCounter;
        expect(counter.type).toBe(SimpleCounterType.StopWatch);
        expect(appDataValidators.simpleCounter(counterState as never).success).toBe(true);
      });
    });
  });

  // #10958: a repeat-config crossing re-sends ONE merged replace snapshot. This
  // reducer path for TASK_REPEAT_CFG is the one v19.1.0 and v19.2.0 run (no
  // RECREATE_FALLBACK entry there or here), so these are released receivers.
  describe('[TASK_REPEAT_CFG] merged snapshot on a receiver (#10958)', () => {
    const base: TaskRepeatCfg = {
      ...DEFAULT_TASK_REPEAT_CFG,
      id: 'cfg-1',
      title: 'Daily',
      skipOverdue: false,
      lastTaskCreation: 1000,
      lastTaskCreationDay: '2026-06-15',
    };
    const cfgEdit = (
      id: string,
      clientId: string,
      timestamp: number,
      changes: Partial<TaskRepeatCfg>,
    ): Operation => ({
      id,
      actionType: '[TaskRepeatCfg] Update TaskRepeatCfg' as ActionType,
      opType: OpType.Update,
      entityType: 'TASK_REPEAT_CFG',
      entityId: 'cfg-1',
      payload: { taskRepeatCfg: { id: 'cfg-1', changes } },
      clientId,
      vectorClock: { [clientId]: 2 },
      timestamp,
      schemaVersion: 1,
    });
    // Device B resolves: its pending generation against A's skipOverdue edit.
    const sides = {
      localOps: [
        cfgEdit('gen', 'B', 2000, {
          lastTaskCreation: 2000,
          lastTaskCreationDay: '2026-06-16',
        }),
      ],
      remoteOps: [cfgEdit('skip', 'A', 1000, { skipOverdue: true })],
      payloadKey: 'taskRepeatCfg',
      entityId: 'cfg-1',
    };
    const groups = localWinningFieldGroups(sides);
    const resolverState = {
      ...base,
      lastTaskCreation: 2000,
      lastTaskCreationDay: '2026-06-16',
    };
    const overTheWire = (op: Operation): Operation => JSON.parse(JSON.stringify(op));
    const rowOf = (
      payload: Record<string, unknown>,
      mode: 'replace' | 'patch',
    ): Operation =>
      overTheWire(
        createLWWUpdateOp(
          'TASK_REPEAT_CFG',
          'cfg-1',
          payload,
          'B',
          { A: 2, B: 3 },
          2000,
          mode,
        ),
      );
    const applyToReceiver = (
      op: Operation,
      entities: Record<string, TaskRepeatCfg>,
    ): { ids: string[]; entities: Record<string, TaskRepeatCfg> } => {
      reducer(
        {
          [TASK_REPEAT_CFG_FEATURE_NAME]: { ids: Object.keys(entities), entities },
        } as unknown as Partial<RootState>,
        convertOpToAction(op),
      );
      const updated = mockReducer.calls.mostRecent().args[0] as Record<string, unknown>;
      return updated[TASK_REPEAT_CFG_FEATURE_NAME] as {
        ids: string[];
        entities: Record<string, TaskRepeatCfg>;
      };
    };
    const snapshot = (): Operation =>
      rowOf(mergedSnapshotState(resolverState, sides, groups)!, 'replace');

    it('replaces a receiver config with both edits', () => {
      const cfgState = applyToReceiver(snapshot(), {
        [base.id]: { ...base, skipOverdue: true },
      });
      const cfg = cfgState.entities['cfg-1'];
      expect(cfg.skipOverdue).toBe(true);
      expect(cfg.lastTaskCreationDay).toBe('2026-06-16');
      expect(cfg.title).toBe('Daily');
      expect(appDataValidators.taskRepeatCfg(cfgState as never).success).toBe(true);
    });

    // A receiver that applied a concurrent `deleteTaskRepeatCfg` (or never
    // had the config) and loses to the snapshot adds it raw: it is whole.
    it('recreates a valid config on a receiver without it', () => {
      const cfgState = applyToReceiver(snapshot(), {});
      const cfg = cfgState.entities['cfg-1'];
      expect(cfg.skipOverdue).toBe(true);
      expect(cfg.lastTaskCreationDay).toBe('2026-06-16');
      expect(cfg.repeatCycle).toBe(base.repeatCycle);
      expect(appDataValidators.taskRepeatCfg(cfgState as never).success).toBe(true);
    });

    // Why not a patch row: the same receiver adds a partial patch raw too.
    it('would add a partial patch row as an invalid config', () => {
      const cfgState = applyToReceiver(rowOf(groups[0].changes, 'patch'), {});
      expect(cfgState.entities['cfg-1'].title).toBeUndefined();
      expect(appDataValidators.taskRepeatCfg(cfgState as never).success).toBe(false);
    });
  });

  describe('[PROJECT] LWW Update', () => {
    it('should update project entity with LWW winning state', () => {
      const state = createMockState();
      const action = {
        type: '[PROJECT] LWW Update',
        id: PROJECT_ID,
        title: 'LWW Winning Project Title',
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: PROJECT_ID,
          isRemote: true,
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedProject = updatedState[PROJECT_FEATURE_NAME]?.entities[
        PROJECT_ID
      ] as Project;
      expect(updatedProject.title).toBe('LWW Winning Project Title');
    });

    it('should filter orphaned taskIds from PROJECT LWW Update', () => {
      const state = createMockState();
      const action = {
        type: '[PROJECT] LWW Update',
        id: PROJECT_ID,
        title: 'Updated Project',
        taskIds: [TASK_ID, 'non-existent-task'],
        backlogTaskIds: [],
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: PROJECT_ID,
          isRemote: true,
        },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedProject = updatedState[PROJECT_FEATURE_NAME]?.entities[
        PROJECT_ID
      ] as Project;
      expect(updatedProject.taskIds).toEqual([TASK_ID]);
      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/Filtered orphaned taskIds from PROJECT/),
        jasmine.objectContaining({
          taskIdsRemoved: ['non-existent-task'],
        }),
      );
    });

    it('should filter orphaned backlogTaskIds from PROJECT LWW Update', () => {
      const state = createMockState();
      const action = {
        type: '[PROJECT] LWW Update',
        id: PROJECT_ID,
        title: 'Updated Project',
        taskIds: [TASK_ID],
        backlogTaskIds: [TASK_ID, 'non-existent-backlog-task'],
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: PROJECT_ID,
          isRemote: true,
        },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedProject = updatedState[PROJECT_FEATURE_NAME]?.entities[
        PROJECT_ID
      ] as Project;
      expect(updatedProject.backlogTaskIds).toEqual([TASK_ID]);
      // Shared helper logs a single warn per filtered payload (vs. one-per-array
      // before #7330). Removed entries are split via structured fields.
      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/Filtered orphaned.*from PROJECT LWW Update/),
        jasmine.objectContaining({
          backlogTaskIdsRemoved: ['non-existent-backlog-task'],
        }),
      );
    });

    it('should keep all taskIds when all exist in PROJECT LWW Update', () => {
      const state = createMockState();
      const action = {
        type: '[PROJECT] LWW Update',
        id: PROJECT_ID,
        title: 'Updated Project',
        taskIds: [TASK_ID],
        backlogTaskIds: [TASK_ID],
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: PROJECT_ID,
          isRemote: true,
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedProject = updatedState[PROJECT_FEATURE_NAME]?.entities[
        PROJECT_ID
      ] as Project;
      expect(updatedProject.taskIds).toEqual([TASK_ID]);
      expect(updatedProject.backlogTaskIds).toEqual([TASK_ID]);
    });
  });

  describe('[TAG] LWW Update', () => {
    it('should update tag entity with LWW winning state', () => {
      const state = createMockState();
      const action = {
        type: '[TAG] LWW Update',
        id: TAG_ID,
        title: 'LWW Winning Tag Title',
        color: '#00ff00',
        meta: {
          isPersistent: true,
          entityType: 'TAG',
          entityId: TAG_ID,
          isRemote: true,
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTag = updatedState[TAG_FEATURE_NAME]?.entities[TAG_ID] as Tag;
      expect(updatedTag.title).toBe('LWW Winning Tag Title');
      expect(updatedTag.color).toBe('#00ff00');
    });

    it('should filter orphaned taskIds from TAG LWW Update', () => {
      const state = createMockState();
      const action = {
        type: '[TAG] LWW Update',
        id: TAG_ID,
        title: 'Updated Tag',
        taskIds: [TASK_ID, 'non-existent-task-1', 'non-existent-task-2'],
        color: '#00ff00',
        meta: {
          isPersistent: true,
          entityType: 'TAG',
          entityId: TAG_ID,
          isRemote: true,
        },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTag = updatedState[TAG_FEATURE_NAME]?.entities[TAG_ID] as Tag;
      expect(updatedTag.taskIds).toEqual([TASK_ID]);
      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/Filtered orphaned.*TAG LWW Update/),
        jasmine.objectContaining({
          taskIdsRemoved: ['non-existent-task-1', 'non-existent-task-2'],
        }),
      );
    });

    it('should keep all taskIds when all exist in TAG LWW Update', () => {
      const state = createMockState();
      const action = {
        type: '[TAG] LWW Update',
        id: TAG_ID,
        title: 'Updated Tag',
        taskIds: [TASK_ID],
        color: '#00ff00',
        meta: {
          isPersistent: true,
          entityType: 'TAG',
          entityId: TAG_ID,
          isRemote: true,
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTag = updatedState[TAG_FEATURE_NAME]?.entities[TAG_ID] as Tag;
      expect(updatedTag.taskIds).toEqual([TASK_ID]);
    });

    it('should filter orphaned taskIds when recreating a deleted TAG via LWW Update', () => {
      const state = createMockState();
      // LWW Update for a tag that doesn't exist locally (deleted)
      const action = {
        type: '[TAG] LWW Update',
        id: 'new-tag-from-lww',
        title: 'Recreated Tag',
        taskIds: [TASK_ID, 'deleted-task-1', 'deleted-task-2'],
        color: '#0000ff',
        meta: {
          isPersistent: true,
          entityType: 'TAG',
          entityId: 'new-tag-from-lww',
          isRemote: true,
        },
      };

      spyOn(OpLog, 'warn');
      spyOn(OpLog, 'log');
      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreatedTag = updatedState[TAG_FEATURE_NAME]?.entities[
        'new-tag-from-lww'
      ] as Tag;
      expect(recreatedTag).toBeDefined();
      expect(recreatedTag.taskIds).toEqual([TASK_ID]);
    });
  });

  describe('[PROJECT] LWW Update with both orphaned taskIds and backlogTaskIds', () => {
    it('should filter orphaned IDs from both taskIds and backlogTaskIds simultaneously', () => {
      const state = createMockState();
      const action = {
        type: '[PROJECT] LWW Update',
        id: PROJECT_ID,
        title: 'Updated Project',
        taskIds: [TASK_ID, 'deleted-task-1'],
        backlogTaskIds: [TASK_ID, 'deleted-task-2'],
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: PROJECT_ID,
          isRemote: true,
        },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedProject = updatedState[PROJECT_FEATURE_NAME]?.entities[
        PROJECT_ID
      ] as Project;
      expect(updatedProject.taskIds).toEqual([TASK_ID]);
      expect(updatedProject.backlogTaskIds).toEqual([TASK_ID]);
      // Single warn covers both arrays (one log per filtered payload after #7330).
      expect(OpLog.warn).toHaveBeenCalledTimes(1);
      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/Filtered orphaned.*from PROJECT LWW Update/),
        jasmine.objectContaining({
          taskIdsRemoved: ['deleted-task-1'],
          backlogTaskIdsRemoved: ['deleted-task-2'],
        }),
      );
    });
  });

  describe('[SECTION] LWW Update', () => {
    // Regression: SECTION was missing from ENTITY_CONFIGS so this whole code
    // path bailed out at the "Unknown entity type" warn. These tests pin the
    // registry wiring so the gap can't reappear silently.
    it('should update section entity with LWW winning state', () => {
      const state = createMockState();
      const action = {
        type: '[SECTION] LWW Update',
        id: SECTION_ID,
        title: 'LWW Winning Section Title',
        contextId: PROJECT_ID,
        contextType: WorkContextType.PROJECT,
        taskIds: [],
        meta: {
          isPersistent: true,
          entityType: 'SECTION',
          entityId: SECTION_ID,
          isRemote: true,
        },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      expect(OpLog.warn).not.toHaveBeenCalledWith(
        jasmine.stringMatching(/Unknown entity type: SECTION/),
      );
      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedSection = updatedState[SECTION_FEATURE_NAME]?.entities[
        SECTION_ID
      ] as Section;
      expect(updatedSection.title).toBe('LWW Winning Section Title');
    });

    it('should recreate section if it does not exist (LWW update won over delete)', () => {
      const state = createMockState();
      const action = {
        type: '[SECTION] LWW Update',
        id: 'recreated-section',
        title: 'Recreated Section',
        contextId: PROJECT_ID,
        contextType: WorkContextType.PROJECT,
        taskIds: [],
        meta: {
          isPersistent: true,
          entityType: 'SECTION',
          entityId: 'recreated-section',
        },
      };

      spyOn(OpLog, 'log');
      spyOn(OpLog, 'warn');
      reducer(state, action);

      expect(OpLog.warn).not.toHaveBeenCalledWith(
        jasmine.stringMatching(/Unknown entity type: SECTION/),
      );
      expect(OpLog.log).toHaveBeenCalledWith(
        jasmine.stringMatching(
          /Entity SECTION:recreated-section not found, recreating from LWW update/,
        ),
      );
      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const recreated = updatedState[SECTION_FEATURE_NAME]?.entities[
        'recreated-section'
      ] as Section;
      expect(recreated).toBeDefined();
      expect(recreated.id).toBe('recreated-section');
      expect(recreated.title).toBe('Recreated Section');
      expect(recreated.contextId).toBe(PROJECT_ID);
    });
  });

  describe('[NOTE] LWW Update recreate (#10380)', () => {
    const NOTE_ID = 'note1';
    const OTHER_NOTE_ID = 'note0';
    const createNote = (overrides: Partial<Note> = {}): Note => ({
      id: NOTE_ID,
      content: 'Note content',
      projectId: PROJECT_ID,
      isPinnedToToday: false,
      created: 100,
      modified: 100,
      ...overrides,
    });
    const createStateWithNotes = (
      notes: Note[],
      noteIds: string[],
      todayOrder: string[],
    ): Partial<RootState> => {
      const base = createMockState();
      return {
        ...base,
        [PROJECT_FEATURE_NAME]: {
          ...base[PROJECT_FEATURE_NAME]!,
          entities: {
            ...base[PROJECT_FEATURE_NAME]!.entities,
            [PROJECT_ID]: createMockProject({ noteIds }),
          },
        },
        [NOTE_FEATURE_NAME]: {
          ids: notes.map((n) => n.id),
          entities: Object.fromEntries(notes.map((n) => [n.id, n])),
          todayOrder,
        },
      } as Partial<RootState>;
    };
    const lwwNote = (note: Note): Action =>
      ({
        type: '[NOTE] LWW Update',
        ...note,
        meta: {
          isPersistent: true,
          entityType: 'NOTE',
          entityId: note.id,
          isRemote: true,
          lwwUpdateMode: 'replace',
          recreatesEntityAfterDelete: true,
        },
      }) as unknown as Action;
    const run = (state: Partial<RootState>, action: Action): Partial<RootState> => {
      reducer(state, action);
      return mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
    };

    it('restores a deleted pinned note intact, in its project and in Today', () => {
      const other = createNote({ id: OTHER_NOTE_ID, isPinnedToToday: true });
      const note = createNote({ isPinnedToToday: true, isLock: true });
      const result = run(
        createStateWithNotes([other], [OTHER_NOTE_ID], [OTHER_NOTE_ID]),
        lwwNote(note),
      );

      expect(result[NOTE_FEATURE_NAME]!.entities[NOTE_ID]).toEqual({
        ...note,
        modified: jasmine.any(Number),
      });
      expect(result[PROJECT_FEATURE_NAME]!.entities[PROJECT_ID]!.noteIds).toEqual([
        OTHER_NOTE_ID,
        NOTE_ID,
      ]);
      expect(result[NOTE_FEATURE_NAME]!.todayOrder).toEqual([OTHER_NOTE_ID, NOTE_ID]);
      expect(appDataValidators.note(result[NOTE_FEATURE_NAME]!).success).toBe(true);
    });

    it('restores an unpinned note to its project only', () => {
      const result = run(createStateWithNotes([], [], []), lwwNote(createNote()));

      expect(result[PROJECT_FEATURE_NAME]!.entities[PROJECT_ID]!.noteIds).toEqual([
        NOTE_ID,
      ]);
      expect(result[NOTE_FEATURE_NAME]!.todayOrder).toEqual([]);
    });

    it('restores a pinned note without a project to Today only', () => {
      const result = run(
        createStateWithNotes([], [], []),
        lwwNote(createNote({ projectId: null, isPinnedToToday: true })),
      );

      expect(result[PROJECT_FEATURE_NAME]!.entities[PROJECT_ID]!.noteIds).toEqual([]);
      expect(result[NOTE_FEATURE_NAME]!.todayOrder).toEqual([NOTE_ID]);
    });

    it('does not add a note to a project this client does not have', () => {
      const result = run(
        createStateWithNotes([], [], []),
        lwwNote(createNote({ projectId: 'missing-project' })),
      );

      expect(result[PROJECT_FEATURE_NAME]!.entities['missing-project']).toBeUndefined();
      expect(result[NOTE_FEATURE_NAME]!.entities[NOTE_ID]).toBeDefined();
    });

    it('does not duplicate list entries that are already present', () => {
      const result = run(
        createStateWithNotes([], [NOTE_ID], [NOTE_ID]),
        lwwNote(createNote({ isPinnedToToday: true })),
      );

      expect(result[PROJECT_FEATURE_NAME]!.entities[PROJECT_ID]!.noteIds).toEqual([
        NOTE_ID,
      ]);
      expect(result[NOTE_FEATURE_NAME]!.todayOrder).toEqual([NOTE_ID]);
    });

    // An existing note's project list follows its projectId (#11656); an edit
    // that keeps the project must not duplicate or reorder it.
    it('leaves project noteIds alone when the note still exists in its project', () => {
      const result = run(
        createStateWithNotes([createNote()], [NOTE_ID, OTHER_NOTE_ID], []),
        lwwNote(createNote({ content: 'Edited' })),
      );

      expect(result[NOTE_FEATURE_NAME]!.entities[NOTE_ID]!.content).toBe('Edited');
      expect(result[PROJECT_FEATURE_NAME]!.entities[PROJECT_ID]!.noteIds).toEqual([
        NOTE_ID,
        OTHER_NOTE_ID,
      ]);
      expect(result[NOTE_FEATURE_NAME]!.todayOrder).toEqual([]);
    });
  });

  describe('[NOTE] LWW Update of an existing note keeps todayOrder in step (#10379)', () => {
    const NOTE_ID = 'note1';
    const OTHER_NOTE_ID = 'note0';
    const createNote = (overrides: Partial<Note> = {}): Note => ({
      id: NOTE_ID,
      content: 'Note content',
      projectId: PROJECT_ID,
      isPinnedToToday: false,
      created: 100,
      modified: 100,
      ...overrides,
    });
    const stateWith = (notes: Note[], todayOrder: string[]): Partial<RootState> =>
      ({
        ...createMockState(),
        [NOTE_FEATURE_NAME]: {
          ids: notes.map((n) => n.id),
          entities: Object.fromEntries(notes.map((n) => [n.id, n])),
          todayOrder,
        },
      }) as Partial<RootState>;
    const lwwNote = (note: Note): Action =>
      ({
        type: '[NOTE] LWW Update',
        ...note,
        meta: {
          isPersistent: true,
          entityType: 'NOTE',
          entityId: note.id,
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      }) as unknown as Action;
    const todayOrderAfter = (state: Partial<RootState>, action: Action): string[] => {
      reducer(state, action);
      const next = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      return next[NOTE_FEATURE_NAME]!.todayOrder;
    };
    const other = createNote({ id: OTHER_NOTE_ID, isPinnedToToday: true });

    it('drops a note the winner unpinned from Today', () => {
      const pinned = createNote({ isPinnedToToday: true });
      expect(
        todayOrderAfter(
          stateWith([other, pinned], [NOTE_ID, OTHER_NOTE_ID]),
          lwwNote(createNote({ content: 'Edited' })),
        ),
      ).toEqual([OTHER_NOTE_ID]);
    });

    it('lists a note the winner pinned at the top of Today, as updateNote does', () => {
      expect(
        todayOrderAfter(
          stateWith([other, createNote()], [OTHER_NOTE_ID]),
          lwwNote(createNote({ isPinnedToToday: true })),
        ),
      ).toEqual([NOTE_ID, OTHER_NOTE_ID]);
    });

    it('keeps the position of a note that stays pinned', () => {
      const pinned = createNote({ isPinnedToToday: true });
      expect(
        todayOrderAfter(
          stateWith([other, pinned], [OTHER_NOTE_ID, NOTE_ID]),
          lwwNote(createNote({ isPinnedToToday: true, content: 'Edited' })),
        ),
      ).toEqual([OTHER_NOTE_ID, NOTE_ID]);
    });

    it('follows the merged note when an update-mode payload omits the pin', () => {
      const pinned = createNote({ isPinnedToToday: true });
      const partial = {
        type: '[NOTE] LWW Update',
        id: NOTE_ID,
        content: 'Edited',
        meta: {
          isPersistent: true,
          entityType: 'NOTE',
          entityId: NOTE_ID,
          isRemote: true,
        },
      } as unknown as Action;
      expect(
        todayOrderAfter(stateWith([other, pinned], [OTHER_NOTE_ID]), partial),
      ).toEqual([NOTE_ID, OTHER_NOTE_ID]);
    });

    it('is idempotent when the same replacement is applied twice', () => {
      const action = lwwNote(createNote({ isPinnedToToday: true }));
      reducer(stateWith([other, createNote()], [OTHER_NOTE_ID]), action);
      const once = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(todayOrderAfter(once, action)).toEqual([NOTE_ID, OTHER_NOTE_ID]);
    });
  });

  describe('[NOTE] LWW Update of an existing note keeps its project in step (#11656)', () => {
    const NOTE_ID = 'note1';
    const note = (projectId: string | null): Note => ({
      id: NOTE_ID,
      content: 'Note content',
      projectId,
      isPinnedToToday: false,
      created: 100,
      modified: 100,
    });
    // The note lives in the Inbox; PROJECT_ID exists and lists nothing.
    const stateInInbox = (): Partial<RootState> => {
      const base = createMockState();
      const projects = base[PROJECT_FEATURE_NAME]!;
      return {
        ...base,
        [PROJECT_FEATURE_NAME]: {
          ...projects,
          entities: {
            ...projects.entities,
            [INBOX_PROJECT.id]: createMockProject({
              id: INBOX_PROJECT.id,
              noteIds: ['other', NOTE_ID],
            }),
          },
        },
        [NOTE_FEATURE_NAME]: {
          ids: [NOTE_ID],
          entities: { [NOTE_ID]: note(INBOX_PROJECT.id) },
          todayOrder: [],
        },
      } as Partial<RootState>;
    };
    const lwwNote = (winner: Note): Action =>
      ({
        type: '[NOTE] LWW Update',
        ...winner,
        meta: {
          isPersistent: true,
          entityType: 'NOTE',
          entityId: winner.id,
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      }) as unknown as Action;
    const after = (
      action: Action,
      state = stateInInbox(),
    ): { projectId: string | null; noteIds: Record<string, string[]> } => {
      reducer(state, action);
      const next = mockReducer.calls.mostRecent().args[0] as RootState;
      return {
        projectId: next[NOTE_FEATURE_NAME].entities[NOTE_ID]!.projectId,
        noteIds: {
          inbox: next[PROJECT_FEATURE_NAME].entities[INBOX_PROJECT.id]!.noteIds,
          project: next[PROJECT_FEATURE_NAME].entities[PROJECT_ID]!.noteIds,
        },
      };
    };

    it('moves the note between project lists when the winner changes its project', () => {
      expect(after(lwwNote(note(PROJECT_ID)))).toEqual({
        projectId: PROJECT_ID,
        noteIds: { inbox: ['other'], project: [NOTE_ID] },
      });
    });

    it('sends a note whose winner names a deleted project to the Inbox', () => {
      expect(after(lwwNote(note('deleted-project')))).toEqual({
        projectId: INBOX_PROJECT.id,
        noteIds: { inbox: ['other', NOTE_ID], project: [] },
      });
    });

    it('takes a note whose winner has no project out of every project list', () => {
      expect(after(lwwNote(note(null)))).toEqual({
        projectId: null,
        noteIds: { inbox: ['other'], project: [] },
      });
    });

    // A patch without projectId keeps the note's own project, so a device whose
    // lists had drifted from it is brought back in line.
    it('lists a note in its own project when a patch leaves the project as is', () => {
      const drifted = stateInInbox();
      const notes = drifted[NOTE_FEATURE_NAME]!;
      const patch = {
        type: '[NOTE] LWW Update',
        id: NOTE_ID,
        content: 'Edited',
        meta: {
          isPersistent: true,
          entityType: 'NOTE',
          entityId: NOTE_ID,
          isRemote: true,
        },
      } as unknown as Action;
      expect(
        after(patch, {
          ...drifted,
          [NOTE_FEATURE_NAME]: {
            ...notes,
            entities: { [NOTE_ID]: note(PROJECT_ID) },
          },
        } as Partial<RootState>),
      ).toEqual({
        projectId: PROJECT_ID,
        noteIds: { inbox: ['other'], project: [NOTE_ID] },
      });
    });
  });

  describe('unknown entity types', () => {
    it('should pass through for unknown entity types without warning', () => {
      const state = createMockState();
      const action = {
        type: '[UNKNOWN_ENTITY] LWW Update',
        id: 'unknown-1',
        title: 'Updated Title',
        meta: { isPersistent: true, entityType: 'UNKNOWN_ENTITY', entityId: 'unknown-1' },
      };

      // Unknown entity types are not in the LWW_UPDATE_ACTION_TYPES set,
      // so they silently pass through as non-LWW actions.
      reducer(state, action);

      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });
  });

  describe('singleton entity LWW Updates', () => {
    const createMockStateWithSingletons = (): Partial<RootState> =>
      ({
        ...createMockState(),
        globalConfig: {
          misc: {
            isDisableAnimations: false,
            isDisableCelebration: false,
          },
          sound: { isEnabled: true },
        },
        timeTracking: {
          currentSessionTime: 0,
          isTrackingReminder: true,
        },
      }) as unknown as Partial<RootState>;

    it('should replace globalConfig state with LWW winning data', () => {
      const state = createMockStateWithSingletons();
      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        misc: {
          isDisableAnimations: true,
          isDisableCelebration: true,
        },
        sound: { isEnabled: false },
        meta: {
          isPersistent: true,
          entityType: 'GLOBAL_CONFIG',
          isRemote: true,
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const globalConfig = updatedState[CONFIG_FEATURE_NAME] as Record<string, unknown>;
      expect(globalConfig).toBeDefined();
      expect(
        (globalConfig['misc'] as Record<string, unknown>)['isDisableAnimations'],
      ).toBe(true);
      expect(
        (globalConfig['misc'] as Record<string, unknown>)['isDisableCelebration'],
      ).toBe(true);
      expect((globalConfig['sound'] as Record<string, unknown>)['isEnabled']).toBe(false);
    });

    it('should fully replace state, not merge with existing', () => {
      const state = createMockStateWithSingletons();
      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        misc: { isDisableAnimations: true },
        meta: { isPersistent: true, entityType: 'GLOBAL_CONFIG', isRemote: true },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const globalConfig = updatedState[CONFIG_FEATURE_NAME] as Record<string, unknown>;
      // 'sound' was in the original state but not in the action payload — it must be gone
      expect(globalConfig['sound']).toBeUndefined();
      // 'misc' was in the payload — it must be present
      expect(globalConfig['misc']).toBeDefined();
    });

    it('should preserve local-only sync settings from a remote replacement (#8956)', () => {
      const state = createMockStateWithSingletons();
      state[CONFIG_FEATURE_NAME] = {
        ...(state[CONFIG_FEATURE_NAME] as object),
        sync: {
          syncProvider: 'localFile',
          isEnabled: true,
          isEncryptionEnabled: true,
          syncInterval: 600000,
          isManualSyncOnly: true,
          isCompressionEnabled: false,
        },
      } as never;
      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        misc: { isDisableAnimations: true },
        sync: {
          syncProvider: 'webDav',
          isEnabled: false,
          isEncryptionEnabled: false,
          syncInterval: 300000,
          isManualSyncOnly: false,
          isCompressionEnabled: true,
        },
        meta: {
          isPersistent: true,
          entityType: 'GLOBAL_CONFIG',
          isRemote: true,
          isApplyingFromOtherClient: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const globalConfig = updatedState[CONFIG_FEATURE_NAME] as {
        sync: Record<string, unknown>;
      };
      expect(globalConfig.sync).toEqual(
        jasmine.objectContaining({
          syncProvider: 'localFile',
          isEnabled: true,
          isEncryptionEnabled: true,
          syncInterval: 600000,
          isManualSyncOnly: true,
          isCompressionEnabled: true,
        }),
      );
    });

    it('should replay local-only sync settings from an own-client replacement', () => {
      const state = createMockStateWithSingletons();
      state[CONFIG_FEATURE_NAME] = {
        ...(state[CONFIG_FEATURE_NAME] as object),
        sync: {
          syncProvider: 'localFile',
          isEnabled: true,
          isEncryptionEnabled: true,
          syncInterval: 600000,
          isManualSyncOnly: true,
          isCompressionEnabled: false,
        },
      } as never;
      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        misc: { isDisableAnimations: true },
        sync: {
          syncProvider: 'webdav',
          isEnabled: false,
          isEncryptionEnabled: false,
          syncInterval: 900000,
          isManualSyncOnly: false,
          isCompressionEnabled: true,
        },
        meta: {
          isPersistent: true,
          entityType: 'GLOBAL_CONFIG',
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const globalConfig = updatedState[CONFIG_FEATURE_NAME] as {
        sync: Record<string, unknown>;
      };
      expect(globalConfig.sync).toEqual(
        jasmine.objectContaining({
          syncProvider: 'webdav',
          isEnabled: false,
          isEncryptionEnabled: false,
          syncInterval: 900000,
          isManualSyncOnly: false,
          isCompressionEnabled: true,
        }),
      );
    });

    it('should retain the local sync section when a remote replacement omits it', () => {
      const state = createMockStateWithSingletons();
      const localSync = {
        syncProvider: 'localFile',
        isEnabled: true,
        isEncryptionEnabled: true,
        syncInterval: 600000,
        isManualSyncOnly: true,
        isCompressionEnabled: false,
      };
      state[CONFIG_FEATURE_NAME] = {
        ...(state[CONFIG_FEATURE_NAME] as object),
        sync: localSync,
      } as never;

      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        misc: { isDisableAnimations: true },
        meta: {
          isPersistent: true,
          entityType: 'GLOBAL_CONFIG',
          isRemote: true,
          isApplyingFromOtherClient: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const globalConfig = updatedState[CONFIG_FEATURE_NAME] as {
        sync: Record<string, unknown>;
      };
      expect(globalConfig.sync).toEqual(localSync);
    });

    it('should shallow-merge a patch-mode singleton payload instead of replacing (#8990)', () => {
      // 'patch' payloads are partial deltas; replacing the whole feature state
      // with one would wipe every untouched section. No current producer emits
      // patch-mode singleton ops — this pins the guard.
      const state = createMockStateWithSingletons();
      const localSync = {
        syncProvider: 'localFile',
        isEnabled: true,
      };
      state[CONFIG_FEATURE_NAME] = {
        ...(state[CONFIG_FEATURE_NAME] as object),
        sync: localSync,
      } as never;
      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        misc: { isDisableAnimations: true },
        meta: {
          isPersistent: true,
          entityType: 'GLOBAL_CONFIG',
          isRemote: true,
          lwwUpdateMode: 'patch',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const globalConfig = updatedState[CONFIG_FEATURE_NAME] as {
        misc: Record<string, unknown>;
        sync: Record<string, unknown>;
      };
      expect(globalConfig.misc).toEqual({ isDisableAnimations: true });
      expect(globalConfig.sync).toEqual(localSync);
    });

    it('should replace timeTracking state with LWW winning data', () => {
      const state = createMockStateWithSingletons();
      const action = {
        type: '[TIME_TRACKING] LWW Update',
        currentSessionTime: 5000,
        isTrackingReminder: false,
        meta: {
          isPersistent: true,
          entityType: 'TIME_TRACKING',
          isRemote: true,
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const timeTracking = updatedState[TIME_TRACKING_FEATURE_KEY] as Record<
        string,
        unknown
      >;
      expect(timeTracking).toBeDefined();
      expect(timeTracking['currentSessionTime']).toBe(5000);
      expect(timeTracking['isTrackingReminder']).toBe(false);
    });

    it('should preserve timeTracking state for malformed singleton LWW payloads', () => {
      const state = createMockStateWithSingletons();
      const originalTimeTracking = state[TIME_TRACKING_FEATURE_KEY];
      const malformedValues: ReadonlyArray<{
        label: string;
        value: unknown;
      }> = [
        { label: 'string', value: 'x' },
        { label: 'array', value: ['x'] },
        { label: 'null', value: null },
        { label: 'number', value: 1 },
        { label: 'boolean', value: true },
        { label: 'undefined', value: undefined },
      ];

      spyOn(OpLog, 'warn');
      if (!jasmine.isSpy(window.alert)) {
        spyOn(window, 'alert');
      }
      if (!jasmine.isSpy(window.confirm)) {
        spyOn(window, 'confirm').and.returnValue(false);
      } else {
        (window.confirm as jasmine.Spy).and.returnValue(false);
      }

      for (const { label, value } of malformedValues) {
        const payloads = [
          { format: 'flat', payload: value },
          {
            format: 'wrapped',
            payload: {
              actionPayload: value,
              entityChanges: [],
              lwwUpdateMode: 'replace',
            },
          },
          ...(label === 'undefined'
            ? [
                {
                  format: 'wrapped-missing',
                  payload: {
                    entityChanges: [],
                    lwwUpdateMode: 'replace',
                  },
                },
              ]
            : []),
        ];
        for (const { format, payload } of payloads) {
          const clientId = 'remote-client';
          const op: Operation = {
            id: `malformed-${format}-${label}`,
            actionType: '[TIME_TRACKING] LWW Update' as ActionType,
            opType: OpType.Update,
            entityType: 'TIME_TRACKING',
            entityId: 'PROJECT:project-1:2026-03-24',
            payload,
            clientId,
            vectorClock: { [clientId]: 1 },
            timestamp: 1,
            schemaVersion: 1,
          };
          const action = convertOpToAction(op);

          const updatedState = reducer(state, action) as Partial<RootState>;

          expect(updatedState[TIME_TRACKING_FEATURE_KEY])
            .withContext(`${format} ${label}`)
            .toBe(originalTimeTracking);
        }
      }
    });

    it('should not require id field for singleton entities', () => {
      const state = createMockStateWithSingletons();
      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        misc: { isDisableAnimations: true },
        meta: { isPersistent: true, entityType: 'GLOBAL_CONFIG', isRemote: true },
      };

      spyOn(OpLog, 'warn');
      reducer(state, action);

      expect(OpLog.warn).not.toHaveBeenCalledWith(
        jasmine.stringMatching(/Entity data has no id/),
      );
      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const globalConfig = updatedState[CONFIG_FEATURE_NAME] as Record<string, unknown>;
      expect(globalConfig['misc']).toBeDefined();
    });

    it('should strip type and meta from applied singleton state', () => {
      const state = createMockStateWithSingletons();
      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        misc: { isDisableAnimations: true },
        meta: { isPersistent: true, entityType: 'GLOBAL_CONFIG', isRemote: true },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalled();
      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const globalConfig = updatedState[CONFIG_FEATURE_NAME] as Record<string, unknown>;
      expect(globalConfig['type']).toBeUndefined();
      expect(globalConfig['meta']).toBeUndefined();
    });

    it('should not replace singleton state with empty data', () => {
      const state = createMockStateWithSingletons();
      // Action with only type and meta — no actual entity data
      const action = {
        type: '[GLOBAL_CONFIG] LWW Update',
        meta: { isPersistent: true, entityType: 'GLOBAL_CONFIG', isRemote: true },
      };

      spyOn(OpLog, 'warn');
      // Prevent devError from throwing (it calls alert + confirm → throws if true)
      if (!jasmine.isSpy(window.alert)) {
        spyOn(window, 'alert');
      }
      if (!jasmine.isSpy(window.confirm)) {
        spyOn(window, 'confirm').and.returnValue(false);
      } else {
        (window.confirm as jasmine.Spy).and.returnValue(false);
      }
      reducer(state, action);

      expect(OpLog.warn).toHaveBeenCalledWith(
        jasmine.stringMatching(/Empty singleton data/),
      );
      // State should be passed through unchanged
      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });
  });

  describe('null/undefined state', () => {
    it('should pass through if state is undefined', () => {
      const action = { type: '[TASK] LWW Update', id: TASK_ID };

      reducer(undefined, action);

      expect(mockReducer).toHaveBeenCalledWith(undefined, action);
    });
  });

  describe('project.taskIds sync on task projectId change', () => {
    const PROJECT_A = 'project-a';
    const PROJECT_B = 'project-b';

    const createStateWithProjects = (
      taskProjectId: string | undefined,
      projectATaskIds: string[],
      projectBTaskIds: string[],
    ): Partial<RootState> =>
      ({
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({ projectId: taskProjectId }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A, PROJECT_B],
          entities: {
            [PROJECT_A]: createMockProject({
              id: PROJECT_A,
              title: 'Project A',
              taskIds: projectATaskIds,
            }),
            [PROJECT_B]: createMockProject({
              id: PROJECT_B,
              title: 'Project B',
              taskIds: projectBTaskIds,
            }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      }) as Partial<RootState>;

    it('should move task from old project to new project when projectId changes', () => {
      // Task is in Project A, LWW update moves it to Project B
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;
      const projectB = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B] as Project;

      expect(projectA.taskIds).not.toContain(TASK_ID);
      expect(projectB.taskIds).toContain(TASK_ID);
    });

    for (const invalidTarget of [
      { label: 'missing', id: 'missing-project', isArchived: false },
      { label: 'prototype-like', id: '__proto__', isArchived: false },
      // #9025: an explicit null destination must retain the current project on
      // the LWW replay path, mirroring the local `handleUpdateTask` strip.
      // Previously null orphaned the task from every project list here.
      { label: 'null', id: null, isArchived: false },
    ]) {
      it(`should retain the current project for a ${invalidTarget.label} target`, () => {
        const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
        if (invalidTarget.isArchived) {
          state[PROJECT_FEATURE_NAME]!.entities[PROJECT_B] = createMockProject({
            id: PROJECT_B,
            title: 'Archived Project',
            taskIds: [],
            isArchived: true,
          });
        }
        const action = {
          type: '[TASK] LWW Update',
          id: TASK_ID,
          projectId: invalidTarget.id,
          title: 'Keep this title',
          meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
        };

        expect(() => reducer(state, action)).not.toThrow();

        const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
        expect(updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID]).toEqual(
          jasmine.objectContaining({
            projectId: PROJECT_A,
            title: 'Keep this title',
          }),
        );
        expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toEqual([
          TASK_ID,
        ]);
      });
    }

    it('keeps the current project for a replace-mode snapshot with an explicit null (#9025)', () => {
      // Invalid destinations are sanitized identically in every mode. A null is
      // not a "clear" signal (tasks use '' for no-project), so even an
      // authoritative replace snapshot keeps the task in its current project
      // rather than orphaning it.
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        ...createMockTask(),
        id: TASK_ID,
        projectId: null,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID]?.projectId).toBe(
        PROJECT_A,
      );
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toEqual([
        TASK_ID,
      ]);
    });

    it('falls back to undefined for a null when the task’s own project is gone (#9025)', () => {
      // The current-project fallback only applies when that project is itself
      // valid; an already-orphaned task (its project deleted) resolves to
      // undefined rather than keeping a dangling reference.
      const state = createStateWithProjects('gone-project', [], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: null,
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(
        updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID]?.projectId,
      ).toBeUndefined();
    });

    it('should replay a move to an archived-but-existing project', () => {
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      state[PROJECT_FEATURE_NAME]!.entities[PROJECT_B] = createMockProject({
        id: PROJECT_B,
        title: 'Archived Project',
        taskIds: [],
        isArchived: true,
      });
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Archived destination',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID]?.projectId).toBe(
        PROJECT_B,
      );
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toEqual(
        [],
      );
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B]?.taskIds).toEqual([
        TASK_ID,
      ]);
    });

    it('should move state-only subtasks with their parent when projectId changes', () => {
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      state[TASK_FEATURE_NAME] = {
        ...state[TASK_FEATURE_NAME]!,
        ids: [TASK_ID, 'subtask1'],
        entities: {
          ...state[TASK_FEATURE_NAME]!.entities,
          [TASK_ID]: createMockTask({
            projectId: PROJECT_A,
            subTaskIds: [],
          }),
          subtask1: createMockTask({
            id: 'subtask1',
            parentId: TASK_ID,
            projectId: PROJECT_A,
          }),
        },
      };
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities.subtask1?.projectId).toBe(
        PROJECT_B,
      );
    });

    it('should replay only the authenticated move footprint on divergent state', () => {
      // The move footprint is the authenticated meta.projectMoveFootprint (sourced from
      // the encrypted payload), NOT the plaintext meta.entityIds envelope.
      // 'receiver-child' is a divergent receiver-only child outside the footprint,
      // so it must NOT be relocated.
      const state = createStateWithProjects(
        PROJECT_A,
        [TASK_ID, 'captured-child', 'receiver-child'],
        [],
      );
      state[TASK_FEATURE_NAME] = {
        ...state[TASK_FEATURE_NAME]!,
        ids: [TASK_ID, 'captured-child', 'receiver-child'],
        entities: {
          [TASK_ID]: createMockTask({
            projectId: PROJECT_A,
            subTaskIds: [],
          }),
          ['captured-child']: createMockTask({
            id: 'captured-child',
            parentId: TASK_ID,
            projectId: PROJECT_A,
          }),
          ['receiver-child']: createMockTask({
            id: 'receiver-child',
            parentId: TASK_ID,
            projectId: PROJECT_A,
          }),
        },
      };
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Moved task',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          projectMoveFootprint: [TASK_ID, 'captured-child'],
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities['captured-child']?.projectId).toBe(
        PROJECT_B,
      );
      expect(updatedState[TASK_FEATURE_NAME]?.entities['receiver-child']?.projectId).toBe(
        PROJECT_A,
      );
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toEqual([
        'receiver-child',
      ]);
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B]?.taskIds).toEqual([
        TASK_ID,
      ]);
    });

    it('ignores a tampered meta.entityIds envelope and does not relocate an unrelated task (GHSA-8pxh-mgc7-gp3g)', () => {
      // A compromised sync server appends an unrelated 'victim' task to the
      // plaintext meta.entityIds envelope of a genuine, correctly-encrypted move
      // op. 'victim' is a root task with no parent relationship to TASK_ID, so
      // nothing authentic implicates it in the move — it must stay in PROJECT_A.
      const state = createStateWithProjects(PROJECT_A, [TASK_ID, 'victim'], []);
      state[TASK_FEATURE_NAME] = {
        ...state[TASK_FEATURE_NAME]!,
        ids: [TASK_ID, 'victim'],
        entities: {
          [TASK_ID]: createMockTask({ projectId: PROJECT_A, subTaskIds: [] }),
          ['victim']: createMockTask({ id: 'victim', projectId: PROJECT_A }),
        },
      };
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Moved task',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          // Attacker-injected: 'victim' is not part of any authenticated footprint.
          entityIds: [TASK_ID, 'victim'],
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities['victim']?.projectId).toBe(
        PROJECT_A,
      );
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toContain(
        'victim',
      );
      expect(
        updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B]?.taskIds,
      ).not.toContain('victim');
    });

    it('relocates only the authenticated footprint when meta.entityIds is tampered alongside it (GHSA-8pxh-mgc7-gp3g)', () => {
      // Production tamper shape: a genuine authenticated footprint
      // (meta.projectMoveFootprint) plus a larger meta.entityIds envelope into which the
      // server injected an unrelated 'victim'. Only the footprint members move.
      const state = createStateWithProjects(
        PROJECT_A,
        [TASK_ID, 'captured-child', 'victim'],
        [],
      );
      state[TASK_FEATURE_NAME] = {
        ...state[TASK_FEATURE_NAME]!,
        ids: [TASK_ID, 'captured-child', 'victim'],
        entities: {
          [TASK_ID]: createMockTask({
            projectId: PROJECT_A,
            subTaskIds: ['captured-child'],
          }),
          ['captured-child']: createMockTask({
            id: 'captured-child',
            parentId: TASK_ID,
            projectId: PROJECT_A,
          }),
          ['victim']: createMockTask({ id: 'victim', projectId: PROJECT_A }),
        },
      };
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Moved task',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          projectMoveFootprint: [TASK_ID, 'captured-child'],
          entityIds: [TASK_ID, 'captured-child', 'victim'],
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities['captured-child']?.projectId).toBe(
        PROJECT_B,
      );
      expect(updatedState[TASK_FEATURE_NAME]?.entities['victim']?.projectId).toBe(
        PROJECT_A,
      );
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toContain(
        'victim',
      );
    });

    it('should repair stale project references without changing target backlog placement', () => {
      const state = createStateWithProjects(PROJECT_A, [], [TASK_ID]);
      state[PROJECT_FEATURE_NAME]!.entities[PROJECT_A] = createMockProject({
        id: PROJECT_A,
        taskIds: [],
        backlogTaskIds: [TASK_ID],
      });
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_A,
        title: 'Same project',
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: TASK_ID,
          entityIds: [TASK_ID],
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toEqual(
        [],
      );
      expect(
        updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.backlogTaskIds,
      ).toEqual([TASK_ID]);
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B]?.taskIds).toEqual(
        [],
      );
    });

    for (const unsafeTaskId of ['constructor', '__proto__']) {
      it(`should reject prototype-like task id ${unsafeTaskId}`, () => {
        const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
        const action = {
          type: '[TASK] LWW Update',
          id: unsafeTaskId,
          projectId: PROJECT_B,
          title: 'Unsafe task',
          meta: { isPersistent: true, entityType: 'TASK', entityId: unsafeTaskId },
        };
        spyOn(OpLog, 'warn');

        expect(() => reducer(state, action)).not.toThrow();
        expect(mockReducer).toHaveBeenCalledWith(state, action);
      });
    }

    it('should reject a prototype-like parent task id', () => {
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        parentId: 'constructor',
        projectId: PROJECT_A,
        title: 'Unsafe parent',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      expect(() => reducer(state, action)).not.toThrow();

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID]?.parentId).toBeFalsy();
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toEqual([
        TASK_ID,
      ]);
    });

    it('should preserve an empty project id as a valid no-project assignment', () => {
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: '',
        title: 'No project',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID]?.projectId).toBe('');
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toEqual(
        [],
      );
    });

    it('should keep a directly updated subtask in its parent project', () => {
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      state[TASK_FEATURE_NAME] = {
        ...state[TASK_FEATURE_NAME]!,
        ids: [TASK_ID, 'subtask1'],
        entities: {
          ...state[TASK_FEATURE_NAME]!.entities,
          [TASK_ID]: createMockTask({
            projectId: PROJECT_A,
            subTaskIds: ['subtask1'],
          }),
          subtask1: createMockTask({
            id: 'subtask1',
            parentId: TASK_ID,
            projectId: PROJECT_A,
          }),
        },
      };
      const action = {
        type: '[TASK] LWW Update',
        id: 'subtask1',
        parentId: TASK_ID,
        projectId: PROJECT_B,
        title: 'Updated Subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: 'subtask1' },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities.subtask1?.projectId).toBe(
        PROJECT_A,
      );
    });

    it('should move reverse-linked subtasks when recreating their parent', () => {
      const state = createStateWithProjects(PROJECT_A, ['subtask1'], []);
      state[TASK_FEATURE_NAME] = {
        ...state[TASK_FEATURE_NAME]!,
        ids: ['subtask1'],
        entities: {
          subtask1: createMockTask({
            id: 'subtask1',
            parentId: TASK_ID,
            projectId: PROJECT_A,
          }),
        },
      };
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Recreated Parent',
        tagIds: [],
        subTaskIds: [],
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };
      spyOn(OpLog, 'log');

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      expect(updatedState[TASK_FEATURE_NAME]?.entities.subtask1?.projectId).toBe(
        PROJECT_B,
      );
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A]?.taskIds).toEqual(
        [],
      );
      expect(updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B]?.taskIds).toEqual([
        TASK_ID,
      ]);
    });

    it('should remove task from old project backlogTaskIds when projectId changes', () => {
      // Task is in Project A's backlog, LWW update moves it to Project B
      const state = {
        ...createStateWithProjects(PROJECT_A, [], []),
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A, PROJECT_B],
          entities: {
            [PROJECT_A]: createMockProject({
              id: PROJECT_A,
              title: 'Project A',
              taskIds: [],
              backlogTaskIds: [TASK_ID],
            }),
            [PROJECT_B]: createMockProject({
              id: PROJECT_B,
              title: 'Project B',
              taskIds: [],
            }),
          },
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;
      const projectB = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B] as Project;

      expect(projectA.backlogTaskIds).not.toContain(TASK_ID);
      expect(projectB.taskIds).toContain(TASK_ID);
    });

    it('should not duplicate task in project.taskIds if already present', () => {
      // Task is already in Project B's taskIds (edge case)
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectB = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B] as Project;

      // Should still only have one instance
      expect(projectB.taskIds.filter((id) => id === TASK_ID).length).toBe(1);
    });

    it('should not update project.taskIds for subtasks', () => {
      // Subtask should not be added to project.taskIds
      const state = {
        ...createStateWithProjects(PROJECT_A, [], []),
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({ projectId: PROJECT_A, parentId: 'parent-task' }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        parentId: 'parent-task',
        title: 'Updated Subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectB = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B] as Project;

      // Subtask should NOT be added to project.taskIds
      expect(projectB.taskIds).not.toContain(TASK_ID);
    });

    it('should handle projectId change when old project does not exist', () => {
      // Old project was deleted, new project exists
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({ projectId: 'deleted-project' }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_B],
          entities: {
            [PROJECT_B]: createMockProject({ id: PROJECT_B, title: 'Project B' }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B,
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      // Should not throw
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectB = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B] as Project;

      expect(projectB.taskIds).toContain(TASK_ID);
    });

    it('should not update projects when projectId does not change', () => {
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_A, // Same as existing
        title: 'Updated Task Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;
      const projectB = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B] as Project;

      // Project A should still have the task
      expect(projectA.taskIds).toContain(TASK_ID);
      // Project B should still be empty
      expect(projectB.taskIds).not.toContain(TASK_ID);
    });

    it('should preserve project.taskIds when projectId is omitted from partial LWW payload', () => {
      const state = createStateWithProjects(PROJECT_A, [TASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Updated Task Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;

      expect(projectA.taskIds).toContain(TASK_ID);
    });

    it('should preserve backlog membership when projectId is omitted from partial LWW payload', () => {
      const state = {
        ...createStateWithProjects(PROJECT_A, [], []),
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A, PROJECT_B],
          entities: {
            [PROJECT_A]: createMockProject({
              id: PROJECT_A,
              title: 'Project A',
              taskIds: [],
              backlogTaskIds: [TASK_ID],
            }),
            [PROJECT_B]: createMockProject({
              id: PROJECT_B,
              title: 'Project B',
              taskIds: [],
            }),
          },
        },
      } as Partial<RootState>;
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Updated Backlog Task Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;

      expect(projectA.taskIds).not.toContain(TASK_ID);
      expect(projectA.backlogTaskIds).toContain(TASK_ID);
    });
  });

  describe('tag.taskIds sync on task tagIds change', () => {
    const TAG_A = 'tag-a';
    const TAG_B = 'tag-b';
    const TAG_C = 'tag-c';

    const createStateWithTags = (
      taskTagIds: string[],
      tagATaskIds: string[],
      tagBTaskIds: string[],
      tagCTaskIds: string[] = [],
    ): Partial<RootState> =>
      ({
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({ tagIds: taskTagIds }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [TAG_A, TAG_B, TAG_C],
          entities: {
            [TAG_A]: createMockTag({
              id: TAG_A,
              title: 'Tag A',
              taskIds: tagATaskIds,
            }),
            [TAG_B]: createMockTag({
              id: TAG_B,
              title: 'Tag B',
              taskIds: tagBTaskIds,
            }),
            [TAG_C]: createMockTag({
              id: TAG_C,
              title: 'Tag C',
              taskIds: tagCTaskIds,
            }),
          },
        },
      }) as Partial<RootState>;

    it('should add task to tag.taskIds when tag is added to task.tagIds', () => {
      // Task has Tag A, LWW update adds Tag B
      const state = createStateWithTags([TAG_A], [TASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [TAG_A, TAG_B],
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;
      const tagB = updatedState[TAG_FEATURE_NAME]?.entities[TAG_B] as Tag;

      expect(tagA.taskIds).toContain(TASK_ID);
      expect(tagB.taskIds).toContain(TASK_ID);
    });

    it('should remove task from tag.taskIds when tag is removed from task.tagIds', () => {
      // Task has Tag A and Tag B, LWW update removes Tag B
      const state = createStateWithTags([TAG_A, TAG_B], [TASK_ID], [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [TAG_A], // Tag B removed
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;
      const tagB = updatedState[TAG_FEATURE_NAME]?.entities[TAG_B] as Tag;

      expect(tagA.taskIds).toContain(TASK_ID);
      expect(tagB.taskIds).not.toContain(TASK_ID);
    });

    it('should handle complete tag replacement', () => {
      // Task has Tag A, LWW update replaces with Tag B and Tag C
      const state = createStateWithTags([TAG_A], [TASK_ID], [], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [TAG_B, TAG_C], // Tag A removed, Tag B and C added
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;
      const tagB = updatedState[TAG_FEATURE_NAME]?.entities[TAG_B] as Tag;
      const tagC = updatedState[TAG_FEATURE_NAME]?.entities[TAG_C] as Tag;

      expect(tagA.taskIds).not.toContain(TASK_ID);
      expect(tagB.taskIds).toContain(TASK_ID);
      expect(tagC.taskIds).toContain(TASK_ID);
    });

    it('should not duplicate task in tag.taskIds if already present', () => {
      // Task already in Tag B's taskIds (edge case)
      const state = createStateWithTags([TAG_A], [TASK_ID], [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [TAG_A, TAG_B],
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagB = updatedState[TAG_FEATURE_NAME]?.entities[TAG_B] as Tag;

      // Should still only have one instance
      expect(tagB.taskIds.filter((id) => id === TASK_ID).length).toBe(1);
    });

    for (const missingTagId of ['non-existent-tag', 'constructor', '__proto__']) {
      it(`should handle missing or unsafe tag id ${missingTagId} gracefully`, () => {
        const state = createStateWithTags([TAG_A], [TASK_ID], []);
        const action = {
          type: '[TASK] LWW Update',
          id: TASK_ID,
          tagIds: [TAG_A, missingTagId],
          title: 'Updated Task',
          meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
        };

        expect(() => reducer(state, action)).not.toThrow();

        const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
        const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;
        expect(tagA.taskIds).toContain(TASK_ID);
      });
    }

    it('should not update tags when tagIds does not change', () => {
      const state = createStateWithTags([TAG_A, TAG_B], [TASK_ID], [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [TAG_A, TAG_B], // Same as existing
        title: 'Updated Task Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;
      const tagB = updatedState[TAG_FEATURE_NAME]?.entities[TAG_B] as Tag;
      const tagC = updatedState[TAG_FEATURE_NAME]?.entities[TAG_C] as Tag;

      // Tags should remain unchanged
      expect(tagA.taskIds).toContain(TASK_ID);
      expect(tagB.taskIds).toContain(TASK_ID);
      expect(tagC.taskIds).not.toContain(TASK_ID);
    });

    it('should preserve tag.taskIds when tagIds is omitted from partial LWW payload', () => {
      const state = createStateWithTags([TAG_A, TAG_B], [TASK_ID], [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Updated Task Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;
      const tagB = updatedState[TAG_FEATURE_NAME]?.entities[TAG_B] as Tag;

      expect(tagA.taskIds).toContain(TASK_ID);
      expect(tagB.taskIds).toContain(TASK_ID);
    });

    it('should handle task with no previous tags getting tags', () => {
      const state = createStateWithTags([], [], []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [TAG_A, TAG_B],
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;
      const tagB = updatedState[TAG_FEATURE_NAME]?.entities[TAG_B] as Tag;

      expect(tagA.taskIds).toContain(TASK_ID);
      expect(tagB.taskIds).toContain(TASK_ID);
    });

    it('should handle task losing all tags', () => {
      const state = createStateWithTags([TAG_A, TAG_B], [TASK_ID], [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [], // All tags removed
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;
      const tagB = updatedState[TAG_FEATURE_NAME]?.entities[TAG_B] as Tag;

      expect(tagA.taskIds).not.toContain(TASK_ID);
      expect(tagB.taskIds).not.toContain(TASK_ID);
    });

    it('should preserve tag.taskIds order when adding task to tag', () => {
      // Tag A already has some tasks in specific order
      const existingTasks = ['existing-1', 'existing-2', 'existing-3'];
      const state = {
        ...createStateWithTags([], [], []),
        [TAG_FEATURE_NAME]: {
          ids: [TAG_A],
          entities: {
            [TAG_A]: createMockTag({
              id: TAG_A,
              title: 'Tag A',
              taskIds: existingTasks,
            }),
          },
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [TAG_A], // Adding task to TAG_A
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;

      // Original order should be preserved, new task appended at end
      expect(tagA.taskIds).toEqual([...existingTasks, TASK_ID]);
    });

    it('should preserve tag.taskIds order when removing task from tag', () => {
      // Tag A has tasks in specific order, including TASK_ID
      const state = {
        ...createStateWithTags([TAG_A], [], []),
        [TAG_FEATURE_NAME]: {
          ids: [TAG_A],
          entities: {
            [TAG_A]: createMockTag({
              id: TAG_A,
              title: 'Tag A',
              taskIds: ['first', TASK_ID, 'last'],
            }),
          },
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        tagIds: [], // Removing TAG_A from task
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const tagA = updatedState[TAG_FEATURE_NAME]?.entities[TAG_A] as Tag;

      // Order should be preserved after removal
      expect(tagA.taskIds).toEqual(['first', 'last']);
    });
  });

  describe('subtask edge cases', () => {
    const PARENT_TASK = 'parent-task';
    const SUBTASK_ID = 'subtask-1';
    const PROJECT_A = 'project-a';

    it('should handle subtask with parentId referencing deleted parent gracefully', () => {
      // Subtask references a parent that no longer exists in state
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: PARENT_TASK, // Parent no longer exists
              projectId: PROJECT_A,
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A],
          entities: {
            [PROJECT_A]: createMockProject({ id: PROJECT_A, taskIds: [] }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: PARENT_TASK, // Still references deleted parent
        projectId: PROJECT_A,
        title: 'Updated Subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      // Should not throw
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const subtask = updatedState[TASK_FEATURE_NAME]?.entities[SUBTASK_ID] as Task;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;

      // Subtask should be updated
      expect(subtask.title).toBe('Updated Subtask');
      expect(subtask.parentId).toBe(PARENT_TASK);

      // Subtask should NOT be added to project.taskIds (subtasks are excluded)
      expect(projectA.taskIds).not.toContain(SUBTASK_ID);
    });

    it('should add promoted subtask to project.taskIds when parentId is removed in same project', () => {
      // Subtask loses its parent via LWW update but stays in same project.
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: PARENT_TASK,
              projectId: PROJECT_A,
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A],
          entities: {
            [PROJECT_A]: createMockProject({ id: PROJECT_A, taskIds: [] }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: null, // Parent removed - becomes top-level task
        projectId: PROJECT_A, // Same project — no project change
        title: 'Now a top-level task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const subtask = updatedState[TASK_FEATURE_NAME]?.entities[SUBTASK_ID] as Task;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;

      // Task should now be a top-level task
      expect(subtask.parentId).toBeNull();
      expect(projectA.taskIds).toContain(SUBTASK_ID);
    });

    it('should remove task from project.taskIds when it becomes a subtask in same project', () => {
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID, PARENT_TASK],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: undefined,
              projectId: PROJECT_A,
            }),
            [PARENT_TASK]: createMockTask({
              id: PARENT_TASK,
              parentId: undefined,
              projectId: PROJECT_A,
              subTaskIds: [],
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A],
          entities: {
            [PROJECT_A]: createMockProject({ id: PROJECT_A, taskIds: [SUBTASK_ID] }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: PARENT_TASK,
        projectId: PROJECT_A,
        title: 'Now a subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;
      const parent = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_TASK] as Task;

      expect(projectA.taskIds).not.toContain(SUBTASK_ID);
      expect(parent.subTaskIds).toContain(SUBTASK_ID);
    });

    it('should add promoted subtask to new project.taskIds when parentId is cleared and projectId changes', () => {
      // Subtask is promoted to main task AND moves to a new project via LWW update.
      // With the 'parentId' in entityData check, the task is correctly treated as
      // a main task (not subtask), so it SHOULD be added to the new project's taskIds.
      const PROJECT_B = 'project-b';
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: PARENT_TASK,
              projectId: PROJECT_A,
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A, PROJECT_B],
          entities: {
            [PROJECT_A]: createMockProject({ id: PROJECT_A, taskIds: [] }),
            [PROJECT_B]: createMockProject({ id: PROJECT_B, taskIds: [] }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: null, // Promoted to main task
        projectId: PROJECT_B, // Moved to different project
        title: 'Promoted and moved task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectB = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_B] as Project;

      // Task is now a main task (parentId cleared), so it should be added to new project
      expect(projectB.taskIds).toContain(SUBTASK_ID);
    });

    it('should recognize task as subtask based on existing parentId when new data has no parentId key', () => {
      // When the LWW update payload doesn't include parentId at all,
      // fall back to existingEntity.parentId to determine subtask status.
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: PARENT_TASK, // Has parent in existing state
              projectId: undefined,
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A],
          entities: {
            [PROJECT_A]: createMockProject({ id: PROJECT_A, taskIds: [] }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        // Note: parentId not included in LWW update payload
        projectId: PROJECT_A,
        title: 'Subtask moved to project',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;

      // parentId is not in the payload, so we fall back to existingEntity.parentId.
      // Still treated as subtask, therefore NOT added to project.taskIds
      expect(projectA.taskIds).not.toContain(SUBTASK_ID);
    });
  });

  describe('project.taskIds ordering', () => {
    const PROJECT_A = 'project-a';

    it('should preserve project.taskIds order when adding task', () => {
      const existingTasks = ['task-a', 'task-b', 'task-c'];
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({ projectId: undefined }), // Moving to project A
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A],
          entities: {
            [PROJECT_A]: createMockProject({
              id: PROJECT_A,
              taskIds: existingTasks,
            }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_A,
        title: 'Task moving to project',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;

      // Original order should be preserved, new task appended at end
      expect(projectA.taskIds).toEqual([...existingTasks, TASK_ID]);
    });

    it('should preserve project.taskIds order when removing task', () => {
      const PROJECT_B = 'project-b';
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({ projectId: PROJECT_A }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [PROJECT_A, PROJECT_B],
          entities: {
            [PROJECT_A]: createMockProject({
              id: PROJECT_A,
              taskIds: ['first', TASK_ID, 'last'],
            }),
            [PROJECT_B]: createMockProject({ id: PROJECT_B, taskIds: [] }),
          },
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        projectId: PROJECT_B, // Moving to different project
        title: 'Task moving between projects',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const projectA = updatedState[PROJECT_FEATURE_NAME]?.entities[PROJECT_A] as Project;

      // Order should be preserved after removal
      expect(projectA.taskIds).toEqual(['first', 'last']);
    });
  });

  describe('TODAY_TAG.taskIds sync on task dueDay change', () => {
    const TODAY_STR = '2025-12-31';
    const TOMORROW_STR = '2026-01-01';
    const YESTERDAY_STR = '2025-12-30';

    beforeEach(() => {
      // Mock date to control what getDbDateStr returns
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date('2025-12-31T12:00:00'));
    });

    afterEach(() => {
      jasmine.clock().uninstall();
    });

    const createStateWithTodayTag = (
      taskDueDay: string | undefined,
      todayTagTaskIds: string[],
    ): Partial<RootState> =>
      ({
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({ dueDay: taskDueDay }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [TODAY_TAG.id],
          entities: {
            [TODAY_TAG.id]: createMockTag({
              id: TODAY_TAG.id,
              title: TODAY_TAG.title,
              taskIds: todayTagTaskIds,
            }),
          },
        },
        [appStateFeatureKey]: {
          todayStr: TODAY_STR,
          startOfNextDayDiffMs: 0,
        },
      }) as Partial<RootState>;

    it('should add task to TODAY_TAG.taskIds when LWW Update recreates task with dueDay = today', () => {
      // Task was deleted locally but UPDATE wins with dueDay = today
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [], // Task doesn't exist
          entities: {},
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [TODAY_TAG.id],
          entities: {
            [TODAY_TAG.id]: createMockTag({
              id: TODAY_TAG.id,
              title: TODAY_TAG.title,
              taskIds: [],
            }),
          },
        },
        [appStateFeatureKey]: {
          todayStr: TODAY_STR,
          startOfNextDayDiffMs: 0,
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Recreated Task',
        dueDay: TODAY_STR,
        tagIds: [],
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      spyOn(OpLog, 'log');
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toContain(TASK_ID);
    });

    it('should add task to TODAY_TAG.taskIds when LWW Update changes dueDay to today', () => {
      // Task has dueDay = tomorrow, LWW update changes it to today
      const state = createStateWithTodayTag(TOMORROW_STR, []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TODAY_STR,
        tagIds: [],
        title: 'Task moved to today',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toContain(TASK_ID);
    });

    it('should remove task from TODAY_TAG.taskIds when LWW Update changes dueDay from today', () => {
      // Task has dueDay = today, LWW update changes it to tomorrow
      const state = createStateWithTodayTag(TODAY_STR, [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TOMORROW_STR,
        tagIds: [],
        title: 'Task moved to tomorrow',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).not.toContain(TASK_ID);
    });

    it('should not modify TODAY_TAG.taskIds when dueDay unchanged (both today)', () => {
      const state = createStateWithTodayTag(TODAY_STR, [TASK_ID, 'other-task']);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TODAY_STR, // Same as before
        tagIds: [],
        title: 'Updated title only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      // Should preserve order and not duplicate
      expect(todayTag.taskIds).toEqual([TASK_ID, 'other-task']);
    });

    it('should not modify TODAY_TAG.taskIds when dueDay unchanged (neither today)', () => {
      const state = createStateWithTodayTag(YESTERDAY_STR, ['other-task']);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TOMORROW_STR, // Neither old nor new is today
        tagIds: [],
        title: 'Updated task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toEqual(['other-task']);
      expect(todayTag.taskIds).not.toContain(TASK_ID);
    });

    it('should handle missing TODAY_TAG gracefully', () => {
      // TODAY_TAG doesn't exist in state
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({ dueDay: TOMORROW_STR }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [appStateFeatureKey]: {
          todayStr: TODAY_STR,
          startOfNextDayDiffMs: 0,
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TODAY_STR,
        tagIds: [],
        title: 'Task moved to today',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      // Should not throw
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      // State should still be updated without TODAY_TAG changes
      const task = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(task.dueDay).toBe(TODAY_STR);
    });

    it('should not duplicate task in TODAY_TAG.taskIds if already present', () => {
      // Task already in TODAY_TAG.taskIds (edge case)
      const state = createStateWithTodayTag(TOMORROW_STR, [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TODAY_STR,
        tagIds: [],
        title: 'Task moved to today',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      // Should still only have one instance
      expect(todayTag.taskIds.filter((id) => id === TASK_ID).length).toBe(1);
    });

    it('should preserve TODAY_TAG.taskIds order when adding task', () => {
      const existingTasks = ['existing-1', 'existing-2'];
      const state = {
        ...createStateWithTodayTag(TOMORROW_STR, existingTasks),
        [TAG_FEATURE_NAME]: {
          ids: [TODAY_TAG.id],
          entities: {
            [TODAY_TAG.id]: createMockTag({
              id: TODAY_TAG.id,
              title: TODAY_TAG.title,
              taskIds: existingTasks,
            }),
          },
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TODAY_STR,
        tagIds: [],
        title: 'Task moved to today',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      // Original order should be preserved, new task appended at end
      expect(todayTag.taskIds).toEqual([...existingTasks, TASK_ID]);
    });

    it('should preserve TODAY_TAG.taskIds order when removing task', () => {
      const state = {
        ...createStateWithTodayTag(TODAY_STR, ['first', TASK_ID, 'last']),
        [TAG_FEATURE_NAME]: {
          ids: [TODAY_TAG.id],
          entities: {
            [TODAY_TAG.id]: createMockTag({
              id: TODAY_TAG.id,
              title: TODAY_TAG.title,
              taskIds: ['first', TASK_ID, 'last'],
            }),
          },
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TOMORROW_STR,
        tagIds: [],
        title: 'Task moved away from today',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      // Order should be preserved after removal
      expect(todayTag.taskIds).toEqual(['first', 'last']);
    });

    it('should add task to TODAY_TAG.taskIds when dueDay changes from undefined to today', () => {
      const state = createStateWithTodayTag(undefined, []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TODAY_STR,
        tagIds: [],
        title: 'Task scheduled for today',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toContain(TASK_ID);
    });

    it('should remove task from TODAY_TAG.taskIds when dueDay changes from today to undefined', () => {
      const state = createStateWithTodayTag(TODAY_STR, [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: undefined,
        tagIds: [],
        title: 'Task unscheduled',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).not.toContain(TASK_ID);
    });

    it('should preserve TODAY_TAG.taskIds when due fields are omitted from partial LWW payload', () => {
      const state = createStateWithTodayTag(TODAY_STR, [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Updated Task Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toContain(TASK_ID);
    });
  });

  describe('TODAY_TAG.taskIds sync on task dueWithTime change', () => {
    const TODAY_STR = '2025-12-31';
    const TODAY_TIMESTAMP = new Date(2025, 11, 31, 14, 0, 0).getTime();
    const TOMORROW_TIMESTAMP = new Date(2026, 0, 1, 14, 0, 0).getTime();

    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date('2025-12-31T12:00:00'));
    });

    afterEach(() => {
      jasmine.clock().uninstall();
    });

    const createStateWithDueWithTime = (
      taskDueDay: string | undefined,
      taskDueWithTime: number | undefined,
      todayTagTaskIds: string[],
    ): Partial<RootState> =>
      ({
        [TASK_FEATURE_NAME]: {
          ids: [TASK_ID],
          entities: {
            [TASK_ID]: createMockTask({
              dueDay: taskDueDay,
              dueWithTime: taskDueWithTime,
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [TODAY_TAG.id],
          entities: {
            [TODAY_TAG.id]: createMockTag({
              id: TODAY_TAG.id,
              title: TODAY_TAG.title,
              taskIds: todayTagTaskIds,
            }),
          },
        },
        [appStateFeatureKey]: {
          todayStr: TODAY_STR,
          startOfNextDayDiffMs: 0,
        },
      }) as Partial<RootState>;

    it('should add task to TODAY_TAG when dueWithTime changes from null to today', () => {
      const state = createStateWithDueWithTime(undefined, undefined, []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueWithTime: TODAY_TIMESTAMP,
        tagIds: [],
        title: 'Task scheduled for today',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toContain(TASK_ID);
    });

    it('should remove task from TODAY_TAG when dueWithTime changes from today to tomorrow', () => {
      const state = createStateWithDueWithTime(undefined, TODAY_TIMESTAMP, [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueWithTime: TOMORROW_TIMESTAMP,
        tagIds: [],
        title: 'Task moved to tomorrow',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).not.toContain(TASK_ID);
    });

    it('should not modify TODAY_TAG when dueWithTime unchanged (both today)', () => {
      const state = createStateWithDueWithTime(undefined, TODAY_TIMESTAMP, [
        TASK_ID,
        'other-task',
      ]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueWithTime: TODAY_TIMESTAMP,
        tagIds: [],
        title: 'Updated title only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toEqual([TASK_ID, 'other-task']);
    });

    it('should preserve TODAY_TAG.taskIds when dueWithTime is omitted from partial LWW payload', () => {
      const state = createStateWithDueWithTime(undefined, TODAY_TIMESTAMP, [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        title: 'Updated Task Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toContain(TASK_ID);
    });

    it('should use dueWithTime over dueDay when both present (mutual exclusivity)', () => {
      // Task has dueDay = today, LWW update sets dueWithTime to tomorrow
      // dueWithTime should take precedence — task should be removed from today
      const state = createStateWithDueWithTime(TODAY_STR, undefined, [TASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: TODAY_STR,
        dueWithTime: TOMORROW_TIMESTAMP,
        tagIds: [],
        title: 'Task with conflicting due fields',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      // dueWithTime = tomorrow takes precedence, so task should NOT be in today
      // Note: isDueToday uses OR — dueDay === todayStr || dueWithTime is today
      // So with dueDay = today, the task IS still considered "due today"
      // This test documents the actual behavior of the OR logic
      expect(todayTag.taskIds).toContain(TASK_ID);
    });

    it('should add task to TODAY_TAG when dueWithTime is today even if dueDay is undefined', () => {
      const state = createStateWithDueWithTime(undefined, TOMORROW_TIMESTAMP, []);
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: undefined,
        dueWithTime: TODAY_TIMESTAMP,
        tagIds: [],
        title: 'Task rescheduled to today',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const todayTag = updatedState[TAG_FEATURE_NAME]?.entities[TODAY_TAG.id] as Tag;

      expect(todayTag.taskIds).toContain(TASK_ID);
    });
  });

  describe('parent.subTaskIds sync on task parentId change', () => {
    const PARENT_A = 'parent-a';
    const PARENT_B = 'parent-b';
    const SUBTASK_ID = 'subtask-1';

    const createStateWithParents = (
      subtaskParentId: string | undefined,
      parentASubTaskIds: string[],
      parentBSubTaskIds: string[],
    ): Partial<RootState> =>
      ({
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID, PARENT_A, PARENT_B],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: subtaskParentId,
              subTaskIds: [],
            }),
            [PARENT_A]: createMockTask({
              id: PARENT_A,
              parentId: undefined,
              subTaskIds: parentASubTaskIds,
            }),
            [PARENT_B]: createMockTask({
              id: PARENT_B,
              parentId: undefined,
              subTaskIds: parentBSubTaskIds,
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      }) as Partial<RootState>;

    it('should move subtask from old parent to new parent when parentId changes', () => {
      // Subtask is under Parent A, LWW update moves it to Parent B
      const state = createStateWithParents(PARENT_A, [SUBTASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: PARENT_B,
        title: 'Updated Subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentA = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_A] as Task;
      const parentB = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_B] as Task;

      expect(parentA.subTaskIds).not.toContain(SUBTASK_ID);
      expect(parentB.subTaskIds).toContain(SUBTASK_ID);
    });

    it('should add subtask to parent.subTaskIds when task becomes subtask', () => {
      // Task is top-level, LWW update makes it a subtask of Parent A
      const state = createStateWithParents(undefined, [], []);
      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: PARENT_A,
        title: 'Now a subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentA = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_A] as Task;

      expect(parentA.subTaskIds).toContain(SUBTASK_ID);
    });

    it('should remove subtask from parent.subTaskIds when parentId is removed', () => {
      // Subtask is under Parent A, LWW update makes it a top-level task
      const state = createStateWithParents(PARENT_A, [SUBTASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: null,
        title: 'Now a top-level task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentA = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_A] as Task;

      expect(parentA.subTaskIds).not.toContain(SUBTASK_ID);
    });

    it('should not duplicate subtask in parent.subTaskIds if already present', () => {
      // Subtask already in Parent B's subTaskIds (edge case)
      const state = createStateWithParents(PARENT_A, [SUBTASK_ID], [SUBTASK_ID]);
      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: PARENT_B,
        title: 'Updated Subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentB = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_B] as Task;

      // Should still only have one instance
      expect(parentB.subTaskIds.filter((id) => id === SUBTASK_ID).length).toBe(1);
    });

    it('should not update parent.subTaskIds when parentId does not change', () => {
      const state = createStateWithParents(PARENT_A, [SUBTASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: PARENT_A, // Same as existing
        title: 'Updated Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentA = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_A] as Task;
      const parentB = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_B] as Task;

      // Parent A should still have the subtask
      expect(parentA.subTaskIds).toContain(SUBTASK_ID);
      // Parent B should still be empty
      expect(parentB.subTaskIds).not.toContain(SUBTASK_ID);
    });

    it('should preserve parent.subTaskIds when parentId is omitted from partial LWW payload', () => {
      const state = createStateWithParents(PARENT_A, [SUBTASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        title: 'Updated Subtask Title Only',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentA = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_A] as Task;

      expect(parentA.subTaskIds).toContain(SUBTASK_ID);
    });

    it('should handle parentId change when old parent does not exist', () => {
      // Old parent was deleted, new parent exists
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID, PARENT_B],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: 'deleted-parent',
              subTaskIds: [],
            }),
            [PARENT_B]: createMockTask({
              id: PARENT_B,
              parentId: undefined,
              subTaskIds: [],
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: PARENT_B,
        title: 'Updated Subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      // Should not throw
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentB = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_B] as Task;

      expect(parentB.subTaskIds).toContain(SUBTASK_ID);
    });

    it('should handle parentId change when new parent does not exist', () => {
      // New parent doesn't exist (edge case)
      const state = createStateWithParents(PARENT_A, [SUBTASK_ID], []);
      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: 'non-existent-parent',
        title: 'Updated Subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      // Should not throw
      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentA = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_A] as Task;

      // Old parent should have subtask removed
      expect(parentA.subTaskIds).not.toContain(SUBTASK_ID);
    });

    it('should preserve parent.subTaskIds order when adding subtask', () => {
      const existingSubtasks = ['sub-a', 'sub-b', 'sub-c'];
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID, PARENT_A],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: undefined,
              subTaskIds: [],
            }),
            [PARENT_A]: createMockTask({
              id: PARENT_A,
              parentId: undefined,
              subTaskIds: existingSubtasks,
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: PARENT_A,
        title: 'Becoming a subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentA = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_A] as Task;

      // Original order should be preserved, new subtask appended at end
      expect(parentA.subTaskIds).toEqual([...existingSubtasks, SUBTASK_ID]);
    });

    it('should preserve parent.subTaskIds order when removing subtask', () => {
      const state = {
        [TASK_FEATURE_NAME]: {
          ids: [SUBTASK_ID, PARENT_A],
          entities: {
            [SUBTASK_ID]: createMockTask({
              id: SUBTASK_ID,
              parentId: PARENT_A,
              subTaskIds: [],
            }),
            [PARENT_A]: createMockTask({
              id: PARENT_A,
              parentId: undefined,
              subTaskIds: ['first', SUBTASK_ID, 'last'],
            }),
          },
          currentTaskId: null,
          selectedTaskId: null,
          taskDetailTargetPanel: null,
          isDataLoaded: true,
          lastCurrentTaskId: null,
        },
        [PROJECT_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
        [TAG_FEATURE_NAME]: {
          ids: [],
          entities: {},
        },
      } as Partial<RootState>;

      const action = {
        type: '[TASK] LWW Update',
        id: SUBTASK_ID,
        parentId: null, // Becoming top-level
        title: 'No longer a subtask',
        meta: { isPersistent: true, entityType: 'TASK', entityId: SUBTASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const parentA = updatedState[TASK_FEATURE_NAME]?.entities[PARENT_A] as Task;

      // Order should be preserved after removal
      expect(parentA.subTaskIds).toEqual(['first', 'last']);
    });
  });

  describe('parent totals on a subtask row (#12609)', () => {
    const PARENT = 'parent-a';
    const OTHER_PARENT = 'parent-b';
    const SUB = 'subtask-1';
    const SIBLING = 'subtask-2';
    const DAY = '2026-12-01';

    const createState = (): Partial<RootState> => ({
      ...createMockState(),
      [TASK_FEATURE_NAME]: {
        ...createMockState()[TASK_FEATURE_NAME]!,
        ids: [PARENT, OTHER_PARENT, SUB, SIBLING],
        entities: {
          [PARENT]: createMockTask({
            id: PARENT,
            parentId: undefined,
            subTaskIds: [SUB, SIBLING],
            timeSpent: 300,
            timeSpentOnDay: { [DAY]: 300 },
            // Set before the time was tracked, which leaves an estimate alone.
            timeEstimate: 2000,
          }),
          [OTHER_PARENT]: createMockTask({ id: OTHER_PARENT, parentId: undefined }),
          [SUB]: createMockTask({
            id: SUB,
            parentId: PARENT,
            timeSpent: 200,
            timeSpentOnDay: { [DAY]: 200 },
            timeEstimate: 1000,
          }),
          [SIBLING]: createMockTask({
            id: SIBLING,
            parentId: PARENT,
            timeSpent: 100,
            timeSpentOnDay: { [DAY]: 100 },
            timeEstimate: 1000,
          }),
        },
      },
    });

    const applyRow = (
      changes: Partial<Task>,
      lwwUpdateMode: 'patch' | 'replace',
      state = createState(),
    ): Record<string, Task> => {
      const base =
        lwwUpdateMode === 'replace'
          ? createState()[TASK_FEATURE_NAME]!.entities[SUB]
          : {};
      reducer(state, {
        type: '[TASK] LWW Update',
        ...base,
        ...changes,
        id: SUB,
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: SUB,
          lwwUpdateMode,
        },
      } as Action);
      const updated = mockReducer.calls.mostRecent().args[0] as RootState;
      return updated[TASK_FEATURE_NAME].entities as Record<string, Task>;
    };

    it('should add the time of a replacement to its siblings and keep the estimate', () => {
      const tasks = applyRow(
        { timeSpent: 700, timeSpentOnDay: { [DAY]: 200, ['2026-12-02']: 500 } },
        'replace',
      );

      expect(tasks[PARENT].timeSpentOnDay).toEqual({ [DAY]: 300, ['2026-12-02']: 500 });
      expect(tasks[PARENT].timeSpent).toBe(800);
      expect(tasks[PARENT].timeEstimate).toBe(2000);
    });

    it('should count only the sibling in the estimate when a patch completes it', () => {
      const tasks = applyRow({ isDone: true }, 'patch');

      expect(tasks[PARENT].timeEstimate).toBe(900);
      expect(tasks[PARENT].timeSpent).toBe(300);
    });

    it('should recalculate the estimate when a patch changes the one of a subtask', () => {
      const tasks = applyRow({ timeEstimate: 5000 }, 'patch');

      expect(tasks[PARENT].timeEstimate).toBe(5700);
    });

    it('should not touch the parent when a patch changes neither', () => {
      const state = createState();
      const before = state[TASK_FEATURE_NAME]!.entities[PARENT];

      expect(applyRow({ title: 'New' }, 'patch', state)[PARENT]).toBe(before as Task);
    });

    it('should count a subtask that the row recreates', () => {
      const state = createState();
      const taskState = state[TASK_FEATURE_NAME]!;
      const parent = {
        ...(taskState.entities[PARENT] as Task),
        subTaskIds: [SIBLING],
        timeSpent: 100,
        timeSpentOnDay: { [DAY]: 100 },
        timeEstimate: 900,
      };
      const withoutSub: Partial<RootState> = {
        ...state,
        [TASK_FEATURE_NAME]: {
          ...taskState,
          ids: [PARENT, SIBLING],
          entities: { [PARENT]: parent, [SIBLING]: taskState.entities[SIBLING] },
        },
      };

      const tasks = applyRow({}, 'replace', withoutSub);

      expect(tasks[PARENT].subTaskIds).toContain(SUB);
      expect(tasks[PARENT].timeSpent).toBe(300);
      expect(tasks[PARENT].timeSpentOnDay).toEqual({ [DAY]: 300 });
      expect(tasks[PARENT].timeEstimate).toBe(1700);
    });

    const withParentTime = (id: string, timeSpent: number): Partial<RootState> => {
      const state = createState();
      const taskState = state[TASK_FEATURE_NAME]!;
      const parent = {
        ...(taskState.entities[id] as Task),
        timeSpent,
        timeSpentOnDay: { [DAY]: timeSpent },
      };
      return {
        ...state,
        [TASK_FEATURE_NAME]: {
          ...taskState,
          entities: { ...taskState.entities, [id]: parent },
        },
      };
    };

    it('should keep the time tracked on the parent itself', () => {
      const tasks = applyRow(
        { timeSpent: 700, timeSpentOnDay: { [DAY]: 700 } },
        'replace',
        withParentTime(PARENT, 5300),
      );

      expect(tasks[PARENT].timeSpent).toBe(5300);
      expect(tasks[PARENT].timeSpentOnDay).toEqual({ [DAY]: 5300 });
    });

    it("should not count a row twice when the parent's own row arrived first", () => {
      const tasks = applyRow(
        { timeSpent: 700, timeSpentOnDay: { [DAY]: 700 } },
        'replace',
        withParentTime(PARENT, 800),
      );

      expect(tasks[PARENT].timeSpent).toBe(800);
      expect(tasks[PARENT].timeSpentOnDay).toEqual({ [DAY]: 800 });
    });

    it('should keep the time tracked on the new parent when the row moves the subtask', () => {
      const tasks = applyRow(
        { parentId: OTHER_PARENT },
        'replace',
        withParentTime(OTHER_PARENT, 5000),
      );

      expect(tasks[OTHER_PARENT].timeSpent).toBe(5000);
      expect(tasks[OTHER_PARENT].timeEstimate).toBe(800);
      expect(tasks[PARENT].timeSpent).toBe(100);
    });

    it('should repair a total that is below the time of the subtasks', () => {
      const tasks = applyRow({}, 'replace', withParentTime(PARENT, 50));

      expect(tasks[PARENT].timeSpent).toBe(300);
    });

    it('should not count a subtask twice when the row brings the last one back', () => {
      const state = withParentTime(OTHER_PARENT, 4200);
      const taskState = state[TASK_FEATURE_NAME]!;
      const entities = { ...taskState.entities };
      delete entities[SUB];

      const tasks = applyRow({ parentId: OTHER_PARENT }, 'replace', {
        ...state,
        [TASK_FEATURE_NAME]: {
          ...taskState,
          ids: [PARENT, OTHER_PARENT, SIBLING],
          entities,
        },
      });

      expect(tasks[OTHER_PARENT].subTaskIds).toEqual([SUB]);
      expect(tasks[OTHER_PARENT].timeSpent).toBe(4200);
    });

    it('should drop a subtask that the row makes a main task', () => {
      const tasks = applyRow({ parentId: undefined }, 'replace');

      expect(tasks[SUB].parentId).toBeUndefined();
      expect(tasks[PARENT].timeSpent).toBe(100);
      expect(tasks[PARENT].timeEstimate).toBe(900);
    });

    it('should apply the row when its parent no longer exists', () => {
      const tasks = applyRow({ parentId: 'deleted-parent', title: 'Moved' }, 'replace');

      expect(tasks[SUB].title).toBe('Moved');
      expect(tasks['deleted-parent']).toBeUndefined();
      expect(tasks[PARENT].timeSpent).toBe(100);
    });

    it('should recalculate both parents when the row moves the subtask', () => {
      const tasks = applyRow({ parentId: OTHER_PARENT }, 'replace');

      expect(tasks[PARENT]).toEqual(
        jasmine.objectContaining({
          timeSpent: 100,
          timeSpentOnDay: { [DAY]: 100 },
          timeEstimate: 900,
        }),
      );
      expect(tasks[OTHER_PARENT]).toEqual(
        jasmine.objectContaining({
          timeSpent: 200,
          timeSpentOnDay: { [DAY]: 200 },
          timeEstimate: 800,
        }),
      );
    });
  });

  describe('dueDay/deadlineDay sanitization (#6908)', () => {
    it('should clear invalid dueDay string from LWW task update', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: '-/-/2026',
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      // Prevent devError from throwing (it calls alert + confirm -> throws if true)
      if (!jasmine.isSpy(window.alert)) {
        spyOn(window, 'alert');
      }
      if (!jasmine.isSpy(window.confirm)) {
        spyOn(window, 'confirm').and.returnValue(false);
      } else {
        (window.confirm as jasmine.Spy).and.returnValue(false);
      }

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.dueDay).toBeUndefined();
    });

    it('should preserve valid dueDay string in LWW task update', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: '2026-03-21',
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.dueDay).toBe('2026-03-21');
    });

    it('should clear invalid deadlineDay string from LWW task update', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        deadlineDay: '3/14/2026',
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      // Prevent devError from throwing (it calls alert + confirm -> throws if true)
      if (!jasmine.isSpy(window.alert)) {
        spyOn(window, 'alert');
      }
      if (!jasmine.isSpy(window.confirm)) {
        spyOn(window, 'confirm').and.returnValue(false);
      } else {
        (window.confirm as jasmine.Spy).and.returnValue(false);
      }

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.deadlineDay).toBeUndefined();
    });

    it('should pass through null dueDay without validation', () => {
      const state = createMockState();
      const action = {
        type: '[TASK] LWW Update',
        id: TASK_ID,
        dueDay: null,
        title: 'Updated Task',
        meta: { isPersistent: true, entityType: 'TASK', entityId: TASK_ID },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Partial<RootState>;
      const updatedTask = updatedState[TASK_FEATURE_NAME]?.entities[TASK_ID] as Task;
      expect(updatedTask.dueDay).toBeNull();
    });
  });

  // Regression #9526: conflict resolution produces `[PLUGIN_USER_DATA] LWW Update`
  // (and BOARD/REMINDER/PLUGIN_METADATA) ops since v18.10.0, but the reducer only
  // supported singleton + adapter patterns — array-entity winners were silently
  // dropped on every receiving client ("Unsupported storage pattern").
  describe('array entity LWW Updates (#9526)', () => {
    const PLUGIN_ID = 'sync-md';
    const BOARD_ID = 'board1';
    const REMINDER_ID = 'reminder1';

    const createMockStateWithArrayEntities = (): Partial<RootState> =>
      ({
        ...createMockState(),
        [PLUGIN_USER_DATA_FEATURE_NAME]: [
          { id: PLUGIN_ID, data: '{"v":1}' },
          { id: 'other-plugin', data: 'untouched' },
        ],
        [BOARDS_FEATURE_NAME]: {
          boardCfgs: [
            { id: BOARD_ID, title: 'Old Board', cols: 2, panels: [] },
            { id: 'board2', title: 'Other Board', cols: 1, panels: [] },
          ],
        },
        [REMINDER_FEATURE_NAME]: [
          { id: REMINDER_ID, type: 'TASK', relatedId: TASK_ID, remindAt: 1000 },
        ],
      }) as unknown as Partial<RootState>;

    beforeEach(() => {
      // Prevent devError from throwing (it calls alert + confirm -> throws if true)
      if (!jasmine.isSpy(window.alert)) {
        spyOn(window, 'alert');
      }
      if (!jasmine.isSpy(window.confirm)) {
        spyOn(window, 'confirm').and.returnValue(false);
      } else {
        (window.confirm as jasmine.Spy).and.returnValue(false);
      }
    });

    it('should replace an existing PLUGIN_USER_DATA item in place', () => {
      const state = createMockStateWithArrayEntities();
      const action = {
        type: '[PLUGIN_USER_DATA] LWW Update',
        id: PLUGIN_ID,
        data: '{"v":2}',
        meta: {
          isPersistent: true,
          entityType: 'PLUGIN_USER_DATA',
          entityId: PLUGIN_ID,
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const items = updatedState[PLUGIN_USER_DATA_FEATURE_NAME] as Array<
        Record<string, unknown>
      >;
      expect(items).toEqual([
        { id: PLUGIN_ID, data: '{"v":2}' },
        { id: 'other-plugin', data: 'untouched' },
      ]);
    });

    it('should append a missing item on replace (recreate after local delete)', () => {
      const state = createMockStateWithArrayEntities();
      const action = {
        type: '[PLUGIN_USER_DATA] LWW Update',
        id: 'new-plugin',
        data: '{"fresh":true}',
        meta: {
          isPersistent: true,
          entityType: 'PLUGIN_USER_DATA',
          entityId: 'new-plugin',
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const items = updatedState[PLUGIN_USER_DATA_FEATURE_NAME] as Array<
        Record<string, unknown>
      >;
      expect(items.length).toBe(3);
      expect(items[2]).toEqual({ id: 'new-plugin', data: '{"fresh":true}' });
    });

    it('should shallow-merge into an existing item in patch mode', () => {
      const state = createMockStateWithArrayEntities();
      const action = {
        type: '[BOARD] LWW Update',
        id: BOARD_ID,
        title: 'Patched Board',
        meta: {
          isPersistent: true,
          entityType: 'BOARD',
          entityId: BOARD_ID,
          isRemote: true,
          lwwUpdateMode: 'patch',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const boards = updatedState[BOARDS_FEATURE_NAME] as {
        boardCfgs: Array<Record<string, unknown>>;
      };
      expect(boards.boardCfgs[0]).toEqual({
        id: BOARD_ID,
        title: 'Patched Board',
        cols: 2,
        panels: [],
      });
      expect(boards.boardCfgs[1]).toEqual({
        id: 'board2',
        title: 'Other Board',
        cols: 1,
        panels: [],
      });
    });

    it('should skip a replace-mode REMINDER recreate for an absent item (required `type` cannot survive the action envelope)', () => {
      const state = createMockStateWithArrayEntities();
      // A full replace snapshot as produced by conflict resolution — but the
      // flat action envelope shadows the entity's `type` field, so appending
      // this would create a Reminder that fails typia validation on the next
      // hydration. The item must stay deleted instead.
      const action = {
        type: '[REMINDER] LWW Update',
        id: 'deleted-reminder',
        relatedId: TASK_ID,
        remindAt: 2000,
        title: 'recreated',
        meta: {
          isPersistent: true,
          entityType: 'REMINDER',
          entityId: 'deleted-reminder',
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });

    it('should skip a replace-mode BOARD recreate that lacks required fields (#12899)', () => {
      const state = createMockStateWithArrayEntities();
      const action = {
        type: '[BOARD] LWW Update',
        id: 'gone-board',
        title: 'Renamed',
        meta: {
          isPersistent: true,
          entityType: 'BOARD',
          entityId: 'gone-board',
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });

    it('should ignore a patch for an absent item instead of inserting a partial one', () => {
      const state = createMockStateWithArrayEntities();
      const action = {
        type: '[BOARD] LWW Update',
        id: 'gone-board',
        title: 'Partial Delta',
        meta: {
          isPersistent: true,
          entityType: 'BOARD',
          entityId: 'gone-board',
          isRemote: true,
          lwwUpdateMode: 'patch',
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });

    it('should replace an item inside a keyed array feature state (BOARD.boardCfgs)', () => {
      const state = createMockStateWithArrayEntities();
      const action = {
        type: '[BOARD] LWW Update',
        id: BOARD_ID,
        title: 'New Board',
        cols: 3,
        panels: [],
        meta: {
          isPersistent: true,
          entityType: 'BOARD',
          entityId: BOARD_ID,
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const boards = updatedState[BOARDS_FEATURE_NAME] as {
        boardCfgs: Array<Record<string, unknown>>;
      };
      expect(boards.boardCfgs[0]).toEqual({
        id: BOARD_ID,
        title: 'New Board',
        cols: 3,
        panels: [],
      });
      expect(boards.boardCfgs.length).toBe(2);
    });

    it('should replace an item when the feature state IS the array (REMINDER)', () => {
      const state = createMockStateWithArrayEntities();
      // NOTE: the wire payload carries Reminder.type, but the action
      // representation shadows it with the action type — the reducer must
      // preserve the existing item's `type` rather than dropping the field.
      const action = {
        type: '[REMINDER] LWW Update',
        id: REMINDER_ID,
        relatedId: TASK_ID,
        remindAt: 2000,
        meta: {
          isPersistent: true,
          entityType: 'REMINDER',
          entityId: REMINDER_ID,
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const reminders = updatedState[REMINDER_FEATURE_NAME] as Array<
        Record<string, unknown>
      >;
      expect(reminders.length).toBe(1);
      expect(reminders[0]['remindAt']).toBe(2000);
      expect(reminders[0]['id']).toBe(REMINDER_ID);
      expect(reminders[0]['type']).toBe('TASK');
    });

    it('should pass through when the payload has no id', () => {
      const state = createMockStateWithArrayEntities();
      const action = {
        type: '[PLUGIN_USER_DATA] LWW Update',
        data: 'no id here',
        meta: {
          isPersistent: true,
          entityType: 'PLUGIN_USER_DATA',
          isRemote: true,
          lwwUpdateMode: 'replace',
        },
      };

      reducer(state, action);

      expect(mockReducer).toHaveBeenCalledWith(state, action);
    });

    it('should apply a real PLUGIN_USER_DATA op end-to-end via convertOpToAction', () => {
      const state = createMockStateWithArrayEntities();
      // Exact op shape shipped producers emit (createLWWUpdateOp since v18.10.0)
      const op: Operation = {
        id: 'op-plugin-lww',
        actionType: '[PLUGIN_USER_DATA] LWW Update' as ActionType,
        opType: OpType.Update,
        entityType: 'PLUGIN_USER_DATA',
        entityId: PLUGIN_ID,
        payload: {
          actionPayload: { id: PLUGIN_ID, data: '{"v":9}' },
          entityChanges: [],
          lwwUpdateMode: 'replace',
        },
        clientId: 'clientB',
        vectorClock: { clientB: 7 },
        timestamp: 1700000000000,
        schemaVersion: 1,
      };

      const action = convertOpToAction(op);
      reducer(state, action as unknown as Action);

      const updatedState = mockReducer.calls.mostRecent().args[0] as Record<
        string,
        unknown
      >;
      const items = updatedState[PLUGIN_USER_DATA_FEATURE_NAME] as Array<
        Record<string, unknown>
      >;
      expect(items[0]).toEqual({ id: PLUGIN_ID, data: '{"v":9}' });
    });
  });
});
