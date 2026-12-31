import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { provideMockStore } from '@ngrx/store/testing';
import { TranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import { ScheduledListPageComponent } from './scheduled-list-page.component';
import { TaskRepeatCfgService } from '../../features/task-repeat-cfg/task-repeat-cfg.service';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { DateService } from '../../core/date/date.service';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../features/task-repeat-cfg/task-repeat-cfg.model';

describe('ScheduledListPageComponent pauseAll (#4865)', () => {
  const TODAY = '2026-06-15';
  let repeatCfgService: jasmine.SpyObj<TaskRepeatCfgService>;
  let dialogResult: string | undefined;

  const cfg = (id: string, overrides: Partial<TaskRepeatCfg> = {}): TaskRepeatCfg => ({
    ...DEFAULT_TASK_REPEAT_CFG,
    id,
    title: id,
    ...overrides,
  });

  const create = (): ScheduledListPageComponent =>
    TestBed.runInInjectionContext(() => new ScheduledListPageComponent());

  beforeEach(() => {
    repeatCfgService = jasmine.createSpyObj<TaskRepeatCfgService>(
      'TaskRepeatCfgService',
      ['updateTaskRepeatCfg'],
    );
    dialogResult = '2026-06-29';
    TestBed.configureTestingModule({
      providers: [
        provideMockStore(),
        { provide: TaskRepeatCfgService, useValue: repeatCfgService },
        {
          provide: MatDialog,
          useValue: { open: () => ({ afterClosed: () => of(dialogResult) }) },
        },
        { provide: TranslateService, useValue: {} },
        { provide: DateTimeFormatService, useValue: {} },
        { provide: DateService, useValue: { todayStr: (): string => TODAY } },
      ],
    });
  });

  it('pauses each running series in its own update', () => {
    create().pauseAll([cfg('a'), cfg('b')]);

    expect(repeatCfgService.updateTaskRepeatCfg.calls.allArgs()).toEqual([
      ['a', { isPaused: true, resumeOnDay: '2026-06-29' }],
      ['b', { isPaused: true, resumeOnDay: '2026-06-29' }],
    ]);
  });

  it('leaves paused and ended series alone', () => {
    create().pauseAll([
      cfg('paused', { isPaused: true }),
      cfg('pausedUntil', { isPaused: true, resumeOnDay: '2026-06-20' }),
      cfg('ended', { repeatUntilDay: '2026-06-14' }),
      cfg('endsToday', { repeatUntilDay: TODAY }),
      cfg('resumed', { isPaused: true, resumeOnDay: TODAY }),
    ]);

    expect(repeatCfgService.updateTaskRepeatCfg.calls.allArgs().map((a) => a[0])).toEqual(
      ['endsToday', 'resumed'],
    );
  });

  it('does nothing when the dialog is cancelled', () => {
    dialogResult = undefined;

    create().pauseAll([cfg('a')]);

    expect(repeatCfgService.updateTaskRepeatCfg).not.toHaveBeenCalled();
  });
});

describe('ScheduledListPageComponent getTooltipText', () => {
  // The app's today; the wall clock below is in 2027 to prove it isn't used.
  const LOGICAL_TODAY = new Date(2026, 11, 30, 22, 0);

  const cfg = (overrides: Partial<TaskRepeatCfg>): TaskRepeatCfg => ({
    ...DEFAULT_TASK_REPEAT_CFG,
    id: 'a',
    title: 'a',
    ...overrides,
  });

  const create = ({ locale = 'en-US', monthDayLocale = locale } = {}): {
    component: ScheduledListPageComponent;
    setNext: (date: Date | null) => void;
  } => {
    TestBed.configureTestingModule({
      providers: [
        provideMockStore(),
        { provide: TaskRepeatCfgService, useValue: {} },
        { provide: MatDialog, useValue: {} },
        {
          provide: TranslateService,
          useValue: {
            instant: (key: string, params?: { date: string }): string =>
              params ? `${key} ${params.date}` : key,
          },
        },
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: (): string => locale,
            monthDayLocale: (): string => monthDayLocale,
          },
        },
        {
          provide: DateService,
          useValue: {
            todayStr: (): string => '2026-12-30',
            getLogicalTodayDate: (): Date => LOGICAL_TODAY,
          },
        },
      ],
    });
    const component = TestBed.runInInjectionContext(
      () => new ScheduledListPageComponent(),
    );
    return {
      component,
      setNext: (date) =>
        spyOn(component, 'getNextOccurrence').and.returnValue(date?.getTime() ?? null),
    };
  };

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(2027, 0, 1, 2, 0));
  });

  afterEach(() => jasmine.clock().uninstall());

  it('omits the year of next and last days in the current logical year', () => {
    const { component, setNext } = create();
    setNext(new Date(2026, 11, 31, 12));
    expect(component.getTooltipText(cfg({ lastTaskCreationDay: '2026-12-24' }))).toBe(
      'SCHEDULE.NEXT 12/31, SCHEDULE.LAST 12/24',
    );
  });

  it('shows the year of next and last days outside of it', () => {
    const { component, setNext } = create();
    setNext(new Date(2027, 0, 5, 12));
    expect(component.getTooltipText(cfg({ lastTaskCreationDay: '2025-12-30' }))).toBe(
      'SCHEDULE.NEXT 1/5/27, SCHEDULE.LAST 12/30/25',
    );
  });

  it('shows the year of a resume day only outside the current year', () => {
    const { component } = create();
    const tooltip = (resumeOnDay: string): string =>
      component.getTooltipText(cfg({ isPaused: true, resumeOnDay }));
    expect(tooltip('2026-12-31')).toBe('F.TASK_REPEAT.RESUMES_ON 12/31');
    expect(tooltip('2027-01-05')).toBe('F.TASK_REPEAT.RESUMES_ON 1/5/27');
  });

  it("keeps ISO's own format with a year and month-first without one", () => {
    // 'sv' stands for the ISO 8601 option
    const { component, setNext } = create({ locale: 'sv', monthDayLocale: 'en-US' });
    setNext(new Date(2027, 0, 5, 12));
    expect(component.getTooltipText(cfg({ lastTaskCreationDay: '2026-12-24' }))).toBe(
      'SCHEDULE.NEXT 2027-01-05, SCHEDULE.LAST 12/24',
    );
  });
});
