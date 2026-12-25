import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { TaskMoveToProjectService } from './task-move-to-project.service';
import { TaskService } from './task.service';
import { TaskArchiveOrchestratorService } from './task-archive-orchestrator.service';
import { TaskRepeatCfgService } from '../task-repeat-cfg/task-repeat-cfg.service';
import { ProjectService } from '../project/project.service';
import { DEFAULT_TASK, TaskWithSubTasks } from './task.model';
import { TaskRepeatCfg } from '../task-repeat-cfg/task-repeat-cfg.model';

describe('TaskMoveToProjectService', () => {
  let service: TaskMoveToProjectService;
  let taskService: jasmine.SpyObj<TaskService>;
  let taskArchiveOrchestrator: jasmine.SpyObj<TaskArchiveOrchestratorService>;
  let repeatCfgService: jasmine.SpyObj<TaskRepeatCfgService>;
  let dialogResult: boolean;

  const task = (overrides: Partial<TaskWithSubTasks> = {}): TaskWithSubTasks =>
    ({
      ...DEFAULT_TASK,
      id: 't1',
      title: 'Task',
      projectId: 'p1',
      subTasks: [],
      ...overrides,
    }) as TaskWithSubTasks;

  beforeEach(() => {
    dialogResult = true;
    taskService = jasmine.createSpyObj<TaskService>('TaskService', [
      'moveToProject',
      'getTasksWithSubTasksByRepeatCfgId$',
    ]);
    taskArchiveOrchestrator = jasmine.createSpyObj('TaskArchiveOrchestratorService', [
      'getArchiveTasksForRepeatCfgId',
      'updateArchiveTasks',
    ]);
    taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([]);
    taskArchiveOrchestrator.updateArchiveTasks.and.resolveTo();
    repeatCfgService = jasmine.createSpyObj<TaskRepeatCfgService>(
      'TaskRepeatCfgService',
      ['getTaskRepeatCfgByIdAllowUndefined$', 'updateTaskRepeatCfg'],
    );

    TestBed.configureTestingModule({
      providers: [
        TaskMoveToProjectService,
        { provide: TaskService, useValue: taskService },
        { provide: TaskArchiveOrchestratorService, useValue: taskArchiveOrchestrator },
        { provide: TaskRepeatCfgService, useValue: repeatCfgService },
        {
          provide: ProjectService,
          useValue: { getByIdOnce$: () => of({ id: 'p2', title: 'P2' }) },
        },
        {
          provide: MatDialog,
          useValue: { open: () => ({ afterClosed: () => of(dialogResult) }) },
        },
      ],
    });
    service = TestBed.inject(TaskMoveToProjectService);
  });

  it('does nothing for the same project or for a subtask', async () => {
    expect(await service.moveToProject(task(), 'p1')).toBeFalse();
    expect(await service.moveToProject(task({ parentId: 'x' }), 'p2')).toBeFalse();
    expect(taskService.moveToProject).not.toHaveBeenCalled();
  });

  it('moves a plain task directly', async () => {
    const t = task();
    expect(await service.moveToProject(t, 'p2')).toBeTrue();
    expect(taskService.moveToProject).toHaveBeenCalledWith(t, 'p2');
  });

  it('falls back to a plain move when the repeat config is gone (#8715)', async () => {
    const t = task({ repeatCfgId: 'cfg' });
    repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of(undefined as TaskRepeatCfg | undefined),
    );
    taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([t]));

    expect(await service.moveToProject(t, 'p2')).toBeTrue();
    expect(taskService.moveToProject).toHaveBeenCalledWith(t, 'p2');
    expect(repeatCfgService.updateTaskRepeatCfg).not.toHaveBeenCalled();
  });

  it('updates the config directly for a single live instance', async () => {
    const t = task({ repeatCfgId: 'cfg' });
    repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of({ id: 'cfg' } as TaskRepeatCfg),
    );
    taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([t]));

    expect(await service.moveToProject(t, 'p2')).toBeTrue();
    expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledWith('cfg', {
      projectId: 'p2',
    });
    expect(taskService.moveToProject).toHaveBeenCalledWith(t, 'p2');
  });

  it('does not move the passed task when no live instances remain', async () => {
    const t = task({ repeatCfgId: 'cfg' });
    repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of({ id: 'cfg', projectId: 'p1' } as TaskRepeatCfg),
    );
    taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

    expect(await service.moveToProject(t, 'p2')).toBeTrue();
    expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledOnceWith('cfg', {
      projectId: 'p2',
    });
    expect(taskService.moveToProject).not.toHaveBeenCalled();
  });

  it('moves every instance after confirmation and skips on cancel', async () => {
    const t1 = task({ id: 'a', repeatCfgId: 'cfg' });
    const t2 = task({ id: 'b', repeatCfgId: 'cfg' });
    repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of({ id: 'cfg' } as TaskRepeatCfg),
    );
    taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([t1, t2]));
    taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([
      { ...DEFAULT_TASK, id: 'arch', subTaskIds: ['arch-sub'] } as never,
    ]);

    expect(await service.moveToProject(t1, 'p2')).toBeTrue();
    expect(taskService.moveToProject).toHaveBeenCalledTimes(2);
    expect(taskArchiveOrchestrator.updateArchiveTasks).toHaveBeenCalledWith([
      { id: 'arch', changes: { projectId: 'p2' } },
      { id: 'arch-sub', changes: { projectId: 'p2' } },
    ]);

    taskService.moveToProject.calls.reset();
    dialogResult = false;
    expect(await service.moveToProject(t1, 'p2')).toBeFalse();
    expect(taskService.moveToProject).not.toHaveBeenCalled();
  });

  // Plugin callers have no user to answer the dialog (#10489).
  it('moves every instance without a dialog when isSkipConfirm is set', async () => {
    const t1 = task({ id: 'a', repeatCfgId: 'cfg' });
    const t2 = task({ id: 'b', repeatCfgId: 'cfg' });
    repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of({ id: 'cfg' } as TaskRepeatCfg),
    );
    taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([t1, t2]));
    const dialog = TestBed.inject(MatDialog);
    spyOn(dialog, 'open').and.callThrough();
    dialogResult = false;

    expect(await service.moveToProject(t1, 'p2', { isSkipConfirm: true })).toBeTrue();
    expect(dialog.open).not.toHaveBeenCalled();
    expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledWith('cfg', {
      projectId: 'p2',
    });
    expect(taskService.moveToProject).toHaveBeenCalledTimes(2);
  });

  describe('moveRepeatCfgToProject', () => {
    it('does nothing for an empty projectId, a missing config, or the same project', async () => {
      repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(of(undefined));
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));

      expect(await service.moveRepeatCfgToProject('cfg', '')).toBeFalse();
      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeFalse();

      repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
        of({ id: 'cfg', projectId: 'p2' } as TaskRepeatCfg),
      );
      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeFalse();
      expect(repeatCfgService.updateTaskRepeatCfg).not.toHaveBeenCalled();
      expect(taskService.moveToProject).not.toHaveBeenCalled();
    });

    it('updates the config directly without a dialog when there are no instances', async () => {
      repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
        of({ id: 'cfg', projectId: 'p1' } as TaskRepeatCfg),
      );
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      const dialog = TestBed.inject(MatDialog);
      spyOn(dialog, 'open').and.callThrough();

      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeTrue();
      expect(dialog.open).not.toHaveBeenCalled();
      expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledOnceWith('cfg', {
        projectId: 'p2',
      });
      expect(taskService.moveToProject).not.toHaveBeenCalled();
      expect(taskArchiveOrchestrator.updateArchiveTasks).not.toHaveBeenCalled();
    });

    it('moves a single live instance without a dialog and skips instances already in target project', async () => {
      const t1 = task({ id: 'a', projectId: 'p1', repeatCfgId: 'cfg' });
      repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
        of({ id: 'cfg', projectId: 'p1' } as TaskRepeatCfg),
      );
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([t1]));
      const dialog = TestBed.inject(MatDialog);
      spyOn(dialog, 'open').and.callThrough();

      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeTrue();
      expect(dialog.open).not.toHaveBeenCalled();
      expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledOnceWith('cfg', {
        projectId: 'p2',
      });
      expect(taskService.moveToProject).toHaveBeenCalledOnceWith(t1, 'p2');

      taskService.moveToProject.calls.reset();
      repeatCfgService.updateTaskRepeatCfg.calls.reset();
      const alreadyInTarget = task({ id: 'b', projectId: 'p2', repeatCfgId: 'cfg' });
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([alreadyInTarget]),
      );

      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeTrue();
      expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledOnceWith('cfg', {
        projectId: 'p2',
      });
      expect(taskService.moveToProject).not.toHaveBeenCalled();
    });

    it('moves a single archived instance and its subtasks without a dialog', async () => {
      repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
        of({ id: 'cfg', projectId: 'p1' } as TaskRepeatCfg),
      );
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([
        { ...DEFAULT_TASK, id: 'arch', subTaskIds: ['arch-sub'] } as never,
      ]);
      const dialog = TestBed.inject(MatDialog);
      spyOn(dialog, 'open').and.callThrough();

      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeTrue();
      expect(dialog.open).not.toHaveBeenCalled();
      expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledOnceWith('cfg', {
        projectId: 'p2',
      });
      expect(taskArchiveOrchestrator.updateArchiveTasks).toHaveBeenCalledOnceWith([
        { id: 'arch', changes: { projectId: 'p2' } },
        { id: 'arch-sub', changes: { projectId: 'p2' } },
      ]);
    });

    it('confirms before moving multiple archived instances and aborts on cancel', async () => {
      repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
        of({ id: 'cfg', projectId: 'p1' } as TaskRepeatCfg),
      );
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([
        { ...DEFAULT_TASK, id: 'arch1', subTaskIds: [] } as never,
        { ...DEFAULT_TASK, id: 'arch2', subTaskIds: ['arch2-sub'] } as never,
      ]);
      const dialog = TestBed.inject(MatDialog);
      const openSpy = spyOn(dialog, 'open').and.callThrough();

      dialogResult = false;
      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeFalse();
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(repeatCfgService.updateTaskRepeatCfg).not.toHaveBeenCalled();
      expect(taskArchiveOrchestrator.updateArchiveTasks).not.toHaveBeenCalled();

      dialogResult = true;
      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeTrue();
      expect(openSpy).toHaveBeenCalledTimes(2);
      expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledOnceWith('cfg', {
        projectId: 'p2',
      });
      expect(taskArchiveOrchestrator.updateArchiveTasks).toHaveBeenCalledOnceWith([
        { id: 'arch1', changes: { projectId: 'p2' } },
        { id: 'arch2', changes: { projectId: 'p2' } },
        { id: 'arch2-sub', changes: { projectId: 'p2' } },
      ]);
    });

    it('confirms before moving combined live and archived instances', async () => {
      const t1 = task({ id: 'a', projectId: 'p1', repeatCfgId: 'cfg' });
      const t2 = task({ id: 'b', projectId: 'p1', repeatCfgId: 'cfg' });
      repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
        of({ id: 'cfg', projectId: 'p1' } as TaskRepeatCfg),
      );
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([t1, t2]));
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.resolveTo([
        { ...DEFAULT_TASK, id: 'arch', subTaskIds: ['arch-sub'] } as never,
      ]);
      const dialog = TestBed.inject(MatDialog);
      const openSpy = spyOn(dialog, 'open').and.callThrough();

      expect(await service.moveRepeatCfgToProject('cfg', 'p2')).toBeTrue();
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledOnceWith('cfg', {
        projectId: 'p2',
      });
      expect(taskService.moveToProject).toHaveBeenCalledTimes(2);
      expect(taskArchiveOrchestrator.updateArchiveTasks).toHaveBeenCalledOnceWith([
        { id: 'arch', changes: { projectId: 'p2' } },
        { id: 'arch-sub', changes: { projectId: 'p2' } },
      ]);
    });

    it('skips confirmation when isSkipConfirm is set', async () => {
      const t1 = task({ id: 'a', projectId: 'p1', repeatCfgId: 'cfg' });
      const t2 = task({ id: 'b', projectId: 'p1', repeatCfgId: 'cfg' });
      repeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
        of({ id: 'cfg', projectId: 'p1' } as TaskRepeatCfg),
      );
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(of([t1, t2]));
      const dialog = TestBed.inject(MatDialog);
      spyOn(dialog, 'open').and.callThrough();
      dialogResult = false;

      expect(
        await service.moveRepeatCfgToProject('cfg', 'p2', { isSkipConfirm: true }),
      ).toBeTrue();
      expect(dialog.open).not.toHaveBeenCalled();
      expect(repeatCfgService.updateTaskRepeatCfg).toHaveBeenCalledOnceWith('cfg', {
        projectId: 'p2',
      });
      expect(taskService.moveToProject).toHaveBeenCalledTimes(2);
    });
  });
});
