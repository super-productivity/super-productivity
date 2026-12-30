import { Component, EventEmitter, Input, Output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { registerLocaleData } from '@angular/common';
import localeSv from '@angular/common/locales/sv';
import { provideTranslateService } from '@ngx-translate/core';
import { provideMockStore } from '@ngrx/store/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ScheduleWeekComponent } from './schedule-week.component';
import { ScheduleEventComponent } from '../schedule-event/schedule-event.component';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { ScheduleEvent } from '../schedule.model';
import { SVEType } from '../schedule.const';
import { CalendarEventActionsService } from '../../calendar-integration/calendar-event-actions.service';

describe('ScheduleWeekComponent', () => {
  let fixture: ComponentFixture<ScheduleWeekComponent>;

  beforeEach(async () => {
    registerLocaleData(localeSv, 'sv');

    await TestBed.configureTestingModule({
      imports: [NoopAnimationsModule, ScheduleWeekComponent],
      providers: [
        provideTranslateService(),
        provideMockStore(),
        {
          provide: DateTimeFormatService,
          useValue: {
            is24HourFormat: signal(true),
            currentLocale: signal('sv'),
            isoTextLocale: signal('en-US'),
          },
        },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: signal(DEFAULT_GLOBAL_CONFIG),
          },
        },
        {
          provide: CalendarEventActionsService,
          useValue: jasmine.createSpyObj<CalendarEventActionsService>(
            'CalendarEventActionsService',
            ['canMoveEvent'],
          ),
        },
      ],
    })
      .overrideComponent(ScheduleWeekComponent, {
        remove: { imports: [ScheduleEventComponent] },
        add: { imports: [ScheduleEventStubComponent] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(ScheduleWeekComponent);
  });

  it('uses the UI language for weekday headers with ISO formatting enabled', () => {
    fixture.componentRef.setInput('daysToShow', ['2026-05-11']);

    expect(fixture.componentInstance.dayHeaderLabels()['2026-05-11']).toEqual({
      num: '11',
      day: 'Mon',
    });
  });

  it('should dedupe visible and hidden beyond-budget tasks in the day badge', () => {
    fixture.componentRef.setInput('daysToShow', ['2026-05-11']);
    fixture.componentRef.setInput('events', [
      createTaskEvent('task-1', '2026-05-11', true),
    ]);
    fixture.componentRef.setInput('beyondBudget', [
      [
        createTaskEvent('task-1', '2026-05-11', true),
        createTaskEvent('task-2', '2026-05-11', true),
      ],
    ]);

    expect(fixture.componentInstance.beyondBudgetStats()[0].count).toBe(2);
  });

  it('should render the hidden beyond-budget task count in the day badge', () => {
    fixture.componentRef.setInput('daysToShow', ['2026-05-11']);
    fixture.componentRef.setInput('events', []);
    fixture.componentRef.setInput('beyondBudget', [
      [
        createTaskEvent('task-1', '2026-05-11', true),
        createTaskEvent('task-2', '2026-05-11', true),
      ],
    ]);

    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('.over-budget-count')?.textContent.trim(),
    ).toBe('2');
  });

  it('should compute deadline badge stats for days with deadline tasks', () => {
    fixture.componentRef.setInput('daysToShow', ['2026-05-11', '2026-05-12']);
    fixture.componentRef.setInput('deadlineTasksByDay', {
      ['2026-05-11']: [
        { id: 'task-1', title: 'Deadline 1' },
        { id: 'task-2', title: 'Deadline 2' },
      ],
      ['2026-05-12']: [{ id: 'task-3', title: 'Deadline 3' }],
    });

    expect(fixture.componentInstance.deadlineStats()[0].count).toBe(2);
    expect(fixture.componentInstance.deadlineStats()[1].count).toBe(1);
  });

  it('should render the deadline badge with flag icon for days with deadlines', () => {
    fixture.componentRef.setInput('daysToShow', ['2026-05-11']);
    fixture.componentRef.setInput('deadlineTasksByDay', {
      ['2026-05-11']: [{ id: 'task-1', title: 'Important deadline' }],
    });

    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.deadline-badge')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('.deadline-icon')).toBeTruthy();
  });

  it('should render the deadline count as part of the badge', () => {
    fixture.componentRef.setInput('daysToShow', ['2026-05-11']);
    fixture.componentRef.setInput('deadlineTasksByDay', {
      ['2026-05-11']: [
        { id: 'task-1', title: 'Deadline 1' },
        { id: 'task-2', title: 'Deadline 2' },
      ],
    });

    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('.deadline-count')?.textContent.trim(),
    ).toBe('2');
  });

  it('should keep the element of a task that starts a minute later', () => {
    const task = createTaskEvent('task-1', '2026-05-11', false);
    fixture.componentRef.setInput('daysToShow', ['2026-05-11']);
    fixture.componentRef.setInput('events', [task]);
    fixture.detectChanges();
    const el = fixture.nativeElement.querySelector('schedule-event');
    expect(el).toBeTruthy();

    // eslint-disable-next-line no-mixed-operators
    const aMinuteLater = task.startHours + 1 / 60;
    fixture.componentRef.setInput('events', [{ ...task, startHours: aMinuteLater }]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('schedule-event')).toBe(el);
  });

  it('should tell apart blocks that share an id and a day by their start', () => {
    const { trackEventKey } = fixture.componentInstance;
    const base = createTaskEvent('cfg_2026-05-11', '2026-05-11', false);
    const events: ScheduleEvent[] = [
      // Last night's repeat ends in the morning, tonight's starts.
      { ...base, type: SVEType.RepeatProjectionSplitContinuedLast, startHours: 0 },
      { ...base, type: SVEType.ScheduledRepeatProjection, startHours: 23 },
      // What is left of yesterday's repeat and today's, both split on this day.
      { ...base, type: SVEType.RepeatProjectionSplitContinued, startHours: 13 },
      { ...base, type: SVEType.RepeatProjectionSplitContinuedLast, startHours: 16 },
      // A calendar event twice a day.
      { ...base, type: SVEType.CalendarEvent, startHours: 9 },
      { ...base, type: SVEType.CalendarEvent, startHours: 15 },
    ];

    expect(new Set(events.map(trackEventKey)).size).toBe(events.length);
  });

  it("keeps today's current-time line and column segments in the grid just after midnight", () => {
    fixture.componentRef.setInput('daysToShow', ['2026-06-15']);
    fixture.componentRef.setInput('todayDateStr', '2026-06-15');
    // Between 00:00 and 00:02 the rounded current time is row 0.
    fixture.componentRef.setInput('currentTimeRow', 0);

    fixture.detectChanges();

    // An invalid grid-row is dropped, and the line would be drawn below 24:00.
    const el: HTMLElement = fixture.nativeElement;
    const line = el.querySelector<HTMLElement>('.current-time')!;
    expect(line.style.gridRowStart).toBe('1');
    const top = el.querySelector<HTMLElement>('.col:not(.end-of-day)')!;
    expect(top.style.gridRowStart).toBe('1');
    expect(top.style.gridRowEnd).toBe('span 1');
    const endOfDay = el.querySelector<HTMLElement>('.col.end-of-day')!;
    expect(endOfDay.style.gridRowStart).toBe('2');
    expect(endOfDay.style.gridRowEnd).toBe('-1');
  });
});

@Component({
  selector: 'schedule-event',
  standalone: true,
  template: '',
})
class ScheduleEventStubComponent {
  @Input() event?: ScheduleEvent;
  @Input() isDragPreview?: boolean;
  @Input() cdkDragData?: ScheduleEvent;
  @Input() cdkDragDisabled?: boolean;
  @Input() cdkDragStartDelay?: number;
  @Output() cdkDragMoved = new EventEmitter<unknown>();
  @Output() cdkDragStarted = new EventEmitter<unknown>();
  @Output() cdkDragReleased = new EventEmitter<unknown>();
}

const createTaskEvent = (
  id: string,
  plannedForDay: string,
  isBeyondBudget: boolean,
): ScheduleEvent => ({
  id,
  type: SVEType.TaskPlannedForDay,
  style: '',
  startHours: 10,
  timeLeftInHours: 1,
  data: {
    id,
  } as ScheduleEvent['data'],
  plannedForDay,
  isBeyondBudget,
});
