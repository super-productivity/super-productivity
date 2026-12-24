import {
  ComponentRef,
  createComponent,
  EnvironmentInjector,
  Injector,
  signal,
  WritableSignal,
} from '@angular/core';
import { VIEW_TASK_LIST, ViewTaskListHost } from '../view-task-list.token';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { MatDialog, MatDialogState } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';
import { DialogFullscreenMarkdownComponent } from '../../../ui/dialog-fullscreen-markdown/dialog-fullscreen-markdown.component';
import { DateAdapter } from '@angular/material/core';
import { PlannerActions } from '../../planner/store/planner.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { DateService } from '../../../core/date/date.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { TasksConfig } from '../../config/global-config.model';
import { GlobalConfigService } from '../../config/global-config.service';
import { ProjectService } from '../../project/project.service';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { TaskAttachmentService } from '../task-attachment/task-attachment.service';
import { TaskFocusService } from '../task-focus.service';
import {
  DEFAULT_TASK,
  HideSubTasksMode,
  TaskDetailTargetPanel,
  TaskWithSubTasks,
} from '../task.model';
import { TaskService } from '../task.service';
import { TaskSchedulingService } from '../task-scheduling.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { TaskComponent } from './task.component';
import { TaskTitleComponent } from '../../../ui/task-title/task-title.component';
import { NestedTaskService } from '../nested-task.service';
import { SnackService } from '../../../core/snack/snack.service';
import { TranslateService } from '@ngx-translate/core';
import { LocaleDatePipe } from '../../../ui/pipes/locale-date.pipe';
import { PlannerService } from '../../planner/planner.service';
import { AddSubtaskInputService } from '../add-subtask-input/add-subtask-input.service';
import { TaskDuplicateService } from '../task-duplicate.service';
import { getSubTasksTotalTimeSpent } from '../pipes/sub-task-total-time-spent.pipe';
import { TaskMultiSelectService } from '../task-multi-select.service';

describe('TaskComponent shortcut handling', () => {
  let fixture: import('@angular/core/testing').ComponentFixture<TaskComponent>;
  let component: TaskComponent;
  let taskServiceSpy: jasmine.SpyObj<TaskService>;
  let taskSchedulingServiceSpy: jasmine.SpyObj<TaskSchedulingService>;
  let taskDuplicateServiceSpy: jasmine.SpyObj<TaskDuplicateService>;
  let addSubtaskInputServiceSpy: jasmine.SpyObj<AddSubtaskInputService>;
  let storeSpy: jasmine.SpyObj<Store>;
  let activeWorkContext$: BehaviorSubject<{ isEnableBacklog: boolean }>;
  const nestedChildrenById = signal<Record<string, TaskWithSubTasks[]>>({});
  const nestedTargetById = signal<Record<string, string>>({});
  const tasksCfg = signal<TasksConfig | undefined>(undefined);

  const createSubTask = (title: string): TaskWithSubTasks =>
    ({
      ...DEFAULT_TASK,
      id: 'sub-1',
      title,
      parentId: 'parent-1',
      projectId: 'project-1',
      subTasks: [],
      subTaskIds: [],
      tagIds: [],
    }) as TaskWithSubTasks;

  const createTopLevelTask = (title: string): TaskWithSubTasks =>
    ({
      ...DEFAULT_TASK,
      id: 'top-1',
      title,
      parentId: undefined,
      projectId: 'project-1',
      subTasks: [],
      subTaskIds: [],
      tagIds: [],
    }) as TaskWithSubTasks;

  beforeEach(async () => {
    tasksCfg.set(undefined);
    // Default to a project context that has a backlog; the move-to-backlog specs
    // flip this to cover Today and tag views.
    activeWorkContext$ = new BehaviorSubject<{ isEnableBacklog: boolean }>({
      isEnableBacklog: true,
    });
    nestedChildrenById.set({});
    nestedTargetById.set({});
    taskServiceSpy = jasmine.createSpyObj<TaskService>(
      'TaskService',
      [
        'update',
        'remove',
        'addSubTaskTo',
        'setSelectedId',
        'toggleSubTaskMode',
        'showSubTasks',
        'toggleDoneWithAnimation',
        'moveUp',
        'moveDown',
        'moveToTop',
        'moveToBottom',
        'setCurrentId',
        'pauseCurrent',
        'getByIdWithSubTaskData$',
        'focusTaskById',
        'markIssueUpdatesAsRead',
      ],
      {
        currentTaskId: signal<string | null>(null),
        selectedTaskId: signal<string | null>(null),
        todayListSet: signal<Set<string>>(new Set<string>()),
        timeConflictTaskIds: signal<Set<string>>(new Set<string>()),
      },
    );
    taskSchedulingServiceSpy = jasmine.createSpyObj('TaskSchedulingService', [
      'scheduleTask',
    ]);
    // Default: any parent lookup returns an empty-subTasks shell.
    // Individual specs may override via .and.returnValue(of({...})).
    taskServiceSpy.getByIdWithSubTaskData$.and.callFake((id: string) =>
      of({
        ...DEFAULT_TASK,
        id,
        title: 'Parent',
        subTasks: [],
        subTaskIds: [],
      } as unknown as TaskWithSubTasks),
    );
    taskDuplicateServiceSpy = jasmine.createSpyObj<TaskDuplicateService>(
      'TaskDuplicateService',
      ['duplicate'],
    );
    addSubtaskInputServiceSpy = jasmine.createSpyObj<AddSubtaskInputService>(
      'AddSubtaskInputService',
      ['requestOpen'],
      {
        openRequest: signal(null),
      },
    );
    storeSpy = jasmine.createSpyObj<Store>('Store', ['dispatch', 'select']);
    storeSpy.select.and.returnValue(of(new Set<string>()));

    await TestBed.configureTestingModule({
      imports: [TaskComponent],
      providers: [
        {
          provide: TaskMultiSelectService,
          useValue: {
            selectedIds: signal(new Set<string>()),
            anchorId: signal(null),
            count: signal(0),
            isActive: signal(false),
            menuOpenRequest: signal(null),
            has: () => false,
            toggle: () => {},
            selectRange: () => {},
            remove: () => {},
            removeWhenUnrendered: () => {},
            clear: () => {},
            requestMenuOpen: () => {},
            isBulkFeedbackSuppressed: signal(false),
            isSelecting: signal(false),
            isTouchSelectionMode: signal(false),
          },
        },

        { provide: TaskService, useValue: taskServiceSpy },
        { provide: TaskSchedulingService, useValue: taskSchedulingServiceSpy },
        { provide: TaskDuplicateService, useValue: taskDuplicateServiceSpy },
        {
          provide: TaskRepeatCfgService,
          useValue: jasmine.createSpyObj('TaskRepeatCfgService', [
            'getTaskRepeatCfgById$',
            'updateTaskRepeatCfg',
          ]),
        },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        {
          provide: GlobalConfigService,
          useValue: jasmine.createSpyObj('GlobalConfigService', ['cfg'], {
            cfg: () => ({ keyboard: {}, tasks: {}, reminder: {} }),
            tasks: tasksCfg,
          }),
        },
        {
          provide: TaskAttachmentService,
          useValue: jasmine.createSpyObj('TaskAttachmentService', [
            'createFromDrop',
            'addAttachment',
          ]),
        },
        { provide: Store, useValue: storeSpy },
        {
          provide: NestedTaskService,
          useValue: {
            childrenById: nestedChildrenById,
            targetById: nestedTargetById,
            moveInDisplay: () => null,
          },
        },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        {
          provide: TranslateService,
          useValue: jasmine.createSpyObj('TranslateService', ['instant']),
        },
        {
          provide: LocaleDatePipe,
          useValue: jasmine.createSpyObj('LocaleDatePipe', ['transform']),
        },
        {
          provide: PlannerService,
          useValue: jasmine.createSpyObj('PlannerService', ['getSnackExtraStr']),
        },
        {
          provide: ProjectService,
          useValue: jasmine.createSpyObj('ProjectService', [
            'getProjectsWithoutIdInTreeOrder$',
            'moveTaskToBacklog',
            'moveTaskToTodayList',
            'getByIdOnce$',
          ]),
        },
        {
          provide: TaskFocusService,
          useValue: {
            focusedTaskId: signal<string | null>(null),
            lastFocusedTaskComponent: signal<unknown | null>(null),
          },
        },
        { provide: AddSubtaskInputService, useValue: addSubtaskInputServiceSpy },
        {
          provide: DateService,
          useValue: jasmine.createSpyObj(
            'DateService',
            ['isToday', 'getLogicalTodayDate', 'getStartOfNextDayDiffMs'],
            {
              isToday: () => false,
            },
          ),
        },
        {
          provide: GlobalTrackingIntervalService,
          useValue: jasmine.createSpyObj('GlobalTrackingIntervalService', [], {
            todayDateStr: signal('2026-05-05'),
            clockTimestamp: signal(new Date(2026, 4, 5, 12).getTime()),
            clockMinute: signal(Math.floor(new Date(2026, 4, 5, 12).getTime() / 60000)),
          }),
        },
        {
          provide: LayoutService,
          useValue: jasmine.createSpyObj('LayoutService', [], {
            isXs: signal(false),
          }),
        },
        {
          provide: WorkContextService,
          useValue: {
            isTodayList: signal(false),
            activeWorkContext$,
          },
        },
        {
          provide: DateAdapter,
          useValue: jasmine.createSpyObj('DateAdapter', [
            'getFirstDayOfWeek',
            'getDayOfWeek',
          ]),
        },
      ],
    })
      .overrideComponent(TaskComponent, {
        set: { template: '' },
      })
      .compileComponents();

    fixture = TestBed.createComponent(TaskComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('task', createSubTask(''));
    fixture.componentRef.setInput('isInSubTaskList', true);
    fixture.componentRef.setInput('isBacklog', false);
  });

  describe('focused component lifetime', () => {
    it('releases a focused component when its row is destroyed', () => {
      const focus = TestBed.inject(TaskFocusService);
      focus.lastFocusedTaskComponent.set(component);

      fixture.destroy();

      expect(focus.lastFocusedTaskComponent()).toBeNull();
    });

    it('keeps a newer focused copy of the same task when the old row is destroyed', () => {
      const newer = TestBed.createComponent(TaskComponent);
      newer.componentRef.setInput('task', createSubTask(''));
      newer.componentRef.setInput('isInSubTaskList', true);
      newer.componentRef.setInput('isBacklog', false);
      const focus = TestBed.inject(TaskFocusService);
      focus.lastFocusedTaskComponent.set(newer.componentInstance);

      fixture.destroy();

      expect(focus.lastFocusedTaskComponent()).toBe(newer.componentInstance);
      newer.destroy();
    });
  });

  describe('scheduled-date badge colors', () => {
    beforeEach(() => {
      const dateService = TestBed.inject(DateService) as jasmine.SpyObj<DateService>;
      dateService.getStartOfNextDayDiffMs.and.returnValue(0);
    });

    it('updates when the shared logical day changes', () => {
      fixture.componentRef.setInput('task', {
        ...createTopLevelTask('Task'),
        dueDay: '2026-05-06',
      });
      expect(component.scheduledDateColor()).toBe('');
      const clock = TestBed.inject(GlobalTrackingIntervalService);
      (clock.todayDateStr as WritableSignal<string>).set('2026-05-06');
      expect(component.scheduledDateColor()).toBe('');
      (clock.todayDateStr as WritableSignal<string>).set('2026-05-07');
      expect(component.scheduledDateColor()).toBe('overdue');
    });

    it('updates an untouched timed task when the shared clock reaches its time', () => {
      const clock = TestBed.inject(GlobalTrackingIntervalService);
      const scheduled = new Date(2026, 4, 5, 13).getTime();
      fixture.componentRef.setInput('task', {
        ...createTopLevelTask('Task'),
        dueWithTime: scheduled,
      });
      expect(component.scheduledDateColor()).toBe('');
      (clock.clockTimestamp as WritableSignal<number>).set(scheduled);
      (clock.clockMinute as WritableSignal<number>).set(scheduled / 60000);
      expect(component.scheduledDateColor()).toBe('overdue');
    });

    it('removes schedule colors while tracking and restores the current state on pause', () => {
      const clock = TestBed.inject(GlobalTrackingIntervalService);
      const currentId = taskServiceSpy.currentTaskId as unknown as WritableSignal<
        string | null
      >;
      const scheduled = new Date(2026, 4, 5, 13).getTime();
      fixture.componentRef.setInput('task', {
        ...createTopLevelTask('Task'),
        dueWithTime: scheduled,
      });
      expect(component.scheduledDateColor()).toBe('');
      currentId.set('top-1');
      expect(component.scheduledDateColor()).toBe('');
      (clock.clockTimestamp as WritableSignal<number>).set(scheduled + 1);
      (clock.clockMinute as WritableSignal<number>).set(scheduled / 60000);
      expect(component.scheduledDateColor()).toBe('');
      currentId.set(null);
      expect(component.scheduledDateColor()).toBe('overdue');
      currentId.set('some-other-task');
      expect(component.scheduledDateColor()).toBe('overdue');
    });
  });

  describe('touch selection mode', () => {
    let multiSelect: {
      isTouchSelectionMode: WritableSignal<boolean>;
      toggle: jasmine.Spy;
    };

    // TestBed mounts the component on a <div>, so make the target resolve
    // `closest('task')` to that host; every other selector stays real.
    const clickHost = (target: HTMLElement): MouseEvent => {
      const host = fixture.nativeElement as HTMLElement;
      host.appendChild(target);
      const realClosest = target.closest.bind(target);
      target.closest = ((selector: string) =>
        selector === 'task' ? host : realClosest(selector)) as Element['closest'];
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
      target.dispatchEvent(ev);
      return ev;
    };

    beforeEach(() => {
      multiSelect = TestBed.inject(
        TaskMultiSelectService,
      ) as unknown as typeof multiSelect;
      multiSelect.toggle = jasmine.createSpy('toggle');
      multiSelect.isTouchSelectionMode.set(true);
      fixture.detectChanges();
    });

    it('a plain tap on the row toggles it in the selection', () => {
      const ev = clickHost(document.createElement('span'));
      expect(multiSelect.toggle).toHaveBeenCalledWith('sub-1');
      expect(ev.defaultPrevented).toBeTrue();
    });

    it('a tap on a real control keeps its own behaviour', () => {
      const ev = clickHost(document.createElement('button'));
      expect(multiSelect.toggle).not.toHaveBeenCalled();
      expect(ev.defaultPrevented).toBeFalse();
    });

    it('a plain tap does nothing outside the mode', () => {
      multiSelect.isTouchSelectionMode.set(false);
      clickHost(document.createElement('span'));
      expect(multiSelect.toggle).not.toHaveBeenCalled();
    });
  });

  it('delegates duplication of the current task', () => {
    const task = createTopLevelTask('Task to duplicate');
    fixture.componentRef.setInput('task', task);

    component.duplicateTask();

    expect(taskDuplicateServiceSpy.duplicate).toHaveBeenCalledOnceWith(task);
  });

  it('does not delete an empty subtask on Escape', () => {
    component.updateTaskTitleIfChanged({
      newVal: '',
      wasChanged: false,
      submitTrigger: 'escape',
    });

    expect(taskServiceSpy.remove).not.toHaveBeenCalled();
  });

  // Guards against a future revert to a direct _matDialog.open that would
  // reintroduce the resize/back data loss (#8434): the helper always disables
  // closeOnNavigation.
  it('opens the fullscreen notes editor through the nav-persisting helper', () => {
    const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;
    matDialog.open.and.returnValue({
      afterClosed: () => of(),
      getState: () => MatDialogState.OPEN,
      componentInstance: { close: () => {} },
    } as never);

    component.openNotesFullscreen();

    const [comp, config] = matDialog.open.calls.mostRecent().args;
    expect(comp).toBe(DialogFullscreenMarkdownComponent);
    expect(config?.closeOnNavigation).toBe(false);
  });

  it('does NOT delete on Escape for existing subtask with cleared title', () => {
    fixture.componentRef.setInput('task', createSubTask('Existing subtask'));

    component.updateTaskTitleIfChanged({
      newVal: '',
      wasChanged: true,
      submitTrigger: 'escape',
    });

    expect(taskServiceSpy.update).toHaveBeenCalledWith('sub-1', { title: '' });
    expect(taskServiceSpy.remove).not.toHaveBeenCalled();
  });

  it('opens the parent draft input on Mod+Enter when editing a subtask', () => {
    fixture.componentRef.setInput('task', createSubTask('Existing subtask'));

    component.updateTaskTitleIfChanged({
      newVal: 'Existing subtask',
      wasChanged: false,
      submitTrigger: 'modEnter',
    });

    expect(addSubtaskInputServiceSpy.requestOpen).toHaveBeenCalledWith('parent-1');
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
  });

  it('opens the child draft input on Mod+Enter when editing a top-level task', () => {
    fixture.componentRef.setInput('task', createTopLevelTask('Top-level task'));

    component.updateTaskTitleIfChanged({
      newVal: 'Top-level task',
      wasChanged: false,
      submitTrigger: 'modEnter',
    });

    expect(addSubtaskInputServiceSpy.requestOpen).toHaveBeenCalledWith('top-1');
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
  });

  it('persists the typed title before opening a sibling draft input on Mod+Enter', () => {
    fixture.componentRef.setInput('task', createSubTask(''));

    component.updateTaskTitleIfChanged({
      newVal: 'New subtask',
      wasChanged: true,
      submitTrigger: 'modEnter',
    });

    expect(taskServiceSpy.update).toHaveBeenCalledWith('sub-1', {
      title: 'New subtask',
    });
    expect(addSubtaskInputServiceSpy.requestOpen).toHaveBeenCalledWith('parent-1');
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
  });

  it('does not spawn a sibling on plain Enter when editing an existing subtask', () => {
    fixture.componentRef.setInput('task', createSubTask('Existing subtask'));

    component.updateTaskTitleIfChanged({
      newVal: 'Renamed subtask',
      wasChanged: true,
      submitTrigger: 'enter',
    });

    expect(taskServiceSpy.update).toHaveBeenCalledWith('sub-1', {
      title: 'Renamed subtask',
    });
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
    expect(addSubtaskInputServiceSpy.requestOpen).not.toHaveBeenCalled();
  });

  it('does not spawn a sibling on plain Enter when saving a previously empty subtask', () => {
    fixture.componentRef.setInput('task', createSubTask(''));

    component.updateTaskTitleIfChanged({
      newVal: 'New subtask',
      wasChanged: true,
      submitTrigger: 'enter',
    });

    expect(taskServiceSpy.update).toHaveBeenCalledWith('sub-1', {
      title: 'New subtask',
    });
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
    expect(addSubtaskInputServiceSpy.requestOpen).not.toHaveBeenCalled();
  });

  it('does not spawn a child on plain Enter when editing a top-level task', () => {
    fixture.componentRef.setInput('task', createTopLevelTask(''));

    component.updateTaskTitleIfChanged({
      newVal: 'New top-level task title',
      wasChanged: true,
      submitTrigger: 'enter',
    });

    expect(taskServiceSpy.update).toHaveBeenCalledWith('top-1', {
      title: 'New top-level task title',
    });
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
    expect(addSubtaskInputServiceSpy.requestOpen).not.toHaveBeenCalled();
  });

  it('expands hidden subtasks before opening the child draft input', () => {
    const parent = {
      ...createTopLevelTask('Parent'),
      _hideSubTasksMode: HideSubTasksMode.HideAll,
    } as TaskWithSubTasks;
    fixture.componentRef.setInput('task', parent);

    component.updateTaskTitleIfChanged({
      newVal: 'Parent',
      wasChanged: false,
      submitTrigger: 'modEnter',
    });

    expect(taskServiceSpy.showSubTasks).toHaveBeenCalledWith('top-1');
    expect(addSubtaskInputServiceSpy.requestOpen).toHaveBeenCalledWith('top-1');
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
  });

  it('does not expand subtasks when only HideDone is set', () => {
    const parent = {
      ...createTopLevelTask('Parent'),
      _hideSubTasksMode: HideSubTasksMode.HideDone,
    } as TaskWithSubTasks;
    fixture.componentRef.setInput('task', parent);

    component.updateTaskTitleIfChanged({
      newVal: 'Parent',
      wasChanged: false,
      submitTrigger: 'modEnter',
    });

    expect(taskServiceSpy.showSubTasks).not.toHaveBeenCalled();
    expect(addSubtaskInputServiceSpy.requestOpen).toHaveBeenCalledWith('top-1');
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
  });

  it('does not expand subtasks when subtasks are already visible', () => {
    fixture.componentRef.setInput('task', createTopLevelTask('Parent'));

    component.updateTaskTitleIfChanged({
      newVal: 'Parent',
      wasChanged: false,
      submitTrigger: 'modEnter',
    });

    expect(taskServiceSpy.showSubTasks).not.toHaveBeenCalled();
    expect(addSubtaskInputServiceSpy.requestOpen).toHaveBeenCalledWith('top-1');
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
  });

  it('opens the draft input when addSubTask is called directly', () => {
    fixture.componentRef.setInput('task', createSubTask('Existing subtask'));

    component.addSubTask();

    expect(addSubtaskInputServiceSpy.requestOpen).toHaveBeenCalledWith('parent-1');
    expect(taskServiceSpy.addSubTaskTo).not.toHaveBeenCalled();
  });

  describe('adding next to a row that sits in another row', () => {
    const createRow = (
      id: string,
      parentRow?: TaskComponent,
    ): ComponentRef<TaskComponent> => {
      const ref = createComponent(TaskComponent, {
        environmentInjector: TestBed.inject(EnvironmentInjector),
        elementInjector: Injector.create({
          providers: parentRow ? [{ provide: TaskComponent, useValue: parentRow }] : [],
        }),
      });
      ref.setInput('task', { ...createSubTask(id), id });
      return ref;
    };

    // The middle task may have a second row, in the detail panel.
    it('opens the draft in that very row for a nested subtask', () => {
      nestedTargetById.set({ G: 'M' });
      const middle = createRow('M');
      const nested = createRow('G', middle.instance);

      nested.instance.addSubTask();

      expect(middle.instance.isAddSubtaskInputVisible()).toBe(true);
      expect(addSubtaskInputServiceSpy.requestOpen).not.toHaveBeenCalled();
      nested.destroy();
      middle.destroy();
    });

    it('asks for the draft of the stored parent where that row is not its middle task', () => {
      nestedTargetById.set({ G: 'M' });
      const root = createRow('parent-1');
      // A collapsed family shows its tracked nested subtask right in the main task.
      const tracked = createRow('G', root.instance);
      const plain = createRow('X', root.instance);

      for (const row of [tracked, plain]) {
        addSubtaskInputServiceSpy.requestOpen.calls.reset();
        expect(row.instance.openNestedGroupDraft()).toBe(false);
        row.instance.addSubTask();
        expect(addSubtaskInputServiceSpy.requestOpen).toHaveBeenCalledOnceWith(
          'parent-1',
        );
        row.destroy();
      }
      expect(root.instance.isAddSubtaskInputVisible()).toBe(false);
      root.destroy();
    });
  });

  describe('Scheduling shortcuts', () => {
    let dateService: jasmine.SpyObj<DateService>;
    let dateAdapter: jasmine.SpyObj<DateAdapter<unknown>>;
    let plannerService: jasmine.SpyObj<PlannerService>;

    beforeEach(() => {
      dateService = TestBed.inject(DateService) as jasmine.SpyObj<DateService>;
      dateAdapter = TestBed.inject(DateAdapter) as jasmine.SpyObj<DateAdapter<unknown>>;
      plannerService = TestBed.inject(PlannerService) as jasmine.SpyObj<PlannerService>;
      // Mock "logical today" to 2026-06-01 (a Monday)
      dateService.getLogicalTodayDate.and.returnValue(new Date('2026-06-01T12:00:00'));
      dateAdapter.getDayOfWeek.and.callFake((d: any) => (d as Date).getDay());
      dateAdapter.getFirstDayOfWeek.and.returnValue(1); // Monday
      plannerService.getSnackExtraStr.and.returnValue(Promise.resolve(''));
    });

    it('schedules for tomorrow', () => {
      component.scheduleTaskTomorrow();

      expect(storeSpy.dispatch).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: component.task() as any,
          day: '2026-06-02',
          isShowSnack: true,
        }),
      );
    });

    it('schedules for next week (next Monday)', () => {
      component.scheduleTaskNextWeek();

      // Next week from Monday June 1st should be June 8th
      expect(storeSpy.dispatch).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: component.task() as any,
          day: '2026-06-08',
          isShowSnack: true,
        }),
      );
    });

    it('schedules for next week (from Sunday, next Monday)', () => {
      dateService.getLogicalTodayDate.and.returnValue(new Date('2026-06-07T12:00:00')); // Sunday

      component.scheduleTaskNextWeek();

      // Next week from Sunday June 7th (first day Monday) should be June 8th
      expect(storeSpy.dispatch).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: component.task() as any,
          day: '2026-06-08',
          isShowSnack: true,
        }),
      );
    });

    it('schedules for next week (from Sunday, next Monday) - US locale (Sunday first)', () => {
      dateAdapter.getFirstDayOfWeek.and.returnValue(0); // Sunday
      dateService.getLogicalTodayDate.and.returnValue(new Date('2026-06-07T12:00:00')); // Sunday

      component.scheduleTaskNextWeek();

      // Next week from Sunday June 7th (first day Sunday) should be June 14th
      expect(storeSpy.dispatch).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: component.task() as any,
          day: '2026-06-14',
          isShowSnack: true,
        }),
      );
    });

    it('schedules for next month (first of next month)', () => {
      component.scheduleTaskNextMonth();

      expect(storeSpy.dispatch).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: component.task() as any,
          day: '2026-07-01',
          isShowSnack: true,
        }),
      );
    });

    it('preserves time and reminder when scheduling a timed task for tomorrow', async () => {
      const timedTask = {
        ...component.task(),
        dueWithTime: new Date('2026-06-01T10:00:00').getTime(),
      };
      fixture.componentRef.setInput('task', timedTask);

      await component.scheduleTaskTomorrow();

      // Should call taskSchedulingService.scheduleTask instead of dispatching planTaskForDay
      // June 2nd at 10:00:00
      expect(taskSchedulingServiceSpy.scheduleTask).toHaveBeenCalledWith(
        timedTask as any,
        new Date('2026-06-02T10:00:00').getTime(),
        jasmine.any(String),
        false,
      );
      expect(TestBed.inject(SnackService).open).toHaveBeenCalled();
      expect(storeSpy.dispatch).not.toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: timedTask as any,
          day: '2026-06-02',
          isShowSnack: true,
        }),
      );
    });
  });

  describe('add-subtask input close', () => {
    it('returns focus to the originating task when cancelled via Escape', fakeAsync(() => {
      const focusByIdSpy = spyOn<any>(component, '_focusTaskById');
      component['_subtaskInputOriginTaskId'] = 'origin-1';
      component.isAddSubtaskInputVisible.set(true);

      component.onAddSubtaskInputClosed('escape');
      tick();

      expect(component.isAddSubtaskInputVisible()).toBe(false);
      expect(focusByIdSpy).toHaveBeenCalledWith('origin-1');
    }));

    it('falls back to this row when no origin task was captured', fakeAsync(() => {
      const focusByIdSpy = spyOn<any>(component, '_focusTaskById');
      component['_subtaskInputOriginTaskId'] = null;

      component.onAddSubtaskInputClosed('escape');
      tick();

      expect(focusByIdSpy).toHaveBeenCalledWith(component.task().id);
    }));

    it('does not refocus any task when closed via blur', fakeAsync(() => {
      const focusByIdSpy = spyOn<any>(component, '_focusTaskById');
      component['_subtaskInputOriginTaskId'] = 'origin-1';
      component.isAddSubtaskInputVisible.set(true);

      component.onAddSubtaskInputClosed('blur');
      tick();

      expect(component.isAddSubtaskInputVisible()).toBe(false);
      expect(focusByIdSpy).not.toHaveBeenCalled();
    }));

    it('focuses the last visible subtask on previous navigation', fakeAsync(() => {
      const host = fixture.nativeElement as HTMLElement;
      const firstSubtask = document.createElement('task');
      const lastSubtask = document.createElement('task');
      firstSubtask.tabIndex = 0;
      lastSubtask.tabIndex = 0;
      host.append(firstSubtask, lastSubtask);
      component.isAddSubtaskInputVisible.set(true);

      component.onAddSubtaskInputClosed('prev');
      tick();

      expect(document.activeElement).toBe(lastSubtask);
    }));

    it('focuses the parent task on previous navigation when it has no visible subtasks', fakeAsync(() => {
      // The overridden empty test template uses a generic Angular root element,
      // so mirror the real <task tabindex="0"> host binding explicitly.
      (fixture.nativeElement as HTMLElement).tabIndex = 0;
      component.isAddSubtaskInputVisible.set(true);

      component.onAddSubtaskInputClosed('prev');
      tick();

      expect(document.activeElement).toBe(fixture.nativeElement);
    }));

    it('focuses the next task after the parent and its subtasks', fakeAsync(() => {
      const host = fixture.nativeElement as HTMLElement;
      const subtask = document.createElement('task');
      const nextTask = document.createElement('task');
      subtask.tabIndex = 0;
      nextTask.tabIndex = 0;
      host.append(subtask);
      host.after(nextTask);
      component.isAddSubtaskInputVisible.set(true);

      component.onAddSubtaskInputClosed('next');
      tick();

      expect(document.activeElement).toBe(nextTask);
      nextTask.remove();
    }));

    it('keeps focus on the last visible row when there is no next task', fakeAsync(() => {
      const host = fixture.nativeElement as HTMLElement;
      const lastSubtask = document.createElement('task');
      lastSubtask.tabIndex = 0;
      host.append(lastSubtask);
      component.isAddSubtaskInputVisible.set(true);

      component.onAddSubtaskInputClosed('next');
      tick();

      expect(document.activeElement).toBe(lastSubtask);
    }));

    it('does not navigate into task copies rendered in the detail panel', fakeAsync(() => {
      const host = fixture.nativeElement as HTMLElement;
      const lastSubtask = document.createElement('task');
      const detailPanel = document.createElement('task-detail-panel');
      const duplicateTask = document.createElement('task');
      lastSubtask.tabIndex = 0;
      duplicateTask.tabIndex = 0;
      host.append(lastSubtask);
      detailPanel.append(duplicateTask);
      host.after(detailPanel);
      component.isAddSubtaskInputVisible.set(true);

      component.onAddSubtaskInputClosed('next');
      tick();

      expect(document.activeElement).toBe(lastSubtask);
      detailPanel.remove();
    }));
  });

  describe('scheduleForToday — Shift+T (#9563)', () => {
    // Must match the GlobalTrackingIntervalService.todayDateStr signal above,
    // which is what isScheduledToday() reads.
    const TODAY = '2026-05-05';
    let dateService: jasmine.SpyObj<DateService>;
    let projectService: jasmine.SpyObj<ProjectService>;

    const setTask = (task: Partial<TaskWithSubTasks>): void => {
      fixture.componentRef.setInput('task', {
        ...createTopLevelTask('Task'),
        dueDay: undefined,
        dueWithTime: undefined,
        ...task,
      });
      storeSpy.dispatch.calls.reset();
      projectService.moveTaskToTodayList.calls.reset();
    };

    const expectScheduledForToday = (): void =>
      expect(storeSpy.dispatch).toHaveBeenCalledOnceWith(
        TaskSharedActions.planTasksForToday({
          taskIds: ['top-1'],
          today: TODAY,
          startOfNextDayDiffMs: 0,
          // computed key: a quoted 'top-1' trips the naming-convention rule
          parentTaskMap: { ['top-1']: undefined },
        }),
      );

    beforeEach(() => {
      dateService = TestBed.inject(DateService) as jasmine.SpyObj<DateService>;
      projectService = TestBed.inject(ProjectService) as jasmine.SpyObj<ProjectService>;
      (dateService as any).todayStr = jasmine
        .createSpy('todayStr')
        .and.returnValue(TODAY);
      (dateService as any).getStartOfNextDayDiffMs = jasmine
        .createSpy('getStartOfNextDayDiffMs')
        .and.returnValue(0);
    });

    it('schedules an unscheduled task for today', () => {
      // The #9563/#9567 regression: this did only a backlog→regular move, which
      // the project reducer no-ops for a task already in the regular list — so
      // the shortcut did nothing at all.
      setTask({});

      component.scheduleForToday();

      expectScheduledForToday();
    });

    it('schedules an overdue task for today (#8851)', () => {
      setTask({ dueDay: '2026-04-30' });

      component.scheduleForToday();

      expectScheduledForToday();
    });

    it('never moves the task between the backlog and the regular list (#8592)', () => {
      // #8592 reported Shift+T (advertised in the "Move to regular list" menu
      // entry) changing the schedule as a side effect of a list move. The two
      // intents stay separate: this shortcut schedules and never repositions.
      setTask({});

      component.scheduleForToday();

      expect(projectService.moveTaskToTodayList).not.toHaveBeenCalled();
      expect(projectService.moveTaskToBacklog).not.toHaveBeenCalled();
    });

    it('leaves a task already scheduled for today untouched', () => {
      setTask({ dueDay: TODAY });

      component.scheduleForToday();

      expect(storeSpy.dispatch).not.toHaveBeenCalled();
    });

    it('keeps the reminder of a task due at a time today', () => {
      // planTasksForToday clears remindAt unconditionally, so re-planning a task
      // that is already on Today would silently drop its reminder.
      // isToday is installed as a property on the DateService mock, so it has
      // to be redefined rather than assigned.
      Object.defineProperty(dateService, 'isToday', {
        value: () => true,
        configurable: true,
      });
      setTask({ dueWithTime: 1746453600000, remindAt: 1746452000000 });

      component.scheduleForToday();

      expect(storeSpy.dispatch).not.toHaveBeenCalled();
    });

    it('does not put a done task on Today', () => {
      // Completion never synthesizes a dueDay; done tasks reach Today's Done
      // list via isDone. Dating one inflates the daily summary's done count.
      setTask({ isDone: true, dueDay: '2026-04-30' });

      component.scheduleForToday();

      expect(storeSpy.dispatch).not.toHaveBeenCalled();
    });

    describe('scheduleForTodayWithFocus', () => {
      it('keeps focus on the task instead of advancing to the next one', fakeAsync(() => {
        // Both reports describe the caret moving on to the next task, because
        // this used to call focusNext() unconditionally. Scheduling does not
        // remove the row from a normal list, so focus must stay on the task;
        // advancing is only the delayed fallback for a row that disappeared
        // (the overdue panels).
        // Asserted through the focus methods rather than document.activeElement:
        // the TestBed host is a <div>, so focusSelfOrNextIfNotPossible's
        // `tagName === 'task'` check can never pass here.
        const focusSelfSpy = spyOn(component, 'focusSelf');
        const focusNextSpy = spyOn(component, 'focusNext');
        setTask({});

        component.scheduleForTodayWithFocus();

        expect(focusSelfSpy).toHaveBeenCalled();
        expect(focusNextSpy).not.toHaveBeenCalled();
        tick(200); // flush the fallback timer
      }));

      it('still schedules the task', fakeAsync(() => {
        (fixture.nativeElement as HTMLElement).tabIndex = 0;
        setTask({});

        component.scheduleForTodayWithFocus();
        tick(200);

        expectScheduledForToday();
      }));
    });
  });

  describe('moveToBacklogWithFocus — Shift+B (#9374)', () => {
    let projectService: jasmine.SpyObj<ProjectService>;

    beforeEach(() => {
      projectService = TestBed.inject(ProjectService) as jasmine.SpyObj<ProjectService>;
      fixture.componentRef.setInput('task', createTopLevelTask('Move me'));
      fixture.componentRef.setInput('isInSubTaskList', false);
    });

    it('moves the task when the active context has a backlog', () => {
      activeWorkContext$.next({ isEnableBacklog: true });

      component.moveToBacklogWithFocus();

      expect(projectService.moveTaskToBacklog).toHaveBeenCalledWith('top-1', 'project-1');
    });

    it('does nothing in a context without a backlog, like the context menu', () => {
      activeWorkContext$.next({ isEnableBacklog: false });

      component.moveToBacklogWithFocus();

      expect(projectService.moveTaskToBacklog).not.toHaveBeenCalled();
    });
  });

  describe('detail panel toggle button (#9850)', () => {
    const setTask = (overrides: Partial<TaskWithSubTasks>): void => {
      fixture.componentRef.setInput('task', {
        ...createTopLevelTask('Task'),
        ...overrides,
      });
      fixture.componentRef.setInput('isInSubTaskList', false);
      fixture.detectChanges();
    };
    const selectedTaskId = (): WritableSignal<string | null> =>
      taskServiceSpy.selectedTaskId as unknown as WritableSignal<string | null>;
    const isXs = (): WritableSignal<boolean> =>
      TestBed.inject(LayoutService).isXs as unknown as WritableSignal<boolean>;

    it('opens the notes section directly when the task has notes', () => {
      setTask({ notes: 'some notes' });

      component.onToggleDetailPanelBtnClick();

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(
        'top-1',
        TaskDetailTargetPanel.Notes,
      );
    });

    it('opens the notes section on mobile, where the bug was reported', () => {
      isXs().set(true);
      setTask({ notes: 'some notes' });

      component.onToggleDetailPanelBtnClick();

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(
        'top-1',
        TaskDetailTargetPanel.Notes,
      );
    });

    it('prefers the notes section for an issue-linked task that has notes', () => {
      setTask({ notes: 'some notes', issueId: 'GH-1', issueType: 'GITHUB' });

      component.onToggleDetailPanelBtnClick();

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(
        'top-1',
        TaskDetailTargetPanel.Notes,
      );
    });

    it('opens the default panel for an issue-linked task without notes', () => {
      setTask({ notes: '', issueId: 'GH-1', issueType: 'GITHUB' });

      component.onToggleDetailPanelBtnClick();

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(
        'top-1',
        TaskDetailTargetPanel.Default,
      );
    });

    it('opens the default panel and clears the badge in the issue-updated state', () => {
      setTask({ notes: 'some notes', issueId: 'GH-1', issueWasUpdated: true });

      component.onToggleDetailPanelBtnClick();

      expect(taskServiceSpy.markIssueUpdatesAsRead).toHaveBeenCalledWith('top-1');
      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(
        'top-1',
        TaskDetailTargetPanel.Default,
      );
    });

    it('closes the panel when it is already open for this task', () => {
      setTask({ notes: 'some notes' });
      selectedTaskId().set('top-1');

      component.onToggleDetailPanelBtnClick();

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(null);
    });

    it('closes the panel on mobile where the icon stays "chat" while open', () => {
      isXs().set(true);
      setTask({ notes: 'some notes' });
      selectedTaskId().set('top-1');

      component.onToggleDetailPanelBtnClick();

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(null);
    });
  });

  describe('clicking the task with "open details on click" on', () => {
    // The row's template is stubbed out here: build the clicked element.
    const clickOn = (target: HTMLElement): MouseEvent => {
      const event = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(event, 'target', { value: target });
      return event;
    };
    const titleText = (): HTMLElement => {
      const title = document.createElement('task-title');
      const text = document.createElement('span');
      title.appendChild(text);
      return text;
    };
    const setTask = (overrides: Partial<TaskWithSubTasks>): void => {
      fixture.componentRef.setInput('task', {
        ...createTopLevelTask('Task'),
        ...overrides,
      });
      fixture.detectChanges();
    };

    beforeEach(() => tasksCfg.set({ isOpenDetailsOnClick: true } as TasksConfig));

    it('opens the notes from the title, as the details button does', () => {
      setTask({ notes: 'some notes' });

      component.titleBarClick(clickOn(titleText()));

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(
        'top-1',
        TaskDetailTargetPanel.Notes,
      );
    });

    it('keeps the panel open when the open task is clicked again', () => {
      setTask({ notes: 'some notes' });
      (taskServiceSpy.selectedTaskId as unknown as WritableSignal<string | null>).set(
        'top-1',
      );

      component.titleBarClick(clickOn(titleText()));

      expect(taskServiceSpy.setSelectedId).not.toHaveBeenCalled();
    });

    it('still closes the panel from the details button (X)', () => {
      setTask({ notes: 'some notes' });
      (taskServiceSpy.selectedTaskId as unknown as WritableSignal<string | null>).set(
        'top-1',
      );

      component.onToggleDetailPanelBtnClick();

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(null);
    });

    it('opens the default panel from the empty part of the row', () => {
      setTask({});

      component.titleBarClick(clickOn(document.createElement('div')));

      expect(taskServiceSpy.setSelectedId).toHaveBeenCalledWith(
        'top-1',
        TaskDetailTargetPanel.Default,
      );
    });

    it('leaves clicks on a title being edited to the title', () => {
      setTask({ notes: 'some notes' });
      spyOn(component, 'taskTitleEditEl').and.returnValue({
        isEditing: () => true,
      } as TaskTitleComponent);

      component.titleBarClick(clickOn(titleText()));

      expect(taskServiceSpy.setSelectedId).not.toHaveBeenCalled();
    });

    it('leaves clicks on an empty title to the title, which edits it', () => {
      setTask({ title: '' });

      component.titleBarClick(clickOn(titleText()));

      expect(taskServiceSpy.setSelectedId).not.toHaveBeenCalled();
    });

    it('leaves clicks on the title to the title when the setting is off', () => {
      tasksCfg.set({ isOpenDetailsOnClick: false } as TasksConfig);
      setTask({ notes: 'some notes' });

      component.titleBarClick(clickOn(titleText()));

      expect(taskServiceSpy.setSelectedId).not.toHaveBeenCalled();
    });
  });

  describe('inside a view (VIEW_TASK_LIST)', () => {
    const createInView = (
      host: Partial<ViewTaskListHost>,
      task: TaskWithSubTasks = createTopLevelTask('In a view'),
    ): { component: TaskComponent; destroy: () => void } => {
      const ref = createComponent(TaskComponent, {
        environmentInjector: TestBed.inject(EnvironmentInjector),
        elementInjector: Injector.create({
          providers: [{ provide: VIEW_TASK_LIST, useValue: host }],
        }),
      });
      ref.setInput('task', task);
      return { component: ref.instance, destroy: () => ref.destroy() };
    };

    it('reorders the view, not the list that was open before', () => {
      const moveRow = jasmine.createSpy('moveRow');
      const { component: inView, destroy } = createInView({
        isRow: () => true,
        moveRow,
      });

      inView.moveTaskUp();
      inView.moveTaskToBottom();

      expect(moveRow.calls.allArgs()).toEqual([
        ['top-1', 'up'],
        ['top-1', 'bottom'],
      ]);
      expect(taskServiceSpy.moveUp).not.toHaveBeenCalled();
      destroy();
    });

    it('refocuses a row that stays, not one that left for another section', fakeAsync(() => {
      const { component: inView, destroy } = createInView({
        isRow: () => true,
        moveRow: (_id: string, to: string) => to === 'down',
      });
      const focusSelf = spyOn(inView, 'focusSelf');

      inView.moveTaskUp();
      tick(20);
      expect(focusSelf).toHaveBeenCalledTimes(2);

      focusSelf.calls.reset();
      inView.moveTaskDown();
      tick(20);
      expect(focusSelf).not.toHaveBeenCalled();
      destroy();
    }));

    it('moves a subtask at the edge of its list through the view', fakeAsync(() => {
      const moveInDisplay = spyOn(TestBed.inject(NestedTaskService), 'moveInDisplay');
      const host = { isRow: () => false };
      const { component: inView, destroy } = createInView(host, createSubTask('Sub'));
      spyOn(inView, 'isInSubTaskList').and.returnValue(true);
      const focusSelf = spyOn(inView, 'focusSelf');

      moveInDisplay.and.returnValue('MOVED');
      inView.moveTaskUp();
      tick(20);
      expect(moveInDisplay.calls.mostRecent().args[2].view).toBe(
        host as unknown as ViewTaskListHost,
      );
      expect(focusSelf).toHaveBeenCalledTimes(2);

      focusSelf.calls.reset();
      moveInDisplay.and.returnValue('LEFT_SECTION');
      inView.moveTaskDown();
      tick(20);
      expect(focusSelf).not.toHaveBeenCalled();
      expect(taskServiceSpy.moveDown).not.toHaveBeenCalled();
      destroy();
    }));

    it('never treats the view as the Today list and has no backlog key', () => {
      const { component: inView, destroy } = createInView({ isRow: () => true });
      expect(inView.isTodayListActive()).toBeFalse();
      expect(inView.isInView).toBeTrue();
      destroy();
    });

    it('folds only nested children without a row of their own in the view', () => {
      const middle = createSubTask('Middle');
      const ownRow = { ...middle, id: 'own-row' };
      const folded = { ...middle, id: 'folded' };
      nestedChildrenById.set({ [middle.id]: [ownRow, folded] });
      const inR = createInView({ isRow: (id) => id === 'own-row' }, middle);
      expect(inR.component.childTasks()).toEqual([folded]);
      inR.destroy();

      // The middle task is a row itself: both stay flat, as in a view without nesting.
      const asRow = createInView({ isRow: (id) => id === middle.id }, middle);
      expect(asRow.component.childTasks()).toEqual([]);
      asRow.destroy();
    });

    it("hides the column's required tags, and nothing extra outside a view", () => {
      const tagsToHide = signal(['required']);
      const { component: inView, destroy } = createInView({ tagsToHide });
      expect(inView.viewTagsToHide()).toEqual(['required']);
      destroy();
      expect(component.viewTagsToHide()).toBeUndefined();
    });
  });

  describe('middle task (display-only nested children)', () => {
    const MIN = 60 * 1000;
    const nestedChild: TaskWithSubTasks = {
      ...DEFAULT_TASK,
      projectId: 'p1',
      id: 'nested-1',
      parentId: 'parent-1',
      nestedUnderId: 'sub-1',
      timeEstimate: 30 * MIN,
      timeSpent: 0,
      subTasks: [],
      subTaskIds: [],
    };

    const setMiddleTask = (changes: Partial<TaskWithSubTasks> = {}): TaskWithSubTasks => {
      const middle = { ...createSubTask('Middle'), ...changes };
      nestedChildrenById.set({ [middle.id]: [nestedChild] });
      fixture.componentRef.setInput('task', middle);
      return middle;
    };

    it('renders its nested children and counts as a parent', () => {
      const middle = setMiddleTask();

      expect(component.childTasks()).toEqual([nestedChild]);
      expect(component.hasChildTasks()).toBeTrue();
      // The canonical input stays unchanged for actions.
      expect(component.task()).toBe(middle);
      expect(component.task().subTasks).toEqual([]);
    });

    it('shows its own time left plus its nested children', () => {
      setMiddleTask({ timeEstimate: 60 * MIN, timeSpent: 10 * MIN });

      // (60 - 10) + (30 - 0) minutes
      expect(component.subTaskTimeLeft()).toBe(80 * MIN);
    });

    it('shows its own time spent plus its nested children', () => {
      const middle = { ...createSubTask('Middle'), timeSpent: 10 * MIN };
      nestedChildrenById.set({
        [middle.id]: [
          { ...nestedChild, id: 'g1', timeSpent: 20 * MIN },
          { ...nestedChild, id: 'g2', timeSpent: 15 * MIN },
        ],
      });
      fixture.componentRef.setInput('task', middle);

      // The row pipes sumTasks() through subTaskTotalTimeSpent: 10 + 20 + 15 min.
      expect(getSubTasksTotalTimeSpent(component.sumTasks())).toBe(45 * MIN);
    });

    it('duplicates the canonical middle task, not the displayed children', () => {
      const middle = setMiddleTask();

      component.duplicateTask();

      expect(taskDuplicateServiceSpy.duplicate).toHaveBeenCalledOnceWith(middle);
      expect(taskDuplicateServiceSpy.duplicate.calls.mostRecent().args[0]).toBe(middle);
    });

    // A middle task's estimate is its own plus its children's sum, so it isn't edited inline.
    it('does not open the estimate dialog on a middle task', () => {
      setMiddleTask();
      const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;

      component.estimateTime();

      expect(matDialog.open).not.toHaveBeenCalled();
    });

    // A board's done row leaves out an open subtask that is a row of its own.
    it('does not open the estimate dialog on a parent whose subtasks are listed elsewhere', () => {
      fixture.componentRef.setInput('task', {
        ...createSubTask('Parent'),
        parentId: undefined,
        subTaskIds: ['open-1'],
        subTasks: [],
      });
      const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;

      component.estimateTime();

      expect(matDialog.open).not.toHaveBeenCalled();
    });

    it('opens the estimate dialog with the canonical nested child', () => {
      nestedChildrenById.set({});
      fixture.componentRef.setInput('task', nestedChild);
      const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;
      matDialog.open.and.returnValue({ afterClosed: () => of() } as never);

      component.estimateTime();

      const config = matDialog.open.calls.mostRecent().args[1] as {
        data: { task: unknown };
      };
      expect(config.data.task).toBe(nestedChild);
    });

    // Deleting a middle task leaves its nested children as plain subtasks (plan §14).
    it('deletes the canonical middle task, not the displayed children', () => {
      const middle = setMiddleTask();
      const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;
      matDialog.open.and.returnValue({ afterClosed: () => of(true) } as never);

      component.deleteTask(true);

      expect(taskServiceSpy.remove).toHaveBeenCalledOnceWith(middle);
      expect(taskServiceSpy.remove.calls.mostRecent().args[0]).toBe(middle);
    });

    it('collapses its nested children on ArrowLeft', () => {
      const middle = setMiddleTask();

      component.handleArrowLeft();

      expect(taskServiceSpy.toggleSubTaskMode).toHaveBeenCalledWith(
        middle.id,
        true,
        false,
      );
    });

    it('ignores the index for a top-level task', () => {
      nestedChildrenById.set({ ['top-1']: [nestedChild] });
      fixture.componentRef.setInput('task', createTopLevelTask('Top'));

      expect(component.hasChildTasks()).toBeFalse();
    });
  });
});
