import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { Component, input, NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { CdkDrag, CdkDragStart, DragDropModule } from '@angular/cdk/drag-drop';
import { provideTranslateService } from '@ngx-translate/core';
import { ScheduleEventComponent } from './schedule-event.component';
import { SVEType } from '../schedule.const';
import { ScheduleEvent } from '../schedule.model';
import { MatDialog } from '@angular/material/dialog';
import { TaskService } from '../../tasks/task.service';
import { CalendarEventActionsService } from '../../calendar-integration/calendar-event-actions.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { selectTaskByIdWithSubTaskData } from '../../tasks/store/task.selectors';
import { TaskRepeatCfg } from '../../task-repeat-cfg/task-repeat-cfg.model';
import { isTouchActive } from '../../../util/input-intent';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { T } from '../../../t.const';
import { DateService } from '../../../core/date/date.service';
import { RepeatCfgContextMenuComponent } from '../../task-repeat-cfg/repeat-cfg-context-menu/repeat-cfg-context-menu.component';

// The real menu pulls in the whole repeat-cfg service tree; it has its own spec.
@Component({ selector: 'repeat-cfg-context-menu', template: '' })
class RepeatCfgContextMenuStubComponent {
  readonly repeatCfg = input<TaskRepeatCfg>();
  readonly triggerEl = input<HTMLElement>();
  readonly targetDate = input<string>();
}

const MENU_STUB_OVERRIDE = {
  remove: { imports: [RepeatCfgContextMenuComponent] },
  add: { imports: [RepeatCfgContextMenuStubComponent] },
};

const makeCalendarScheduleEvent = (isReferenceCalendar: boolean): ScheduleEvent => ({
  id: 'cal-1',
  type: SVEType.CalendarEvent,
  style: '',
  startHours: 10,
  timeLeftInHours: 1,
  data: {
    id: 'cal-1',
    title: 'Test Event',
    start: Date.now(),
    duration: 3600000,
    issueProviderKey: 'ICAL',
    icon: 'event',
    isReferenceCalendar,
  } as any,
});

const makeTaskScheduleEvent = (overlap?: ScheduleEvent['overlap']): ScheduleEvent => ({
  id: 'task-1',
  type: SVEType.Task,
  style: 'grid-column: 2;  grid-row: 121 / span 12',
  startHours: 10,
  timeLeftInHours: 1,
  overlap,
  data: {
    id: 'task-1',
    title: 'Task',
    timeEstimate: 3600000,
    timeSpent: 0,
    subTaskIds: [],
  } as any,
});

describe('ScheduleEventComponent – isReferenceCalendar', () => {
  let fixture: ComponentFixture<ScheduleEventComponent>;
  let component: ScheduleEventComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ScheduleEventComponent, DragDropModule],
      providers: [
        provideTranslateService(),
        provideMockStore(),
        { provide: MatDialog, useValue: { open: jasmine.createSpy('open') } },
        {
          provide: TaskService,
          useValue: {
            setSelectedId: jasmine.createSpy('setSelectedId'),
            remove: jasmine.createSpy('remove'),
            currentTaskId: signal(null),
          },
        },
        {
          provide: CalendarEventActionsService,
          useValue: {
            hasEventUrl: jasmine.createSpy('hasEventUrl').and.returnValue(false),
            isPluginEvent: jasmine.createSpy('isPluginEvent').and.returnValue(false),
            canMoveEvent: jasmine.createSpy('canMoveEvent').and.returnValue(false),
            createAsTask: jasmine.createSpy('createAsTask'),
            hideForever: jasmine.createSpy('hideForever'),
          },
        },
        {
          provide: DateTimeFormatService,
          // is24HourFormat is a signal (a function); the component must call it.
          useValue: { is24HourFormat: () => true, formatTime: () => '10:00' },
        },
        { provide: DateService, useValue: { todayStr: () => '2026-07-15' } },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    })
      .overrideComponent(ScheduleEventComponent, MENU_STUB_OVERRIDE)
      .compileComponents();

    fixture = TestBed.createComponent(ScheduleEventComponent);
    component = fixture.componentInstance;
  });

  describe('isReferenceCalendar signal', () => {
    it('should return true for a CalendarEvent whose data has isReferenceCalendar: true', () => {
      fixture.componentRef.setInput('event', makeCalendarScheduleEvent(true));
      fixture.detectChanges();

      expect(component.isReferenceCalendar()).toBe(true);
    });

    it('should return false for a CalendarEvent whose data has isReferenceCalendar: false', () => {
      fixture.componentRef.setInput('event', makeCalendarScheduleEvent(false));
      fixture.detectChanges();

      expect(component.isReferenceCalendar()).toBe(false);
    });

    it('should return false for a non-CalendarEvent type', () => {
      fixture.componentRef.setInput('event', makeTaskScheduleEvent());
      fixture.detectChanges();

      expect(component.isReferenceCalendar()).toBe(false);
    });
  });

  describe('canRescheduleCalendarEvent signal', () => {
    it('should return false when the calendar provider cannot update events', () => {
      fixture.componentRef.setInput('event', makeCalendarScheduleEvent(false));
      fixture.detectChanges();

      expect(component.canRescheduleCalendarEvent()).toBe(false);
    });

    it('should return true when the calendar provider can update events', () => {
      const calActions = TestBed.inject(
        CalendarEventActionsService,
      ) as jasmine.SpyObj<CalendarEventActionsService>;
      calActions.canMoveEvent.and.returnValue(true);
      fixture.componentRef.setInput('event', makeCalendarScheduleEvent(false));
      fixture.detectChanges();

      expect(component.canRescheduleCalendarEvent()).toBe(true);
    });
  });

  describe('clickHandler – reference calendar with empty menu', () => {
    it('should not throw when clicking a reference calendar event with no menu items', async () => {
      fixture.componentRef.setInput('event', makeCalendarScheduleEvent(true));
      fixture.detectChanges();

      await expectAsync(
        component.clickHandler(new MouseEvent('click')),
      ).not.toBeRejected();
    });

    it('should not open menu for a reference calendar event when no items are rendered', async () => {
      fixture.componentRef.setInput('event', makeCalendarScheduleEvent(true));
      fixture.detectChanges();

      const trigger = component.calMenuTrigger();
      if (trigger) {
        spyOn(trigger, 'openMenu');
      }

      await component.clickHandler(new MouseEvent('click'));

      if (trigger) {
        expect(trigger.openMenu).not.toHaveBeenCalled();
      } else {
        // calMenuTrigger is undefined when MatMenuTrigger is not resolved – openMenu was never called
        expect(trigger).toBeUndefined();
      }
    });
  });

  describe('clickHandler – repeat projections', () => {
    it('opens every repeat projection variant for its planned calendar day', async () => {
      const repeatCfg = { id: 'repeat_cfg_with_underscores' } as TaskRepeatCfg;
      const plannedForDay = '2026-07-30';
      const sourceOccurrenceDate = '2026-07-29';
      const projectionTypes = [
        SVEType.RepeatProjection,
        SVEType.RepeatProjectionSplit,
        SVEType.ScheduledRepeatProjection,
        SVEType.RepeatProjectionSplitContinued,
        SVEType.RepeatProjectionSplitContinuedLast,
      ];
      const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;

      for (const type of projectionTypes) {
        const isContinuedProjection =
          type === SVEType.RepeatProjectionSplitContinued ||
          type === SVEType.RepeatProjectionSplitContinuedLast;
        fixture.componentRef.setInput('event', {
          id: 'repeat_cfg_with_underscores_not-a-date',
          type,
          style: '',
          startHours: 10,
          timeLeftInHours: 1,
          plannedForDay,
          sourceOccurrenceDate: isContinuedProjection ? sourceOccurrenceDate : undefined,
          data: repeatCfg,
        } as ScheduleEvent);
        fixture.detectChanges();

        await component.clickHandler(new MouseEvent('click'));

        expect(matDialog.open).toHaveBeenCalledWith(
          jasmine.anything(),
          jasmine.objectContaining({
            data: jasmine.objectContaining({
              repeatCfg,
              targetDate: isContinuedProjection ? sourceOccurrenceDate : plannedForDay,
            }),
          }),
        );
        matDialog.open.calls.reset();
      }
    });

    it("attaches the series' menu to a preview, for the preview's day", () => {
      const repeatCfg = { id: 'rc1' } as TaskRepeatCfg;
      fixture.componentRef.setInput('event', {
        id: 'rc1_2026-07-30',
        type: SVEType.RepeatProjectionSplitContinued,
        style: '',
        startHours: 10,
        timeLeftInHours: 1,
        plannedForDay: '2026-07-30',
        sourceOccurrenceDate: '2026-07-29',
        data: repeatCfg,
      } as ScheduleEvent);
      fixture.detectChanges();

      const menu = fixture.debugElement.query(
        By.directive(RepeatCfgContextMenuStubComponent),
      ).componentInstance as RepeatCfgContextMenuStubComponent;
      expect(menu.repeatCfg()).toBe(repeatCfg);
      expect(menu.triggerEl()).toBe(fixture.nativeElement);
      expect(menu.targetDate()).toBe('2026-07-29');
    });

    it('attaches no series menu to a task', () => {
      fixture.componentRef.setInput('event', makeTaskScheduleEvent());
      fixture.detectChanges();

      expect(
        fixture.debugElement.query(By.directive(RepeatCfgContextMenuStubComponent)),
      ).toBeNull();
    });

    const setProjection = (
      repeatCfg: Partial<TaskRepeatCfg>,
      plannedForDay = '2026-07-30',
    ): void => {
      fixture.componentRef.setInput('event', {
        id: 'rc1_2026-07-30',
        type: SVEType.RepeatProjection,
        style: '',
        startHours: 10,
        timeLeftInHours: 1,
        plannedForDay,
        data: { id: 'rc1', title: 'Water plants', ...repeatCfg } as TaskRepeatCfg,
      } as ScheduleEvent);
      fixture.detectChanges();
    };

    // No translations are loaded, so instant() returns the key.
    it('says on hover that a preview cannot be moved and how to move one day', () => {
      setProjection({});

      expect(fixture.nativeElement.title).toBe(
        `10:00 - 11:00  Water plants  ${T.F.TASK_REPEAT.PREVIEW_HINT}`,
      );
    });

    it('leaves the hint out for a series repeating from its completion date', () => {
      setProjection({ repeatFromCompletionDate: true });

      expect(fixture.nativeElement.title).toBe('10:00 - 11:00  Water plants');
    });

    it('leaves the hint out for today, which cannot become a separate task', () => {
      setProjection({}, '2026-07-15');

      expect(fixture.nativeElement.title).toBe('10:00 - 11:00  Water plants');
    });

    it('leaves the hint out for a real task', () => {
      fixture.componentRef.setInput('event', makeTaskScheduleEvent());
      fixture.detectChanges();

      expect(fixture.nativeElement.title).not.toContain(T.F.TASK_REPEAT.PREVIEW_HINT);
    });

    // The spec above calls clickHandler() directly, so it cannot see the host
    // '(click)' binding disappearing. This one goes through a real DOM event.
    it('opens the dialog via the host click binding, not just the method', () => {
      const repeatCfg = { id: 'repeat_cfg_with_underscores' } as TaskRepeatCfg;
      const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;
      fixture.componentRef.setInput('event', {
        id: 'repeat_cfg_with_underscores_not-a-date',
        type: SVEType.RepeatProjectionSplitContinuedLast,
        style: '',
        startHours: 10,
        timeLeftInHours: 1,
        plannedForDay: '2026-07-30',
        sourceOccurrenceDate: '2026-07-29',
        data: repeatCfg,
      } as ScheduleEvent);
      fixture.detectChanges();
      matDialog.open.calls.reset();

      (fixture.nativeElement as HTMLElement).dispatchEvent(
        new MouseEvent('click', { bubbles: true }),
      );

      expect(matDialog.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({ repeatCfg, targetDate: '2026-07-29' }),
        }),
      );
    });
  });

  describe('resize handle', () => {
    it('should hide resizing when resize is disabled', () => {
      fixture.componentRef.setInput('event', makeTaskScheduleEvent());
      fixture.detectChanges();

      expect(component.isResizable()).toBe(true);

      fixture.componentRef.setInput('isResizeDisabled', true);
      fixture.detectChanges();

      expect(component.isResizable()).toBe(false);
    });

    it('should hide resizing for drag previews', () => {
      fixture.componentRef.setInput('event', makeTaskScheduleEvent());
      fixture.componentRef.setInput('isDragPreview', true);
      fixture.detectChanges();

      expect(component.isResizable()).toBe(false);
    });

    // The handle is a 12px band on the bottom edge of every event, unreachable on
    // purpose with a finger but easy to hit by accident, so it is mouse-only (#9675).
    describe('mouse-only resizing', () => {
      const getHandle = (): HTMLElement => {
        fixture.componentRef.setInput('event', makeTaskScheduleEvent());
        fixture.detectChanges();
        const handle = fixture.nativeElement.querySelector('.resize-handle');
        expect(handle).withContext('resize handle must be rendered').toBeTruthy();
        return handle as HTMLElement;
      };

      const mouseDownOnHandle = (clientY: number): void =>
        void getHandle().dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY }),
        );

      // rows of 10px, each 5 minutes: 2px per minute
      const placeOnGrid = (): void => {
        const gridContainer = document.createElement('div');
        gridContainer.classList.add('grid-container');
        spyOn(gridContainer, 'getBoundingClientRect').and.returnValue({
          height: 24 * 12 * 10,
        } as DOMRect);
        fixture.nativeElement.parentElement?.insertBefore(
          gridContainer,
          fixture.nativeElement,
        );
        gridContainer.appendChild(fixture.nativeElement);
      };

      afterEach(() => {
        // release any gesture a failing expectation left armed
        document.dispatchEvent(new MouseEvent('mouseup'));
      });

      it('should show the time tab above an overlapping block while resizing it', () => {
        placeOnGrid();
        fixture.componentRef.setInput(
          'event',
          makeTaskScheduleEvent({ count: 2, offset: 1 }),
        );
        fixture.detectChanges();
        expect(component.style()).toContain('overflow: hidden');

        fixture.nativeElement.querySelector('.resize-handle').dispatchEvent(
          new MouseEvent('mousedown', {
            bubbles: true,
            cancelable: true,
            clientY: 100,
          }),
        );
        fixture.detectChanges();

        expect(getComputedStyle(fixture.nativeElement).overflow).toBe('visible');
      });

      it('should render the handle while mouse is the active input', () => {
        // the test env reports mouseOnly, so this pins the non-touch branch only
        expect(isTouchActive()).toBe(false);
        getHandle();
        expect(component.isResizable()).toBe(true);
      });

      it('should snap the dragged end to quarter hours and show the new time', () => {
        placeOnGrid();
        const handle = getHandle();
        const heightAtStart = fixture.nativeElement.offsetHeight;
        handle.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }),
        );

        expect(component.cssClass()).toContain('is-resizing');
        expect(component.resizeLabel()).toContain('(1h)');

        // +25 min from 11:00 lands on 11:30
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: 150 }));
        expect(component._resizeHeight()).toBe(`${heightAtStart + 60}px`);
        expect(component.resizeLabel()).toContain('(1h\u00a030m)');

        // +20 min lands on 11:15
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: 140 }));
        expect(component._resizeHeight()).toBe(`${heightAtStart + 30}px`);

        // dragged above the start, the block keeps its first quarter hour
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: -500 }));
        expect(component.resizeLabel()).toContain('(15m)');

        document.dispatchEvent(new MouseEvent('mouseup'));
        expect(component.cssClass()).not.toContain('is-resizing');
        expect(component.resizeLabel()).toBeNull();
        expect(component._resizeHeight()).toBe('');
      });

      it('should snap the dragged end to 5 minutes while Alt is held', () => {
        placeOnGrid();
        const store = TestBed.inject(MockStore);
        spyOn(store, 'dispatch');
        const handle = getHandle();
        handle.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }),
        );

        // +12 min from 11:00: 11:15 in quarter hours, 11:10 with Alt
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: 124 }));
        expect(component.resizeLabel()).toContain('(1h\u00a015m)');
        document.dispatchEvent(
          new MouseEvent('mousemove', { clientY: 124, altKey: true }),
        );
        expect(component.resizeLabel()).toContain('(1h\u00a010m)');

        // releasing Alt without moving goes back to quarter hours, pressing it again
        // switches back to 5 minutes
        const keyup = new KeyboardEvent('keyup', { key: 'Alt', cancelable: true });
        document.dispatchEvent(keyup);
        expect(component.resizeLabel()).toContain('(1h\u00a015m)');
        expect(keyup.defaultPrevented).toBe(true);
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Alt', altKey: true }),
        );
        expect(component.resizeLabel()).toContain('(1h\u00a010m)');

        document.dispatchEvent(new MouseEvent('mouseup'));
        expect(store.dispatch).toHaveBeenCalledWith(
          TaskSharedActions.updateTask({
            task: { id: 'task-1', changes: { timeEstimate: 70 * 60000 } },
          }),
        );
      });

      it('should save the duration it shows for a block shrunk to its shortest', () => {
        placeOnGrid();
        const store = TestBed.inject(MockStore);
        spyOn(store, 'dispatch');
        const handle = getHandle();
        // a 30-minute task starting off the quarter-hour lines, at 10:13
        fixture.componentRef.setInput('event', {
          ...makeTaskScheduleEvent(),
          type: SVEType.ScheduledTask,
          startHours: 613 / 60,
          timeLeftInHours: 0.5,
          data: {
            id: 'task-1',
            title: 'Task',
            timeEstimate: 30 * 60000,
            timeSpent: 0,
            subTaskIds: [],
          },
        });
        fixture.detectChanges();
        handle.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }),
        );

        document.dispatchEvent(new MouseEvent('mousemove', { clientY: -500 }));
        expect(component.resizeLabel()).toContain('(17m)');
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(store.dispatch).toHaveBeenCalledWith(
          TaskSharedActions.updateTask({
            task: { id: 'task-1', changes: { timeEstimate: 17 * 60000 } },
          }),
        );
      });

      const resizeTo = (event: Partial<ScheduleEvent>, clientY: number): jasmine.Spy => {
        placeOnGrid();
        const dispatchSpy = spyOn(TestBed.inject(MockStore), 'dispatch');
        const handle = getHandle();
        fixture.componentRef.setInput('event', { ...makeTaskScheduleEvent(), ...event });
        fixture.detectChanges();
        handle.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }),
        );
        document.dispatchEvent(new MouseEvent('mousemove', { clientY }));
        return dispatchSpy;
      };
      const estimateOf = (
        minutes: number,
      ): ReturnType<typeof TaskSharedActions.updateTask> =>
        TaskSharedActions.updateTask({
          task: { id: 'task-1', changes: { timeEstimate: minutes * 60000 } },
        });

      it('should snap the length of a block without a fixed start', () => {
        // today's first untimed task starts now, at 10:07, and has 30 minutes left
        const event = {
          startHours: 607 / 60,
          timeLeftInHours: 0.5,
          data: {
            id: 'task-1',
            title: 'Task',
            timeEstimate: 30 * 60000,
            timeSpent: 0,
            subTaskIds: [],
          } as any,
        };
        const dispatchSpy = resizeTo(event, 126);
        expect(component.resizeLabel()).toContain('(45m)');

        // the clock moves on before the block is released
        fixture.componentRef.setInput('event', {
          ...makeTaskScheduleEvent(),
          ...event,
          startHours: 608 / 60,
        });
        fixture.detectChanges();
        expect(component.resizeLabel()).toContain('(45m)');
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).toHaveBeenCalledOnceWith(estimateOf(45));
      });

      // 23:00 with an estimate of 2 hours, drawn up to midnight
      const taskPastMidnight = {
        type: SVEType.ScheduledTask,
        startHours: 23,
        timeLeftInHours: 1,
        data: {
          id: 'task-1',
          title: 'Task',
          dueWithTime: new Date(2100, 0, 1, 23).getTime(),
          timeEstimate: 120 * 60000,
          timeSpent: 0,
          subTaskIds: [],
        } as any,
      };

      it('should save the length a block cut off at midnight is shortened to', () => {
        const dispatchSpy = resizeTo(taskPastMidnight, 40);
        expect(component.resizeLabel()).toContain('(30m)');
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).toHaveBeenCalledOnceWith(estimateOf(30));
      });

      it('should count the rest of a task that is split around another block', () => {
        // 10:07 to a meeting at 10:30, and 37 of its 60 minutes after that
        const dispatchSpy = resizeTo(
          {
            type: SVEType.SplitTaskPlannedForDay,
            startHours: 607 / 60,
            timeLeftInHours: 23 / 60,
            data: {
              ...taskPastMidnight.data,
              dueWithTime: undefined,
              timeEstimate: 3600000,
            },
          },
          76,
        );
        expect(component.resizeLabel()).toContain('(45m)');
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).toHaveBeenCalledOnceWith(estimateOf(45));
      });

      it('should end a tracked task where it is dropped', () => {
        // booked from 9:00 to 10:00 and tracked at 9:37:10, which leaves 22 whole minutes
        jasmine.clock().install();
        try {
          jasmine.clock().mockDate(new Date(2026, 0, 5, 9, 37, 10));
          (TestBed.inject(TaskService).currentTaskId as any).set('task-1');
          const dispatchSpy = resizeTo(
            {
              type: SVEType.ScheduledTask,
              startHours: 577 / 60,
              timeLeftInHours: 22 / 60,
              data: {
                ...taskPastMidnight.data,
                dueWithTime: new Date(2026, 0, 5, 9).getTime(),
                timeEstimate: 3600000,
              },
            },
            132,
          );
          expect(component.resizeLabel()).toContain('(38m)');
          document.dispatchEvent(new MouseEvent('mouseup'));

          expect(dispatchSpy).toHaveBeenCalledOnceWith(estimateOf(75));
        } finally {
          jasmine.clock().uninstall();
        }
      });

      it('should not make a short block longer when its end is dragged up', () => {
        const dispatchSpy = resizeTo(
          {
            timeLeftInHours: 10 / 60,
            data: {
              ...taskPastMidnight.data,
              dueWithTime: undefined,
              timeEstimate: 600000,
            },
          },
          88,
        );
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).not.toHaveBeenCalled();
      });

      it('should keep the time past midnight when the end stays there', () => {
        const dispatchSpy = resizeTo(taskPastMidnight, 200);
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).not.toHaveBeenCalled();
      });

      // Without work hours the day ends at 23:59, which cuts off a task of 4 hours
      const placedUntilEndOfDay = (visibleMinutes: number): Partial<ScheduleEvent> => ({
        startHours: 1331 / 60,
        timeLeftInHours: visibleMinutes / 60,
        data: {
          ...taskPastMidnight.data,
          dueWithTime: undefined,
          timeEstimate: 240 * 60000,
        },
      });

      it('should save the shown length of a block cut off at 23:59', () => {
        // placed at 22:11:18, so 107 whole minutes fit
        const dispatchSpy = resizeTo(placedUntilEndOfDay(107), 40);
        expect(component.resizeLabel()).toContain('(1h\u00a015m)');
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).toHaveBeenCalledOnceWith(estimateOf(75));
      });

      it('should keep the estimate of a block cut off at 23:59 when dragged down', () => {
        const dispatchSpy = resizeTo(placedUntilEndOfDay(107), 120);
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).not.toHaveBeenCalled();
      });

      it('should not make a block shorter when its end is dragged down', () => {
        // 3.5 minutes past 108 are closest to a length of 105 minutes
        const dispatchSpy = resizeTo(placedUntilEndOfDay(108), 107);
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).not.toHaveBeenCalled();
      });

      it('should save the shown length of a task whose start has seconds', () => {
        const dispatchSpy = resizeTo(
          {
            type: SVEType.ScheduledTask,
            startHours: 10,
            timeLeftInHours: 45 / 60,
            data: {
              ...taskPastMidnight.data,
              dueWithTime: new Date(2100, 0, 1, 10, 0, 40).getTime(),
              timeEstimate: 45 * 60000,
            },
          },
          130,
        );
        expect(component.resizeLabel()).toContain('(1h)');
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(dispatchSpy).toHaveBeenCalledOnceWith(estimateOf(60));
      });

      it('should leave the estimate of a block cut off at midnight when shrunk', () => {
        placeOnGrid();
        const store = TestBed.inject(MockStore);
        spyOn(store, 'dispatch');
        const handle = getHandle();
        // the first 4 minutes of a 30-minute task starting at 23:56
        fixture.componentRef.setInput('event', {
          ...makeTaskScheduleEvent(),
          startHours: 1436 / 60,
          timeLeftInHours: 4 / 60,
          data: {
            id: 'task-1',
            title: 'Task',
            timeEstimate: 30 * 60000,
            timeSpent: 0,
            subTaskIds: [],
          },
        });
        fixture.detectChanges();
        handle.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }),
        );

        document.dispatchEvent(new MouseEvent('mousemove', { clientY: -500 }));
        expect(component.resizeLabel()).toContain('(4m)');
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(store.dispatch).not.toHaveBeenCalled();
      });

      it('should drop document listeners once the gesture ends', () => {
        placeOnGrid();
        mouseDownOnHandle(100);
        document.dispatchEvent(new MouseEvent('mouseup'));

        component._resizeHeight.set('');
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: 300 }));

        expect(component._resizeHeight()).toBe('');
      });

      // On a 5 minute task the handle is a good part of the block.
      it('should open the task when the handle is clicked without resizing', () => {
        const taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;
        const handle = getHandle();
        mouseDownOnHandle(100);
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: 101 }));
        document.dispatchEvent(new MouseEvent('mouseup'));
        handle.click();

        expect(taskService.setSelectedId).toHaveBeenCalledOnceWith('task-1');
      });

      it('should keep a 5 minute block as it is when its handle barely moves', () => {
        placeOnGrid();
        const store = TestBed.inject(MockStore);
        spyOn(store, 'dispatch');
        const taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;
        const event = makeTaskScheduleEvent();
        fixture.componentRef.setInput('event', {
          ...event,
          style: 'grid-column: 2;  grid-row: 121 / span 1',
          timeLeftInHours: 5 / 60,
          data: { ...event.data, timeEstimate: 5 * 60000 },
        });
        fixture.detectChanges();
        const handle = fixture.nativeElement.querySelector('.resize-handle');
        handle.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }),
        );
        // 2px is a minute: the next quarter hour is 10 minutes below
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: 104 }));
        expect(component.resizeLabel()).toContain('(5m)');
        document.dispatchEvent(new MouseEvent('mouseup'));
        handle.click();

        expect(store.dispatch).not.toHaveBeenCalled();
        expect(taskService.setSelectedId).toHaveBeenCalledOnceWith('task-1');
      });

      it('should not count the gap below a one-row block as a resize', () => {
        placeOnGrid();
        const handle = getHandle();
        spyOnProperty(fixture.nativeElement, 'offsetHeight').and.returnValue(9);
        handle.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }),
        );
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: 101 }));

        expect(component._resizeHeight()).toBe('9px');
      });

      it('should save the dragged duration even before the new height is rendered', () => {
        placeOnGrid();
        const store = TestBed.inject(MockStore);
        spyOn(store, 'dispatch');
        const handle = getHandle();
        handle.dispatchEvent(
          new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientY: 100 }),
        );
        document.dispatchEvent(new MouseEvent('mousemove', { clientY: 220 }));
        document.dispatchEvent(new MouseEvent('mouseup'));

        expect(store.dispatch).toHaveBeenCalledWith(
          TaskSharedActions.updateTask({
            task: {
              id: 'task-1',
              changes: { timeEstimate: 7200000 },
            },
          }),
        );

        // The click that ends the drag must not open the task.
        const taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;
        handle.click();
        expect(taskService.setSelectedId).not.toHaveBeenCalled();
      });
    });
  });

  describe('split-continued segments stay interactive (#9363)', () => {
    const setEvent = (type: SVEType): void => {
      fixture.componentRef.setInput('event', { ...makeTaskScheduleEvent(), type });
      fixture.detectChanges();
    };

    it('should resolve the task for the continued segments of a split task', () => {
      setEvent(SVEType.SplitTaskContinued);
      expect(component.task()?.id).toBe('task-1');

      setEvent(SVEType.SplitTaskContinuedLast);
      expect(component.task()?.id).toBe('task-1');
    });

    it('should select the task when a continued segment is clicked', async () => {
      const taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;
      setEvent(SVEType.SplitTaskContinued);

      await component.clickHandler(new MouseEvent('click'));

      expect(taskService.setSelectedId).toHaveBeenCalledOnceWith('task-1');
    });

    it('should keep continued segments undraggable', () => {
      // elementId() is gated on isDraggableSE(), so an empty id also means no
      // duplicate DOM ids across the segments of one task
      setEvent(SVEType.Task);
      expect(component.elementId()).toBe('t-task-1');

      setEvent(SVEType.SplitTaskContinued);
      expect(component.elementId()).toBe('');

      setEvent(SVEType.SplitTaskContinuedLast);
      expect(component.elementId()).toBe('');
    });

    it('should open the task context menu on right-click of a continued segment', () => {
      setEvent(SVEType.SplitTaskContinuedLast);

      const menu = component.taskContextMenu();
      expect(menu).toBeTruthy();
      const openSpy = spyOn(menu!, 'open');

      component.onContextMenu(new MouseEvent('contextmenu'));

      expect(openSpy).toHaveBeenCalled();
    });

    it('should not offer resizing on any continued segment', () => {
      // the head already carries the handle, and SplitTaskContinuedLast is not
      // reliably the final segment of a multi-day scheduled task
      setEvent(SVEType.Task);
      expect(fixture.nativeElement.querySelector('.resize-handle')).toBeTruthy();

      setEvent(SVEType.SplitTaskContinued);
      expect(component.isResizable()).toBe(false);
      expect(fixture.nativeElement.querySelector('.resize-handle')).toBeNull();

      setEvent(SVEType.SplitTaskContinuedLast);
      expect(component.isResizable()).toBe(false);
      expect(fixture.nativeElement.querySelector('.resize-handle')).toBeNull();
    });
  });

  describe('touch long-press menu (#11977)', () => {
    // real TouchEvents: the host's CdkDrag reads their touches too
    const fire = (type: string): Event => {
      const target: HTMLElement = fixture.nativeElement;
      const init = { bubbles: true, cancelable: true };
      const touch = new Touch({ identifier: 1, target });
      const down = type === 'touchstart' ? [touch] : [];
      const ev =
        type === 'contextmenu'
          ? new MouseEvent(type, init)
          : new TouchEvent(type, {
              ...init,
              touches: down,
              targetTouches: down,
              changedTouches: [touch],
            });
      target.dispatchEvent(ev);
      return ev;
    };

    const longPress = (): jasmine.Spy => {
      fixture.componentRef.setInput('event', makeTaskScheduleEvent());
      fixture.detectChanges();
      const openSpy = spyOn(component.taskContextMenu()!, 'open');
      fire('touchstart');
      expect(fire('contextmenu').defaultPrevented).toBe(true);
      return openSpy;
    };

    it('should not open the menu when the long-press turns into a drag', () => {
      const openSpy = longPress();
      const drag = fixture.debugElement.injector.get(CdkDrag);
      drag.started.emit({ source: drag } as CdkDragStart);
      // a long-press timer that fires late, mid-drag
      fire('contextmenu');
      fire('touchend');

      expect(openSpy).not.toHaveBeenCalled();
    });

    it('should open the menu on release when the long-press did not drag', () => {
      const openSpy = longPress();
      expect(openSpy).not.toHaveBeenCalled();

      expect(fire('touchend').defaultPrevented).toBe(true);
      expect(openSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('should delete scheduled tasks through TaskService cleanup', fakeAsync(() => {
    const task = {
      id: 'task-1',
      title: 'Task',
      timeEstimate: 3600000,
      subTaskIds: [],
      subTasks: [],
    } as any;
    const store = TestBed.inject(MockStore);
    const taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;
    store.overrideSelector(selectTaskByIdWithSubTaskData, task);
    fixture.componentRef.setInput('event', makeTaskScheduleEvent());
    fixture.detectChanges();

    component.deleteTask();
    tick(51);

    expect(taskService.remove).toHaveBeenCalledOnceWith(task);
  }));

  // #9946: the selector returns undefined for a task that is gone from the
  // store; removing an id-less stub used to wipe every top-level task.
  it('should not delete anything when the task is gone from the store', fakeAsync(() => {
    const store = TestBed.inject(MockStore);
    const taskService = TestBed.inject(TaskService) as jasmine.SpyObj<TaskService>;
    store.overrideSelector(selectTaskByIdWithSubTaskData, undefined);
    fixture.componentRef.setInput('event', makeTaskScheduleEvent());
    fixture.detectChanges();

    component.deleteTask();
    tick(51);

    expect(taskService.remove).not.toHaveBeenCalled();
  }));

  describe('style', () => {
    it('should render overlapping events in equal-width lanes', () => {
      fixture.componentRef.setInput(
        'event',
        makeTaskScheduleEvent({ count: 2, offset: 1 }),
      );
      fixture.detectChanges();

      expect(component.style()).toBe(
        'margin-left: calc(50% + var(--margin-left)); ' +
          'width: calc(50% - var(--margin-left) - var(--margin-right)); ' +
          'overflow: hidden !important; ' +
          'grid-column: 2;  grid-row: 121 / span 12',
      );
    });

    it('should not lane events in month view', () => {
      fixture.componentRef.setInput(
        'event',
        makeTaskScheduleEvent({ count: 2, offset: 1 }),
      );
      fixture.componentRef.setInput('isMonthView', true);
      fixture.detectChanges();

      expect(component.style()).toBe('grid-column: 2;  grid-row: 121 / span 12');
    });
  });

  describe('scheduledClockStr 12/24-hour folding (#8565)', () => {
    // is24HourFormat is a signal; calling it (vs. negating the function ref,
    // which is always truthy) is what makes 12h locales fold 14:00 → 2:00.
    const setupWith24h = async (is24Hour: boolean): Promise<ScheduleEventComponent> => {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [ScheduleEventComponent, DragDropModule],
        providers: [
          provideTranslateService(),
          provideMockStore(),
          { provide: MatDialog, useValue: { open: jasmine.createSpy('open') } },
          {
            provide: TaskService,
            useValue: {
              setSelectedId: jasmine.createSpy('setSelectedId'),
              remove: jasmine.createSpy('remove'),
            },
          },
          {
            provide: CalendarEventActionsService,
            useValue: {
              hasEventUrl: jasmine.createSpy('hasEventUrl').and.returnValue(false),
              isPluginEvent: jasmine.createSpy('isPluginEvent').and.returnValue(false),
              canMoveEvent: jasmine.createSpy('canMoveEvent').and.returnValue(false),
              createAsTask: jasmine.createSpy('createAsTask'),
              hideForever: jasmine.createSpy('hideForever'),
            },
          },
          {
            provide: DateTimeFormatService,
            useValue: { is24HourFormat: () => is24Hour },
          },
        ],
        schemas: [NO_ERRORS_SCHEMA],
      })
        .overrideComponent(ScheduleEventComponent, MENU_STUB_OVERRIDE)
        .compileComponents();

      const f = TestBed.createComponent(ScheduleEventComponent);
      const event = { ...makeTaskScheduleEvent(), startHours: 14 };
      f.componentRef.setInput('event', event);
      f.detectChanges();
      return f.componentInstance;
    };

    it('keeps 24-hour time for a 24h locale', async () => {
      const c = await setupWith24h(true);
      expect(c.scheduledClockStr()).toBe('14:00');
    });

    it('folds to 12-hour time for a 12h locale', async () => {
      const c = await setupWith24h(false);
      expect(c.scheduledClockStr()).toBe('2:00');
    });
  });

  describe('calendar event start time', () => {
    // Locale formatting itself is DateTimeFormatService's job; here we check
    // which timestamp goes in and where the result lands.
    let formatTime: jasmine.Spy;

    const setup = async (
      event: ScheduleEvent,
      isDragPreview = false,
    ): Promise<ComponentFixture<ScheduleEventComponent>> => {
      TestBed.resetTestingModule();
      formatTime = jasmine.createSpy('formatTime').and.callFake((ts: number) =>
        new Date(ts).toLocaleTimeString('en-GB', {
          hour: 'numeric',
          minute: 'numeric',
        }),
      );
      await TestBed.configureTestingModule({
        imports: [ScheduleEventComponent, DragDropModule],
        providers: [
          provideTranslateService(),
          provideMockStore(),
          { provide: MatDialog, useValue: { open: jasmine.createSpy('open') } },
          {
            provide: TaskService,
            useValue: { setSelectedId: jasmine.createSpy('setSelectedId') },
          },
          {
            provide: CalendarEventActionsService,
            useValue: {
              hasEventUrl: () => false,
              isPluginEvent: () => false,
              canMoveEvent: () => false,
            },
          },
          {
            provide: DateTimeFormatService,
            useValue: { is24HourFormat: () => true, formatTime },
          },
          { provide: DateService, useValue: { todayStr: () => '2026-07-15' } },
        ],
        schemas: [NO_ERRORS_SCHEMA],
      })
        .overrideComponent(ScheduleEventComponent, MENU_STUB_OVERRIDE)
        .compileComponents();

      const f = TestBed.createComponent(ScheduleEventComponent);
      f.componentRef.setInput('event', event);
      f.componentRef.setInput('isDragPreview', isDragPreview);
      f.detectChanges();
      return f;
    };

    const calEventStartingAt = (start: Date, startHours = 14): ScheduleEvent => {
      const evt = makeCalendarScheduleEvent(false);
      return {
        ...evt,
        startHours,
        data: { ...(evt.data as object), start: start.getTime() },
      } as ScheduleEvent;
    };

    it('renders the locale-formatted start before the title', async () => {
      const start = new Date(2026, 6, 15, 14, 5);
      const f = await setup(calEventStartingAt(start));

      expect(formatTime).toHaveBeenCalledWith(start.getTime());
      const titleText = (f.nativeElement as HTMLElement).querySelector('.title-text');
      const first = titleText?.firstElementChild;
      expect(first?.classList.contains('event-time')).toBe(true);
      expect(first?.textContent?.trim()).toBe('14:05');
    });

    it('uses the event start, not the block start, past midnight', async () => {
      // A block continued on the next day starts at 0:00 but the event began
      // at 23:00 the day before.
      const start = new Date(2026, 6, 14, 23, 0);
      const f = await setup(calEventStartingAt(start, 0));

      expect(formatTime).toHaveBeenCalledWith(start.getTime());
      expect(f.componentInstance.calEventStartStr()).toBe('23:00');
    });

    it('leaves the time out of the drag preview, which has its own live badge', async () => {
      const f = await setup(calEventStartingAt(new Date(2026, 6, 15, 9, 0)), true);

      expect(f.componentInstance.calEventStartStr()).toBeNull();
      expect((f.nativeElement as HTMLElement).querySelector('.event-time')).toBeNull();
    });

    it('shows no time on tasks', async () => {
      const f = await setup(makeTaskScheduleEvent());

      expect(f.componentInstance.calEventStartStr()).toBeNull();
      expect((f.nativeElement as HTMLElement).querySelector('.event-time')).toBeNull();
    });
  });
});

// Mirrors schedule-week.component.ts, which sets '[class.is-not-dragging]' on an
// ancestor -- without it the :host-context() guard never matches and every
// cursor below would read 'auto', making the assertions meaningless.
@Component({
  imports: [ScheduleEventComponent],
  template: `<div class="is-not-dragging">
    <schedule-event [event]="event"></schedule-event>
  </div>`,
})
class AffordanceHostComponent {
  event!: ScheduleEvent;
}

describe('ScheduleEventComponent – clickable affordance', () => {
  const CLICKABLE_REPEAT_TYPES = [
    SVEType.RepeatProjection,
    SVEType.RepeatProjectionSplit,
    SVEType.ScheduledRepeatProjection,
    SVEType.RepeatProjectionSplitContinued,
    SVEType.RepeatProjectionSplitContinuedLast,
  ];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AffordanceHostComponent, DragDropModule],
      providers: [
        provideTranslateService(),
        provideMockStore(),
        { provide: MatDialog, useValue: { open: jasmine.createSpy('open') } },
        {
          provide: TaskService,
          useValue: { setSelectedId: jasmine.createSpy('setSelectedId') },
        },
        {
          provide: CalendarEventActionsService,
          useValue: {
            hasEventUrl: () => false,
            isPluginEvent: () => false,
            canMoveEvent: () => false,
          },
        },
        {
          provide: DateTimeFormatService,
          useValue: { is24HourFormat: () => true, formatTime: () => '10:00' },
        },
      ],
      schemas: [NO_ERRORS_SCHEMA],
    })
      .overrideComponent(ScheduleEventComponent, MENU_STUB_OVERRIDE)
      .compileComponents();
  });

  const cursorFor = (type: SVEType): string => {
    const fixture = TestBed.createComponent(AffordanceHostComponent);
    fixture.componentInstance.event = {
      id: 'repeat_cfg_1_2026-07-30_0',
      type,
      style: '',
      startHours: 10,
      timeLeftInHours: 1,
      plannedForDay: '2026-07-30',
      data: { id: 'repeat_cfg_1', title: 'Repeat' },
    } as ScheduleEvent;
    fixture.detectChanges();
    const host = fixture.nativeElement.querySelector('schedule-event') as HTMLElement;
    return getComputedStyle(host).cursor;
  };

  // Every type clickHandler() opens the repeat dialog for must look clickable.
  // The first three already did; the continued pair became clickable in #9314
  // and read 'auto' until the selector list was extended -- so those three
  // double as the positive control proving this assertion can fail.
  it('shows a pointer cursor for every repeat projection the dialog opens for', () => {
    const cursors = CLICKABLE_REPEAT_TYPES.map((type) => [type, cursorFor(type)]);

    expect(cursors).toEqual(CLICKABLE_REPEAT_TYPES.map((type) => [type, 'pointer']));
  });

  // LunchBreak is the one type clickHandler() genuinely ignores -- note that
  // SplitTaskContinued would be a wrong control here, since #9372 made it
  // select its task. Asserted positively: `not.toBe('pointer')` would pass just
  // as happily on '' -- a detached element, or styles that never applied.
  it('leaves the inert lunch break alone', () => {
    expect(cursorFor(SVEType.LunchBreak)).toBe('auto');
  });
  const hostFor = (event: ScheduleEvent): HTMLElement => {
    const fixture = TestBed.createComponent(AffordanceHostComponent);
    fixture.componentInstance.event = event;
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('schedule-event') as HTMLElement;
  };

  const calendarEvent = (timeLeftInHours = 1): ScheduleEvent =>
    ({ ...makeCalendarScheduleEvent(false), timeLeftInHours }) as ScheduleEvent;

  // Dashed and dimmed means "not real yet": only repeat previews, never a
  // calendar event, which is a real commitment.
  it('draws calendar events solid and opaque, repeat previews dashed and dimmed', () => {
    // Read right away: a later createComponent detaches the earlier host,
    // and a live CSSStyleDeclaration then reads ''.
    const look = (host: HTMLElement): string[] => {
      const cs = getComputedStyle(host);
      return [cs.opacity, cs.borderTopStyle];
    };
    const cal = look(hostFor(calendarEvent()));
    const repeat = look(
      hostFor({
        id: 'repeat_cfg_1_2026-07-30_0',
        type: SVEType.RepeatProjection,
        style: '',
        startHours: 10,
        timeLeftInHours: 1,
        plannedForDay: '2026-07-30',
        data: { id: 'repeat_cfg_1', title: 'Repeat' },
      } as ScheduleEvent),
    );

    expect(cal).toEqual(['1', 'solid']);
    expect(repeat).toEqual(['0.7', 'dashed']);
  });

  it('drops the icon of a 15-minute calendar event, keeps it on longer ones', () => {
    const icoDisplay = (host: HTMLElement): string =>
      getComputedStyle(host.querySelector('.ico-wrapper') as HTMLElement).display;

    expect(icoDisplay(hostFor(calendarEvent(0.25)))).toBe('none');
    expect(icoDisplay(hostFor(calendarEvent(1)))).toBe('flex');
  });
});
