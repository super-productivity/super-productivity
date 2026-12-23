import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { registerLocaleData } from '@angular/common';
import localeDe from '@angular/common/locales/de';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { MatDialog } from '@angular/material/dialog';
import { PlannerDayComponent } from './planner-day.component';
import { PlannerDay, ScheduleItem, ScheduleItemType } from '../planner.model';
import { PlannerActions } from '../store/planner.actions';
import { TaskService } from '../../tasks/task.service';
import { TaskSchedulingService } from '../../tasks/task-scheduling.service';
import { DateService } from '../../../core/date/date.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { CdkDragDrop, CdkDragStart, DragRef } from '@angular/cdk/drag-drop';
import { of } from 'rxjs';
import { TaskCopy, TaskWithSubTasks } from '../../tasks/task.model';
import { ScheduleExternalDragService } from '../../schedule/schedule-week/schedule-external-drag.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { TaskMultiDragService } from '../../tasks/task-multi-drag.service';
import { PlannerGroupDropService } from '../planner-group-drop.service';

const createMultiDragStub = (): Partial<TaskMultiDragService> => ({
  start: jasmine.createSpy('start'),
  finish: jasmine.createSpy('finish'),
  ids: signal<readonly string[]>([]),
  plannerPreviewTasks: signal(
    [],
  ) as unknown as TaskMultiDragService['plannerPreviewTasks'],
});
const createGroupDropStub = (
  isGroupDrag = false,
): jasmine.SpyObj<PlannerGroupDropService> => {
  const stub = jasmine.createSpyObj<PlannerGroupDropService>('PlannerGroupDropService', [
    'isGroupDrag',
    'drop',
  ]);
  stub.isGroupDrag.and.returnValue(isGroupDrag);
  return stub;
};

describe('PlannerDayComponent', () => {
  const createComponent = (
    currentLocale: string,
    isoTextLocale: string | null,
  ): PlannerDayComponent => {
    TestBed.configureTestingModule({
      imports: [PlannerDayComponent],
      providers: [
        provideMockStore(),
        { provide: TaskMultiDragService, useValue: createMultiDragStub() },
        { provide: PlannerGroupDropService, useValue: createGroupDropStub() },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: TaskService, useValue: {} },
        { provide: DateService, useValue: { getStartOfNextDayDiffMs: () => 0 } },
        { provide: LayoutService, useValue: { isXs: signal(false) } },
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: signal(currentLocale),
            isoTextLocale: signal(isoTextLocale),
          },
        },
      ],
    });
    TestBed.overrideComponent(PlannerDayComponent, { set: { template: '' } });
    const component = TestBed.createComponent(PlannerDayComponent).componentInstance;
    component.day = { dayDate: '2026-05-11' } as PlannerDay;
    return component;
  };

  const getDayLabel = (component: PlannerDayComponent): string =>
    (
      component as unknown as {
        dayLabel: () => string;
      }
    ).dayLabel();

  const createRenderedComponent = (): ComponentFixture<PlannerDayComponent> => {
    TestBed.configureTestingModule({
      imports: [PlannerDayComponent],
      providers: [
        provideTranslateService(),
        provideMockStore(),
        { provide: TaskMultiDragService, useValue: createMultiDragStub() },
        { provide: PlannerGroupDropService, useValue: createGroupDropStub() },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: TaskService, useValue: {} },
        { provide: DateService, useValue: {} },
        { provide: LayoutService, useValue: { isXs: signal(false) } },
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: signal('en'),
            isoTextLocale: signal('en'),
            monthDayLocale: signal('en-US'),
          },
        },
      ],
    });
    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('en', {
      F: {
        PLANNER: {
          DAY_LOAD: 'Planned: {{planned}} / Available: {{available}}',
          NO_TASKS: 'No tasks',
        },
      },
      G: { ADD: 'Add' },
    });
    translateService.use('en');

    const fixture = TestBed.createComponent(PlannerDayComponent);
    fixture.componentInstance.day = {
      dayDate: '2026-05-11',
      timeEstimate: 0,
      timeLimit: 0,
      itemsTotal: 0,
      tasks: [],
      deadlineTasks: [],
      noStartTimeRepeatProjections: [],
      allDayEvents: [],
      scheduledIItems: [],
      availableHours: 7 * 60 * 60 * 1000,
      progressPercentage: 0,
    };
    fixture.detectChanges();
    return fixture;
  };

  beforeAll(() => registerLocaleData(localeDe, 'de-DE'));

  it('uses the UI language for the weekday label with ISO formatting enabled', () => {
    const component = createComponent('sv', 'de');

    expect(getDayLabel(component)).toBe('Mo');
  });

  it('preserves Angular weekday formatting for non-ISO locales', () => {
    const component = createComponent('de-DE', null);

    expect(getDayLabel(component)).toBe('Mo.');
  });

  it('marks a timed task dropped on another day as a date nobody picked', () => {
    const component = createComponent('en', null);
    const scheduleTask = spyOn(TestBed.inject(TaskSchedulingService), 'scheduleTask');
    const dueWithTime = new Date(2026, 9, 6, 14, 30).getTime();
    const task = { id: 't1', dueWithTime } as TaskCopy;

    component.editTaskReminderOrReScheduleIfPossible(task, '2026-10-08');

    expect(scheduleTask).toHaveBeenCalledOnceWith(
      task,
      new Date(2026, 9, 8, 14, 30).getTime(),
      jasmine.anything(),
      false,
      true,
    );
  });

  it('labels planned and available time and displays an explicit zero', () => {
    const fixture = createRenderedComponent();
    const dayLoad = fixture.nativeElement.querySelector('.day-load');

    expect(dayLoad?.textContent.trim()).toBe('Planned: 0m / Available: 7h');
  });

  it('hides completed timed task rows without changing the schedule data', () => {
    const fixture = createRenderedComponent();
    const completedTask = { id: 'completed', isDone: true } as TaskCopy;
    const scheduledItem: ScheduleItem = {
      id: completedTask.id,
      type: ScheduleItemType.Task,
      start: 0,
      end: 1000,
      task: completedTask,
    };
    fixture.componentInstance.day = {
      ...fixture.componentInstance.day,
      itemsTotal: 1,
      scheduledIItems: [scheduledItem],
    };
    fixture.componentInstance.hideCompletedScheduledTasks = true;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.scheduled-item')).toBeNull();
    expect(fixture.componentInstance.day.scheduledIItems).toEqual([scheduledItem]);
  });

  it('hides only completed timed tasks when requested', () => {
    const component = createComponent('en', null);
    const completedTask = {
      id: 'completed',
      type: ScheduleItemType.Task,
      start: 0,
      end: 1000,
      task: { id: 'completed', isDone: true } as TaskCopy,
    } as ScheduleItem;
    const unfinishedTask = {
      ...completedTask,
      id: 'unfinished',
      task: { id: 'unfinished', isDone: false } as TaskCopy,
    } as ScheduleItem;
    const calendarEvent = {
      id: 'event',
      type: ScheduleItemType.CalEvent,
      start: 0,
      end: 1000,
    } as ScheduleItem;
    const state = component as unknown as {
      hideCompletedScheduledTasks: boolean;
      shouldShowScheduledItem: (item: ScheduleItem) => boolean;
    };

    expect(state.shouldShowScheduledItem(completedTask)).toBeTrue();

    state.hideCompletedScheduledTasks = true;

    expect(state.shouldShowScheduledItem(completedTask)).toBeFalse();
    expect(state.shouldShowScheduledItem(unfinishedTask)).toBeTrue();
    expect(state.shouldShowScheduledItem(calendarEvent)).toBeTrue();
  });
});

describe('PlannerDayComponent side nav drag (#11210)', () => {
  const task = { id: 't1' } as TaskCopy;
  const taskWithSubTasks = { id: 't1', subTasks: [] } as unknown as TaskWithSubTasks;
  const dragRef = {} as DragRef;
  let component: PlannerDayComponent;
  let store: MockStore;
  let externalDragService: ScheduleExternalDragService;
  let groupDrop: jasmine.SpyObj<PlannerGroupDropService>;

  beforeEach(() => {
    groupDrop = createGroupDropStub();
    TestBed.configureTestingModule({
      imports: [PlannerDayComponent],
      providers: [
        provideMockStore(),
        { provide: TaskMultiDragService, useValue: createMultiDragStub() },
        { provide: PlannerGroupDropService, useValue: groupDrop },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        {
          provide: TaskService,
          useValue: { getByIdWithSubTaskData$: () => of(taskWithSubTasks) },
        },
        { provide: DateService, useValue: {} },
        { provide: LayoutService, useValue: { isXs: signal(false) } },
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: signal('en-US'),
            isoTextLocale: signal(null),
            monthDayLocale: signal('en-US'),
          },
        },
      ],
    });
    TestBed.overrideComponent(PlannerDayComponent, { set: { template: '' } });
    component = TestBed.createComponent(PlannerDayComponent).componentInstance;
    component.day = { dayDate: '2026-05-11', isToday: true } as PlannerDay;
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    externalDragService = TestBed.inject(ScheduleExternalDragService);
  });

  const sameListDrop = (): CdkDragDrop<string, string, TaskCopy> => {
    const container = { data: '2026-05-11' };
    return {
      container,
      previousContainer: container,
      item: { data: task },
      currentIndex: 0,
      previousIndex: 0,
    } as unknown as CdkDragDrop<string, string, TaskCopy>;
  };

  it('registers the dragged task with its subtasks so the side nav can handle it', () => {
    component.onDragStarted(task, {
      source: { _dragRef: dragRef },
    } as unknown as CdkDragStart);

    expect(externalDragService.activeTask()).toBe(taskWithSubTasks);
    expect(externalDragService.activeDragRef()).toBe(dragRef);

    component.onDragEnded();
    expect(externalDragService.activeTask()).toBeNull();
  });

  it('skips the in-list reorder when the side nav already handled the drop', () => {
    externalDragService.setCancelNextDrop(true);

    component.drop('TODO', [task], sameListDrop());

    expect(store.dispatch).not.toHaveBeenCalled();
    expect(externalDragService.isCancelNextDrop()).toBe(false);
  });

  it('reorders within today when no external drop happened', () => {
    component.drop('TODO', [task], sameListDrop());

    expect(store.dispatch).toHaveBeenCalledWith(
      TaskSharedActions.moveTaskInTodayTagList({ toTaskId: 't1', fromTaskId: 't1' }),
    );
  });

  it('leaves the card where it was when the system takes the touch over', () => {
    const ev = { ...sameListDrop(), event: new Event('touchcancel') };
    component.drop('TODO', [task], ev as CdkDragDrop<string, string, TaskCopy>);

    expect(store.dispatch).not.toHaveBeenCalled();
  });

  describe('with a selected group', () => {
    const otherList = { data: '2026-05-10' };
    const groupDropEvent = (
      currentIndex: number,
      isSameList: boolean,
      previousIndex = 0,
      isPointerOverContainer = true,
    ): CdkDragDrop<string, string, TaskCopy> => {
      const container = {
        data: '2026-05-11',
        element: {
          nativeElement: {
            getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
          },
        },
      };
      return {
        container,
        previousContainer: isSameList ? container : otherList,
        item: { data: task },
        currentIndex,
        previousIndex,
        isPointerOverContainer,
        dropPoint: { x: 500, y: 500 },
      } as unknown as CdkDragDrop<string, string, TaskCopy>;
    };

    beforeEach(() => groupDrop.isGroupDrag.and.returnValue(true));

    it('registers no single task, so only the side nav group path moves it', () => {
      component.onDragStarted(task, {
        source: { _dragRef: dragRef },
      } as unknown as CdkDragStart);

      expect(TestBed.inject(TaskMultiDragService).start).toHaveBeenCalledWith(
        task,
        'PLANNER',
      );
      expect(externalDragService.activeTask()).toBeNull();
      expect(externalDragService.activeDragRef()).toBe(dragRef);
      expect(component.acceptSingleCard()).toBeFalse();
    });

    it('hands a drop from another day to the group drop at the leader slot', () => {
      const items = [{ id: 'x' }, { id: 'y' }] as TaskCopy[];
      component.drop('TODO', items, groupDropEvent(1, false));

      expect(groupDrop.drop).toHaveBeenCalledWith(
        '2026-05-11',
        't1',
        ['x', 't1', 'y'],
        ['x', 'y'],
      );
      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('hands a reorder within the day to the group drop', () => {
      const items = [{ id: 'x' }, task, { id: 'y' }] as TaskCopy[];
      component.drop('TODO', items, groupDropEvent(2, true, 1));

      expect(groupDrop.drop).toHaveBeenCalledWith(
        '2026-05-11',
        't1',
        ['x', 'y', 't1'],
        ['x', 't1', 'y'],
      );
    });

    it('leaves the group in place when released outside every list', () => {
      const items = [{ id: 'x' }, task, { id: 'y' }] as TaskCopy[];
      component.drop('TODO', items, groupDropEvent(1, true, 1, false));

      expect(groupDrop.drop).not.toHaveBeenCalled();
      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('never reschedules a group through the timed list', () => {
      component.drop('SCHEDULED', [], groupDropEvent(0, false));

      expect(groupDrop.drop).not.toHaveBeenCalled();
      expect(store.dispatch).not.toHaveBeenCalled();
    });
  });
});

describe('PlannerDayComponent drop of a task with a time', () => {
  const ADD_BTN_TOP = 200;
  const task = {
    id: 't1',
    dueWithTime: new Date(2026, 4, 10, 15).getTime(),
  } as TaskCopy;
  let component: PlannerDayComponent;
  let store: MockStore;
  let scheduling: jasmine.SpyObj<TaskSchedulingService>;

  beforeEach(() => {
    scheduling = jasmine.createSpyObj('TaskSchedulingService', ['scheduleTask']);
    TestBed.configureTestingModule({
      imports: [PlannerDayComponent],
      providers: [
        provideMockStore(),
        { provide: TaskMultiDragService, useValue: createMultiDragStub() },
        { provide: PlannerGroupDropService, useValue: createGroupDropStub() },
        { provide: MatDialog, useValue: {} },
        { provide: TaskService, useValue: {} },
        { provide: TaskSchedulingService, useValue: scheduling },
        {
          provide: DateService,
          useValue: { getStartOfNextDayDiffMs: () => 0, todayStr: () => '2026-05-10' },
        },
        { provide: LayoutService, useValue: { isXs: signal(false) } },
        { provide: DateTimeFormatService, useValue: {} },
      ],
    });
    TestBed.overrideComponent(PlannerDayComponent, { set: { template: '' } });
    component = TestBed.createComponent(PlannerDayComponent).componentInstance;
    component.day = {
      dayDate: '2026-05-11',
      scheduledIItems: [] as ScheduleItem[],
    } as PlannerDay;
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
  });

  const dropAt = (y: number): void => {
    const nativeElement = document.createElement('div');
    const addBtn = nativeElement.appendChild(document.createElement('add-task-inline'));
    spyOn(addBtn, 'getBoundingClientRect').and.returnValue({
      top: ADD_BTN_TOP,
    } as DOMRect);
    component.drop('TODO', [], {
      container: { data: '2026-05-11', element: { nativeElement } },
      previousContainer: { data: '2026-05-10' },
      item: { data: task },
      currentIndex: 0,
      previousIndex: 0,
      dropPoint: { x: 50, y },
    } as unknown as CdkDragDrop<string, string, TaskCopy>);
  };

  const expectTimeTaken = (): void => {
    expect(scheduling.scheduleTask).not.toHaveBeenCalled();
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      PlannerActions.transferTask({
        task,
        prevDay: '2026-05-10',
        newDay: '2026-05-11',
        targetIndex: 0,
        today: '2026-05-10',
        targetTaskId: undefined,
      }),
    );
  };

  it('keeps the time in the free space below the tasks', () => {
    dropAt(ADD_BTN_TOP + 1);

    expect(store.dispatch).not.toHaveBeenCalled();
    expect(scheduling.scheduleTask).toHaveBeenCalledOnceWith(
      task,
      new Date(2026, 4, 11, 15).getTime(),
      jasmine.anything(),
      false,
      true,
    );
  });

  it('takes the time away among the untimed tasks', () => {
    dropAt(ADD_BTN_TOP - 1);

    expectTimeTaken();
  });

  it('takes the time away in the untimed list of a day that has a timed one', () => {
    component.day.scheduledIItems = [{ id: 'other' } as ScheduleItem];
    dropAt(ADD_BTN_TOP + 1);

    expectTimeTaken();
  });
});
