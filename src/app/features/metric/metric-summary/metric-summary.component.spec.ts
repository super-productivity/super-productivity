import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { SimpleMetrics } from '../metric.model';
import { MetricSummaryComponent } from './metric-summary.component';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

// The English strings from en.json, so assertions read like the screen.
const EN = {
  F: {
    METRIC: {
      CMP: {
        SUMMARY_BREAKS_PER_DAY: '{{time}} of breaks per day',
        SUMMARY_LEAD:
          '<strong>{{timePerDay}}</strong> per day worked · <strong>{{done}} of {{total}}</strong> tasks done',
        SUMMARY_PER_TASK: '{{time}} per task',
        SUMMARY_TASKS_DONE: '{{done}} of {{total}} tasks done',
        SUMMARY_TRACKED: {
          ONE: '{{time}} on {{count}} day since {{date}}',
          OTHER: '{{time}} on {{count}} days since {{date}}',
        },
      },
    },
    WORKLOG: {
      CMP: {
        NO_TIME_RECORDED:
          'No time recorded yet. Start the timer on a task, or add time to a task manually.',
      },
    },
  },
};

const createMetrics = (overrides: Partial<SimpleMetrics> = {}): SimpleMetrics => ({
  start: '2026-04-13',
  end: '2026-05-06',
  timeSpent: 3269 * MIN, // 54h 29m
  timeEstimate: 61 * HOUR,
  breakTime: 0,
  breakNr: 0,
  nrOfCompletedTasks: 68,
  nrOfAllTasks: 82,
  nrOfSubTasks: 0,
  nrOfMainTasks: 82,
  nrOfParentTasks: 0,
  daysWorked: 18,
  avgTasksPerDay: 4.6,
  avgTimeSpentOnDay: 181 * MIN, // 3h 1m
  avgTimeSpentOnTask: 40 * MIN,
  avgTimeSpentOnTaskIncludingSubTasks: 40 * MIN,
  avgBreakNr: 4.2,
  avgBreakTime: 58 * MIN,
  ...overrides,
});

describe('MetricSummaryComponent', () => {
  let fixture: ComponentFixture<MetricSummaryComponent>;

  const render = (metrics: SimpleMetrics): string => {
    fixture.componentRef.setInput('metrics', metrics);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement)
      .textContent!.replace(/\s+/g, ' ')
      .trim();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [MetricSummaryComponent],
      providers: [
        provideTranslateService(),
        { provide: DateTimeFormatService, useValue: { currentLocale: signal('en-US') } },
      ],
    });
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', EN);
    translate.use('en');
    fixture = TestBed.createComponent(MetricSummaryComponent);
  });

  it('leads with time per day worked and tasks done, the rest below', () => {
    expect(render(createMetrics())).toBe(
      '3h 1m per day worked · 68 of 82 tasks done ' +
        '54h 29m on 18 days since 4/13/26 · 40m per task · 58m of breaks per day',
    );
  });

  it('says "1 day" when only one day was worked', () => {
    expect(render(createMetrics({ daysWorked: 1 }))).toContain('54h 29m on 1 day since');
  });

  it('leaves out breaks when none were taken', () => {
    expect(render(createMetrics({ avgBreakTime: 0 }))).toMatch(/40m per task$/);
  });

  it('leaves out time per task when it is under a minute', () => {
    expect(render(createMetrics({ avgTimeSpentOnTask: 20 * 1000 }))).toMatch(
      /since 4\/13\/26 · 58m of breaks per day$/,
    );
  });

  it('says no time was recorded below one minute, but still counts tasks', () => {
    const text = render(
      createMetrics({ timeSpent: 20 * 1000, nrOfCompletedTasks: 0, nrOfAllTasks: 15 }),
    );

    expect(text).toBe(
      'No time recorded yet. Start the timer on a task, or add time to a task manually. ' +
        '0 of 15 tasks done',
    );
  });

  it('shows only the no-time hint when there are no tasks either', () => {
    expect(render(createMetrics({ timeSpent: 0, nrOfAllTasks: 0 }))).toBe(
      'No time recorded yet. Start the timer on a task, or add time to a task manually.',
    );
  });
});
