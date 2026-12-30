import { KeyValue } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MatDialog } from '@angular/material/dialog';
import { provideNativeDateAdapter } from '@angular/material/core';
import { provideTranslateService } from '@ngx-translate/core';
import { provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';
import { WorklogDay, WorklogWeek } from '../worklog.model';
import { sortWorklogDays, WorklogWeekComponent } from './worklog-week.component';
import { WorklogService } from '../worklog.service';
import { SimpleCounterService } from '../../simple-counter/simple-counter.service';
import { TaskArchiveOrchestratorService } from '../../tasks/task-archive-orchestrator.service';
import { DateService } from '../../../core/date/date.service';
import { MetricService } from '../../metric/metric.service';
import { selectLocalizationConfig } from '../../config/store/global-config.reducer';
import { LocalizationConfig } from '../../config/global-config.model';
import { DateTimeLocales } from '../../../core/locale.constants';

const toKeyValue = (dateStr: string): KeyValue<string, WorklogDay> => ({
  key: String(Number(dateStr.slice(-2))),
  value: {
    dateStr,
  } as WorklogDay,
});

describe('sortWorklogDays()', () => {
  it('sorts single-digit and double-digit days chronologically', () => {
    expect(
      sortWorklogDays(toKeyValue('2026-08-09'), toKeyValue('2026-08-10')),
    ).toBeLessThan(0);
  });

  it('sorts merged days chronologically across month boundaries', () => {
    expect(
      sortWorklogDays(toKeyValue('2026-07-31'), toKeyValue('2026-08-01')),
    ).toBeLessThan(0);
  });

  it('sorts merged days chronologically across year boundaries', () => {
    expect(
      sortWorklogDays(toKeyValue('2026-12-31'), toKeyValue('2027-01-01')),
    ).toBeLessThan(0);
  });
});

describe('WorklogWeekComponent', () => {
  let fixture: ComponentFixture<WorklogWeekComponent>;

  beforeEach(async () => {
    const dayNr = 2;
    const week = {
      ent: {
        [dayNr]: {
          dateStr: '2025-01-02',
          dayStr: 'Thu',
          timeSpent: 60000,
          logEntries: [],
          workStart: new Date(2025, 0, 2, 13, 5).getTime(),
          workEnd: new Date(2025, 0, 2, 17, 30).getTime(),
        },
      },
    } as unknown as WorklogWeek;

    await TestBed.configureTestingModule({
      imports: [WorklogWeekComponent],
      providers: [
        provideTranslateService(),
        provideMockStore({
          selectors: [
            {
              selector: selectLocalizationConfig,
              value: { dateTimeLocale: DateTimeLocales.en_us } as LocalizationConfig,
            },
          ],
        }),
        provideNoopAnimations(),
        provideNativeDateAdapter(),
        { provide: WorklogService, useValue: { currentWeek$: of(week) } },
        { provide: SimpleCounterService, useValue: { enabledSimpleCounters$: of([]) } },
        { provide: MatDialog, useValue: {} },
        { provide: TaskArchiveOrchestratorService, useValue: {} },
        { provide: DateService, useValue: {} },
        {
          provide: MetricService,
          useValue: { getFocusSummaryForDay: () => undefined },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(WorklogWeekComponent);
    fixture.detectChanges();
  });

  it('shows work start and end in the 12/24-hour format of the dateTimeLocale setting (#5803)', () => {
    const workRange = fixture.debugElement
      .query(By.css('.icon-indicator-bar em'))
      .nativeElement.textContent.replace(/\s+/g, ' ')
      .trim();
    expect(workRange).toBe('1:05 PM - 5:30 PM');
  });

  it('shows the day total in hours and minutes, like the task rows', () => {
    const total = fixture.debugElement
      .query(By.css('.icon-indicator-bar strong'))
      .nativeElement.textContent.trim();
    expect(total).toBe('∑ 1m');
  });
});
