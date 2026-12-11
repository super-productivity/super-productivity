import { ChangeDetectorRef, signal } from '@angular/core';
import {
  ComponentFixture,
  fakeAsync,
  flushMicrotasks,
  TestBed,
} from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { By } from '@angular/platform-browser';
import { MatDialog } from '@angular/material/dialog';

import { provideTranslateService } from '@ngx-translate/core';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';

import { Worklog } from '../worklog/worklog.model';
import { HistoryComponent } from './history.component';
import { WorklogService } from '../worklog/worklog.service';
import { WorkContextService } from '../work-context/work-context.service';
import { SimpleCounterService } from '../simple-counter/simple-counter.service';
import { TaskArchiveService } from '../archive/task-archive.service';
import { TaskService } from '../tasks/task.service';
import { Task } from '../tasks/task.model';
import { selectTaskEntities } from '../tasks/store/task.selectors';
import { selectAllProjectColorsAndTitles } from '../project/store/project.selectors';
import { mapArchiveToWorklog } from '../worklog/util/map-archive-to-worklog';
import { DateService } from '../../core/date/date.service';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { DialogWorklogExportComponent } from '../worklog/dialog-worklog-export/dialog-worklog-export.component';
import { selectLocalizationConfig } from '../config/store/global-config.reducer';
import { LocalizationConfig } from '../config/global-config.model';
import { DateTimeLocales } from '../../core/locale.constants';

describe('HistoryComponent', () => {
  let fixture: ComponentFixture<HistoryComponent>;
  let matDialogSpy: jasmine.SpyObj<MatDialog>;
  let routerSpy: jasmine.SpyObj<Router>;
  let taskArchiveServiceSpy: jasmine.SpyObj<TaskArchiveService>;
  let dateServiceSpy: jasmine.SpyObj<DateService>;
  let store: Store;

  const worklogData$ = new BehaviorSubject({
    worklog: {} as Worklog,
    totalTimeSpent: 0,
  });
  const queryParams$ = new BehaviorSubject<Record<string, string>>({});

  const createTaskForDate = (
    dateStr: string,
    timeSpent = 60000,
    isDone = false,
    title = dateStr,
  ): Task =>
    ({
      attachments: [],
      created: new Date(dateStr).getTime(),
      id: title,
      isDone,
      projectId: 'project',
      subTaskIds: [],
      tagIds: [],
      timeEstimate: 0,
      timeSpent,
      timeSpentOnDay: { [dateStr]: timeSpent },
      title,
    }) as unknown as Task;

  beforeEach(async () => {
    const activatedRouteSpy: Pick<ActivatedRoute, 'queryParams' | 'snapshot'> = {
      queryParams: queryParams$.asObservable(),
      snapshot: {
        data: {},
        queryParams: {},
      } as unknown as ActivatedRoute['snapshot'],
    };
    const worklogServiceSpy = jasmine.createSpyObj<WorklogService>('WorklogService', [], {
      worklogData$,
    });
    matDialogSpy = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);
    routerSpy = jasmine.createSpyObj<Router>('Router', ['navigate']);
    taskArchiveServiceSpy = jasmine.createSpyObj<TaskArchiveService>(
      'TaskArchiveService',
      ['load'],
    );
    dateServiceSpy = jasmine.createSpyObj<DateService>('DateService', [
      'todayStr',
      'getStartOfNextDayDiffMs',
    ]);
    dateServiceSpy.todayStr.and.returnValue('2026-01-05');
    dateServiceSpy.getStartOfNextDayDiffMs.and.returnValue(0);
    worklogData$.next({
      worklog: {} as Worklog,
      totalTimeSpent: 0,
    });
    queryParams$.next({});

    await TestBed.configureTestingModule({
      imports: [HistoryComponent],
      providers: [
        provideTranslateService(),
        provideMockStore({
          selectors: [
            { selector: selectTaskEntities, value: {} },
            {
              selector: selectAllProjectColorsAndTitles,
              value: [],
            },
          ],
        }),
        provideMockActions(of()),
        provideNoopAnimations(),
        { provide: ActivatedRoute, useValue: activatedRouteSpy },
        { provide: MatDialog, useValue: matDialogSpy },
        { provide: Router, useValue: routerSpy },
        { provide: TaskArchiveService, useValue: taskArchiveServiceSpy },
        { provide: TaskService, useValue: {} },
        { provide: DateService, useValue: dateServiceSpy },
        {
          provide: GlobalTrackingIntervalService,
          useValue: { todayDateStr: signal('2026-01-05') },
        },
        { provide: WorkContextService, useValue: {} },
        { provide: SimpleCounterService, useValue: { enabledSimpleCounters$: of([]) } },
        { provide: WorklogService, useValue: worklogServiceSpy },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(HistoryComponent);
    store = TestBed.inject(Store);
    spyOn(store, 'dispatch');
    fixture.detectChanges();
  });

  it('arranges month data in reverse chronological order from top to bottom', () => {
    const tasks = [
      createTaskForDate('2025-01-01'),
      createTaskForDate('2025-02-01'),
      createTaskForDate('2025-03-01'),
      createTaskForDate('2025-10-01'),
      createTaskForDate('2025-11-01'),
      createTaskForDate('2025-12-01'),
    ];

    worklogData$.next(
      mapArchiveToWorklog(
        {
          ids: tasks.map((task) => task.id),
          entities: tasks.reduce(
            (entities, task) => ({ ...entities, [task.id]: task }),
            {},
          ),
        },
        [],
        { workStart: {}, workEnd: {} },
        1,
        'en-US',
      ),
    );
    fixture.detectChanges();

    const monthTitles = fixture.debugElement
      .queryAll(By.css('.month-label'))
      .map((de) => de.nativeElement.textContent.trim());

    expect(monthTitles).toEqual([
      'December',
      'November',
      'October',
      'March',
      'February',
      'January',
    ]);
  });

  it('lists the days of a week newest first, each labelled with its date', () => {
    const tasks = [
      createTaskForDate('2025-01-01'),
      createTaskForDate('2025-01-02'),
      createTaskForDate('2025-01-03'),
    ];

    worklogData$.next(
      mapArchiveToWorklog(
        {
          ids: tasks.map((task) => task.id),
          entities: tasks.reduce(
            (entities, task) => ({ ...entities, [task.id]: task }),
            {},
          ),
        },
        [],
        { workStart: {}, workEnd: {} },
        1,
        'en-US',
      ),
    );
    fixture.detectChanges();

    // Expand the month (January 2025 is not the current month, so it's collapsed by default)
    fixture.componentInstance.toggleMonth('2025', '1');
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();

    const dayLabels = fixture.debugElement
      .queryAll(By.css('.week-row .day-date'))
      .map((de) => de.nativeElement.textContent.trim());

    expect(dayLabels).toEqual(['Fri, Jan 3', 'Thu, Jan 2', 'Wed, Jan 1']);
  });

  it('shows work start and end in the 12/24-hour format of the dateTimeLocale setting (#5803)', () => {
    const mockStore = TestBed.inject(MockStore);
    mockStore.overrideSelector(selectLocalizationConfig, {
      dateTimeLocale: DateTimeLocales.en_us,
    } as LocalizationConfig);
    mockStore.refreshState();

    const dateStr = '2025-01-02';
    const tasks = [createTaskForDate(dateStr)];
    worklogData$.next(
      mapArchiveToWorklog(
        {
          ids: tasks.map((task) => task.id),
          entities: tasks.reduce(
            (entities, task) => ({ ...entities, [task.id]: task }),
            {},
          ),
        },
        [],
        {
          workStart: { [dateStr]: new Date(2025, 0, 2, 13, 5).getTime() },
          workEnd: { [dateStr]: new Date(2025, 0, 2, 17, 30).getTime() },
        },
        1,
        'en-US',
      ),
    );
    fixture.componentInstance.toggleMonth('2025', '1');
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    fixture.detectChanges();

    const workRange = fixture.debugElement
      .query(By.css('.day-toggle .work-range'))
      .nativeElement.textContent.replace(/\s+/g, ' ')
      .trim();
    expect(workRange).toBe('1:05 PM – 5:30 PM');
  });

  it('exports the complete worklog date range', () => {
    const tasks = [createTaskForDate('2024-03-02'), createTaskForDate('2026-08-14')];
    worklogData$.next(
      mapArchiveToWorklog(
        {
          ids: tasks.map((task) => task.id),
          entities: tasks.reduce(
            (entities, task) => ({ ...entities, [task.id]: task }),
            {},
          ),
        },
        [],
        { workStart: {}, workEnd: {} },
        1,
        'en-US',
      ),
    );
    fixture.detectChanges();

    fixture.componentInstance.exportAllData();

    expect(matDialogSpy.open).toHaveBeenCalledWith(
      DialogWorklogExportComponent,
      jasmine.objectContaining({
        data: {
          rangeStart: new Date(2024, 2, 2),
          rangeEnd: new Date(2026, 7, 14),
        },
      }),
    );
  });

  const showTasks = (tasks: Task[]): void => {
    worklogData$.next(
      mapArchiveToWorklog(
        {
          ids: tasks.map((task) => task.id),
          entities: tasks.reduce(
            (entities, task) => ({ ...entities, [task.id]: task }),
            {},
          ),
        },
        [],
        { workStart: {}, workEnd: {} },
        1,
        'en-US',
      ),
    );
    fixture.detectChanges();
  };

  it('explains how time gets recorded instead of empty totals', () => {
    const el: HTMLElement = fixture.nativeElement;

    expect(el.textContent).toContain('F.WORKLOG.CMP.NO_TIME_RECORDED');
    expect(el.querySelector('.total-time')).toBeNull();
    expect(el.querySelector('.level-meta')).toBeNull();
  });

  it('keeps listing days without tracked time but hides empty totals and exports', () => {
    showTasks([
      {
        ...createTaskForDate('2026-01-05'),
        isDone: true,
        timeSpent: 0,
        timeSpentOnDay: {},
      } as Task,
    ]);
    const el: HTMLElement = fixture.nativeElement;

    expect(el.textContent).toContain('F.WORKLOG.CMP.NO_TIME_RECORDED');
    expect(el.querySelector('.year-title')?.textContent?.trim()).toBe('2026');
    expect(el.querySelector('.week-header')).not.toBeNull();
    expect(el.querySelector('.total-time')).toBeNull();
    expect(el.querySelector('.year > .level-header .level-meta')).toBeNull();
    expect(el.querySelector('.month-title .level-meta')).toBeNull();
    // the week keeps its date range, just without a time
    expect(
      el
        .querySelector('.week-header .level-meta')
        ?.textContent?.replace(/\s+/g, ' ')
        .trim(),
    ).toBe('Jan 5 – 11');
    // exports hold only tracked time, so they would open an empty table
    expect(el.querySelector('[aria-label^="F.WORKLOG.CMP.EXPORT_DATA"]')).toBeNull();
    // no lone "-" where the day's time would be
    expect(el.querySelector('.day-worked')?.textContent?.trim()).toBe('');
  });

  it('shows days worked and time on year and month rows once time is tracked', () => {
    showTasks([createTaskForDate('2026-01-05')]);
    const el: HTMLElement = fixture.nativeElement;

    const yearMeta = el.querySelector('.year > .level-header .level-meta');
    expect(yearMeta?.textContent).toContain('F.WORKLOG.CMP.DAYS_WORKED_ONE');
    expect(yearMeta?.textContent).toContain('1m');
    const monthMeta = el.querySelector('.month-title .level-meta');
    expect(monthMeta?.textContent).toContain('F.WORKLOG.CMP.DAYS_WORKED_ONE');
    expect(monthMeta?.textContent).toContain('1m');
    expect(el.textContent).not.toContain('F.WORKLOG.CMP.NO_TIME_RECORDED');
  });

  it('uses the plural days-worked label for more than one day', () => {
    showTasks([createTaskForDate('2026-01-02'), createTaskForDate('2026-01-05')]);
    const el: HTMLElement = fixture.nativeElement;

    expect(el.querySelector('.year > .level-header .level-meta')?.textContent).toContain(
      'F.WORKLOG.CMP.DAYS_WORKED_NR',
    );
  });

  it('shows the all-time total only when there are several years', () => {
    showTasks([createTaskForDate('2026-01-05')]);
    expect(fixture.nativeElement.querySelector('.total-time')).toBeNull();

    showTasks([createTaskForDate('2025-03-02'), createTaskForDate('2026-01-05')]);
    expect(fixture.nativeElement.querySelector('.total-time')?.textContent).toContain(
      '2m',
    );
  });

  it('exports a whole year from its year row', () => {
    showTasks([createTaskForDate('2025-03-02')]);

    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('.year > .level-header button')?.click();

    expect(matDialogSpy.open).toHaveBeenCalledWith(
      DialogWorklogExportComponent,
      jasmine.objectContaining({
        data: {
          rangeStart: new Date(2025, 0, 1),
          rangeEnd: new Date(2025, 11, 31, 23, 59, 59),
        },
      }),
    );
  });

  it('lists the weeks of a month newest first, each with its date range', () => {
    showTasks([createTaskForDate('2026-01-02'), createTaskForDate('2026-01-05')]);

    const ranges = fixture.debugElement
      .queryAll(By.css('.week-header .level-meta'))
      .map((de) =>
        de.nativeElement.textContent
          .replace(/[\u2009\u202f\u00a0]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim(),
      );
    // a week crossing New Year names both years
    expect(ranges).toEqual(['Jan 5 – 11 · 1m', 'Dec 29, 2025 – Jan 4, 2026 · 1m']);
  });

  it('marks today and counts the tasks of each day', () => {
    showTasks([
      createTaskForDate('2026-01-02'),
      createTaskForDate('2026-01-05', 60000, false, 'a'),
      createTaskForDate('2026-01-05', 60000, false, 'b'),
    ]);

    const rows = fixture.debugElement.queryAll(By.css('.week-row')).map((de) => ({
      date: de
        .query(By.css('.day-date'))
        .nativeElement.textContent.replace(/\s+/g, ' ')
        .trim(),
      tasks: de.query(By.css('.day-tasks')).nativeElement.textContent.trim(),
    }));
    expect(rows).toEqual([
      { date: 'Mon, Jan 5 G.TODAY', tasks: 'F.WORKLOG.CMP.TASKS_NR' },
      { date: 'Fri, Jan 2', tasks: 'F.WORKLOG.CMP.TASKS_ONE' },
    ]);
  });

  it('names the period on each icon-only export button', () => {
    showTasks([createTaskForDate('2026-01-05')]);

    const labels = fixture.debugElement
      .queryAll(By.css('[aria-label^="F.WORKLOG.CMP.EXPORT_DATA"]'))
      .map((de) => de.nativeElement.getAttribute('aria-label'));
    expect(labels).toEqual([
      'F.WORKLOG.CMP.EXPORT_DATA: 2026',
      'F.WORKLOG.CMP.EXPORT_DATA: January 2026',
      'F.WORKLOG.CMP.EXPORT_DATA: F.WORKLOG.CMP.WEEK_NR',
    ]);
  });

  it('shows the time of a day and of its tasks in hours and minutes', () => {
    showTasks([createTaskForDate('2026-01-05', 5_400_000)]);
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('.day-toggle')?.click();
    fixture.detectChanges();

    expect(el.querySelector('.day-worked')?.textContent?.trim()).toBe('1h 30m');
    expect(
      el
        .querySelector('.task-summary-table td.worked .value-wrapper')
        ?.textContent?.trim(),
    ).toBe('1h 30m');
  });

  it('does not open an export for an empty worklog', () => {
    fixture.componentInstance.exportAllData();

    expect(matDialogSpy.open).not.toHaveBeenCalled();
  });

  it('explicitly restores the archived hierarchy to Today once', fakeAsync(() => {
    const subTask1 = {
      ...createTaskForDate('2026-01-05', 60000, true, 'subtask1'),
      parentId: 'parent',
      dueDay: '2025-12-30',
      dueWithTime: new Date('2025-12-30T10:00:00Z').getTime(),
      remindAt: new Date('2025-12-30T09:55:00Z').getTime(),
    };
    const subTask2 = {
      ...createTaskForDate('2026-01-05', 60000, true, 'subtask2'),
      parentId: 'parent',
    };
    const parent = {
      ...createTaskForDate('2026-01-05', 60000, true, 'parent'),
      dueWithTime: new Date('2025-12-30T12:00:00Z').getTime(),
      remindAt: new Date('2025-12-30T12:00:00Z').getTime(),
      subTaskIds: [subTask1.id, subTask2.id],
    };
    matDialogSpy.open.and.returnValue({
      afterClosed: () => of(true),
    } as ReturnType<MatDialog['open']>);
    taskArchiveServiceSpy.load.and.resolveTo({
      ids: [parent.id, subTask1.id, subTask2.id],
      entities: {
        [parent.id]: parent,
        [subTask1.id]: subTask1,
        [subTask2.id]: subTask2,
      },
    });

    fixture.componentInstance.restoreTask(parent);
    flushMicrotasks();

    expect(store.dispatch).toHaveBeenCalledTimes(1);
    const action = (store.dispatch as jasmine.Spy).calls.mostRecent()
      .args[0] as ReturnType<typeof TaskSharedActions.restoreTask>;
    expect(action.task).toEqual({
      ...parent,
      dueDay: '2026-01-05',
      dueWithTime: undefined,
      remindAt: undefined,
    });
    expect(action.subTasks).toEqual([
      {
        ...subTask1,
        dueDay: undefined,
        dueWithTime: undefined,
        remindAt: undefined,
      },
      {
        ...subTask2,
        dueDay: undefined,
        dueWithTime: undefined,
        remindAt: undefined,
      },
    ]);
    expect(action.restoreToToday).toEqual({
      today: '2026-01-05',
      startOfNextDayDiffMs: 0,
    });
    expect(routerSpy.navigate).toHaveBeenCalledOnceWith(['/active/tasks']);
  }));

  it('captures the logical Today after the archive load finishes', fakeAsync(() => {
    const subTask = {
      ...createTaskForDate('2026-01-05', 60000, true, 'subtask'),
      parentId: 'parent',
    };
    const parent = {
      ...createTaskForDate('2026-01-05', 60000, true, 'parent'),
      subTaskIds: [subTask.id],
    };
    let resolveArchiveLoad!: (
      archive: Awaited<ReturnType<TaskArchiveService['load']>>,
    ) => void;
    taskArchiveServiceSpy.load.and.returnValue(
      new Promise((resolve) => {
        resolveArchiveLoad = resolve;
      }),
    );
    matDialogSpy.open.and.returnValue({
      afterClosed: () => of(true),
    } as ReturnType<MatDialog['open']>);

    fixture.componentInstance.restoreTask(parent);
    flushMicrotasks();

    dateServiceSpy.todayStr.and.returnValue('2026-01-06');
    dateServiceSpy.getStartOfNextDayDiffMs.and.returnValue(60 * 60 * 1000);
    resolveArchiveLoad({
      ids: [parent.id, subTask.id],
      entities: {
        [parent.id]: parent,
        [subTask.id]: subTask,
      },
    });
    flushMicrotasks();

    const action = (store.dispatch as jasmine.Spy).calls.mostRecent()
      .args[0] as ReturnType<typeof TaskSharedActions.restoreTask>;
    expect(action.restoreToToday).toEqual({
      today: '2026-01-06',
      startOfNextDayDiffMs: 60 * 60 * 1000,
    });
  }));

  describe('week crossing a month boundary (#9950)', () => {
    // Mon 2026-08-31 – Sun 2026-09-06 is listed under August and September
    const setCrossMonthWorklog = (): void => {
      const tasks = [createTaskForDate('2026-08-31'), createTaskForDate('2026-09-01')];
      worklogData$.next(
        mapArchiveToWorklog(
          {
            ids: tasks.map((task) => task.id),
            entities: tasks.reduce(
              (entities, task) => ({ ...entities, [task.id]: task }),
              {},
            ),
          },
          [],
          { workStart: {}, workEnd: {} },
          1,
          'en-US',
        ),
      );
    };
    const renderedDayLabels = (): string[] => {
      fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
      fixture.detectChanges();
      return fixture.debugElement
        .queryAll(By.css('.week-row .day-date'))
        .map((de) => de.nativeElement.textContent.replace(/\s+/g, ' ').trim());
    };
    const otherMonthDayLabels = (): string[] =>
      fixture.debugElement
        .queryAll(By.css('.week-row.isOtherMonth .day-date'))
        .map((de) => de.nativeElement.textContent.replace(/\s+/g, ' ').trim());

    it('lists the whole week under both months, marking days of the other month', () => {
      setCrossMonthWorklog();
      fixture.componentInstance.toggleMonth('2026', '9');

      expect(renderedDayLabels()).toEqual(['Tue, Sep 1', 'Mon, Aug 31']);
      expect(otherMonthDayLabels()).toEqual(['Mon, Aug 31']);

      fixture.componentInstance.toggleMonth('2026', '8');

      expect(renderedDayLabels()).toEqual([
        'Tue, Sep 1',
        'Mon, Aug 31',
        'Tue, Sep 1',
        'Mon, Aug 31',
      ]);
      // September lists August 31 as the other month's day, August lists September 1
      expect(otherMonthDayLabels()).toEqual(['Mon, Aug 31', 'Tue, Sep 1']);
    });

    it('keeps element ids unique when a day is expanded under both months', () => {
      setCrossMonthWorklog();
      fixture.componentInstance.toggleMonth('2026', '8');
      fixture.componentInstance.toggleMonth('2026', '9');
      fixture.componentInstance.toggleDay('2026-08-31');
      renderedDayLabels();

      const ids = fixture.debugElement
        .queryAll(By.css('[id^="history-day-"]'))
        .map((de) => de.nativeElement.id);
      expect(ids.length).toBe(2);
      expect(new Set(ids).size).toBe(2);
    });

    it('expands the logical current month by default', () => {
      dateServiceSpy.todayStr.and.returnValue('2026-09-01');
      fixture = TestBed.createComponent(HistoryComponent);
      setCrossMonthWorklog();

      expect(renderedDayLabels()).toEqual(['Tue, Sep 1', 'Mon, Aug 31']);
    });
  });
});
