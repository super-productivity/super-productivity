import { TestBed } from '@angular/core/testing';
import { computed, Signal, signal } from '@angular/core';
import { Store } from '@ngrx/store';
import { MatDialog } from '@angular/material/dialog';
import { defer, Observable, of } from 'rxjs';
import { TaskBulkActionService } from './task-bulk-action.service';
import { TaskDuplicateService } from './task-duplicate.service';
import { WorkContextType } from '../work-context/work-context.model';
import { TaskService } from './task.service';
import { TaskSchedulingService } from './task-scheduling.service';
import { TaskMultiSelectService } from './task-multi-select.service';
import { TaskMoveToProjectService } from './task-move-to-project.service';
import { ProjectService } from '../project/project.service';
import { SnackService } from '../../core/snack/snack.service';
import { DateService } from '../../core/date/date.service';
import { GlobalConfigService } from '../config/global-config.service';
import { WorkContextService } from '../work-context/work-context.service';
import { DEFAULT_TASK, Task, TaskReminderOptionId } from './task.model';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { T } from '../../t.const';
import { PLAINSPACE_TYPE } from '../issue/issue.const';
import { IssueSyncStateService } from '../issue/two-way-sync/issue-sync-state.service';
import { TranslateService, TranslateStore } from '@ngx-translate/core';
import { LocaleDatePipe } from '../../ui/pipes/locale-date.pipe';
import { PlannerActions } from '../planner/store/planner.actions';

describe('TaskBulkActionService', () => {
  let service: TaskBulkActionService;
  let taskService: jasmine.SpyObj<TaskService>;
  let taskSchedulingService: jasmine.SpyObj<TaskSchedulingService>;
  let currentTaskId: ReturnType<typeof signal<string | null>>;
  let store: { dispatch: jasmine.Spy; selectSignal: jasmine.Spy; select: jasmine.Spy };
  let matDialog: { open: jasmine.Spy };
  let snackService: { open: jasmine.Spy };
  let moveToProjectService: { moveToProject: jasmine.Spy };
  let projectService: {
    getByIdOnce$: () => Observable<{ id: string; title: string }>;
    moveTaskToBacklog: jasmine.Spy;
    moveTaskToTodayList: jasmine.Spy;
  };
  let entities: ReturnType<typeof signal<Record<string, Task>>>;
  let selectedIds: ReturnType<typeof signal<ReadonlySet<string>>>;
  let multiSelect: {
    selectedIds: typeof selectedIds;
    selectedIdsInDomOrder: jasmine.Spy;
    clear: jasmine.Spy;
    isBulkFeedbackSuppressed: Signal<boolean>;
    setBulkFeedbackSuppressed: (v: boolean) => void;
    isDestroyedHost: (el: Element) => boolean;
    findLiveRowEl: () => HTMLElement | null;
    selectionScope: () => HTMLElement | null;
    isTouchSelectionMode: ReturnType<typeof signal<boolean>>;
  };
  let dialogResult: unknown;
  let isConfirmBeforeDelete: boolean;
  let startOfNextDayDiffMs: number;
  let isEnableBacklog: boolean;
  let duplicateService: jasmine.SpyObj<TaskDuplicateService>;

  const t = (id: string, overrides: Partial<Task> = {}): Task => ({
    ...DEFAULT_TASK,
    id,
    title: id,
    projectId: 'p1',
    ...overrides,
  });

  const select = (tasks: Task[]): void => {
    const map: Record<string, Task> = {};
    tasks.forEach((task) => (map[task.id] = task));
    entities.set(map);
    selectedIds.set(new Set(tasks.map((task) => task.id)));
    multiSelect.selectedIdsInDomOrder.and.returnValue(tasks.map((task) => task.id));
  };

  const dispatchedTypes = (): string[] =>
    store.dispatch.calls.allArgs().map(([action]) => (action as { type: string }).type);

  beforeEach(() => {
    duplicateService = jasmine.createSpyObj('TaskDuplicateService', ['duplicate']);
    duplicateService.duplicate.and.callFake((task) => `copy-${task.id}`);
    entities = signal<Record<string, Task>>({});
    selectedIds = signal<ReadonlySet<string>>(new Set());
    dialogResult = true;
    isConfirmBeforeDelete = true;
    startOfNextDayDiffMs = 0;
    isEnableBacklog = true;

    taskService = jasmine.createSpyObj<TaskService>('TaskService', [
      'setDone',
      'setUnDone',
      'remove',
      'removeMultipleTasks',
      'updateTags',
      'update',
    ]);
    taskSchedulingService = jasmine.createSpyObj('TaskSchedulingService', [
      'scheduleTask',
    ]);
    currentTaskId = signal<string | null>(null);
    (taskService as unknown as { currentTaskId: unknown }).currentTaskId = currentTaskId;

    store = {
      dispatch: jasmine.createSpy('dispatch'),
      selectSignal: jasmine.createSpy('selectSignal').and.returnValue(entities),
      select: jasmine
        .createSpy('select')
        .and.callFake((_sel: unknown, props: { id: string }) =>
          of({ ...entities()[props.id], subTasks: [] }),
        ),
    };
    matDialog = {
      open: jasmine
        .createSpy('open')
        .and.callFake(() => ({ afterClosed: () => of(dialogResult) })),
    };
    snackService = { open: jasmine.createSpy('open') };
    projectService = {
      getByIdOnce$: () => of({ id: 'p2', title: 'Project 2' }),
      moveTaskToBacklog: jasmine.createSpy('moveTaskToBacklog'),
      moveTaskToTodayList: jasmine.createSpy('moveTaskToTodayList'),
    };
    moveToProjectService = {
      moveToProject: jasmine.createSpy('moveToProject').and.resolveTo(true),
    };
    // Mirrors the real service's reference counting, so overlapping bulk
    // actions behave here as they do in the app.
    const suppressionDepth = signal(0);
    const suppressed = computed(() => suppressionDepth() > 0);
    multiSelect = {
      selectedIds,
      selectedIdsInDomOrder: jasmine
        .createSpy('selectedIdsInDomOrder')
        .and.returnValue([]),
      clear: jasmine.createSpy('clear'),
      isBulkFeedbackSuppressed: suppressed,
      setBulkFeedbackSuppressed: (v: boolean) =>
        suppressionDepth.update((depth) => (v ? depth + 1 : Math.max(0, depth - 1))),
      isDestroyedHost: (_el: Element) => false,
      findLiveRowEl: () => null,
      selectionScope: () => null,
      isTouchSelectionMode: signal(false),
    };

    TestBed.configureTestingModule({
      providers: [
        TaskBulkActionService,
        { provide: TaskDuplicateService, useValue: duplicateService },
        { provide: Store, useValue: store },
        { provide: TaskService, useValue: taskService },
        { provide: TaskSchedulingService, useValue: taskSchedulingService },
        { provide: TaskMultiSelectService, useValue: multiSelect },
        { provide: TaskMoveToProjectService, useValue: moveToProjectService },
        {
          provide: ProjectService,
          useValue: projectService,
        },
        { provide: MatDialog, useValue: matDialog },
        { provide: SnackService, useValue: snackService },
        {
          provide: DateService,
          useValue: {
            todayStr: () => '2026-09-05',
            getStartOfNextDayDiffMs: () => startOfNextDayDiffMs,
            isToday: () => false,
          },
        },
        {
          provide: GlobalConfigService,
          useValue: {
            sound: signal({ doneSound: null }),
            cfg: () => ({
              tasks: { isConfirmBeforeDelete },
              reminder: { defaultTaskRemindOption: 'DoNotRemind' },
            }),
          },
        },
        {
          provide: WorkContextService,
          useValue: {
            flatDoneTodayNr$: of(0),
            activeWorkContext$: defer(() =>
              of({
                id: 'p1',
                type: WorkContextType.PROJECT,
                taskIds: [],
                backlogTaskIds: [],
                isEnableBacklog,
              }),
            ),
          },
        },
        {
          provide: TranslateService,
          useValue: {
            getCurrentLang: () => 'en',
            getFallbackLang: () => 'en',
            instant: (key: string) => key,
          },
        },
        { provide: TranslateStore, useValue: { getTranslations: () => ({}) } },
        { provide: LocaleDatePipe, useValue: { transform: () => 'DATE' } },
      ],
    });
    service = TestBed.inject(TaskBulkActionService);
  });

  describe('duplicateSelected', () => {
    it('delegates each selected root once in visual order and keeps the selection', async () => {
      select([t('a'), t('b')]);
      await service.duplicateSelected();
      expect(
        duplicateService.duplicate.calls
          .allArgs()
          .map(([task, isBulk]) => [task.id, isBulk]),
      ).toEqual([
        ['a', true],
        ['b', true],
      ]);
      expect(store.dispatch).not.toHaveBeenCalled();
      expect(multiSelect.clear).not.toHaveBeenCalled();
      expect([...selectedIds()]).toEqual(['a', 'b']);
    });

    it('copies a selected parent and its child only once', async () => {
      select([
        t('parent', { subTaskIds: ['child'] }),
        t('child', { parentId: 'parent' }),
      ]);
      await service.duplicateSelected();
      expect(duplicateService.duplicate).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({
          id: 'parent',
          subTasks: [jasmine.objectContaining({ id: 'child' })],
        }),
        true,
      );
    });

    it('delegates a selected standalone subtask', async () => {
      select([t('child', { parentId: 'parent' })]);
      await service.duplicateSelected();
      expect(duplicateService.duplicate).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ id: 'child', parentId: 'parent', subTasks: [] }),
        true,
      );
    });
  });

  describe('markDone', () => {
    it('marks every undone task individually, subtasks first and the tracked task last', async () => {
      currentTaskId.set('tracked');
      select([
        t('tracked'),
        t('parent'),
        t('sub', { parentId: 'parent' }),
        t('done', { isDone: true }),
      ]);

      await service.markDone();

      expect(taskService.setDone.calls.allArgs().map(([id]) => id)).toEqual([
        'sub',
        'parent',
        'tracked',
      ]);
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: 'F.TASK.MULTI_SELECT.S.DONE.OTHER',
          translateParams: { count: 3 },
        }),
      );
    });

    it('suppresses per-task feedback only while the loop runs', async () => {
      let wasSuppressedDuringLoop = false;
      taskService.setDone.and.callFake(() => {
        wasSuppressedDuringLoop = service.isFeedbackSuppressed();
      });
      select([t('a')]);

      await service.markDone();

      expect(wasSuppressedDuringLoop).toBeTrue();
      expect(service.isFeedbackSuppressed()).toBeFalse();
    });

    it('does nothing when everything is already done', async () => {
      select([t('a', { isDone: true })]);
      await service.markDone();
      expect(taskService.setDone).not.toHaveBeenCalled();
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.TASK.MULTI_SELECT.S.NOTHING_TO_DO }),
      );
    });
  });

  describe('markWontDo', () => {
    it("finishes each undone task as won't do, parents first and the tracked task last", async () => {
      currentTaskId.set('tracked');
      select([
        t('tracked'),
        t('parent'),
        t('sub', { parentId: 'parent' }),
        t('done', { isDone: true }),
      ]);

      await service.markWontDo();

      const calls = taskService.update.calls.allArgs();
      expect(calls.map(([id]) => id)).toEqual(['parent', 'sub', 'tracked']);
      calls.forEach(([, changes]) => {
        expect(changes.isDone).toBeTrue();
        expect(changes.doneOn).toEqual(jasmine.any(Number));
        // a won't-do finish is a done task whose wontDoOn equals its doneOn
        expect(changes.wontDoOn).toBe(changes.doneOn);
      });
      expect(taskService.setDone).not.toHaveBeenCalled();
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: 'F.TASK.MULTI_SELECT.S.WONT_DO.OTHER',
          translateParams: { count: 3 },
        }),
      );
    });

    it('does nothing when everything is already done', async () => {
      select([t('a', { isDone: true })]);
      await service.markWontDo();
      expect(taskService.update).not.toHaveBeenCalled();
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.TASK.MULTI_SELECT.S.NOTHING_TO_DO }),
      );
    });
  });

  describe('toggleDone', () => {
    it('marks all undone when every task is done', async () => {
      select([t('a', { isDone: true }), t('b', { isDone: true })]);
      await service.toggleDone();
      expect(taskService.setUnDone).toHaveBeenCalledTimes(2);
      expect(taskService.setDone).not.toHaveBeenCalled();
    });
  });

  describe('deleteSelected', () => {
    it('focuses the Planner add button when every selected card is removed', async () => {
      isConfirmBeforeDelete = false;
      select([t('only')]);
      const otherDay = document.createElement('planner-day');
      otherDay.setAttribute('data-planner-selection-scope', '2026-09-11');
      const otherAddTask = document.createElement('add-task-inline');
      const otherAdd = document.createElement('button');
      // Mirrors the real template's marker on the collapsed add button.
      otherAdd.setAttribute('data-add-task-btn', '');
      otherAddTask.appendChild(otherAdd);
      otherDay.appendChild(otherAddTask);
      const day = document.createElement('planner-day');
      day.setAttribute('data-planner-selection-scope', '2026-09-12');
      const row = document.createElement('planner-task');
      row.setAttribute('data-task-id', 'only');
      row.setAttribute('data-task-selectable', 'true');
      row.tabIndex = 0;
      const addTask = document.createElement('add-task-inline');
      const add = document.createElement('button');
      add.setAttribute('data-add-task-btn', '');
      addTask.appendChild(add);
      day.append(row, addTask);
      const unrelatedTask = document.createElement('task');
      unrelatedTask.setAttribute('data-task-id', 'unrelated');
      document.body.append(otherDay, day, unrelatedTask);
      row.focus();
      spyOnProperty(document, 'activeElement', 'get').and.returnValue(row);
      let isDestroyed = false;
      multiSelect.isDestroyedHost = (el: Element) => isDestroyed && el === row;
      taskService.remove.and.callFake(() => {
        isDestroyed = true;
      });
      spyOn(add, 'focus');

      await service.deleteSelected();

      expect(add.focus).toHaveBeenCalled();
      otherDay.remove();
      day.remove();
      unrelatedTask.remove();
    });

    it('falls through to the next Planner section when overdue empties', async () => {
      isConfirmBeforeDelete = false;
      select([t('late')]);
      const root = document.createElement('div');
      // The overdue section is a plain div, not a planner-day, and has no add
      // button of its own — it disappears once its last task leaves.
      root.innerHTML = `
        <div data-planner-selection-scope="overdue">
          <planner-task data-task-selectable="true" data-task-id="late" tabindex="0"></planner-task>
        </div>
        <planner-day data-planner-selection-scope="2026-09-12">
          <add-task-inline><button data-add-task-btn></button></add-task-inline>
        </planner-day>`;
      document.body.appendChild(root);
      try {
        const row = root.querySelector<HTMLElement>('[data-task-id="late"]')!;
        const nextAdd = root.querySelector<HTMLElement>('[data-add-task-btn]')!;
        spyOnProperty(document, 'activeElement', 'get').and.returnValue(row);
        let isDestroyed = false;
        multiSelect.isDestroyedHost = (el: Element) => isDestroyed && el === row;
        taskService.remove.and.callFake(() => {
          isDestroyed = true;
        });
        spyOn(nextAdd, 'focus');

        await service.deleteSelected();

        expect(nextAdd.focus).toHaveBeenCalled();
      } finally {
        root.remove();
      }
    });

    it("focuses the board column's header + when every selected card is removed", async () => {
      isConfirmBeforeDelete = false;
      select([t('only')]);
      const root = document.createElement('div');
      // The other column's "+" must not be reached.
      root.innerHTML = `
        <board-panel data-board-selection-scope="first">
          <header><button data-add-task-btn></button></header>
        </board-panel>
        <board-panel data-board-selection-scope="second">
          <header><button data-add-task-btn></button></header>
          <planner-task data-task-selectable="true" data-task-id="only" tabindex="0"></planner-task>
        </board-panel>`;
      document.body.appendChild(root);
      try {
        const panel = root.querySelector<HTMLElement>(
          '[data-board-selection-scope="second"]',
        )!;
        const row = panel.querySelector<HTMLElement>('[data-task-id="only"]')!;
        const add = panel.querySelector<HTMLElement>('[data-add-task-btn]')!;
        multiSelect.selectionScope = () => panel;
        spyOnProperty(document, 'activeElement', 'get').and.returnValue(row);
        let isDestroyed = false;
        multiSelect.isDestroyedHost = (el: Element) => isDestroyed && el === row;
        taskService.remove.and.callFake(() => {
          isDestroyed = true;
        });
        spyOn(add, 'focus');
        await service.deleteSelected();
        expect(add.focus).toHaveBeenCalled();
      } finally {
        root.remove();
      }
    });

    it('restores focus in the originating board panel when the bulk menu had focus', async () => {
      isConfirmBeforeDelete = false;
      select([t('selected')]);
      const root = document.createElement('div');
      root.innerHTML = `
        <board-panel data-board-selection-scope="first">
          <planner-task data-task-selectable="true" data-task-id="remaining" tabindex="0"></planner-task>
        </board-panel>
        <board-panel data-board-selection-scope="second">
          <planner-task data-task-selectable="true" data-task-id="selected" tabindex="0"></planner-task>
          <planner-task data-task-selectable="true" data-task-id="remaining" tabindex="0"></planner-task>
        </board-panel>`;
      document.body.appendChild(root);
      try {
        const panel = root.querySelector<HTMLElement>(
          '[data-board-selection-scope="second"]',
        )!;
        const remaining = panel.querySelector<HTMLElement>('[data-task-id="remaining"]')!;
        multiSelect.selectionScope = () => panel;
        spyOnProperty(document, 'activeElement', 'get').and.returnValue(document.body);
        spyOn(remaining, 'focus');
        await service.deleteSelected();
        expect(remaining.focus).toHaveBeenCalled();
      } finally {
        root.remove();
      }
    });

    it('confirms, dedupes subtasks of selected parents, and splits lone subtasks off', async () => {
      select([
        t('parent', { subTaskIds: ['sub'] }),
        t('sub', { parentId: 'parent' }),
        t('lone', { parentId: 'x' }),
      ]);

      await service.deleteSelected();

      expect(matDialog.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({
            message: 'F.TASK.MULTI_SELECT.D_CONFIRM_DELETE.MSG.OTHER',
            translateParams: { count: 2 },
          }),
        }),
      );
      // No undo for a bulk delete: Enter must not confirm it.
      expect(
        matDialog.open.calls.mostRecent().args[1]?.data.isFocusConfirm,
      ).toBeUndefined();
      // top-level ids in one op; the lone subtask via the singular path so
      // older clients keep a consistent parent (rule 10)
      expect(taskService.removeMultipleTasks).toHaveBeenCalledWith(['parent']);
      expect(taskService.remove).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'lone' }),
      );
      expect(multiSelect.clear).toHaveBeenCalled();
    });

    it('does nothing when the confirmation is cancelled', async () => {
      dialogResult = false;
      select([t('a'), t('b')]);
      await service.deleteSelected();
      expect(taskService.removeMultipleTasks).not.toHaveBeenCalled();
      expect(taskService.remove).not.toHaveBeenCalled();
    });

    it('deletes a single task through the single-task path, honouring the setting', async () => {
      isConfirmBeforeDelete = false;
      select([t('only')]);
      await service.deleteSelected();
      expect(matDialog.open).not.toHaveBeenCalled();
      expect(taskService.remove).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'only' }),
      );
      expect(taskService.removeMultipleTasks).not.toHaveBeenCalled();
    });

    it('always confirms a single Plainspace task, warning it is deleted for the Space', async () => {
      isConfirmBeforeDelete = false;
      select([t('shared', { issueType: PLAINSPACE_TYPE })]);
      await service.deleteSelected();
      expect(matDialog.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({
            message: T.F.TASK.D_CONFIRM_DELETE.MSG_PLAINSPACE,
          }),
        }),
      );
      expect(taskService.remove).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'shared' }),
      );
    });

    it('warns in the bulk confirm when the selection includes a Plainspace task', async () => {
      select([t('a'), t('shared', { issueType: PLAINSPACE_TYPE })]);
      await service.deleteSelected();
      expect(matDialog.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({
            message: 'F.TASK.MULTI_SELECT.D_CONFIRM_DELETE.MSG_PLAINSPACE.OTHER',
          }),
        }),
      );
    });

    it('does not warn for Plainspace tasks Plainspace no longer lists for me', async () => {
      TestBed.inject(IssueSyncStateService).setMissing(['gone'], ['gone']);
      select([t('a'), t('gone', { issueType: PLAINSPACE_TYPE })]);
      await service.deleteSelected();
      expect(matDialog.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({
            message: 'F.TASK.MULTI_SELECT.D_CONFIRM_DELETE.MSG.OTHER',
          }),
        }),
      );
    });

    it('warns with the singular Plainspace message for a Plainspace parent selected with its subtask', async () => {
      spyOn(TestBed.inject(TranslateStore), 'getTranslations').and.returnValue({
        F: {
          TASK: { MULTI_SELECT: { D_CONFIRM_DELETE: { MSG_PLAINSPACE: { ONE: 'x' } } } },
        },
      });
      select([
        t('shared', { issueType: PLAINSPACE_TYPE, subTaskIds: ['s1'] }),
        t('s1', { parentId: 'shared' }),
      ]);
      await service.deleteSelected();
      expect(matDialog.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({
            message: 'F.TASK.MULTI_SELECT.D_CONFIRM_DELETE.MSG_PLAINSPACE.ONE',
          }),
        }),
      );
    });

    it('confirms as a bulk delete when a parent and its subtasks are selected', async () => {
      isConfirmBeforeDelete = false;
      select([
        t('parent', { subTaskIds: ['s1', 's2'] }),
        t('s1', { parentId: 'parent' }),
        t('s2', { parentId: 'parent' }),
      ]);
      await service.deleteSelected();
      expect(matDialog.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({
            okTxt: T.F.TASK.MULTI_SELECT.D_CONFIRM_DELETE.OK,
            translateParams: { count: 1 },
          }),
        }),
      );
      expect(taskService.removeMultipleTasks).toHaveBeenCalledWith(['parent']);
    });

    it('confirms a single task with the single-task message when the setting is on', async () => {
      select([t('only')]);
      await service.deleteSelected();
      expect(matDialog.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({
            message: T.F.TASK.D_CONFIRM_DELETE.MSG,
            isFocusConfirm: true,
          }),
        }),
      );
      expect(taskService.remove).toHaveBeenCalled();
    });
  });

  describe('moveToProject', () => {
    it('uses the drag snapshot even if selection has cleared after drag end', async () => {
      select([t('first'), t('second')]);
      selectedIds.set(new Set());
      await service.moveToProject('p2', ['second', 'deleted', 'first']);
      expect(
        moveToProjectService.moveToProject.calls.allArgs().map(([task]) => task.id),
      ).toEqual(['second', 'first']);
    });
    it('moves parents once per repeat config, skips subtasks and reports partial', async () => {
      select([
        t('r1', { repeatCfgId: 'cfg' }),
        t('r2', { repeatCfgId: 'cfg' }),
        t('plain'),
        t('already', { projectId: 'p2' }),
        t('sub', { parentId: 'other' }),
      ]);

      await service.moveToProject('p2');

      const movedIds = moveToProjectService.moveToProject.calls
        .allArgs()
        .map(([task]) => (task as Task).id);
      expect(movedIds).toEqual(['plain', 'r1']);
      expect(snackService.open).toHaveBeenCalledTimes(1);
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.TASK.MULTI_SELECT.S.MOVED_TO_PROJECT.PARTIAL,
          translateParams: { count: 2, total: 3, projectTitle: 'Project 2' },
        }),
      );
      expect(service.isFeedbackSuppressed()).toBeFalse();
    });
  });

  describe('toggleTag', () => {
    it('adds the tag to all when not every task has it', async () => {
      select([t('a', { tagIds: ['x'] }), t('b', { tagIds: [] })]);
      await service.toggleTag('x');
      expect(taskService.updateTags).toHaveBeenCalledTimes(1);
      expect(taskService.updateTags).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'b' }),
        ['x'],
      );
    });

    it('removes the tag from all when every task has it', async () => {
      select([t('a', { tagIds: ['x', 'y'] }), t('b', { tagIds: ['x'] })]);
      await service.toggleTag('x');
      expect(taskService.updateTags).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'a' }),
        ['y'],
      );
      expect(taskService.updateTags).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'b' }),
        [],
      );
    });
  });

  describe('touch selection mode', () => {
    it('ends after a completed action', async () => {
      multiSelect.isTouchSelectionMode.set(true);
      select([t('a'), t('b')]);
      await service.setEstimate(1000);
      expect(multiSelect.clear).toHaveBeenCalled();
    });

    it('stays when a dialog is cancelled or there is nothing to do', async () => {
      multiSelect.isTouchSelectionMode.set(true);
      dialogResult = undefined;
      select([t('a')]);
      await service.openScheduleDialog();
      await service.removeDeadline();
      expect(multiSelect.clear).not.toHaveBeenCalled();
    });

    it('ends after a tag toggle only when the bulk menu closes, so more tags can be toggled (#11943)', async () => {
      multiSelect.isTouchSelectionMode.set(true);
      select([t('a', { tagIds: [] }), t('b', { tagIds: [] })]);
      await service.toggleTag('x');
      await service.toggleTag('y');
      expect(taskService.updateTags).toHaveBeenCalledTimes(4);
      expect(multiSelect.clear).not.toHaveBeenCalled();
      service.onBulkMenuClosed();
      expect(multiSelect.clear).toHaveBeenCalledTimes(1);
      service.onBulkMenuClosed();
      expect(multiSelect.clear).toHaveBeenCalledTimes(1);
    });

    it('leaves nothing pending when the selection ended before the bulk menu closed', async () => {
      multiSelect.isTouchSelectionMode.set(true);
      select([t('a', { tagIds: [] })]);
      await service.toggleTag('x');
      service.onSelectionEnded();
      service.onBulkMenuClosed();
      expect(multiSelect.clear).not.toHaveBeenCalled();
    });

    it('is not ended by closing the bulk menu when no tag was toggled', () => {
      multiSelect.isTouchSelectionMode.set(true);
      select([t('a', { tagIds: ['x'] })]);
      service.onBulkMenuClosed();
      expect(multiSelect.clear).not.toHaveBeenCalled();
    });

    it('is not ended on desktop, where the selection is a working set', async () => {
      select([t('a'), t('b')]);
      await service.setEstimate(1000);
      expect(multiSelect.clear).not.toHaveBeenCalled();
    });

    it('is not ended on desktop by a tag toggle or the bulk menu closing', async () => {
      select([t('a', { tagIds: [] })]);
      await service.toggleTag('x');
      service.onBulkMenuClosed();
      expect(multiSelect.clear).not.toHaveBeenCalled();
    });
  });

  describe('unschedule', () => {
    it('keeps feedback suppressed until the later overlapping action ends', async () => {
      select([t('a', { dueDay: '2026-09-10' }), t('b', { dueDay: '2026-09-10' })]);
      // A held shortcut key fires a second bulk action inside the first's
      // trailing macrotask yield; the first must not un-suppress under it.
      const first = service.unschedule();
      const second = service.unschedule();
      await first;
      expect(service.isFeedbackSuppressed()).toBeTrue();
      await second;
      expect(service.isFeedbackSuppressed()).toBeFalse();
    });

    it('dispatches per task with the toast skipped and shows one summary', async () => {
      select([t('a', { dueDay: '2026-09-10' }), t('b'), t('c', { dueWithTime: 123 })]);
      await service.unschedule();
      const actions = store.dispatch.calls.allArgs().map(([a]) => a);
      expect(actions.length).toBe(2);
      actions.forEach((a) => {
        expect(a.type).toBe(TaskSharedActions.unscheduleTask.type);
        expect(a.isSkipToast).toBeTrue();
      });
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ translateParams: { count: 2 } }),
      );
    });
  });

  describe('addToToday', () => {
    it('uses the existing bulk planTasksForToday action once', async () => {
      select([t('a'), t('b', { dueDay: '2026-09-05' }), t('sub', { parentId: 'a' })]);
      await service.addToToday();
      expect(dispatchedTypes()).toEqual([TaskSharedActions.planTasksForToday.type]);
      const action = store.dispatch.calls.mostRecent().args[0];
      expect(action.taskIds).toEqual(['a', 'sub']);
      expect(action.parentTaskMap).toEqual({ a: undefined, sub: 'a' });
    });
  });

  describe('setEstimate', () => {
    it('skips parents with subtasks and unchanged values', async () => {
      select([
        t('a', { timeEstimate: 0 }),
        t('p', { subTaskIds: ['x'] }),
        t('same', { timeEstimate: 5 }),
      ]);
      await service.setEstimate(5);
      expect(taskService.update).toHaveBeenCalledTimes(1);
      expect(taskService.update).toHaveBeenCalledWith('a', { timeEstimate: 5 });
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: 'F.TASK.MULTI_SELECT.S.ESTIMATE_SET.OTHER',
          translateParams: jasmine.objectContaining({ count: 1 }),
        }),
      );
    });

    it('says cleared when the estimate is removed', async () => {
      select([t('a', { timeEstimate: 5 })]);
      await service.setEstimate(0);
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: 'F.TASK.MULTI_SELECT.S.ESTIMATE_CLEARED.OTHER' }),
      );
    });
  });

  describe('setPriority', () => {
    it('updates only the tasks whose priority differs', async () => {
      select([t('a'), t('same', { priority: 'high' }), t('low', { priority: 1 })]);

      await service.setPriority(3);

      expect(taskService.update).toHaveBeenCalledTimes(2);
      expect(taskService.update).toHaveBeenCalledWith('a', { priority: 3 });
      expect(taskService.update).toHaveBeenCalledWith('low', { priority: 3 });
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: 'F.TASK.MULTI_SELECT.S.PRIORITY_SET.OTHER',
          translateParams: jasmine.objectContaining({
            count: 2,
            priority: T.F.TASK.CMP.PRIORITY_HIGH,
          }),
        }),
      );
    });

    it('does nothing when every task already has that priority', async () => {
      select([t('a', { priority: 2 }), t('b', { priority: 'medium' })]);

      await service.setPriority(2);

      expect(taskService.update).not.toHaveBeenCalled();
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.F.TASK.MULTI_SELECT.S.NOTHING_TO_DO }),
      );
    });

    it('clears the priority and says so', async () => {
      select([t('a', { priority: 3 }), t('none')]);

      await service.setPriority(null);

      expect(taskService.update).toHaveBeenCalledTimes(1);
      expect(taskService.update).toHaveBeenCalledWith('a', { priority: null });
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: 'F.TASK.MULTI_SELECT.S.PRIORITY_CLEARED.OTHER',
          translateParams: jasmine.objectContaining({ count: 1 }),
        }),
      );
    });
  });

  describe('moveToBacklog', () => {
    it('reports the move, and skipped lone subtasks', async () => {
      select([t('a'), t('sub', { parentId: 'other' })]);
      await service.moveToBacklog();
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.TASK.MULTI_SELECT.S.MOVED_TO_BACKLOG.PARTIAL,
          translateParams: { count: 1, total: 2 },
        }),
      );
    });
  });

  describe('moveToBacklog in a context without a backlog', () => {
    it('does nothing, like the single-task shortcut (#9374)', async () => {
      // Today and tag views have no backlog of their own: the bar hides the
      // button (isShowBacklogBtns) and the single-task shortcut bails on
      // isEnableBacklog, but the bulk KEYBOARD path reached this unguarded and
      // emitted one op per task against each task's own project - invisible in
      // the view the user was looking at, and replicated to every device.
      isEnableBacklog = false;
      select([t('a'), t('b')]);

      await service.moveToBacklog();

      expect(projectService.moveTaskToBacklog).not.toHaveBeenCalled();
      expect(snackService.open).not.toHaveBeenCalled();
    });
  });

  describe('scheduleFor', () => {
    it('plans day-only picks per task and routes today to the bulk action', async () => {
      select([
        t('a'),
        t('b', { dueWithTime: 1_000 }),
        t('same', { dueDay: '2026-09-10' }),
      ]);
      await service.scheduleFor({
        date: new Date(2026, 8, 10),
        time: null,
        remindOption: null,
      });
      const plan = store.dispatch.calls
        .allArgs()
        .map(([a]) => a)
        .filter((a) => a.type === PlannerActions.planTaskForDay.type);
      expect(plan.length).toBe(1);
      expect(plan[0].task.id).toBe('a');
      expect(plan[0].isShowSnack).toBeFalse();
      // timed task keeps its time on the new day
      expect(taskSchedulingService.scheduleTask).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'b' }),
        jasmine.any(Number),
        TaskReminderOptionId.DoNotRemind,
        false,
        false,
      );
      expect(snackService.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: 'F.TASK.MULTI_SELECT.S.SCHEDULED.OTHER',
          translateParams: { count: 2, date: 'DATE' },
        }),
      );
    });

    it('uses planTasksForToday for today without a time', async () => {
      select([t('a'), t('b')]);
      await service.scheduleFor({
        date: new Date(2026, 8, 5),
        time: null,
        remindOption: null,
      });
      const action = store.dispatch.calls.mostRecent().args[0];
      expect(action.type).toBe(TaskSharedActions.planTasksForToday.type);
      expect(action.taskIds).toEqual(['a', 'b']);
    });

    it('offers reminders up to 1 hour when every picked task repeats', async () => {
      dialogResult = undefined;
      select([t('a', { repeatCfgId: 'c1' }), t('b', { repeatCfgId: 'c2' })]);
      await service.openScheduleDialog();
      const data = matDialog.open.calls.mostRecent().args[1].data;
      expect(data.reminderOptions.map((o: { value: string }) => o.value)).toEqual([
        TaskReminderOptionId.DoNotRemind,
        TaskReminderOptionId.AtStart,
        TaskReminderOptionId.m5,
        TaskReminderOptionId.m10,
        TaskReminderOptionId.m15,
        TaskReminderOptionId.m30,
        TaskReminderOptionId.h1,
      ]);
    });

    it('schedules with the picked time for every task', async () => {
      select([t('a'), t('b')]);
      await service.scheduleFor({
        date: new Date(2026, 8, 10),
        time: '09:30',
        remindOption: null,
      });
      expect(taskSchedulingService.scheduleTask).toHaveBeenCalledTimes(2);
    });

    // #12012: with the day starting at 04:00, 02:00 of Sep 10 is the night after it
    it('puts a time before a custom day start at the end of the picked day', async () => {
      startOfNextDayDiffMs = 4 * 60 * 60 * 1000;
      select([t('a')]);
      await service.scheduleFor({
        date: new Date(2026, 8, 10),
        time: '02:00',
        remindOption: null,
      });
      expect(taskSchedulingService.scheduleTask).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'a' }),
        new Date(2026, 8, 11, 2, 0).getTime(),
        TaskReminderOptionId.DoNotRemind,
        false,
        false,
      );
    });

    // #11816: a repeat config holds at most a 1h lead and would overwrite a
    // longer one on the next series edit
    it('caps a day/week lead to 1 hour for repeating tasks only', async () => {
      select([t('plain'), t('repeating', { repeatCfgId: 'cfg1' })]);
      await service.scheduleFor({
        date: new Date(2026, 8, 10),
        time: '09:30',
        remindOption: TaskReminderOptionId.w1,
      });
      expect(taskSchedulingService.scheduleTask).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'plain' }),
        jasmine.any(Number),
        TaskReminderOptionId.w1,
        false,
        false,
      );
      expect(taskSchedulingService.scheduleTask).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'repeating' }),
        jasmine.any(Number),
        TaskReminderOptionId.h1,
        false,
        false,
      );
    });

    it('marks the dates of a board move as not picked by the user', async () => {
      const tasks = [t('a'), t('b', { dueWithTime: 1_000 })];
      select(tasks);
      await service.scheduleFor(
        { date: new Date(2026, 8, 10), time: null, remindOption: null },
        tasks,
        true,
      );
      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: PlannerActions.planTaskForDay.type,
          isIndirectDateChange: true,
        }),
      );
      expect(taskSchedulingService.scheduleTask).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ id: 'b' }),
        jasmine.any(Number),
        TaskReminderOptionId.DoNotRemind,
        false,
        true,
      );
    });
  });

  describe('openDeadlineDialog', () => {
    beforeEach(() => {
      // a time that already passed gets no reminder, so pin "now" before it
      spyOn(Date, 'now').and.returnValue(new Date(2026, 8, 9, 10).getTime());
    });

    it('sets a past deadline time without a reminder (#12434)', async () => {
      select([t('a')]);
      dialogResult = {
        date: new Date(2026, 8, 1),
        time: '14:00',
        remindOption: TaskReminderOptionId.AtStart,
      };

      await service.openDeadlineDialog();

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.setDeadline({
          taskId: 'a',
          deadlineWithTime: new Date(2026, 8, 1, 14).getTime(),
          deadlineRemindAt: undefined,
        }),
      );
    });

    it('sets and displays the next calendar morning for a deadline before the day start', async () => {
      startOfNextDayDiffMs = 4 * 60 * 60 * 1000;
      select([t('a'), t('b')]);
      dialogResult = {
        date: new Date(2026, 8, 10),
        time: '02:00',
        remindOption: TaskReminderOptionId.h1,
      };
      const formatDate = spyOn(
        TestBed.inject(LocaleDatePipe),
        'transform',
      ).and.callThrough();

      await service.openDeadlineDialog();

      const deadlineWithTime = new Date(2026, 8, 11, 2).getTime();
      const deadlineRemindAt = new Date(2026, 8, 11, 1).getTime();
      for (const taskId of ['a', 'b']) {
        expect(store.dispatch).toHaveBeenCalledWith(
          TaskSharedActions.setDeadline({ taskId, deadlineWithTime, deadlineRemindAt }),
        );
      }
      expect(formatDate).toHaveBeenCalledWith(deadlineWithTime, 'short');
    });

    it("reports a removal when the dialog's Remove button closes with a null date", async () => {
      // DialogDeadlineComponent.remove() closes with {date: null, ...}, which is
      // a removal, not a set. Reporting DEADLINE_SET renders "Set the deadline
      // of N tasks to " with an empty date, and counts tasks that had none.
      select([t('a', { deadlineDay: '2026-09-10' }), t('b')]);
      dialogResult = { date: null, time: null, remindOption: null };

      await service.openDeadlineDialog();

      expect(dispatchedTypes()).toEqual([TaskSharedActions.removeDeadline.type]);
      const snackArg = snackService.open.calls.mostRecent().args[0] as {
        msg: string;
        translateParams: { count: number; date?: string };
      };
      expect(snackArg.msg).toContain('DEADLINE_REMOVED');
      expect(snackArg.msg).not.toContain('DEADLINE_SET');
      // Only the task that actually had a deadline is counted.
      expect(snackArg.translateParams.count).toBe(1);
    });
  });

  describe('removeDeadline', () => {
    it('removes deadlines only where one exists', async () => {
      select([t('a', { deadlineDay: '2026-09-10' }), t('b')]);
      await service.removeDeadline();
      expect(dispatchedTypes()).toEqual([TaskSharedActions.removeDeadline.type]);
    });
  });
});
