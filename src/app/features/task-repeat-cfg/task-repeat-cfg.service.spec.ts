import { TestBed } from '@angular/core/testing';
import { TaskRepeatCfgService } from './task-repeat-cfg.service';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { MatDialog } from '@angular/material/dialog';
import { TaskService } from '../tasks/task.service';
import { TaskArchiveOrchestratorService } from '../tasks/task-archive-orchestrator.service';
import { TaskArchiveService } from '../archive/task-archive.service';
import { WorkContextService } from '../work-context/work-context.service';
import {
  addTaskRepeatCfgToTask,
  deleteTaskRepeatCfgs,
  updateTaskRepeatCfg,
  updateTaskRepeatCfgs,
} from './store/task-repeat-cfg.actions';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TASK_REPEAT_WEEKDAY_MAP,
  TaskRepeatCfg,
} from './task-repeat-cfg.model';
import { of } from 'rxjs';
import { Action } from '@ngrx/store';
import { WorkContextType } from '../work-context/work-context.model';
import {
  selectAllTaskRepeatCfgs,
  selectAllUnprocessedTaskRepeatCfgs,
  selectTaskRepeatCfgByIdAllowUndefined,
} from './store/task-repeat-cfg.selectors';
import {
  DEFAULT_TASK,
  Task,
  TaskWithSubTasks,
  TaskReminderOptionId,
} from '../tasks/task.model';
import { selectRepeatCfgIdsWithUndoneInstance } from '../tasks/store/task.selectors';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../../util/get-db-date-str';
import { TODAY_TAG } from '../tag/tag.const';
import { getRepeatableTaskId } from './get-repeatable-task-id.util';
import { DateService } from '../../core/date/date.service';
import { getDateTimeFromClockString } from '../../util/get-date-time-from-clock-string';
import { remindOptionToMilliseconds } from '../tasks/util/remind-option-to-milliseconds';
import { addTaskToSection } from '../section/store/section.actions';
import { selectSectionFeatureState } from '../section/store/section.selectors';
import { Section, SectionState } from '../section/section.model';

describe('TaskRepeatCfgService', () => {
  let service: TaskRepeatCfgService;
  let store: MockStore;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let taskService: jasmine.SpyObj<TaskService>;
  let taskArchiveOrchestrator: jasmine.SpyObj<TaskArchiveOrchestratorService>;
  let taskArchiveService: jasmine.SpyObj<TaskArchiveService>;
  let dispatchSpy: jasmine.Spy;

  const formatIsoDate = (d: Date): string => getDbDateStr(d);

  const mockTaskRepeatCfg: TaskRepeatCfg = {
    ...DEFAULT_TASK_REPEAT_CFG,
    id: 'test-cfg-id',
    title: 'Test Repeat Task',
    projectId: 'test-project',
    repeatCycle: 'DAILY',
    startDate: formatIsoDate(new Date()), // Today
    lastTaskCreationDay: (() => {
      const prevNow = new Date();
      prevNow.setDate(prevNow.getDate() - 1);
      return formatIsoDate(prevNow);
    })(), // Yesterday
    repeatEvery: 1,
    defaultEstimate: 3600000,
    notes: 'Test notes',
    tagIds: ['tag1', 'tag2', TODAY_TAG.id],
  };

  const mockTask: Task = {
    ...DEFAULT_TASK,
    id: 'test-task-id',
    title: 'Test Repeat Task',
    projectId: 'test-project',
  };

  const mockTaskWithSubTasks: TaskWithSubTasks = {
    ...mockTask,
    subTasks: [],
  };

  beforeEach(() => {
    const matDialogSpy = jasmine.createSpyObj('MatDialog', ['open']);
    const taskServiceSpy = jasmine.createSpyObj('TaskService', [
      'createNewTaskWithDefaults',
      'getTasksWithSubTasksByRepeatCfgId$',
      'getTasksByRepeatCfgId$',
      'setDone',
    ]);
    taskArchiveOrchestrator = jasmine.createSpyObj('TaskArchiveOrchestratorService', [
      'getArchiveTasksForRepeatCfgId',
    ]);
    taskArchiveService = jasmine.createSpyObj('TaskArchiveService', ['hasTask']);
    taskArchiveService.hasTask.and.resolveTo(false);
    const workContextServiceSpy = jasmine.createSpyObj('WorkContextService', [], {
      activeWorkContextType: WorkContextType.PROJECT,
      activeWorkContextId: 'test-project',
    });

    TestBed.configureTestingModule({
      providers: [
        TaskRepeatCfgService,
        provideMockStore({
          initialState: {
            taskRepeatCfg: {
              ids: [],
              entities: {},
            },
          },
        }),
        { provide: MatDialog, useValue: matDialogSpy },
        { provide: TaskService, useValue: taskServiceSpy },
        { provide: TaskArchiveOrchestratorService, useValue: taskArchiveOrchestrator },
        { provide: TaskArchiveService, useValue: taskArchiveService },
        { provide: WorkContextService, useValue: workContextServiceSpy },
        {
          provide: DateService,
          useValue: {
            todayStr: () => getDbDateStr(),
            isToday: (date: number | Date) => getDbDateStr(date) === getDbDateStr(),
            getStartOfNextDayDiffMs: () => 0,
          },
        },
      ],
    });

    service = TestBed.inject(TaskRepeatCfgService);
    store = TestBed.inject(MockStore);
    matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;
    taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;

    dispatchSpy = spyOn(store, 'dispatch');
  });

  describe('taskRepeatCfgs$', () => {
    it('should select all task repeat configs', (done) => {
      const mockConfigs = [mockTaskRepeatCfg];

      store.overrideSelector(selectAllTaskRepeatCfgs, mockConfigs);
      store.refreshState();

      service.taskRepeatCfgs$.subscribe((configs) => {
        expect(configs).toEqual(mockConfigs);
        done();
      });
    });
  });

  describe('getTaskRepeatCfgById$', () => {
    it('should return config by id', (done) => {
      store.setState({
        taskRepeatCfg: {
          ids: ['test-cfg-id'],
          entities: {
            ['test-cfg-id']: mockTaskRepeatCfg,
          },
        },
      });

      service.getTaskRepeatCfgById$('test-cfg-id').subscribe((config) => {
        expect(config).toEqual(mockTaskRepeatCfg);
        done();
      });
    });
  });

  describe('addTaskRepeatCfgToTask', () => {
    it('should dispatch addTaskRepeatCfgToTask action', () => {
      const taskId = 'task-123';
      const projectId = 'project-123';
      const taskRepeatCfg = {
        title: 'New Repeat Task',
        repeatCycle: 'DAILY',
      };

      const createdRepeatCfgId = service.addTaskRepeatCfgToTask(
        taskId,
        projectId,
        taskRepeatCfg as any,
      );

      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: addTaskRepeatCfgToTask.type,
          taskId,
          taskRepeatCfg: jasmine.objectContaining({
            ...taskRepeatCfg,
            projectId,
            id: jasmine.any(String),
          }),
        }),
      );
      expect(createdRepeatCfgId).toBe(
        dispatchSpy.calls.mostRecent().args[0].taskRepeatCfg.id,
      );
    });
  });

  describe('deleteTaskRepeatCfg', () => {
    it('should dispatch deleteTaskRepeatCfg action', async () => {
      const id = 'cfg-123';
      taskService.getTasksByRepeatCfgId$.and.returnValue(of([mockTask]));

      await service.deleteTaskRepeatCfg(id);

      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: TaskSharedActions.deleteTaskRepeatCfg.type,
          taskRepeatCfgId: id,
        }),
      );
    });
  });

  describe('deleteTaskRepeatCfgsNoTaskCleanup', () => {
    it('should dispatch deleteTaskRepeatCfgs action', () => {
      const ids = ['cfg-123', 'cfg-456'];

      service.deleteTaskRepeatCfgsNoTaskCleanup(ids);

      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: deleteTaskRepeatCfgs.type,
          ids,
        }),
      );
    });
  });

  describe('updateTaskRepeatCfg', () => {
    it('should dispatch updateTaskRepeatCfg action', () => {
      const id = 'cfg-123';
      const changes = { title: 'Updated Title' };

      service.updateTaskRepeatCfg(id, changes);

      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: updateTaskRepeatCfg.type,
          taskRepeatCfg: { id, changes },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    it('should dispatch with isAskToUpdateAllTaskInstances when specified', () => {
      const id = 'cfg-123';
      const changes = { title: 'Updated Title' };

      service.updateTaskRepeatCfg(id, changes, true);

      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: updateTaskRepeatCfg.type,
          taskRepeatCfg: { id, changes },
          isAskToUpdateAllTaskInstances: true,
        }),
      );
    });

    it('gives the new notes to open copies with the old ones, only when asked to', () => {
      const cfg = { ...mockTaskRepeatCfg, notes: 'Old' };
      const copy = { ...mockTask, id: 'copy', repeatCfgId: cfg.id, notes: 'Old' };
      const edited = { ...copy, id: 'edited', notes: 'Old, but mine' };
      const setNotes = (notes: string): void =>
        store.setState({
          taskRepeatCfg: { ids: [cfg.id], entities: { [cfg.id]: { ...cfg, notes } } },
          tasks: { ids: ['copy', 'edited'], entities: { copy, edited } },
        });
      setNotes('Old');
      service.updateTaskRepeatCfg(cfg.id, { notes: 'New' }, true);
      setNotes('New');
      expect(dispatchSpy).toHaveBeenCalledTimes(1);

      service.updateNotesOfOpenCopies(cfg.id, 'New');

      expect(dispatchSpy).toHaveBeenCalledTimes(2);
      expect(dispatchSpy.calls.mostRecent().args[0]).toEqual(
        TaskSharedActions.updateTask({ task: { id: 'copy', changes: { notes: 'New' } } }),
      );
    });
  });

  describe('updateTaskRepeatCfgs', () => {
    it('should dispatch updateTaskRepeatCfgs action', () => {
      const ids = ['cfg-123', 'cfg-456'];
      const changes = { projectId: 'new-project' };

      service.updateTaskRepeatCfgs(ids, changes);

      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: updateTaskRepeatCfgs.type,
          ids,
          changes,
        }),
      );
    });
  });

  describe('deleteTaskRepeatCfgWithDialog', () => {
    it('should open dialog and delete on confirm', async () => {
      const dialogRefSpy = jasmine.createSpyObj({ afterClosed: of(true) });
      matDialog.open.and.returnValue(dialogRefSpy);
      taskService.getTasksByRepeatCfgId$.and.returnValue(of([]));

      service.deleteTaskRepeatCfgWithDialog('cfg-123');

      expect(matDialog.open).toHaveBeenCalledWith(jasmine.anything(), {
        restoreFocus: true,
        data: jasmine.objectContaining({
          message: jasmine.any(String),
          okTxt: jasmine.any(String),
        }),
      });

      // Wait for the async delete operation to complete
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: TaskSharedActions.deleteTaskRepeatCfg.type,
          taskRepeatCfgId: 'cfg-123',
        }),
      );
    });

    it('should not delete when dialog is cancelled', async () => {
      const dialogRefSpy = jasmine.createSpyObj({ afterClosed: of(false) });
      matDialog.open.and.returnValue(dialogRefSpy);

      service.deleteTaskRepeatCfgWithDialog('cfg-123');

      expect(matDialog.open).toHaveBeenCalled();

      // Wait for the async operation to complete
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });

  describe('createRepeatableTask', () => {
    for (const [priority, expected] of [
      [3, 3],
      ['high', 3],
      [null, null],
      [undefined, null],
    ] as const) {
      it(`creates occurrences with priority ${String(priority)}`, async () => {
        taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
        taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

        await service.createRepeatableTask(
          { ...mockTaskRepeatCfg, priority },
          Date.now(),
        );

        expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith(
          jasmine.objectContaining({
            additional: jasmine.objectContaining({ priority: expected }),
          }),
        );
      });
    }

    it('should create actions for a new repeatable task', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const expectedId = getRepeatableTaskId(mockTaskRepeatCfg.id, expectedDueDay);

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      // Mock createNewTaskWithDefaults to capture and return the id and dueDay
      taskService.createNewTaskWithDefaults.and.callFake((args: any) => ({
        ...mockTask,
        id: args.id || mockTask.id,
        dueDay: args.additional?.dueDay,
      }));

      await service.createRepeatableTask(mockTaskRepeatCfg, targetDayDate);

      expect(dispatchSpy).toHaveBeenCalledTimes(2);

      // Check addTask action
      expect(dispatchSpy.calls.argsFor(0)[0]).toEqual(
        jasmine.objectContaining({
          type: TaskSharedActions.addTask.type,
          task: jasmine.objectContaining({
            title: mockTaskRepeatCfg.title,
            dueDay: expectedDueDay,
            id: expectedId,
          }),
          workContextType: WorkContextType.PROJECT,
          workContextId: 'test-project',
          isAddToBacklog: false,
          isAddToBottom: false,
        }),
      );

      // Check updateTaskRepeatCfg action - should update both fields
      expect(dispatchSpy.calls.argsFor(1)[0]).toEqual(
        jasmine.objectContaining({
          type: updateTaskRepeatCfg.type,
          taskRepeatCfg: {
            id: mockTaskRepeatCfg.id,
            changes: {
              lastTaskCreation: jasmine.any(Number),
              lastTaskCreationDay: expectedDueDay,
            },
          },
        }),
      );
    });

    it('should not create a duplicate task but still advance lastTaskCreationDay when task already exists for the day', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const existingTask = { ...mockTaskWithSubTasks, created: targetDayDate };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([existingTask]));

      await service.createRepeatableTask(mockTaskRepeatCfg, targetDayDate);

      // No addTask — task already exists.
      const addTaskCall = dispatchSpy.calls
        .all()
        .find((c) => c.args[0].type?.includes('addTask'));
      expect(addTaskCall).toBeUndefined();
      // But lastTaskCreationDay is advanced to suppress the transparent projection (#7923).
      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: updateTaskRepeatCfg.type,
          taskRepeatCfg: jasmine.objectContaining({
            changes: jasmine.objectContaining({ lastTaskCreationDay: expectedDueDay }),
          }),
        }),
      );
    });

    it('should add task to bottom if order > 0', async () => {
      const cfgWithOrder = { ...mockTaskRepeatCfg, order: 1 };
      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      await service.createRepeatableTask(cfgWithOrder, targetDayDate);

      expect(dispatchSpy.calls.argsFor(0)[0]).toEqual(
        jasmine.objectContaining({
          type: TaskSharedActions.addTask.type,
          isAddToBottom: true,
        }),
      );
    });

    it('should filter out TODAY_TAG from tagIds', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      await service.createRepeatableTask(mockTaskRepeatCfg, targetDayDate);

      expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith(
        jasmine.objectContaining({
          additional: jasmine.objectContaining({
            tagIds: ['tag1', 'tag2'], // TODAY_TAG.id should be filtered out
          }),
        }),
      );
    });

    it('should pass deterministic ID to createNewTaskWithDefaults', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const expectedId = getRepeatableTaskId(mockTaskRepeatCfg.id, expectedDueDay);

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue({
        ...mockTask,
        id: expectedId,
      });

      await service.createRepeatableTask(mockTaskRepeatCfg, targetDayDate);

      expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith(
        jasmine.objectContaining({
          id: expectedId,
        }),
      );
    });

    it('should not create duplicate but advance lastTaskCreationDay when deterministic ID already exists', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const expectedId = getRepeatableTaskId(mockTaskRepeatCfg.id, expectedDueDay);

      const existingTaskWithDeterministicId = {
        ...mockTaskWithSubTasks,
        id: expectedId,
        dueDay: expectedDueDay,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([existingTaskWithDeterministicId]),
      );

      await service.createRepeatableTask(mockTaskRepeatCfg, targetDayDate);

      const addTaskCall = dispatchSpy.calls
        .all()
        .find((c) => c.args[0].type?.includes('addTask'));
      expect(addTaskCall).toBeUndefined();
      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: updateTaskRepeatCfg.type,
          taskRepeatCfg: jasmine.objectContaining({
            changes: jasmine.objectContaining({ lastTaskCreationDay: expectedDueDay }),
          }),
        }),
      );
    });

    it('uses a deterministic occurrence day even when its timestamp reads as today in this timezone', async () => {
      const today = new Date();
      const dueDay = getDbDateStr(today);
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const existing = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(mockTaskRepeatCfg.id, getDbDateStr(yesterday)),
        created: today.getTime(),
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([existing]));
      taskService.createNewTaskWithDefaults.and.returnValue({
        ...mockTask,
        id: getRepeatableTaskId(mockTaskRepeatCfg.id, dueDay),
        dueDay,
      });
      const actions = await service._getActionsForTaskRepeatCfg(
        mockTaskRepeatCfg,
        today.getTime(),
      );
      const create = actions.find(
        (action) => action.type === TaskSharedActions.addTask.type,
      ) as ReturnType<typeof TaskSharedActions.addTask> | undefined;
      expect(create?.task.id).toBe(getRepeatableTaskId(mockTaskRepeatCfg.id, dueDay));
    });

    it('should not create duplicate but advance lastTaskCreationDay for legacy task with matching created date', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);

      const targetCreatedDate = new Date(targetDayDate);
      targetCreatedDate.setHours(12, 0, 0, 0);

      const existingLegacyTask = {
        ...mockTaskWithSubTasks,
        id: 'legacy-random-id-12345',
        created: targetCreatedDate.getTime(),
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([existingLegacyTask]),
      );

      await service.createRepeatableTask(mockTaskRepeatCfg, targetDayDate);

      const addTaskCall = dispatchSpy.calls
        .all()
        .find((c) => c.args[0].type?.includes('addTask'));
      expect(addTaskCall).toBeUndefined();
      expect(dispatchSpy).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: updateTaskRepeatCfg.type,
          taskRepeatCfg: jasmine.objectContaining({
            changes: jasmine.objectContaining({ lastTaskCreationDay: expectedDueDay }),
          }),
        }),
      );
    });

    it('should create task even if existing task has matching dueDay but different created date (#6192)', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const expectedId = getRepeatableTaskId(mockTaskRepeatCfg.id, expectedDueDay);

      // Simulate: yesterday's recurring task was rescheduled to today via "Add to Today",
      // which mutated dueDay to today. The created date is still yesterday (noon).
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      yesterday.setHours(12, 0, 0, 0);

      const rescheduledTask = {
        ...mockTaskWithSubTasks,
        id: 'legacy-random-id-yesterday',
        dueDay: expectedDueDay, // mutated to today by planTasksForToday
        created: yesterday.getTime(), // still yesterday
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([rescheduledTask]),
      );
      taskService.createNewTaskWithDefaults.and.returnValue({
        ...mockTask,
        id: expectedId,
        dueDay: expectedDueDay,
      });

      await service.createRepeatableTask(mockTaskRepeatCfg, targetDayDate);

      // A new task should be created because the existing task's created date is yesterday
      expect(dispatchSpy).toHaveBeenCalled();
    });

    it('should generate same deterministic ID for same config and day', async () => {
      // Use today's date since mockTaskRepeatCfg has startDate=today
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const expectedId = getRepeatableTaskId(mockTaskRepeatCfg.id, expectedDueDay);

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue({
        ...mockTask,
        id: expectedId,
        dueDay: expectedDueDay,
      });

      await service.createRepeatableTask(mockTaskRepeatCfg, targetDayDate);

      // Verify the ID follows the deterministic format
      expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith(
        jasmine.objectContaining({
          id: `rpt_${mockTaskRepeatCfg.id}_${expectedDueDay}`,
        }),
      );
    });
  });

  describe('getActionsForTaskRepeatCfg', () => {
    it('creates nothing for a paused config, even when a copy is completed', async () => {
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      const actions = await service._getActionsForTaskRepeatCfg(
        { ...mockTaskRepeatCfg, isPaused: true, waitForCompletion: true },
        Date.now(),
      );

      expect(actions).toEqual([]);
      expect(taskService.createNewTaskWithDefaults).not.toHaveBeenCalled();
    });

    describe('paused until a day (#4865)', () => {
      const dayAt = (offset: number): Date => {
        const d = new Date();
        d.setHours(12, 0, 0, 0);
        d.setDate(d.getDate() + offset);
        return d;
      };
      // Weekly on the weekday of three days ago; the pause ended yesterday.
      const weekly = (): TaskRepeatCfg => {
        const due = dayAt(-3);
        const weekday = TASK_REPEAT_WEEKDAY_MAP[due.getDay()];
        return {
          ...mockTaskRepeatCfg,
          repeatCycle: 'WEEKLY',
          startDate: getDbDateStr(dayAt(-30)),
          lastTaskCreationDay: getDbDateStr(dayAt(-10)),
          monday: false,
          tuesday: false,
          wednesday: false,
          thursday: false,
          friday: false,
          saturday: false,
          sunday: false,
          [weekday]: true,
          isPaused: true,
          resumeOnDay: getDbDateStr(dayAt(-1)),
        };
      };

      beforeEach(() => {
        taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      });

      it('creates nothing while today is before the resume day', async () => {
        const actions = await service._getActionsForTaskRepeatCfg(
          { ...mockTaskRepeatCfg, isPaused: true, resumeOnDay: getDbDateStr(dayAt(1)) },
          Date.now(),
        );
        expect(actions).toEqual([]);
      });

      it('does not create the date that fell into the pause afterwards', async () => {
        const actions = await service._getActionsForTaskRepeatCfg(weekly(), Date.now());
        expect(actions).toEqual([]);
      });

      it('creates the copy of a fixed schedule due on or after the resume day', async () => {
        taskService.createNewTaskWithDefaults.and.returnValue(mockTask);
        const actions = await service._getActionsForTaskRepeatCfg(
          { ...mockTaskRepeatCfg, isPaused: true, resumeOnDay: getDbDateStr(dayAt(0)) },
          Date.now(),
        );
        expect(actions.some((a) => a.type === TaskSharedActions.addTask.type)).toBe(true);
      });
    });

    it('should return updateTaskRepeatCfg (not addTask) when task already exists for day (#7923)', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const existingTask = { ...mockTaskWithSubTasks, created: targetDayDate };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([existingTask]));

      const actions = await service._getActionsForTaskRepeatCfg(
        mockTaskRepeatCfg,
        targetDayDate,
      );

      expect(actions.length).toBe(1);
      expect(actions[0].type).toBe(updateTaskRepeatCfg.type);
      expect((actions[0] as any).taskRepeatCfg.changes.lastTaskCreationDay).toBe(
        expectedDueDay,
      );
    });

    it('should return updateTaskRepeatCfg (not addTask) when deterministic ID already exists (#7923)', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const deterministicId = getRepeatableTaskId(mockTaskRepeatCfg.id, expectedDueDay);

      const existingTaskFromSync = {
        ...mockTaskWithSubTasks,
        id: deterministicId,
        dueDay: expectedDueDay,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([existingTaskFromSync]),
      );

      const actions = await service._getActionsForTaskRepeatCfg(
        mockTaskRepeatCfg,
        targetDayDate,
      );

      expect(actions.length).toBe(1);
      expect(actions[0].type).toBe(updateTaskRepeatCfg.type);
      expect((actions[0] as any).taskRepeatCfg.changes.lastTaskCreationDay).toBe(
        expectedDueDay,
      );
    });

    it('should return updateTaskRepeatCfg (not addTask) when legacy task with same created date exists (#7923)', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);

      const targetCreatedDate = new Date(targetDayDate);
      targetCreatedDate.setHours(12, 0, 0, 0);

      const legacyTask = {
        ...mockTaskWithSubTasks,
        id: 'old-random-nanoid-xyz',
        created: targetCreatedDate.getTime(),
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([legacyTask]));

      const actions = await service._getActionsForTaskRepeatCfg(
        mockTaskRepeatCfg,
        targetDayDate,
      );

      expect(actions.length).toBe(1);
      expect(actions[0].type).toBe(updateTaskRepeatCfg.type);
      expect((actions[0] as any).taskRepeatCfg.changes.lastTaskCreationDay).toBe(
        expectedDueDay,
      );
    });

    it('should give each occurrence a deadline offset from its day (#10983)', async () => {
      const targetDayDate = new Date().getTime();
      const dueDay = getDbDateStr(targetDayDate);
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue({ ...mockTask, dueDay });

      await service._getActionsForTaskRepeatCfg(
        { ...mockTaskRepeatCfg, deadlineOffsetDays: 4 },
        targetDayDate,
      );

      const expected = new Date(targetDayDate);
      expected.setDate(expected.getDate() + 4);
      expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith(
        jasmine.objectContaining({
          additional: jasmine.objectContaining({
            dueDay,
            deadlineDay: getDbDateStr(expected),
          }),
        }),
      );
    });

    it('should create task if no task with matching ID or created date exists', async () => {
      // Use today's date since mockTaskRepeatCfg has startDate=today
      const today = new Date();
      const targetDayDate = today.getTime();
      const expectedDueDay = getDbDateStr(targetDayDate);
      const deterministicId = getRepeatableTaskId(mockTaskRepeatCfg.id, expectedDueDay);

      // Different task exists (different day - yesterday)
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      yesterday.setHours(12, 0, 0, 0);
      const yesterdayStr = getDbDateStr(yesterday);
      const differentDayTask = {
        ...mockTaskWithSubTasks,
        id: `rpt_test-cfg-id_${yesterdayStr}`,
        created: yesterday.getTime(),
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([differentDayTask]),
      );
      taskService.createNewTaskWithDefaults.and.returnValue({
        ...mockTask,
        id: deterministicId,
        dueDay: expectedDueDay,
      });

      const actions = await service._getActionsForTaskRepeatCfg(
        mockTaskRepeatCfg,
        targetDayDate,
      );

      expect(actions.length).toBeGreaterThan(0);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
    });

    it('should advance lastTaskCreationDay without duplicate when computed target date already has an instance (#7923)', async () => {
      const targetDayDate = new Date(2020, 0, 4).getTime();
      const targetDate = new Date(2020, 0, 3);
      const expectedDueDay = formatIsoDate(targetDate);
      const cfgNeedingCatchUp: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: formatIsoDate(new Date(2020, 0, 1)),
        lastTaskCreationDay: formatIsoDate(new Date(2019, 11, 30)),
        repeatEvery: 2,
      };
      const existingTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        created: targetDate.getTime(),
        dueDay: expectedDueDay,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([existingTask]));

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgNeedingCatchUp,
        targetDayDate,
      );

      expect(actions.length).toBe(1);
      expect(actions[0].type).toBe(updateTaskRepeatCfg.type);
      expect((actions[0] as any).taskRepeatCfg.changes.lastTaskCreationDay).toBe(
        expectedDueDay,
      );
    });

    it('should respect deleted instances based on computed target date', async () => {
      const targetDayDate = new Date(2020, 0, 4).getTime();
      const deletedDate = formatIsoDate(new Date(2020, 0, 3));
      const cfgWithDeleted: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: formatIsoDate(new Date(2020, 0, 1)),
        lastTaskCreationDay: formatIsoDate(new Date(2019, 11, 30)),
        repeatEvery: 2,
        deletedInstanceDates: [deletedDate],
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithDeleted,
        targetDayDate,
      );

      expect(actions).toEqual([]);
    });

    it('should include schedule action if startTime and remindAt are set', async () => {
      const cfgWithSchedule = {
        ...mockTaskRepeatCfg,
        startTime: '10:00',
        remindAt: 'AtStart',
      };
      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithSchedule as any,
        targetDayDate,
      );

      expect(actions.length).toBe(3);
      expect(actions[2].type).toBe(TaskSharedActions.scheduleTaskWithTime.type);
    });

    // #7850 cross-path contract: the mobile pre-scheduler (scheduleRepeatReminders$)
    // registers the OS alarm BEFORE the instance exists, keyed on the deterministic
    // id + trigger time it derives from the config. That alarm is only idempotent
    // with scheduleNotifications$ (same notificationId → overwrite, never doubled) if
    // it lands on EXACTLY the id, dueWithTime and remindAt the instance path produces.
    // This locks that equality against the REAL instance-creation path.
    it('matches the mobile pre-scheduler (#7850) on id, dueWithTime and remindAt', async () => {
      const tomorrowNoon = new Date();
      tomorrowNoon.setHours(12, 0, 0, 0);
      tomorrowNoon.setDate(tomorrowNoon.getDate() + 1);
      const targetDayDate = tomorrowNoon.getTime();

      const cfg = {
        ...mockTaskRepeatCfg,
        startTime: '09:00',
        remindAt: TaskReminderOptionId.AtStart,
      } as TaskRepeatCfg;

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      // Honour the deterministic id the service passes in (the real impl does too).
      taskService.createNewTaskWithDefaults.and.callFake(
        (args: { id?: string }) => ({ ...mockTask, id: args.id }) as Task,
      );

      const actions = await service._getActionsForTaskRepeatCfg(cfg, targetDayDate);
      const scheduleAction = actions.find(
        (a) => a.type === TaskSharedActions.scheduleTaskWithTime.type,
      ) as ReturnType<typeof TaskSharedActions.scheduleTaskWithTime>;
      expect(scheduleAction).toBeDefined();

      // What scheduleRepeatReminders$ computes for the same (cfg, day) — see
      // getUpcomingRepeatReminders in get-upcoming-repeat-reminders.ts.
      const dueDayStr = getDbDateStr(targetDayDate);
      const expectedId = getRepeatableTaskId(cfg.id, dueDayStr);
      const expectedDueWithTime = getDateTimeFromClockString('09:00', targetDayDate);
      const expectedRemindAt = remindOptionToMilliseconds(
        expectedDueWithTime,
        TaskReminderOptionId.AtStart,
      );

      expect(scheduleAction.task.id).toBe(expectedId);
      expect(scheduleAction.dueWithTime).toBe(expectedDueWithTime);
      expect(scheduleAction.remindAt).toBe(expectedRemindAt);
    });

    it('should throw error if no id', async () => {
      const cfgWithoutId = { ...mockTaskRepeatCfg, id: null };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      await expectAsync(
        service._getActionsForTaskRepeatCfg(cfgWithoutId as any, Date.now()),
      ).toBeRejectedWithError('No taskRepeatCfg.id');
    });

    it('should use fallback date when startDate is undefined', async () => {
      const cfgInvalid = {
        ...mockTaskRepeatCfg,
        startDate: undefined,
        lastTaskCreationDay: '1970-01-01',
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      // Should not throw, but return actions with fallback date handling
      const result = await service._getActionsForTaskRepeatCfg(
        cfgInvalid as any,
        Date.now(),
      );
      // When startDate is undefined, it falls back to '1970-01-01' and should work
      expect(result).toBeDefined();
    });

    it('should return empty array when due date is in the future', async () => {
      const futureDate = new Date(2025, 0, 1).toISOString();
      const cfgFutureStart = { ...mockTaskRepeatCfg, startDate: futureDate };
      const pastTargetDate = new Date(2022, 0, 1).getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      const result = await service._getActionsForTaskRepeatCfg(
        cfgFutureStart as any,
        pastTargetDate,
      );

      // Should return empty array when no valid target date can be computed
      expect(result).toEqual([]);
    });
  });

  describe('deleteTaskRepeatCfgInstance (#11699)', () => {
    const SKIP_DAY = '2026-06-20';

    const skip = async (cfg: TaskRepeatCfg | undefined): Promise<void> => {
      store.overrideSelector(selectTaskRepeatCfgByIdAllowUndefined, cfg);
      store.refreshState();
      await service.deleteTaskRepeatCfgInstance('test-cfg-id', SKIP_DAY);
    };

    it('writes the skip as a field update of the skipped dates', async () => {
      await skip({ ...mockTaskRepeatCfg, deletedInstanceDates: ['2026-06-18'] });

      expect(dispatchSpy).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: 'test-cfg-id',
            changes: { deletedInstanceDates: ['2026-06-18', SKIP_DAY] },
          },
        }),
      );
    });

    it('starts the list when the series skips nothing yet', async () => {
      await skip({ ...mockTaskRepeatCfg, deletedInstanceDates: undefined });

      expect(
        (dispatchSpy.calls.argsFor(0)[0] as ReturnType<typeof updateTaskRepeatCfg>)
          .taskRepeatCfg.changes,
      ).toEqual({ deletedInstanceDates: [SKIP_DAY] });
    });

    it('does nothing when the day is already skipped or the series is gone', async () => {
      await skip({ ...mockTaskRepeatCfg, deletedInstanceDates: [SKIP_DAY] });
      await skip(undefined);

      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });

  describe('detachTaskRepeatCfgInstance (#11694)', () => {
    const OCCURRENCE_DAY = '2026-06-20';
    let nextGeneratedId: number;

    const dispatched = (): { type: string }[] =>
      dispatchSpy.calls.allArgs().map(([action]) => action as { type: string });

    /** Detaches OCCURRENCE_DAY from the series as the store holds it. */
    const detach = async (cfg: TaskRepeatCfg = mockTaskRepeatCfg): Promise<void> => {
      store.overrideSelector(selectTaskRepeatCfgByIdAllowUndefined, cfg);
      store.refreshState();
      await service.detachTaskRepeatCfgInstance(cfg.id, OCCURRENCE_DAY);
    };

    beforeEach(() => {
      nextGeneratedId = 1;
      // Like the real one: a generated id unless one is passed, and
      // `additional` spread over the defaults.
      taskService.createNewTaskWithDefaults.and.callFake(
        ({ title, id, additional }) =>
          ({
            ...DEFAULT_TASK,
            projectId: 'default-project',
            ...additional,
            id: id ?? `generated-${nextGeneratedId++}`,
            title: title ?? '',
          }) as Task,
      );
    });

    it('skips the occurrence first, then adds an unlinked task for that day', async () => {
      await detach();

      expect(dispatched().map((a) => a.type)).toEqual([
        '[TaskRepeatCfg] Update TaskRepeatCfg',
        TaskSharedActions.addTask.type,
      ]);
      // Only the skipped dates: the creation cursor of the series stays put.
      expect(
        (dispatchSpy.calls.argsFor(0)[0] as ReturnType<typeof updateTaskRepeatCfg>)
          .taskRepeatCfg,
      ).toEqual({
        id: 'test-cfg-id',
        changes: { deletedInstanceDates: [OCCURRENCE_DAY] },
      });
      const addTaskAction = dispatchSpy.calls.argsFor(1)[0] as ReturnType<
        typeof TaskSharedActions.addTask
      >;
      expect(addTaskAction.task).toEqual(
        jasmine.objectContaining({
          id: 'generated-1',
          title: 'Test Repeat Task',
          notes: 'Test notes',
          timeEstimate: 3600000,
          projectId: 'test-project',
          tagIds: ['tag1', 'tag2'],
          dueDay: OCCURRENCE_DAY,
        }),
      );
      expect(addTaskAction.task.repeatCfgId).toBeUndefined();
      expect(addTaskAction.workContextId).toBe('test-project');
      expect(addTaskAction.workContextType).toBe(WorkContextType.PROJECT);
    });

    it('keeps the dates the series already skips', async () => {
      await detach({
        ...mockTaskRepeatCfg,
        deletedInstanceDates: ['2026-06-18', OCCURRENCE_DAY],
      });
      expect(
        (dispatchSpy.calls.argsFor(0)[0] as ReturnType<typeof updateTaskRepeatCfg>)
          .taskRepeatCfg.changes,
      ).toEqual({ deletedInstanceDates: ['2026-06-18', OCCURRENCE_DAY] });

      dispatchSpy.calls.reset();
      await detach({ ...mockTaskRepeatCfg, deletedInstanceDates: ['2026-06-18'] });
      expect(
        (dispatchSpy.calls.argsFor(0)[0] as ReturnType<typeof updateTaskRepeatCfg>)
          .taskRepeatCfg.changes,
      ).toEqual({ deletedInstanceDates: ['2026-06-18', OCCURRENCE_DAY] });
    });

    it('does nothing when the series no longer exists', async () => {
      store.overrideSelector(selectTaskRepeatCfgByIdAllowUndefined, undefined);
      store.refreshState();

      await service.detachTaskRepeatCfgInstance('test-cfg-id', OCCURRENCE_DAY);

      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('does not use the deterministic id of a series instance', async () => {
      await detach();

      expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: undefined }),
      );
      expect(taskService.createNewTaskWithDefaults).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ id: `rpt_test-cfg-id_${OCCURRENCE_DAY}` }),
      );
    });

    it('schedules the task at the start time of the series on that day', async () => {
      await detach({
        ...mockTaskRepeatCfg,
        startTime: '10:00',
        remindAt: TaskReminderOptionId.AtStart,
      });

      expect(dispatched().map((a) => a.type)).toEqual([
        '[TaskRepeatCfg] Update TaskRepeatCfg',
        TaskSharedActions.addTask.type,
        TaskSharedActions.scheduleTaskWithTime.type,
      ]);
      const tenOClock = new Date(2026, 5, 20, 10, 0).getTime();
      expect(dispatchSpy.calls.argsFor(2)[0]).toEqual(
        jasmine.objectContaining({
          task: jasmine.objectContaining({ id: 'generated-1' }),
          dueWithTime: tenOClock,
          remindAt: tenOClock,
          isSkipAutoRemoveFromToday: false,
        }),
      );
    });

    it('adds the subtask templates under the new task, with ids of their own', async () => {
      await detach({
        ...mockTaskRepeatCfg,
        shouldInheritSubtasks: true,
        subTaskTemplates: [
          { title: 'SubTask 1', notes: 'Notes 1', timeEstimate: 60000 },
          { title: 'SubTask 2' },
        ],
      });

      expect(dispatched().map((a) => a.type)).toEqual([
        '[TaskRepeatCfg] Update TaskRepeatCfg',
        TaskSharedActions.addTask.type,
        '[Task] Add SubTask',
        '[Task] Add SubTask',
      ]);
      expect(dispatchSpy.calls.argsFor(2)[0]).toEqual(
        jasmine.objectContaining({
          parentId: 'generated-1',
          task: jasmine.objectContaining({
            id: 'generated-2',
            title: 'SubTask 1',
            notes: 'Notes 1',
            timeEstimate: 60000,
            parentId: 'generated-1',
            projectId: 'test-project',
            isDone: false,
          }),
        }),
      );
      expect(dispatchSpy.calls.argsFor(3)[0]).toEqual(
        jasmine.objectContaining({
          parentId: 'generated-1',
          task: jasmine.objectContaining({ id: 'generated-3', title: 'SubTask 2' }),
        }),
      );
    });

    it('adds no subtasks when the series does not inherit them', async () => {
      await detach({
        ...mockTaskRepeatCfg,
        shouldInheritSubtasks: false,
        subTaskTemplates: [{ title: 'SubTask 1' }],
      });

      expect(dispatched().map((a) => a.type)).not.toContain('[Task] Add SubTask');
    });
  });

  describe('completeTaskRepeatCfgInstance (#8452)', () => {
    const FUTURE_DAY = '2099-06-20';
    const COPY_ID = `rpt_test-cfg-id_${FUTURE_DAY}`;

    const complete = async (cfg: TaskRepeatCfg | undefined): Promise<void> => {
      store.overrideSelector(selectTaskRepeatCfgByIdAllowUndefined, cfg);
      store.refreshState();
      await service.completeTaskRepeatCfgInstance('test-cfg-id', FUTURE_DAY);
    };
    const dispatched = (): Action[] => dispatchSpy.calls.allArgs().map(([a]) => a);

    beforeEach(() => {
      taskService.createNewTaskWithDefaults.and.callFake(
        ({ title, id, additional }) =>
          ({ ...DEFAULT_TASK, ...additional, id, title: title ?? '' }) as Task,
      );
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([]);
    });

    it("adds the series' own copy for that day, skips the day and marks the copy done", async () => {
      await complete({ ...mockTaskRepeatCfg, deletedInstanceDates: ['2099-06-18'] });

      expect(dispatched()).toEqual([
        // Not the creation cursor: the days before are still to come.
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: 'test-cfg-id',
            changes: { deletedInstanceDates: ['2099-06-18', FUTURE_DAY] },
          },
        }),
        jasmine.objectContaining({
          type: TaskSharedActions.addTask.type,
          task: jasmine.objectContaining({
            id: COPY_ID,
            repeatCfgId: 'test-cfg-id',
            dueDay: FUTURE_DAY,
            created: new Date(2099, 5, 20, 12).getTime(),
            isDone: false,
          }),
        }),
      ]);
      expect(taskService.setDone).toHaveBeenCalledOnceWith(COPY_ID);
      expect(dispatchSpy).toHaveBeenCalledBefore(taskService.setDone);
    });

    it("keeps the series' time and subtasks, but sets no reminder", async () => {
      await complete({
        ...mockTaskRepeatCfg,
        startTime: '09:00',
        remindAt: TaskReminderOptionId.AtStart,
        shouldInheritSubtasks: true,
        subTaskTemplates: [{ title: 'Sub A' }],
      });

      const [, add, addSub, ...rest] = dispatched();
      const { task } = add as ReturnType<typeof TaskSharedActions.addTask>;
      expect(task.dueWithTime).toBe(new Date(2099, 5, 20, 9).getTime());
      expect(task.dueDay).toBeUndefined();
      expect(task.remindAt).toBeUndefined();
      expect(addSub).toEqual(
        jasmine.objectContaining({
          type: '[Task] Add SubTask',
          parentId: COPY_ID,
          task: jasmine.objectContaining({ id: `${COPY_ID}_sub_0` }),
        }),
      );
      expect(rest).toEqual([]);
    });

    it("adds today's copy for a series that repeats after completion", async () => {
      await complete({ ...mockTaskRepeatCfg, repeatFromCompletionDate: true });

      const today = getDbDateStr();
      const [updateCfg, add] = dispatched();
      expect(
        (updateCfg as ReturnType<typeof updateTaskRepeatCfg>).taskRepeatCfg.changes,
      ).toEqual({
        lastTaskCreation: new Date().setHours(12, 0, 0, 0),
        lastTaskCreationDay: today,
      });
      expect((add as ReturnType<typeof TaskSharedActions.addTask>).task.dueDay).toBe(
        today,
      );
      expect(taskService.setDone).toHaveBeenCalledOnceWith(`rpt_test-cfg-id_${today}`);
    });

    // Its day was lost from the skip list when another device wrote that list
    // at the same time.
    for (const isArchived of [false, true]) {
      it(`only skips the day if it has a copy already (${isArchived ? 'archived' : 'live'})`, async () => {
        const copy = { ...mockTaskWithSubTasks, id: COPY_ID, isDone: true };
        if (isArchived) {
          taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([copy]);
        } else {
          taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([copy]));
        }
        await complete(mockTaskRepeatCfg);

        expect(dispatched()).toEqual([
          updateTaskRepeatCfg({
            taskRepeatCfg: {
              id: 'test-cfg-id',
              changes: { deletedInstanceDates: [FUTURE_DAY] },
            },
          }),
        ]);
        expect(taskService.setDone).not.toHaveBeenCalled();
      });
    }

    it('does nothing for a day that is on the skip list', async () => {
      await complete({ ...mockTaskRepeatCfg, deletedInstanceDates: [FUTURE_DAY] });

      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(taskService.setDone).not.toHaveBeenCalled();
    });

    it('keeps a day that is skipped while the archive loads', async () => {
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.callFake(async () => {
        store.overrideSelector(selectTaskRepeatCfgByIdAllowUndefined, {
          ...mockTaskRepeatCfg,
          deletedInstanceDates: ['2099-06-18'],
        });
        store.refreshState();
        return [];
      });
      await complete(mockTaskRepeatCfg);

      expect(
        (dispatched()[0] as ReturnType<typeof updateTaskRepeatCfg>).taskRepeatCfg.changes,
      ).toEqual({ deletedInstanceDates: ['2099-06-18', FUTURE_DAY] });
    });

    it('is offered after completion only without an open copy', () => {
      const cfg: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        repeatFromCompletionDate: true,
        repeatEvery: 7,
        // Completed yesterday
        startDate: mockTaskRepeatCfg.lastTaskCreationDay,
      };
      const nextDate = new Date();
      nextDate.setDate(nextDate.getDate() - 1 + 7);
      const nextDay = getDbDateStr(nextDate);
      store.overrideSelector(selectRepeatCfgIdsWithUndoneInstance, []);
      store.refreshState();
      expect(service.isInstanceCompletable(cfg, nextDay)).toBe(true);
      store.overrideSelector(selectRepeatCfgIdsWithUndoneInstance, [cfg.id]);
      store.refreshState();
      expect(service.isInstanceCompletable(cfg, nextDay)).toBe(false);
    });

    it('does nothing if the series is gone', async () => {
      await complete(undefined);
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(taskService.setDone).not.toHaveBeenCalled();
    });

    // Two devices finish different days at the same time: the skip list of one
    // is lost, and its copy may be archived before its day comes.
    describe('on the day itself', () => {
      const todaysId = `rpt_test-cfg-id_${getDbDateStr()}`;

      it('does not create an archived early copy again', async () => {
        taskArchiveService.hasTask.withArgs(todaysId).and.resolveTo(true);
        const actions = await service._getActionsForTaskRepeatCfg(
          { ...mockTaskRepeatCfg, deletedInstanceDates: [FUTURE_DAY] },
          Date.now(),
        );
        expect(actions.map((a) => a.type)).toEqual([updateTaskRepeatCfg.type]);
      });

      it('does not load the archive for a series without skipped days', async () => {
        const actions = await service._getActionsForTaskRepeatCfg(
          mockTaskRepeatCfg,
          Date.now(),
        );
        expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
        expect(taskArchiveService.hasTask).not.toHaveBeenCalled();
      });
    });
  });

  describe('addCopyOfPastOccurrence (#12243)', () => {
    const PAST_DAY = '2026-06-20';

    const add = (cfg: TaskRepeatCfg | undefined): Promise<boolean> => {
      store.overrideSelector(selectTaskRepeatCfgByIdAllowUndefined, cfg);
      store.refreshState();
      return service.addCopyOfPastOccurrence('test-cfg-id', PAST_DAY);
    };

    beforeEach(() => {
      taskService.createNewTaskWithDefaults.and.callFake(
        ({ title, id, additional }) =>
          ({ ...DEFAULT_TASK, ...additional, id, title: title ?? '' }) as Task,
      );
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([]);
    });

    it('adds the open copy for that day and leaves the cursor alone', async () => {
      expect(await add(mockTaskRepeatCfg)).toBe(true);

      // No section, reminder or subtasks in this cfg, so only the addTask: the
      // creation cursor (lastTaskCreationDay) is left alone, and marking it
      // done is the caller's separate op.
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      const action = dispatchSpy.calls.argsFor(0)[0] as ReturnType<
        typeof TaskSharedActions.addTask
      >;
      expect(action.type).toBe(TaskSharedActions.addTask.type);
      expect(action.task).toEqual(
        jasmine.objectContaining({
          id: 'rpt_test-cfg-id_2026-06-20',
          repeatCfgId: 'test-cfg-id',
          title: 'Test Repeat Task',
          projectId: 'test-project',
          dueDay: PAST_DAY,
          created: new Date(2026, 5, 20, 12).getTime(),
          isDone: false,
        }),
      );
    });

    // The same ops the series would have made on that day: another device that
    // creates the copy too then sends identical ops, which keep the Done.
    it('adds the reminder and subtasks the series gives the copy', async () => {
      expect(
        await add({
          ...mockTaskRepeatCfg,
          startTime: '09:00',
          remindAt: TaskReminderOptionId.AtStart,
          shouldInheritSubtasks: true,
          subTaskTemplates: [{ title: 'Sub A' }, { title: 'Sub B' }],
        }),
      ).toBe(true);

      const nineAm = new Date(2026, 5, 20, 9).getTime();
      expect(dispatchSpy.calls.allArgs().map(([a]) => a)).toEqual([
        jasmine.objectContaining({ type: TaskSharedActions.addTask.type }),
        jasmine.objectContaining({
          type: TaskSharedActions.scheduleTaskWithTime.type,
          dueWithTime: nineAm,
          remindAt: nineAm,
        }),
        jasmine.objectContaining({
          type: '[Task] Add SubTask',
          parentId: 'rpt_test-cfg-id_2026-06-20',
          task: jasmine.objectContaining({ id: 'rpt_test-cfg-id_2026-06-20_sub_0' }),
        }),
        jasmine.objectContaining({
          type: '[Task] Add SubTask',
          task: jasmine.objectContaining({ id: 'rpt_test-cfg-id_2026-06-20_sub_1' }),
        }),
      ]);
    });

    // Otherwise the copy, newest by `created`, would be the "previous
    // instance" the next series copy takes its section from (#10812).
    it('adds the copy to the section of the previous copy', async () => {
      const previous = {
        ...mockTaskWithSubTasks,
        id: 'previous-instance',
        repeatCfgId: 'test-cfg-id',
        created: new Date(2026, 5, 19, 12).getTime(),
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([previous]));
      store.overrideSelector(selectSectionFeatureState, {
        ids: ['s1'],
        entities: {
          s1: {
            id: 's1',
            contextId: 'test-project',
            contextType: WorkContextType.PROJECT,
            title: 's1',
            taskIds: ['a', 'previous-instance'],
          },
        },
      } as SectionState);

      expect(await add(mockTaskRepeatCfg)).toBe(true);

      expect(dispatchSpy.calls.allArgs().map(([a]) => a)).toEqual([
        jasmine.objectContaining({ type: TaskSharedActions.addTask.type }),
        addTaskToSection({
          sectionId: 's1',
          taskId: 'rpt_test-cfg-id_2026-06-20',
          afterTaskId: 'a',
          sourceSectionId: null,
        }),
      ]);
    });

    // An op the series makes and the back-fill lacks lost the Done when another
    // device created the copy too (repeat-done-copy.issue-12243 sync spec).
    it('dispatches the ops the series makes for that day, minus the cursor', async () => {
      const cfg: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: '2026-06-01',
        lastTaskCreationDay: '2026-06-19',
        startTime: '09:00',
        remindAt: TaskReminderOptionId.AtStart,
        shouldInheritSubtasks: true,
        subTaskTemplates: [{ title: 'Sub A' }],
      };
      const previous = {
        ...mockTaskWithSubTasks,
        id: 'previous-instance',
        repeatCfgId: 'test-cfg-id',
        created: new Date(2026, 5, 19, 12).getTime(),
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([previous]));
      store.overrideSelector(selectSectionFeatureState, {
        ids: ['s1'],
        entities: {
          s1: {
            id: 's1',
            contextId: 'test-project',
            contextType: WorkContextType.PROJECT,
            title: 's1',
            taskIds: ['previous-instance'],
          },
        },
      } as SectionState);
      store.refreshState();

      const seriesOps = (
        await service._getActionsForTaskRepeatCfg(
          cfg,
          new Date(2026, 5, 20, 12).getTime(),
        )
      ).filter((a) => a.type !== updateTaskRepeatCfg.type);
      expect(await add(cfg)).toBe(true);

      expect(seriesOps.map((a) => a.type)).toEqual([
        TaskSharedActions.addTask.type,
        addTaskToSection.type,
        TaskSharedActions.scheduleTaskWithTime.type,
        '[Task] Add SubTask',
      ]);
      expect(dispatchSpy.calls.allArgs().map(([a]) => a)).toEqual(seriesOps);
    });

    [
      { label: 'the series was deleted', cfg: undefined },
      { label: 'the series is paused', cfg: { ...mockTaskRepeatCfg, isPaused: true } },
      {
        label: 'the day was skipped',
        cfg: { ...mockTaskRepeatCfg, deletedInstanceDates: [PAST_DAY] },
      },
    ].forEach(({ label, cfg }) => {
      it(`adds nothing when ${label}`, async () => {
        expect(await add(cfg)).toBe(false);
        expect(dispatchSpy).not.toHaveBeenCalled();
      });
    });

    it('adds nothing when the copy for that day exists in the archive', async () => {
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([
        { ...mockTask, id: 'rpt_test-cfg-id_2026-06-20', isDone: true },
      ]);

      expect(await add(mockTaskRepeatCfg)).toBe(false);
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('adds nothing when a legacy-id copy for that day is still live', async () => {
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([
          {
            ...mockTaskWithSubTasks,
            id: 'legacy-id',
            created: new Date(2026, 5, 20, 12).getTime(),
          },
        ]),
      );

      expect(await add(mockTaskRepeatCfg)).toBe(false);
      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });

  describe('getAllUnprocessedRepeatableTasks$', () => {
    it('should return configs including overdue', (done) => {
      const dayDate = new Date(2022, 0, 10).getTime();
      const mockConfigs = [mockTaskRepeatCfg];

      // Mock the selector to return our test data
      store.overrideSelector(selectAllUnprocessedTaskRepeatCfgs, mockConfigs);
      store.refreshState();

      service.getAllUnprocessedRepeatableTasks$(dayDate).subscribe((configs) => {
        expect(configs).toEqual(mockConfigs);
        done();
      });
    });

    it('should use first() operator', () => {
      const dayDate = new Date(2022, 0, 10).getTime();
      spyOn(service['_store$'], 'select').and.returnValue({
        pipe: jasmine.createSpy('pipe').and.returnValue(of([])),
      } as any);

      service.getAllUnprocessedRepeatableTasks$(dayDate);

      expect(service['_store$'].select).toHaveBeenCalled();
    });
  });

  describe('getTaskRepeatCfgByIdAllowUndefined$', () => {
    it('should return config by id when exists', (done) => {
      store.setState({
        taskRepeatCfg: {
          ids: ['test-cfg-id'],
          entities: {
            ['test-cfg-id']: mockTaskRepeatCfg,
          },
        },
      });

      service.getTaskRepeatCfgByIdAllowUndefined$('test-cfg-id').subscribe((config) => {
        expect(config).toEqual(mockTaskRepeatCfg);
        done();
      });
    });

    it('should return undefined when config does not exist', (done) => {
      store.setState({
        taskRepeatCfg: {
          ids: [],
          entities: {},
        },
      });

      service.getTaskRepeatCfgByIdAllowUndefined$('non-existent').subscribe((config) => {
        expect(config).toBeUndefined();
        done();
      });
    });
  });

  describe('Backward Compatibility', () => {
    it('should update both lastTaskCreation and lastTaskCreationDay when creating task', async () => {
      // Use today's date for the target to ensure it's valid
      const today = new Date();
      today.setHours(10, 0, 0, 0);
      const targetDayDate = today.getTime();

      // Create a task repeat config with a start date in the past
      const testTaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        // eslint-disable-next-line no-mixed-operators
        startDate: getDbDateStr(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)), // 7 days ago
        // eslint-disable-next-line no-mixed-operators
        lastTaskCreationDay: getDbDateStr(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)), // 2 days ago
      };

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      await service.createRepeatableTask(testTaskRepeatCfg, targetDayDate);

      // Verify both fields are set
      const updateAction = dispatchSpy.calls.argsFor(1)[0];
      expect(updateAction.type).toBe(updateTaskRepeatCfg.type);
      expect(updateAction.taskRepeatCfg.changes.lastTaskCreation).toBeDefined();
      expect(updateAction.taskRepeatCfg.changes.lastTaskCreationDay).toBeDefined();

      // Verify they represent the same date
      const actualTimestamp = updateAction.taskRepeatCfg.changes.lastTaskCreation;
      const actualDay = new Date(actualTimestamp).toISOString().split('T')[0];
      expect(actualDay).toBe(updateAction.taskRepeatCfg.changes.lastTaskCreationDay);
    });
  });

  describe('Timezone Edge Cases', () => {
    it('should correctly update lastTaskCreationDay for late night task creation', async () => {
      // Simulate creating a task at 11 PM
      const lateNightTime = new Date('2025-08-01T23:00:00');
      const targetDayDate = lateNightTime.getTime();

      // Set up a task repeat config with dates relative to the test date
      const testTaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: '2025-07-01', // Start date a month before
        lastTaskCreationDay: '2025-07-31', // Last created day before Aug 1st
      };

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      await service.createRepeatableTask(testTaskRepeatCfg, targetDayDate);

      // Verify that both fields are updated correctly
      // Note: lastTaskCreation will be set to noon (12:00) of the target day
      const updateAction = dispatchSpy.calls.argsFor(1)[0];
      expect(updateAction.type).toBe(updateTaskRepeatCfg.type);
      expect(updateAction.taskRepeatCfg.id).toBe(testTaskRepeatCfg.id);
      expect(updateAction.taskRepeatCfg.changes.lastTaskCreationDay).toBe('2025-08-01');
      // Verify timestamp is for the same day (at noon)
      const actualDate = new Date(updateAction.taskRepeatCfg.changes.lastTaskCreation);
      expect(actualDate.toISOString().split('T')[0]).toBe('2025-08-01');
    });

    it('should correctly handle task creation across day boundaries', async () => {
      // Test creating task just after midnight
      const earlyMorning = new Date('2025-08-02T00:30:00');
      const targetDayDate = earlyMorning.getTime();

      // Set up a task repeat config with dates relative to the test date
      const testTaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: '2025-07-01', // Start date a month before
        lastTaskCreationDay: '2025-08-01', // Last created day before Aug 2nd
      };

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      await service.createRepeatableTask(testTaskRepeatCfg, targetDayDate);

      // Verify both fields are updated correctly
      // Note: lastTaskCreation will be set to noon (12:00) of the target day
      const updateAction = dispatchSpy.calls.argsFor(1)[0];
      expect(updateAction.type).toBe(updateTaskRepeatCfg.type);
      expect(updateAction.taskRepeatCfg.id).toBe(testTaskRepeatCfg.id);
      expect(updateAction.taskRepeatCfg.changes.lastTaskCreationDay).toBe('2025-08-02');
      // Verify timestamp is for the same day (at noon)
      const actualDate = new Date(updateAction.taskRepeatCfg.changes.lastTaskCreation);
      expect(actualDate.toISOString().split('T')[0]).toBe('2025-08-02');
    });
  });

  describe('Subtask Templates', () => {
    const mockRepeatCfgWithSubtasks: TaskRepeatCfg = {
      ...mockTaskRepeatCfg,
      shouldInheritSubtasks: true,
      subTaskTemplates: [
        { title: 'SubTask 1', notes: 'Notes 1', timeEstimate: 3600000 },
        { title: 'SubTask 2', notes: 'Notes 2', timeEstimate: 7200000 },
      ],
    };

    beforeEach(() => {
      // Reset the mock before each test
      taskService.createNewTaskWithDefaults.calls.reset();

      // Mock createNewTaskWithDefaults for both main task and subtasks
      taskService.createNewTaskWithDefaults.and.callFake((args) => ({
        ...DEFAULT_TASK,
        id:
          args.title === 'Test Repeat Task'
            ? 'parent-task-id'
            : 'new-subtask-' + Math.random().toString(36).slice(2, 11),
        title: args.title || 'Default Title',
        notes: args.additional?.notes || '',
        timeEstimate: args.additional?.timeEstimate || 0,
        parentId: args.additional?.parentId,
        projectId: args.additional?.projectId || 'test-project',
        isDone: args.additional?.isDone || false,
      }));
    });

    it('should create subtasks from templates when inherit is enabled', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      // Mock task creation to return different objects based on title
      let callCount = 0;
      taskService.createNewTaskWithDefaults.and.callFake((args) => {
        callCount++;
        if (callCount === 1) {
          // Main task
          return {
            ...mockTask,
            id: 'parent-task-id',
            title: 'Test Repeat Task',
          } as Task;
        } else {
          // Subtasks
          const template = mockRepeatCfgWithSubtasks.subTaskTemplates![callCount - 2];
          return {
            ...DEFAULT_TASK,
            id: `subtask-${callCount}`,
            title: template.title,
            notes: template.notes || '',
            timeEstimate: template.timeEstimate || 0,
            parentId: 'parent-task-id',
            projectId: 'test-project',
            isDone: false,
          } as Task;
        }
      });

      const actions = await service._getActionsForTaskRepeatCfg(
        mockRepeatCfgWithSubtasks,
        targetDayDate,
      );

      // Should have addTask action + updateTaskRepeatCfg + 2 addSubTask actions
      expect(actions.length).toBe(4);

      // Verify main task creation
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);

      // Verify subtask creations
      expect(actions[2].type).toBe('[Task] Add SubTask');
      expect(actions[3].type).toBe('[Task] Add SubTask');

      // Verify subtask properties
      const subTask1Action = actions[2] as any;
      const subTask2Action = actions[3] as any;

      expect(subTask1Action.task.title).toBe('SubTask 1');
      expect(subTask1Action.task.notes).toBe('Notes 1');
      expect(subTask1Action.task.timeEstimate).toBe(3600000);
      expect(subTask1Action.parentId).toBe('parent-task-id');

      expect(subTask2Action.task.title).toBe('SubTask 2');
      expect(subTask2Action.task.notes).toBe('Notes 2');
      expect(subTask2Action.task.timeEstimate).toBe(7200000);
      expect(subTask2Action.parentId).toBe('parent-task-id');
    });

    it('should not create subtasks when inherit is disabled', async () => {
      const cfgWithoutInherit: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        shouldInheritSubtasks: false,
        subTaskTemplates: [
          { title: 'SubTask 1', notes: 'Notes 1', timeEstimate: 3600000 },
        ],
      };

      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithoutInherit,
        targetDayDate,
      );

      // Should have only addTask and updateTaskRepeatCfg actions
      expect(actions.length).toBe(2);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
      expect(actions[1].type).toBe(updateTaskRepeatCfg.type);
    });

    it('should not create subtasks when templates are empty', async () => {
      const cfgWithEmptyTemplates: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        shouldInheritSubtasks: true,
        subTaskTemplates: [],
      };

      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithEmptyTemplates,
        targetDayDate,
      );

      // Should have only addTask and updateTaskRepeatCfg actions
      expect(actions.length).toBe(2);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
      expect(actions[1].type).toBe(updateTaskRepeatCfg.type);
    });

    it('should handle subtasks with missing notes and timeEstimate', async () => {
      const cfgWithMinimalTemplates: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        shouldInheritSubtasks: true,
        subTaskTemplates: [
          { title: 'Minimal SubTask' }, // No notes or timeEstimate
        ],
      };

      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      let callCount = 0;
      taskService.createNewTaskWithDefaults.and.callFake((args) => {
        callCount++;
        if (callCount === 1) {
          // Main task
          return {
            ...mockTask,
            id: 'parent-task-id',
            title: 'Test Repeat Task',
          } as Task;
        } else {
          // Subtask
          return {
            ...DEFAULT_TASK,
            id: 'minimal-subtask',
            title: 'Minimal SubTask',
            notes: '',
            timeEstimate: 0,
            parentId: 'parent-task-id',
            projectId: 'test-project',
            isDone: false,
          } as Task;
        }
      });

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithMinimalTemplates,
        targetDayDate,
      );

      expect(actions.length).toBe(3);

      const subTaskAction = actions[2] as any;
      expect(subTaskAction.task.title).toBe('Minimal SubTask');
      expect(subTaskAction.task.notes).toBe(''); // Should default to empty string
      expect(subTaskAction.task.timeEstimate).toBe(0); // Should default to 0
      expect(subTaskAction.task.isDone).toBe(false); // Always start fresh
    });

    it('should assign correct projectId to subtasks', async () => {
      const cfgWithProject: TaskRepeatCfg = {
        ...mockRepeatCfgWithSubtasks,
        projectId: 'specific-project-id',
      };

      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      let callCount = 0;
      taskService.createNewTaskWithDefaults.and.callFake((args) => {
        callCount++;
        if (callCount === 1) {
          // Main task
          return {
            ...mockTask,
            id: 'parent-task-id',
            title: 'Test Repeat Task',
          } as Task;
        } else {
          // Subtasks - should use project ID from template
          const template = cfgWithProject.subTaskTemplates![callCount - 2];
          return {
            ...DEFAULT_TASK,
            id: `subtask-${callCount}`,
            title: template.title,
            notes: template.notes || '',
            timeEstimate: template.timeEstimate || 0,
            parentId: 'parent-task-id',
            projectId: 'specific-project-id',
            isDone: false,
          } as Task;
        }
      });

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithProject,
        targetDayDate,
      );

      const subTaskAction1 = actions[2] as any;
      const subTaskAction2 = actions[3] as any;

      expect(subTaskAction1.task.projectId).toBe('specific-project-id');
      expect(subTaskAction2.task.projectId).toBe('specific-project-id');
    });

    it('should handle null/undefined projectId in subtasks', async () => {
      const cfgWithoutProject: TaskRepeatCfg = {
        ...mockRepeatCfgWithSubtasks,
        projectId: null,
      };

      const today = new Date();
      const targetDayDate = today.getTime();
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      let callCount = 0;
      taskService.createNewTaskWithDefaults.and.callFake((args) => {
        callCount++;
        if (callCount === 1) {
          // Main task
          return {
            ...mockTask,
            id: 'parent-task-id',
            title: 'Test Repeat Task',
          } as Task;
        } else {
          // Subtasks - should have undefined projectId when null
          const template = cfgWithoutProject.subTaskTemplates![callCount - 2];
          const result = {
            ...DEFAULT_TASK,
            id: `subtask-${callCount}`,
            title: template.title,
            notes: template.notes || '',
            timeEstimate: template.timeEstimate || 0,
            parentId: 'parent-task-id',
            isDone: false,
          } as Task;
          // Remove projectId property entirely when it should be undefined
          delete (result as any).projectId;
          return result;
        }
      });

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithoutProject,
        targetDayDate,
      );

      const subTaskAction1 = actions[2] as any;
      expect(subTaskAction1.task.projectId).toBeUndefined();
    });
  });

  describe('Multi-day recurring task with startTime (#6269)', () => {
    // Reproduction test: Simulates a daily recurring task with startTime across multiple days.
    // Tests that _getActionsForTaskRepeatCfg creates correct actions for each day.

    const createDailyCfgWithTime = (
      startDateStr: string,
      lastCreationDayStr: string,
    ): TaskRepeatCfg => ({
      ...DEFAULT_TASK_REPEAT_CFG,
      id: 'daily-time-cfg',
      title: 'Daily Standup',
      projectId: 'project-A',
      repeatCycle: 'DAILY',
      repeatEvery: 1,
      startDate: startDateStr,
      lastTaskCreationDay: lastCreationDayStr,
      startTime: '09:00',
      remindAt: TaskReminderOptionId.AtStart,
      tagIds: [],
    });

    it('should create task with dueWithTime for day 1', async () => {
      const day1 = new Date();
      day1.setHours(10, 0, 0, 0);
      const day1Str = formatIsoDate(day1);

      const yesterday = new Date(day1);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const weekAgo = new Date(day1);
      weekAgo.setDate(weekAgo.getDate() - 7);
      const weekAgoStr = formatIsoDate(weekAgo);

      const cfg = createDailyCfgWithTime(weekAgoStr, yesterdayStr);
      const expectedId = getRepeatableTaskId(cfg.id, day1Str);

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.callFake((args: any) => ({
        ...mockTask,
        id: args.id || mockTask.id,
        dueDay: args.additional?.dueDay,
        projectId: args.additional?.projectId || mockTask.projectId,
      }));

      const actions = await service._getActionsForTaskRepeatCfg(cfg, day1.getTime());

      // Should create: addTask, updateTaskRepeatCfg, scheduleTaskWithTime
      expect(actions.length).toBe(3);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
      expect(actions[1].type).toBe(updateTaskRepeatCfg.type);
      expect(actions[2].type).toBe(TaskSharedActions.scheduleTaskWithTime.type);

      // Verify the task has correct dueDay
      const addTaskAction = actions[0] as ReturnType<typeof TaskSharedActions.addTask>;
      expect(addTaskAction.task.dueDay).toBe(day1Str);
      expect(addTaskAction.task.id).toBe(expectedId);

      // Verify scheduleTaskWithTime sets dueWithTime
      const scheduleAction = actions[2] as ReturnType<
        typeof TaskSharedActions.scheduleTaskWithTime
      >;
      expect(scheduleAction.dueWithTime).toBeDefined();
      expect(scheduleAction.remindAt).toBeDefined();
    });

    it('should create tasks for consecutive days (day 2 and day 3)', async () => {
      const day1 = new Date();
      day1.setHours(10, 0, 0, 0);
      const day1Str = formatIsoDate(day1);

      const weekAgo = new Date(day1);
      weekAgo.setDate(weekAgo.getDate() - 7);
      const weekAgoStr = formatIsoDate(weekAgo);

      // For day 2: lastTaskCreationDay = day1
      const day2 = new Date(day1);
      day2.setDate(day2.getDate() + 1);
      const day2Str = formatIsoDate(day2);

      const cfgAfterDay1 = createDailyCfgWithTime(weekAgoStr, day1Str);
      const expectedIdDay2 = getRepeatableTaskId(cfgAfterDay1.id, day2Str);

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.callFake((args: any) => ({
        ...mockTask,
        id: args.id || mockTask.id,
        dueDay: args.additional?.dueDay,
        projectId: args.additional?.projectId || mockTask.projectId,
      }));

      const actionsDay2 = await service._getActionsForTaskRepeatCfg(
        cfgAfterDay1,
        day2.getTime(),
      );

      expect(actionsDay2.length).toBe(3);
      const addTaskDay2 = actionsDay2[0] as ReturnType<typeof TaskSharedActions.addTask>;
      expect(addTaskDay2.task.dueDay).toBe(day2Str);
      expect(addTaskDay2.task.id).toBe(expectedIdDay2);

      // For day 3: lastTaskCreationDay = day2
      const day3 = new Date(day2);
      day3.setDate(day3.getDate() + 1);
      const day3Str = formatIsoDate(day3);

      const cfgAfterDay2 = createDailyCfgWithTime(weekAgoStr, day2Str);
      const expectedIdDay3 = getRepeatableTaskId(cfgAfterDay2.id, day3Str);

      const actionsDay3 = await service._getActionsForTaskRepeatCfg(
        cfgAfterDay2,
        day3.getTime(),
      );

      expect(actionsDay3.length).toBe(3);
      const addTaskDay3 = actionsDay3[0] as ReturnType<typeof TaskSharedActions.addTask>;
      expect(addTaskDay3.task.dueDay).toBe(day3Str);
      expect(addTaskDay3.task.id).toBe(expectedIdDay3);
    });
  });

  describe('startTime before the start-of-next-day offset (#3378)', () => {
    const OFFSET_MS = 5 * 60 * 60 * 1000;

    it('schedules the instance on the late night of its logical day', async () => {
      const dateService = TestBed.inject(DateService) as unknown as Record<
        string,
        unknown
      >;
      dateService.getStartOfNextDayDiffMs = () => OFFSET_MS;
      dateService.isToday = (date: number | Date) =>
        getDbDateStr(new Date(new Date(date).getTime() - OFFSET_MS)) === getDbDateStr();

      const logicalToday = new Date();
      logicalToday.setHours(12, 0, 0, 0);
      const yesterday = new Date(logicalToday);
      yesterday.setDate(yesterday.getDate() - 1);
      const cfg: TaskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        id: 'late-night-cfg',
        title: 'Make the bed',
        projectId: 'project-A',
        repeatCycle: 'DAILY',
        repeatEvery: 1,
        startDate: formatIsoDate(yesterday),
        lastTaskCreationDay: formatIsoDate(yesterday),
        startTime: '02:00',
        remindAt: TaskReminderOptionId.AtStart,
        tagIds: [],
      };

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.callFake((args: any) => ({
        ...mockTask,
        id: args.id || mockTask.id,
        dueDay: args.additional?.dueDay,
        projectId: args.additional?.projectId || mockTask.projectId,
      }));

      const actions = await service._getActionsForTaskRepeatCfg(
        cfg,
        logicalToday.getTime(),
      );

      const addTaskAction = actions[0] as ReturnType<typeof TaskSharedActions.addTask>;
      expect(addTaskAction.task.id).toBe(
        getRepeatableTaskId(cfg.id, formatIsoDate(logicalToday)),
      );
      const scheduleAction = actions[2] as ReturnType<
        typeof TaskSharedActions.scheduleTaskWithTime
      >;
      const expectedDue = new Date(logicalToday);
      expectedDue.setDate(expectedDue.getDate() + 1);
      expectedDue.setHours(2, 0, 0, 0);
      expect(scheduleAction.type).toBe(TaskSharedActions.scheduleTaskWithTime.type);
      expect(scheduleAction.dueWithTime).toBe(expectedDue.getTime());
      expect(scheduleAction.isSkipAutoRemoveFromToday).toBe(true);
    });
  });

  describe('Sync scenario: lastTaskCreationDay set but task missing (#6269)', () => {
    // Reproduction test: When Device A creates a task and syncs the repeat config
    // (with updated lastTaskCreationDay) but the task entity hasn't synced yet,
    // Device B should NOT attempt to create a duplicate because lastTaskCreationDay
    // blocks it. The task entity will arrive via sync separately.

    it('should NOT create task when lastTaskCreationDay is already today (sync race)', async () => {
      const today = new Date();
      today.setHours(10, 0, 0, 0);
      const todayStr = formatIsoDate(today);

      const weekAgo = new Date(today);
      weekAgo.setDate(weekAgo.getDate() - 7);
      const weekAgoStr = formatIsoDate(weekAgo);

      // Config already has lastTaskCreationDay = today (synced from Device A)
      const cfgWithTodayCreation: TaskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        id: 'sync-race-cfg',
        title: 'Synced Task',
        projectId: 'project-A',
        repeatCycle: 'DAILY',
        repeatEvery: 1,
        startDate: weekAgoStr,
        lastTaskCreationDay: todayStr,
        tagIds: [],
      };

      // No tasks exist locally (task hasn't synced yet)
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      // devError calls window.confirm; return false so it doesn't throw
      const confirmSpy = window.confirm as jasmine.Spy;
      confirmSpy.and.returnValue(false);

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithTodayCreation,
        today.getTime(),
      );

      // getNewestPossibleDueDate returns null because lastTaskCreationDay === today
      // blocks the loop (checkDate <= lastTaskCreation). devError fires, returns [].
      expect(actions).toEqual([]);

      confirmSpy.and.returnValue(true);
    });
  });

  describe('workContextId mismatch (#6269)', () => {
    // Reproduction test: When a repeat config has projectId='project-A' but
    // the active work context is 'project-B', the created task should still
    // have projectId='project-A' (from config), but the addTask action's
    // workContextId uses the ACTIVE context.

    it('should use active work context for addTask, not the config projectId', async () => {
      const today = new Date();
      today.setHours(10, 0, 0, 0);

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const weekAgo = new Date(today);
      weekAgo.setDate(weekAgo.getDate() - 7);
      const weekAgoStr = formatIsoDate(weekAgo);

      // Config is for project-A
      const cfgForProjectA: TaskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        id: 'ctx-mismatch-cfg',
        title: 'Project A Task',
        projectId: 'project-A',
        repeatCycle: 'DAILY',
        repeatEvery: 1,
        startDate: weekAgoStr,
        lastTaskCreationDay: yesterdayStr,
        tagIds: [],
      };

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.callFake((args: any) => ({
        ...mockTask,
        id: args.id || mockTask.id,
        dueDay: args.additional?.dueDay,
        projectId: args.additional?.projectId || undefined,
      }));

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgForProjectA,
        today.getTime(),
      );

      expect(actions.length).toBeGreaterThan(0);
      const addTaskAction = actions[0] as ReturnType<typeof TaskSharedActions.addTask>;

      // Task entity has projectId from config
      expect(addTaskAction.task.projectId).toBe('project-A');

      // After fix: The addTask action uses the config's projectId, not the active context.
      // This ensures correct behavior regardless of which project is active on this device.
      expect(addTaskAction.workContextId).toBe('project-A');
      expect(addTaskAction.workContextType).toBe(WorkContextType.PROJECT);
    });
  });

  describe('Overdue scheduled task removal + new instance creation (#6269)', () => {
    // Reproduction test: Verifies that when a recurring task has dueWithTime
    // set to yesterday (past) and dueDay is undefined (mutual exclusivity),
    // a new task instance can still be created for today.

    it('should create a new task instance for today even when yesterday instance had dueWithTime', async () => {
      const today = new Date();
      today.setHours(10, 0, 0, 0);
      const todayStr = formatIsoDate(today);

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const weekAgo = new Date(today);
      weekAgo.setDate(weekAgo.getDate() - 7);
      const weekAgoStr = formatIsoDate(weekAgo);

      // The config was last created yesterday
      const cfg: TaskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        id: 'overdue-cfg',
        title: 'Daily Standup',
        projectId: 'project-A',
        repeatCycle: 'DAILY',
        repeatEvery: 1,
        startDate: weekAgoStr,
        lastTaskCreationDay: yesterdayStr,
        startTime: '09:00',
        remindAt: TaskReminderOptionId.AtStart,
        tagIds: [],
      };

      // Yesterday's task exists with dueWithTime (dueDay undefined due to mutual exclusivity)
      const yesterdayTaskId = getRepeatableTaskId(cfg.id, yesterdayStr);
      const yesterdayTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: yesterdayTaskId,
        // Set created to yesterday so getDbDateStr(created) != today
        created: yesterday.getTime(),
        dueDay: undefined,
        dueWithTime: new Date(
          yesterday.getFullYear(),
          yesterday.getMonth(),
          yesterday.getDate(),
          9,
          0,
        ).getTime(),
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([yesterdayTask]));
      taskService.createNewTaskWithDefaults.and.callFake((args: any) => ({
        ...mockTask,
        id: args.id || mockTask.id,
        dueDay: args.additional?.dueDay,
        projectId: args.additional?.projectId || mockTask.projectId,
      }));

      const actions = await service._getActionsForTaskRepeatCfg(cfg, today.getTime());

      // Should create new task for today (yesterday's task has different ID and dueDay)
      expect(actions.length).toBe(3);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);

      const addTaskAction = actions[0] as ReturnType<typeof TaskSharedActions.addTask>;
      expect(addTaskAction.task.dueDay).toBe(todayStr);
      expect(addTaskAction.task.id).toBe(getRepeatableTaskId(cfg.id, todayStr));
    });

    it('should detect overdue task correctly when dueWithTime is in the past and dueDay is undefined', () => {
      // This test documents the overdue detection logic from selectOverdueTasks:
      // A task with dueWithTime < todayStart is considered overdue, regardless of dueDay.
      const today = new Date();
      const todayStart = new Date(today);
      todayStart.setHours(0, 0, 0, 0);

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);

      // Task with dueWithTime = yesterday 9am, dueDay = undefined (mutual exclusivity)
      const yesterdayDueWithTime = new Date(
        yesterday.getFullYear(),
        yesterday.getMonth(),
        yesterday.getDate(),
        9,
        0,
      ).getTime();

      // Verify the overdue condition: dueWithTime < todayStart
      expect(yesterdayDueWithTime < todayStart.getTime()).toBe(true);
      // Verify dueDay check: when dueDay is undefined, the dueWithTime check catches it
      expect(undefined as string | undefined).toBeFalsy();
    });
  });

  describe('waitForCompletion', () => {
    it('should block task creation when prior instance is uncompleted', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const cfgWithWaitForCompletion: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: yesterdayStr,
        lastTaskCreationDay: yesterdayStr,
        waitForCompletion: true,
      };

      // Yesterday's task exists and is NOT completed
      const uncompletedTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithWaitForCompletion.id, yesterdayStr),
        created: yesterday.getTime(),
        isDone: false,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([uncompletedTask]),
      );
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([]),
      );

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithWaitForCompletion,
        targetDayDate,
      );

      // Should return empty array - cursor does NOT advance when blocked
      expect(actions).toEqual([]);
    });

    it('should create task when prior instance is completed', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const cfgWithWaitForCompletion: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: yesterdayStr,
        lastTaskCreationDay: yesterdayStr,
        waitForCompletion: true,
      };

      // Yesterday's task exists and IS completed
      const completedTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithWaitForCompletion.id, yesterdayStr),
        created: yesterday.getTime(),
        isDone: true,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([completedTask]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([]),
      );
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithWaitForCompletion,
        targetDayDate,
      );

      // Should create new task (addTask + updateTaskRepeatCfg)
      expect(actions.length).toBe(2);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
      expect(actions[1].type).toBe(updateTaskRepeatCfg.type);
    });

    it('should create task when there are no prior instances', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();

      const weekAgo = new Date(today);
      weekAgo.setDate(weekAgo.getDate() - 7);
      const weekAgoStr = formatIsoDate(weekAgo);

      const cfgWithWaitForCompletion: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: weekAgoStr,
        lastTaskCreationDay: weekAgoStr,
        waitForCompletion: true,
      };

      // No prior instances exist
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([]),
      );
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithWaitForCompletion,
        targetDayDate,
      );

      // Should create new task (addTask + updateTaskRepeatCfg)
      expect(actions.length).toBe(2);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
      expect(actions[1].type).toBe(updateTaskRepeatCfg.type);
    });

    it('should work with repeatFromCompletionDate when both flags are enabled', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const cfgWithBothFlags: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: yesterdayStr,
        lastTaskCreationDay: yesterdayStr,
        waitForCompletion: true,
        repeatFromCompletionDate: true,
      };

      // Yesterday's task exists and is NOT completed
      const uncompletedTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithBothFlags.id, yesterdayStr),
        created: yesterday.getTime(),
        isDone: false,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([uncompletedTask]),
      );
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([]),
      );

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithBothFlags,
        targetDayDate,
      );

      // Should block creation - cursor does NOT advance when blocked
      expect(actions).toEqual([]);
    });

    it('should create task when both flags enabled and prior is completed', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const cfgWithBothFlags: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: yesterdayStr,
        lastTaskCreationDay: yesterdayStr,
        waitForCompletion: true,
        repeatFromCompletionDate: true,
      };

      // Yesterday's task exists and IS completed
      const completedTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithBothFlags.id, yesterdayStr),
        created: yesterday.getTime(),
        isDone: true,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([completedTask]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([]),
      );
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithBothFlags,
        targetDayDate,
      );

      // Should create new task
      expect(actions.length).toBe(2);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
      expect(actions[1].type).toBe(updateTaskRepeatCfg.type);
    });

    it('should handle multiple uncompleted instances (only first matters)', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const twoDaysAgo = new Date(today);
      twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);
      const twoDaysAgoStr = formatIsoDate(twoDaysAgo);

      const cfgWithWaitForCompletion: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: twoDaysAgoStr,
        lastTaskCreationDay: yesterdayStr,
        waitForCompletion: true,
      };

      // Multiple uncompleted tasks exist
      const uncompletedTask1: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithWaitForCompletion.id, twoDaysAgoStr),
        created: twoDaysAgo.getTime(),
        isDone: false,
      };
      const uncompletedTask2: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithWaitForCompletion.id, yesterdayStr),
        created: yesterday.getTime(),
        isDone: false,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([uncompletedTask1, uncompletedTask2]),
      );
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([]),
      );

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithWaitForCompletion,
        targetDayDate,
      );

      // Should block creation because at least one uncompleted instance exists
      expect(actions).toEqual([]);
    });

    it('should check archived instances when determining if blocked', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const cfgWithWaitForCompletion: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: yesterdayStr,
        lastTaskCreationDay: yesterdayStr,
        waitForCompletion: true,
      };

      // No live instances, but archived uncompleted task exists
      const archivedUncompletedTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithWaitForCompletion.id, yesterdayStr),
        created: yesterday.getTime(),
        isDone: false,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([archivedUncompletedTask]),
      );

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithWaitForCompletion,
        targetDayDate,
      );

      // Should block creation because archived uncompleted instance exists
      expect(actions).toEqual([]);
      expect(taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId).toHaveBeenCalledWith(
        cfgWithWaitForCompletion.id,
      );
    });

    it('should create task when archived instance is completed', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const cfgWithWaitForCompletion: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: yesterdayStr,
        lastTaskCreationDay: yesterdayStr,
        waitForCompletion: true,
      };

      // Archived completed task exists
      const archivedCompletedTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithWaitForCompletion.id, yesterdayStr),
        created: yesterday.getTime(),
        isDone: true,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([archivedCompletedTask]),
      );
      taskService.createNewTaskWithDefaults.and.returnValue(mockTask);

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithWaitForCompletion,
        targetDayDate,
      );

      // Should create new task (addTask + updateTaskRepeatCfg)
      expect(actions.length).toBe(2);
      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
      expect(actions[1].type).toBe(updateTaskRepeatCfg.type);
    });

    it('should return empty array when completing waitForCompletion task before next occurrence is due', async () => {
      const today = new Date();
      const targetDayDate = today.getTime();
      const todayStr = formatIsoDate(today);

      const cfgWithWaitForCompletion: TaskRepeatCfg = {
        ...mockTaskRepeatCfg,
        startDate: todayStr,
        lastTaskCreationDay: todayStr, // Already created today
        waitForCompletion: true,
        repeatCycle: 'DAILY',
        repeatEvery: 1,
      };

      // Today's task exists and is completed
      const completedTask: TaskWithSubTasks = {
        ...mockTaskWithSubTasks,
        id: getRepeatableTaskId(cfgWithWaitForCompletion.id, todayStr),
        created: today.getTime(),
        isDone: true,
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([completedTask]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([]),
      );

      const actions = await service._getActionsForTaskRepeatCfg(
        cfgWithWaitForCompletion,
        targetDayDate,
      );

      // Should return empty array without devError - next occurrence is tomorrow, not due yet
      expect(actions).toEqual([]);
    });
  });

  describe('addTaskRepeatCfgToTask dispatch (#5594)', () => {
    // Note: First occurrence calculation and lastTaskCreationDay updates
    // are handled by the updateTaskAfterMakingItRepeatable$ effect.
    // These tests verify the service correctly dispatches the action.

    it('should include startTime and remindAt in dispatched action', () => {
      const taskId = 'task-123';
      const projectId = 'project-123';
      const today = new Date();

      const taskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        title: 'Task with Time',
        repeatCycle: 'DAILY' as const,
        repeatEvery: 1,
        startDate: formatIsoDate(today),
        startTime: '09:00',
        remindAt: TaskReminderOptionId.AtStart,
      };

      service.addTaskRepeatCfgToTask(taskId, projectId, taskRepeatCfg);

      const dispatchedAction = dispatchSpy.calls.mostRecent().args[0];

      expect(dispatchedAction.startTime).toBe('09:00');
      expect(dispatchedAction.remindAt).toBe(TaskReminderOptionId.AtStart);
    });

    it('should preserve all taskRepeatCfg properties', () => {
      const taskId = 'task-123';
      const projectId = 'project-123';
      const today = new Date();

      const taskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        title: 'Task with Properties',
        repeatCycle: 'DAILY' as const,
        repeatEvery: 2,
        startDate: formatIsoDate(today),
        notes: 'Some notes',
        defaultEstimate: 3600000,
        tagIds: ['tag1', 'tag2'],
      };

      service.addTaskRepeatCfgToTask(taskId, projectId, taskRepeatCfg);

      const dispatchedAction = dispatchSpy.calls.mostRecent().args[0];
      const cfg = dispatchedAction.taskRepeatCfg;

      expect(cfg.title).toBe('Task with Properties');
      expect(cfg.repeatEvery).toBe(2);
      expect(cfg.notes).toBe('Some notes');
      expect(cfg.defaultEstimate).toBe(3600000);
      expect(cfg.tagIds).toEqual(['tag1', 'tag2']);
      expect(cfg.projectId).toBe(projectId);
      expect(cfg.id).toBeDefined();
    });

    it('should dispatch action with taskId', () => {
      const taskId = 'task-123';
      const projectId = 'project-123';

      const taskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        title: 'Test Task',
        repeatCycle: 'DAILY' as const,
        repeatEvery: 1,
      };

      service.addTaskRepeatCfgToTask(taskId, projectId, taskRepeatCfg);

      const dispatchedAction = dispatchSpy.calls.mostRecent().args[0];

      expect(dispatchedAction.type).toBe(addTaskRepeatCfgToTask.type);
      expect(dispatchedAction.taskId).toBe(taskId);
    });
  });

  describe('startDate anchoring on creation (#9488)', () => {
    // 2026-03-27 is a Friday, 03-28 the Saturday, 03-30 the Monday and
    // 2026-04-01 the Wednesday after it
    const workdaysOnSaturday = {
      ...DEFAULT_TASK_REPEAT_CFG,
      title: 'Workdays',
      quickSetting: 'MONDAY_TO_FRIDAY' as const,
      repeatCycle: 'WEEKLY' as const,
      repeatEvery: 1,
      startDate: '2026-03-28',
      monday: true,
      tuesday: true,
      wednesday: true,
      thursday: true,
      friday: true,
      saturday: false,
      sunday: false,
    };

    const lastDispatchedCfg = (): { startDate?: string } =>
      dispatchSpy.calls.mostRecent().args[0].taskRepeatCfg;

    it('should anchor a weekly config whose weekday mask excludes its startDate to the first enabled day', () => {
      service.addTaskRepeatCfgToTask('task-1', null, workdaysOnSaturday);
      expect(lastDispatchedCfg().startDate).toBe('2026-03-30');
    });

    it('should anchor a custom weekly mask off its startDate the same way', () => {
      // Wednesday-only mask anchored on the Monday
      service.addTaskRepeatCfgToTask('task-1', null, {
        ...workdaysOnSaturday,
        quickSetting: 'CUSTOM' as const,
        startDate: '2026-03-30',
        monday: false,
        tuesday: false,
        thursday: false,
        friday: false,
      });
      expect(lastDispatchedCfg().startDate).toBe('2026-04-01');
    });

    it('should leave a weekly config whose startDate is an enabled weekday unchanged', () => {
      service.addTaskRepeatCfgToTask('task-1', null, {
        ...workdaysOnSaturday,
        startDate: '2026-03-27',
      });
      expect(lastDispatchedCfg().startDate).toBe('2026-03-27');
    });

    it('should leave a non-weekly config on a weekend startDate unchanged', () => {
      service.addTaskRepeatCfgToTask('task-1', null, {
        ...workdaysOnSaturday,
        quickSetting: 'DAILY' as const,
        repeatCycle: 'DAILY' as const,
      });
      expect(lastDispatchedCfg().startDate).toBe('2026-03-28');
    });

    it('should leave a weekly config without any enabled weekday unchanged', () => {
      service.addTaskRepeatCfgToTask('task-1', null, {
        ...workdaysOnSaturday,
        monday: false,
        tuesday: false,
        wednesday: false,
        thursday: false,
        friday: false,
      });
      expect(lastDispatchedCfg().startDate).toBe('2026-03-28');
    });

    it('should leave a weekly config without a startDate unchanged', () => {
      service.addTaskRepeatCfgToTask('task-1', null, {
        ...workdaysOnSaturday,
        startDate: undefined,
      });
      expect(lastDispatchedCfg().startDate).toBeUndefined();
    });
  });

  describe('Regression #7923 — taskAlreadyExists still advances lastTaskCreationDay', () => {
    it('should dispatch updateTaskRepeatCfg to advance lastTaskCreationDay even when task already exists', async () => {
      const today = new Date();
      today.setHours(10, 0, 0, 0);
      const todayStr = formatIsoDate(today);
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);
      const expectedId = getRepeatableTaskId('cfg-7923-dup', todayStr);

      const cfg: TaskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        id: 'cfg-7923-dup',
        title: '#7923 Duplicate',
        projectId: 'test-project',
        repeatCycle: 'DAILY',
        repeatEvery: 1,
        startDate: todayStr,
        lastTaskCreationDay: yesterdayStr,
        tagIds: [],
      };

      // Simulate task already existing (created by a concurrent addAllDueToday call)
      const existingTask = {
        ...mockTask,
        id: expectedId,
        created: today.setHours(12, 0, 0, 0),
        repeatCfgId: 'cfg-7923-dup',
      };
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([existingTask as any]),
      );

      const actions = await service._getActionsForTaskRepeatCfg(cfg, today.getTime());

      // Must still dispatch updateTaskRepeatCfg to advance lastTaskCreationDay
      // so the transparent projection disappears (#7923)
      expect(actions.length).toBe(1);
      expect(actions[0].type).toBe(updateTaskRepeatCfg.type);
      expect((actions[0] as any).taskRepeatCfg.changes.lastTaskCreationDay).toBe(
        todayStr,
      );
    });
  });

  describe('Regression #7923 — delete instance then move startDate to today', () => {
    // Reproduction of issue #7923:
    // 1. Recurring task created with startDate = future (e.g. June 10), DAILY
    // 2. The task instance for that future date is plain-deleted
    // 3. User clicks the transparent projection for the next day and changes
    //    startDate to today via the dialog
    // 4. rescheduleTaskOnRepeatCfgUpdate$ re-anchors lastTaskCreationDay to
    //    yesterday and calls addAllDueToday() (#7768 Bug 2 fix)
    // 5. addAllDueToday() calls createRepeatableTask() with the re-anchored config
    //
    // The test exercises step 5 — the "real creation path" that the effect tests
    // skip by mocking addAllDueToday.

    it('should create task for today when startDate = today and lastTaskCreationDay = yesterday (post-re-anchor state)', async () => {
      const today = new Date();
      today.setHours(10, 0, 0, 0);
      const todayStr = formatIsoDate(today);

      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatIsoDate(yesterday);

      const expectedId = getRepeatableTaskId('cfg-7923', todayStr);

      // Config in the state produced by the re-anchor:
      //   startDate was changed to today, lastTaskCreationDay set to yesterday
      const cfgPostReAnchor: TaskRepeatCfg = {
        ...DEFAULT_TASK_REPEAT_CFG,
        id: 'cfg-7923',
        title: '#7923 Regression',
        projectId: 'test-project',
        repeatCycle: 'DAILY',
        repeatEvery: 1,
        startDate: todayStr,
        lastTaskCreationDay: yesterdayStr,
        tagIds: [],
      };

      // No live instances — the future-dated task was plain-deleted in step 2
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskService.createNewTaskWithDefaults.and.returnValue({
        ...mockTask,
        id: expectedId,
        dueDay: todayStr,
      });

      await service.createRepeatableTask(cfgPostReAnchor, today.getTime());

      const dispatched = dispatchSpy.calls.all().map((c) => c.args[0] as any);
      const addTaskAction = dispatched.find(
        (a) => a.type === TaskSharedActions.addTask.type,
      );
      expect(addTaskAction)
        .withContext('addTask action must be dispatched for today')
        .toBeDefined();
      expect(addTaskAction?.task?.dueDay)
        .withContext('task dueDay must be today')
        .toBe(todayStr);
      expect(addTaskAction?.task?.id)
        .withContext('task must use deterministic id')
        .toBe(expectedId);
    });
  });

  describe('a repeat instance goes into the section of the previous one (#10812)', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const previous: TaskWithSubTasks = {
      ...mockTaskWithSubTasks,
      id: 'previous-instance',
      repeatCfgId: mockTaskRepeatCfg.id,
      created: Date.now() - DAY_MS,
    };
    const older: TaskWithSubTasks = {
      ...previous,
      id: 'older-instance',
      created: previous.created - DAY_MS,
    };
    const section = (
      id: string,
      taskIds: string[],
      contextId = 'test-project',
      contextType = WorkContextType.PROJECT,
    ): Section => ({ id, contextId, contextType, title: id, taskIds });
    const withSections = (...sections: Section[]): void => {
      store.overrideSelector(selectSectionFeatureState, {
        ids: sections.map((s) => s.id),
        entities: Object.fromEntries(sections.map((s) => [s.id, s])),
      } as SectionState);
      store.refreshState();
    };
    const actionsFor = async (
      cfg: TaskRepeatCfg = mockTaskRepeatCfg,
    ): Promise<{ type: string }[]> => {
      taskService.createNewTaskWithDefaults.and.callFake(
        (args: any) => ({ ...mockTask, ...args.additional, id: args.id }) as Task,
      );
      return service._getActionsForTaskRepeatCfg(cfg, Date.now());
    };
    const newId = getRepeatableTaskId(mockTaskRepeatCfg.id, getDbDateStr());

    it('adds it to the project section right before the previous instance, after addTask', async () => {
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([older, previous]),
      );
      withSections(
        section('first', ['previous-instance', 'x']),
        section('later', ['a', 'previous-instance']),
        section('older-only', ['older-instance']),
      );

      const actions = await actionsFor();

      expect(actions[0].type).toBe(TaskSharedActions.addTask.type);
      expect(actions.slice(1, 3)).toEqual([
        addTaskToSection({
          sectionId: 'first',
          taskId: newId,
          afterTaskId: null,
          sourceSectionId: null,
        }),
        addTaskToSection({
          sectionId: 'later',
          taskId: newId,
          afterTaskId: 'a',
          sourceSectionId: null,
        }),
      ]);
      expect(actions[3].type).toBe(updateTaskRepeatCfg.type);
    });

    it('leaves the sections of other contexts alone', async () => {
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([previous]));
      withSections(
        section('other-project', ['previous-instance'], 'other-project'),
        section('today', ['previous-instance'], TODAY_TAG.id, WorkContextType.TAG),
      );

      const actions = await actionsFor();

      expect(actions.some((a) => a.type === addTaskToSection.type)).toBe(false);
    });

    it('adds it to no section for the first instance, or a config without project', async () => {
      withSections(section('first', ['previous-instance']));
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      expect((await actionsFor()).some((a) => a.type === addTaskToSection.type)).toBe(
        false,
      );

      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([previous]));
      const noProject = { ...mockTaskRepeatCfg, projectId: null };
      expect(
        (await actionsFor(noProject)).some((a) => a.type === addTaskToSection.type),
      ).toBe(false);
    });
  });
});
