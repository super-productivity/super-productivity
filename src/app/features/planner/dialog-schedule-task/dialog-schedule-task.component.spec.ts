import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DialogScheduleTaskComponent } from './dialog-schedule-task.component';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatFormFieldModule } from '@angular/material/form-field';
import { MatInputModule } from '@angular/material/input';
import { MatDatepickerModule } from '@angular/material/datepicker';
import { MatNativeDateModule } from '@angular/material/core';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import {
  TranslateService,
  TranslateStore,
  provideTranslateService,
} from '@ngx-translate/core';
import { SnackService } from '../../../core/snack/snack.service';
import { SnackParams } from '../../../core/snack/snack.model';
import { T } from 'src/app/t.const';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { TaskService } from '../../../features/tasks/task.service';
import { TaskSchedulingService } from '../../../features/tasks/task-scheduling.service';
import { WorkContextService } from '../../../features/work-context/work-context.service';
import { of } from 'rxjs';
import { PlannerService } from '../planner.service';
import { RootState } from '../../../root-store/root-state';
import {
  CONFIG_FEATURE_NAME,
  selectTimelineConfig,
} from '../../config/store/global-config.reducer';
import { TaskCopy, TaskReminderOptionId, TaskWithDueTime } from '../../tasks/task.model';
import { ReminderService } from '../../reminder/reminder.service';
import { PlannerActions } from '../store/planner.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { findSpringForwardSunday } from '../../tasks/dst.test-helper';
import { DateService } from '../../../core/date/date.service';
import {
  selectAllTasksWithDueTimeSorted,
  selectCurrentTaskId,
} from '../../tasks/store/task.selectors';
import { ScheduleConfig } from '../../config/global-config.model';
import { selectTaskRepeatCfgByIdAllowUndefined } from '../../task-repeat-cfg/store/task-repeat-cfg.selectors';

describe('DialogScheduleTaskComponent', () => {
  let component: DialogScheduleTaskComponent;
  let fixture: ComponentFixture<DialogScheduleTaskComponent>;
  let dialogRefSpy: jasmine.SpyObj<MatDialogRef<DialogScheduleTaskComponent>>;
  let snackServiceSpy: jasmine.SpyObj<SnackService>;
  let taskServiceSpy: jasmine.SpyObj<TaskService>;
  let taskSchedulingServiceSpy: jasmine.SpyObj<TaskSchedulingService>;
  let plannerServiceSpy: jasmine.SpyObj<PlannerService>;
  let workContextServiceSpy: jasmine.SpyObj<WorkContextService>;
  let reminderServiceSpy: jasmine.SpyObj<ReminderService>;
  let store: MockStore;

  const mockDialogData = {
    taskId: 'task123',
    title: 'Test Task',
    date: new Date(),
  };

  const h = (hours: number): number => hours * 60 * 60 * 1000;
  const createScheduledTask = (
    partial: Partial<TaskWithDueTime> & Pick<TaskWithDueTime, 'id' | 'dueWithTime'>,
  ): TaskWithDueTime =>
    ({
      projectId: 'DEFAULT',
      timeSpentOnDay: {},
      attachments: [],
      title: partial.id,
      tagIds: [],
      created: 1640995200000,
      timeSpent: 0,
      timeEstimate: 0,
      isDone: false,
      subTaskIds: [],
      ...partial,
    }) as TaskWithDueTime;

  const workHoursConfig = (partial: Partial<ScheduleConfig> = {}): ScheduleConfig =>
    ({
      isWorkStartEndEnabled: true,
      workStart: '09:00',
      workEnd: '17:00',
      isLunchBreakEnabled: false,
      lunchBreakStart: '12:00',
      lunchBreakEnd: '13:00',
      ...partial,
    }) as ScheduleConfig;

  beforeEach(async () => {
    dialogRefSpy = jasmine.createSpyObj('MatDialogRef', ['close']);
    snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);
    plannerServiceSpy = jasmine.createSpyObj('PlannerService', [
      'open',
      'getSnackExtraStr',
    ]);
    reminderServiceSpy = jasmine.createSpyObj('ReminderService', ['getById']);
    taskSchedulingServiceSpy = jasmine.createSpyObj('TaskSchedulingService', [
      'scheduleTask',
    ]);
    taskServiceSpy = {} as jasmine.SpyObj<TaskService>;
    workContextServiceSpy = jasmine.createSpyObj(
      'WorkContextService',
      ['activeWorkContextId$'],
      {
        activeWorkContextId$: of('someWorkContextId'),
      },
    );

    await TestBed.configureTestingModule({
      imports: [
        DialogScheduleTaskComponent,
        MatDialogModule,
        ReactiveFormsModule,
        FormsModule,
        NoopAnimationsModule,
        MatFormFieldModule,
        MatInputModule,
        MatDatepickerModule,
        MatNativeDateModule,
      ],
      providers: [
        provideTranslateService(),
        provideMockStore<Partial<RootState>>({
          initialState: {
            [CONFIG_FEATURE_NAME]: {
              sync: {},
              localization: {
                lng: undefined,
                dateTimeLocale: undefined,
                firstDayOfWeek: 0,
              },
            } as any,
          },
          selectors: [
            { selector: selectAllTasksWithDueTimeSorted, value: [] },
            { selector: selectCurrentTaskId, value: null },
            { selector: selectTimelineConfig, value: null },
          ],
        }),
        { provide: MatDialogRef, useValue: dialogRefSpy },
        { provide: MAT_DIALOG_DATA, useValue: mockDialogData },
        { provide: SnackService, useValue: snackServiceSpy },
        { provide: ReminderService, useValue: reminderServiceSpy },
        { provide: PlannerService, useValue: plannerServiceSpy },
        { provide: TaskService, useValue: taskServiceSpy },
        { provide: TaskSchedulingService, useValue: taskSchedulingServiceSpy },
        { provide: WorkContextService, useValue: workContextServiceSpy },
        TranslateService,
        TranslateStore,
        LocaleDatePipe,
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DialogScheduleTaskComponent);
    component = fixture.componentInstance;
    store = TestBed.inject(MockStore);
    const t = {
      id: 'task123',
      title: 'Test Task',
      tagIds: [] as string[],
      projectId: 'DEFAULT',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      created: Date.now(),
      subTaskIds: [],
    } as TaskCopy;
    component.data = {
      task: t,
    };
    component.task = t;
    fixture.detectChanges();
  });

  it('should close dialog with form data when submit is clicked', async () => {
    const testDate = new Date(2023, 4, 15);
    component.selectedDate = testDate;
    await component.submit();
    expect(dialogRefSpy.close).toHaveBeenCalledWith(true);
  });

  it('shows a task-specific undo banner after scheduling a day', async () => {
    const task = component.data.task!;
    const selectedDate = new Date(2030, 5, 20);
    component.selectedDate = selectedDate;
    const dispatch = spyOn(store, 'dispatch');

    await component.submit();

    expect(dispatch).toHaveBeenCalledWith(
      PlannerActions.planTaskForDay({
        task,
        day: getDbDateStr(selectedDate),
        isShowSnack: false,
      }),
    );
    expect(snackServiceSpy.open).toHaveBeenCalledWith(
      jasmine.objectContaining({
        msg: T.F.PLANNER.S.TASK_SCHEDULED_FOR,
        translateParams: jasmine.objectContaining({ taskTitle: task.title }),
        actionStr: T.G.UNDO,
      }),
    );

    const snack = snackServiceSpy.open.calls.mostRecent().args[0] as SnackParams;
    snack.actionFn!();
    expect(dispatch).toHaveBeenCalledWith(
      TaskSharedActions.unscheduleTask({ id: task.id, isSkipToast: true }),
    );
  });

  it('restores the previous day when undoing a reschedule', async () => {
    const task = { ...component.data.task!, dueDay: '2030-06-18' } as TaskCopy;
    component.data = { ...component.data, task };
    component.task = task;
    component.selectedDate = new Date(2030, 5, 20);
    const dispatch = spyOn(store, 'dispatch');

    await component.submit();

    const snack = snackServiceSpy.open.calls.mostRecent().args[0] as SnackParams;
    snack.actionFn!();
    expect(dispatch).toHaveBeenCalledWith(
      PlannerActions.planTaskForDay({ task, day: '2030-06-18' }),
    );
  });

  it('lets past days be picked (#12434)', () => {
    const past = new Date();
    past.setMonth(past.getMonth() - 1, 1);
    component.selectedDate = past;
    fixture.detectChanges();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.querySelectorAll('.mat-calendar-body-cell').length).toBeGreaterThan(27);
    expect(el.querySelectorAll('.mat-calendar-body-disabled').length).toBe(0);
  });

  it('keeps a minimum day set by the caller (#12434)', () => {
    const minDate = new Date(2026, 10, 28);
    TestBed.inject(MAT_DIALOG_DATA).minDate = minDate;
    try {
      const fresh = TestBed.createComponent(DialogScheduleTaskComponent);
      expect(fresh.componentInstance.minDate).toBe(minDate);
    } finally {
      delete TestBed.inject(MAT_DIALOG_DATA).minDate;
    }
  });

  it('should reflow three intact action buttons without horizontal overflow', () => {
    component.plannedDayForTask = '2026-07-24';
    fixture.detectChanges();

    const actions: HTMLElement | null =
      fixture.nativeElement.querySelector('mat-dialog-actions');
    expect(actions).not.toBeNull();
    if (!actions) {
      return;
    }

    const actionButtons: HTMLElement[] = Array.from(
      actions.querySelectorAll<HTMLElement>('button'),
    );
    const actionLabels = actions.querySelectorAll<HTMLElement>('.action-label');

    expect(actionButtons.length).toBe(3);
    expect(actionButtons[0].dataset.testId).toBe('schedule-cancel-btn');
    expect(actionButtons[1].getAttribute('color')).toBe('warn');
    expect(actionButtons[2].dataset.testId).toBe('schedule-submit-btn');
    actionButtons.forEach((button) => {
      expect(button.parentElement).toBe(actions);
    });
    expect(actionLabels.length).toBe(3);
    actionLabels.forEach((label) => {
      expect(getComputedStyle(label).whiteSpace).toBe('nowrap');
    });

    // Karma doesn't load the app-level Material layout styles. Reproduce the
    // dialog action container's production flex rules to exercise this markup.
    actions.style.display = 'flex';
    actions.style.flexWrap = 'wrap';
    actions.style.justifyContent = 'flex-end';
    actions.style.width = '280px';
    const actionsRect = actions.getBoundingClientRect();
    const buttonRects = actionButtons.map((button) => button.getBoundingClientRect());

    expect(new Set(buttonRects.map(({ top }) => top)).size).toBeGreaterThan(1);
    buttonRects.forEach(({ left, right }) => {
      expect(left).toBeGreaterThanOrEqual(actionsRect.left);
      expect(right).toBeLessThanOrEqual(actionsRect.right);
    });
    expect(getComputedStyle(actions).rowGap).toBe('12px');
  });

  describe('schedule hints', () => {
    it('uses the booked end for the running task and remaining time when it stops', () => {
      const day = new Date(2026, 3, 15);
      spyOn(Date, 'now').and.returnValue(new Date(2026, 3, 15, 16, 40).getTime());
      component.selectedDate = day;
      component.selectedTime = '16:30';
      component.task = {
        ...(component.task as TaskCopy),
        id: 'task123',
        timeEstimate: h(1),
        timeSpent: h(0.75),
      };
      store.overrideSelector(selectCurrentTaskId, 'task123');
      store.overrideSelector(selectTimelineConfig, workHoursConfig());
      store.refreshState();

      expect(component.scheduleWarnings().isOutsideWorkHours).toBe(true);

      store.overrideSelector(selectCurrentTaskId, null);
      store.refreshState();

      expect(component.scheduleWarnings().isOutsideWorkHours).toBe(false);
    });

    it('should show an inline info hint when the selected time overlaps another task', () => {
      const selectedDate = new Date(2026, 3, 15);
      component.selectedDate = selectedDate;
      component.selectedTime = '10:30';
      component.task = {
        ...(component.task as TaskCopy),
        id: 'task123',
        timeEstimate: h(1),
      } as TaskCopy;
      store.overrideSelector(selectAllTasksWithDueTimeSorted, [
        createScheduledTask({
          id: 'task123',
          dueWithTime: new Date(2026, 3, 15, 9, 0).getTime(),
          timeEstimate: h(1),
        }),
        createScheduledTask({
          id: 'other',
          dueWithTime: new Date(2026, 3, 15, 10, 0).getTime(),
          timeEstimate: h(2),
        }),
      ]);
      store.refreshState();
      fixture.detectChanges();

      expect(component.scheduleWarnings().hasOverlap).toBe(true);
      expect(fixture.nativeElement.querySelector('.schedule-info')).toBeTruthy();
    });

    it('should exclude the edited task from overlap detection', () => {
      const selectedDate = new Date(2026, 3, 15);
      component.selectedDate = selectedDate;
      component.selectedTime = '10:00';
      component.task = {
        ...(component.task as TaskCopy),
        id: 'task123',
        timeEstimate: h(1),
      } as TaskCopy;
      store.overrideSelector(selectAllTasksWithDueTimeSorted, [
        createScheduledTask({
          id: 'task123',
          dueWithTime: new Date(2026, 3, 15, 10, 0).getTime(),
          timeEstimate: h(1),
        }),
      ]);
      store.refreshState();

      expect(component.scheduleWarnings().hasOverlap).toBe(false);
    });

    it('should show an inline info hint when the selected time is outside work hours', () => {
      component.selectedDate = new Date(2026, 3, 15);
      component.selectedTime = '18:00';
      component.task = {
        ...(component.task as TaskCopy),
        id: 'task123',
        timeEstimate: h(1),
      } as TaskCopy;
      store.overrideSelector(selectTimelineConfig, workHoursConfig());
      store.refreshState();
      fixture.detectChanges();

      expect(component.scheduleWarnings().isOutsideWorkHours).toBe(true);
      expect(fixture.nativeElement.querySelector('.schedule-info')).toBeTruthy();
    });
  });

  describe('submit()', () => {
    it('should call taskSchedulingService.scheduleTask with correct parameters when submit is called', async () => {
      const testDate = new Date(2023, 5, 1);
      const expectedDate = new Date(testDate);
      expectedDate.setHours(10, 0, 0, 0); // Set time to 10:00 AM

      const mockTask = {
        id: 'task123',
        title: 'Test Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000, // Fixed timestamp
        subTaskIds: [],
      } as TaskCopy;

      component.selectedDate = testDate;
      component.selectedTime = '10:00';
      component.selectedReminderCfgId = TaskReminderOptionId.AtStart;
      component.task = mockTask;
      await component.submit();

      expect(taskSchedulingServiceSpy.scheduleTask).toHaveBeenCalledWith(
        jasmine.objectContaining({
          id: 'task123',
          title: 'Test Task',
          tagIds: [],
          projectId: 'DEFAULT',
          timeSpentOnDay: {},
          attachments: [],
          timeEstimate: 0,
          timeSpent: 0,
          isDone: false,
          subTaskIds: [],
        }),
        expectedDate.getTime(),
        TaskReminderOptionId.AtStart,
        false,
      );
    });

    it('should not schedule task or close dialog if no date is selected', async () => {
      component.selectedDate = undefined as any;
      component.selectedTime = undefined as any;
      await component.submit();
      expect(taskSchedulingServiceSpy.scheduleTask).not.toHaveBeenCalled();
      expect(dialogRefSpy.close).not.toHaveBeenCalled();
    });

    it('should handle when scheduleTask throws (should not close dialog)', async () => {
      const testDate = new Date(2023, 11, 1);
      component.selectedDate = testDate;
      component.selectedTime = '14:00';
      component.selectedReminderCfgId = TaskReminderOptionId.AtStart;
      component.task = {
        id: 'taskThrow',
        title: 'Throw Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000, // Fixed timestamp
        subTaskIds: [],
      } as TaskCopy;
      taskSchedulingServiceSpy.scheduleTask.and.throwError('Schedule failed');
      try {
        await component.submit();
      } catch {}
      expect(dialogRefSpy.close).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).not.toHaveBeenCalled();
    });

    it('should close dialog with true when scheduling is successful', async () => {
      const testDate = new Date(2024, 0, 1);
      component.selectedDate = testDate;
      component.selectedTime = '15:00';
      component.selectedReminderCfgId = TaskReminderOptionId.AtStart;
      component.task = {
        id: 'taskClose',
        title: 'Close Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000, // Fixed timestamp
        subTaskIds: [],
      } as TaskCopy;
      await component.submit();
      expect(dialogRefSpy.close).toHaveBeenCalledWith(true);
    });

    it('should not call snackService.open if scheduleTask fails', async () => {
      const testDate = new Date(2024, 1, 1);
      component.selectedDate = testDate;
      component.selectedTime = '16:00';
      component.selectedReminderCfgId = TaskReminderOptionId.AtStart;
      component.task = {
        id: 'taskNoSnack',
        title: 'No Snack Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000, // Fixed timestamp
        subTaskIds: [],
      } as TaskCopy;
      taskSchedulingServiceSpy.scheduleTask.and.throwError('Error');
      try {
        await component.submit();
      } catch {}
      expect(snackServiceSpy.open).not.toHaveBeenCalled();
    });

    it('should plan for today (clear time) when removing time from a task scheduled for today', async () => {
      const today = new Date();
      const mockTask = {
        id: 'taskWithTimeToday',
        title: 'Task With Time',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000,
        subTaskIds: [],
        dueWithTime: today.getTime(),
        dueDay: getDbDateStr(today),
      } as unknown as TaskCopy;

      const dispatchSpy = spyOn(store, 'dispatch');

      component.task = mockTask;
      component.data = { task: mockTask } as any;
      component.selectedDate = new Date(today);
      component.selectedTime = null;

      await component.submit();

      expect(dispatchSpy).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: mockTask,
          day: getDbDateStr(today),
          isShowSnack: false,
        }),
      );
      expect(dialogRefSpy.close).toHaveBeenCalledWith(true);
    });

    // Issue #9776: updateTask({ changes: { remindAt: undefined } }) loses the
    // key at JSON.stringify, so the clear never replayed on other devices.
    // dismissReminderOnly clears remindAt inside its reducer (replay-safe).
    it('should dispatch dismissReminderOnly (not a lossy updateTask) when "Do not remind" is picked', async () => {
      const today = new Date();
      const mockTask = {
        id: 'taskWithReminder',
        title: 'Task With Reminder',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000,
        subTaskIds: [],
        dueWithTime: today.getTime(),
        dueDay: getDbDateStr(today),
        remindAt: today.getTime(),
      } as unknown as TaskCopy;

      const dispatchSpy = spyOn(store, 'dispatch');

      component.task = mockTask;
      component.data = { task: mockTask } as any;
      component.selectedDate = new Date(today);
      component.selectedTime = null;
      component.selectedReminderCfgId = TaskReminderOptionId.DoNotRemind;

      await component.submit();

      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.dismissReminderOnly({ id: 'taskWithReminder' }),
      );
      const updateTaskCalls = dispatchSpy.calls
        .allArgs()
        .filter(
          (args) =>
            (args[0] as unknown as { type: string }).type ===
            TaskSharedActions.updateTask.type,
        );
      expect(updateTaskCalls).toEqual([]);
    });
  });

  describe('time before a custom day start (#12012)', () => {
    let dateService: DateService;

    beforeEach(() => {
      dateService = TestBed.inject(DateService);
      dateService.setStartOfNextDayDiff('04:00');
    });

    afterEach(() => {
      dateService.setStartOfNextDayDiff(0);
    });

    it('schedules 02:00 of a picked day at the end of that day, not before it', async () => {
      component.selectedDate = new Date(2026, 10, 28);
      component.selectedTime = '02:00';
      component.selectedReminderCfgId = TaskReminderOptionId.AtStart;
      await component.submit();

      expect(taskSchedulingServiceSpy.scheduleTask).toHaveBeenCalledWith(
        jasmine.anything(),
        new Date(2026, 10, 29, 2, 0, 0, 0).getTime(),
        TaskReminderOptionId.AtStart,
        false,
      );
    });

    it('schedules Today plus an early time for tonight when picked after midnight', async () => {
      jasmine.clock().install();
      try {
        // 01:00 on Nov 29 still belongs to Nov 28
        jasmine.clock().mockDate(new Date(2026, 10, 29, 1, 0));
        component.selectedTime = '02:00';
        component.selectedReminderCfgId = TaskReminderOptionId.AtStart;
        component.onQuickAccessClick('today');
        await Promise.resolve();
      } finally {
        jasmine.clock().uninstall();
      }

      expect(taskSchedulingServiceSpy.scheduleTask).toHaveBeenCalledWith(
        jasmine.anything(),
        new Date(2026, 10, 29, 2, 0, 0, 0).getTime(),
        TaskReminderOptionId.AtStart,
        false,
      );
    });

    // Bulk scheduling, board drops and repeat configs combine the picked date
    // as a logical day, like the dialog itself.
    it('picks logical today for a select-due-only caller after midnight', () => {
      component.data = { isSelectDueOnly: true };
      jasmine.clock().install();
      try {
        jasmine.clock().mockDate(new Date(2026, 10, 29, 1, 0));
        component.onQuickAccessClick('today');
      } finally {
        jasmine.clock().uninstall();
      }

      const picked = dialogRefSpy.close.calls.mostRecent().args[0] as { date: Date };
      expect(getDbDateStr(picked.date)).toBe('2026-11-28');
    });

    it('shows the day the task belongs to and keeps it when saved unchanged', async () => {
      const dueWithTime = new Date(2026, 10, 29, 2, 0, 0, 0).getTime();
      const mockTask = {
        ...component.data.task,
        id: 'earlyMorningTask',
        dueWithTime,
        reminderId: null,
      } as unknown as TaskCopy;
      component.data = { task: mockTask };
      component.task = mockTask;

      await component.ngAfterViewInit();
      expect(getDbDateStr(component.selectedDate as Date)).toBe('2026-11-28');
      expect(component.selectedTime).toBe('02:00');

      await component.submit();
      expect(taskSchedulingServiceSpy.scheduleTask).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'earlyMorningTask' }),
        dueWithTime,
        jasmine.anything(),
        false,
      );
    });

    // On the spring-forward Sunday a time just after the day start is less
    // than the offset past midnight, yet it belongs to that Sunday
    it('opens a time just after the day start on its own day on a spring-forward day', async () => {
      const gap = findSpringForwardSunday(2026);
      if (!gap) {
        // Timezone without a spring-forward transition (UTC, Tokyo).
        return;
      }
      const dayStartHour = gap.missingHour + 2;
      dateService.setStartOfNextDayDiff(dayStartHour);
      const due = new Date(gap.sunday);
      due.setHours(dayStartHour, 30, 0, 0);
      const mockTask = {
        ...component.data.task,
        id: 'dstTask',
        dueWithTime: due.getTime(),
        reminderId: null,
      } as unknown as TaskCopy;
      component.data = { task: mockTask };
      component.task = mockTask;

      await component.ngAfterViewInit();
      expect(getDbDateStr(component.selectedDate as Date)).toBe(getDbDateStr(gap.sunday));

      await component.submit();
      expect(taskSchedulingServiceSpy.scheduleTask).toHaveBeenCalledWith(
        jasmine.objectContaining({ id: 'dstTask' }),
        due.getTime(),
        jasmine.anything(),
        false,
      );
    });
  });

  describe('ngAfterViewInit - dueWithTime initialization (issue #5515)', () => {
    it('should initialize selectedDate from dueWithTime without timezone corruption', async () => {
      // Create a task scheduled for 2:45 PM today
      const scheduledTime = new Date();
      scheduledTime.setHours(14, 45, 0, 0);
      const dueWithTime = scheduledTime.getTime();

      const mockTask = {
        id: 'taskWithDueTime',
        title: 'Scheduled Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: Date.now(),
        subTaskIds: [],
        dueWithTime,
        reminderId: null,
      } as unknown as TaskCopy;

      component.data = { task: mockTask };
      component.task = mockTask;
      fixture.detectChanges();

      await component.ngAfterViewInit();

      // The selectedDate should preserve the original date without timezone shift
      const selectedDate = component.selectedDate as Date;
      expect(selectedDate.getDate()).toBe(scheduledTime.getDate());
      expect(selectedDate.getMonth()).toBe(scheduledTime.getMonth());
      expect(selectedDate.getFullYear()).toBe(scheduledTime.getFullYear());
    });

    it('should initialize selectedTime correctly from dueWithTime', async () => {
      // Create a task scheduled for 2:45 PM
      const scheduledTime = new Date();
      scheduledTime.setHours(14, 45, 0, 0);
      const dueWithTime = scheduledTime.getTime();

      const mockTask = {
        id: 'taskWithDueTime',
        title: 'Scheduled Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: Date.now(),
        subTaskIds: [],
        dueWithTime,
        reminderId: null,
      } as unknown as TaskCopy;

      component.data = { task: mockTask };
      component.task = mockTask;
      fixture.detectChanges();

      await component.ngAfterViewInit();

      // The selectedTime should be "14:45"
      expect(component.selectedTime).toBe('14:45');
    });

    it('should preserve exact timestamp when dialog is opened and closed', async () => {
      // This tests that opening the dialog doesn't corrupt the dueWithTime
      const originalDueWithTime = new Date(2025, 5, 15, 14, 45, 0).getTime();

      const mockTask = {
        id: 'taskPreserveTime',
        title: 'Preserve Time Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: Date.now(),
        subTaskIds: [],
        dueWithTime: originalDueWithTime,
        reminderId: null,
      } as unknown as TaskCopy;

      component.data = { task: mockTask };
      component.task = mockTask;
      fixture.detectChanges();

      await component.ngAfterViewInit();

      // Verify the displayed date/time matches the original
      const selectedDate = component.selectedDate as Date;
      const originalDate = new Date(originalDueWithTime);

      expect(selectedDate.getFullYear()).toBe(originalDate.getFullYear());
      expect(selectedDate.getMonth()).toBe(originalDate.getMonth());
      expect(selectedDate.getDate()).toBe(originalDate.getDate());
      expect(component.selectedTime).toBe('14:45');
    });
  });

  describe('remove()', () => {
    it('should unschedule the task and show an undo snack for a day-only planned task', () => {
      const mockTask = {
        id: 'taskDayOnly',
        title: 'Day Only Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000,
        subTaskIds: [],
        dueDay: '2026-03-01',
      } as unknown as TaskCopy;

      const dispatchSpy = spyOn(store, 'dispatch');
      component.data = { task: mockTask } as any;

      component.remove();

      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.unscheduleTask({ id: 'taskDayOnly', isSkipToast: true }),
      );
      expect(snackServiceSpy.open).toHaveBeenCalled();
      const snackParams = snackServiceSpy.open.calls.mostRecent().args[0] as SnackParams;
      expect(snackParams.actionStr).toBe(T.G.UNDO);
      expect(snackParams.actionFn).toBeDefined();
      expect(dialogRefSpy.close).toHaveBeenCalledWith(true);
    });

    it('should restore the original dueDay when undo is clicked on a day-only task', () => {
      const mockTask = {
        id: 'taskDayOnly',
        title: 'Day Only Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000,
        subTaskIds: [],
        dueDay: '2026-03-01',
      } as unknown as TaskCopy;

      const dispatchSpy = spyOn(store, 'dispatch');
      component.data = { task: mockTask } as any;

      component.remove();

      const snackParams = snackServiceSpy.open.calls.mostRecent().args[0] as SnackParams;
      snackParams.actionFn!();

      expect(dispatchSpy).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: mockTask,
          day: '2026-03-01',
        }),
      );
    });

    it('should restore the original dueWithTime when undo is clicked on a time-scheduled task without a reminder', () => {
      const dueWithTime = new Date(2026, 2, 1, 10, 0).getTime();
      const mockTask = {
        id: 'taskWithTime',
        title: 'Time Scheduled Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000,
        subTaskIds: [],
        dueDay: '2026-03-01',
        dueWithTime,
      } as unknown as TaskCopy;

      const dispatchSpy = spyOn(store, 'dispatch');
      component.data = { task: mockTask } as any;

      component.remove();

      const snackParams = snackServiceSpy.open.calls.mostRecent().args[0] as SnackParams;
      snackParams.actionFn!();

      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.reScheduleTaskWithTime({
          task: mockTask,
          dueWithTime,
          remindAt: undefined,
          isMoveToBacklog: false,
        }),
      );
    });

    it('should show the undo snack and restore dueWithTime + remindAt together when unscheduling a task with an active reminder', () => {
      // Removing a schedule clears dueDay/dueWithTime/remindAt in one action
      // regardless of whether a reminder was set, so Undo must be offered -
      // and must restore all three - consistently either way.
      const dueWithTime = new Date(2026, 2, 1, 10, 0).getTime();
      const remindAt = new Date(2026, 2, 1, 9, 45).getTime();
      const mockTask = {
        id: 'taskWithReminder',
        title: 'Reminder Task',
        tagIds: [] as string[],
        projectId: 'DEFAULT',
        timeSpentOnDay: {},
        attachments: [],
        timeEstimate: 0,
        timeSpent: 0,
        isDone: false,
        created: 1640995200000,
        subTaskIds: [],
        dueDay: '2026-03-01',
        dueWithTime,
        remindAt,
      } as unknown as TaskCopy;

      const dispatchSpy = spyOn(store, 'dispatch');
      component.data = { task: mockTask } as any;

      component.remove();

      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.unscheduleTask({ id: 'taskWithReminder', isSkipToast: true }),
      );
      const snackParams = snackServiceSpy.open.calls.mostRecent().args[0] as SnackParams;
      expect(snackParams.actionStr).toBe(T.G.UNDO);

      snackParams.actionFn!();

      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.reScheduleTaskWithTime({
          task: mockTask,
          dueWithTime,
          remindAt,
          isMoveToBacklog: false,
        }),
      );
    });

    it('should close the dialog when no task is provided', () => {
      component.data = {} as any;
      component.remove();
      expect(dialogRefSpy.close).toHaveBeenCalledWith(false);
    });
  });

  // #11816: a repeat config holds at most a 1h lead, so a repeating task must
  // not be offered longer leads that would silently drop back to 1h.
  describe('reminder options for a repeating task', () => {
    const dueWithTime = new Date(2026, 2, 30, 9, 30).getTime();
    const repeatingTask = {
      id: 'repeating',
      title: 'Standup',
      tagIds: [] as string[],
      projectId: 'DEFAULT',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      created: Date.now(),
      subTaskIds: [],
      repeatCfgId: 'cfg1',
      dueWithTime,
      remindAt: dueWithTime - h(7 * 24),
    } as unknown as TaskCopy;

    beforeEach(() => {
      (taskServiceSpy as unknown as { getByIdLive$: jasmine.Spy }).getByIdLive$ = jasmine
        .createSpy('getByIdLive$')
        .and.returnValue(of(repeatingTask));
      // the module is already instantiated, so the provided data object is swapped in place
      Object.assign(mockDialogData, { task: repeatingTask });
      store.overrideSelector(selectTaskRepeatCfgByIdAllowUndefined, undefined);
    });

    afterEach(() => {
      delete (mockDialogData as { task?: TaskCopy }).task;
    });

    it('offers reminders up to 1 hour and shows a 1-week lead as 1 hour', async () => {
      const repeatFixture = TestBed.createComponent(DialogScheduleTaskComponent);
      const repeatComponent = repeatFixture.componentInstance;
      repeatFixture.detectChanges();
      await repeatComponent.ngAfterViewInit();

      expect(repeatComponent.remindAvailableOptions().map((o) => o.value)).toEqual([
        TaskReminderOptionId.DoNotRemind,
        TaskReminderOptionId.AtStart,
        TaskReminderOptionId.m5,
        TaskReminderOptionId.m10,
        TaskReminderOptionId.m15,
        TaskReminderOptionId.m30,
        TaskReminderOptionId.h1,
      ]);
      expect(repeatComponent.selectedReminderCfgId).toBe(TaskReminderOptionId.h1);
    });
  });
});
