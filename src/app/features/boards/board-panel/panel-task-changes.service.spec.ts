import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { TranslateService, TranslateStore } from '@ngx-translate/core';
import { of } from 'rxjs';
import { DateService } from '../../../core/date/date.service';
import { SnackService } from '../../../core/snack/snack.service';
import { LocaleDatePipe } from '../../../ui/pipes/locale-date.pipe';
import { GlobalConfigService } from '../../config/global-config.service';
import { IssueSyncStateService } from '../../issue/two-way-sync/issue-sync-state.service';
import { ProjectService } from '../../project/project.service';
import { TaskMoveToProjectService } from '../../tasks/task-move-to-project.service';
import { TaskMultiSelectService } from '../../tasks/task-multi-select.service';
import { TaskSchedulingService } from '../../tasks/task-scheduling.service';
import { DEFAULT_TASK, Task } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { PanelTaskChangesService } from './panel-task-changes.service';

// Runs the real TaskBulkActionService: both services know about the custom day
// start, so a mocked `scheduleFor` can't tell whether it is applied twice.
describe('PanelTaskChangesService with a 04:00 day start', () => {
  const TODAY = '2026-09-05';
  let service: PanelTaskChangesService;
  let scheduleTask: jasmine.Spy;
  let task: Task;

  beforeEach(() => {
    scheduleTask = jasmine.createSpy('scheduleTask');
    TestBed.configureTestingModule({
      providers: [
        PanelTaskChangesService,
        {
          provide: Store,
          useValue: {
            dispatch: jasmine.createSpy('dispatch'),
            select: () => of(task),
            selectSignal: () => signal({}),
          },
        },
        { provide: TaskSchedulingService, useValue: { scheduleTask } },
        {
          provide: DateService,
          useValue: {
            todayStr: () => TODAY,
            getStartOfNextDayDiffMs: () => 4 * 60 * 60 * 1000,
            isToday: () => false,
          },
        },
        {
          provide: TaskMultiSelectService,
          useValue: {
            isBulkFeedbackSuppressed: signal(false),
            setBulkFeedbackSuppressed: () => undefined,
            selectedIds: signal(new Set()),
            selectedIdsInDomOrder: () => [],
            selectionScope: () => null,
            findLiveRowEl: () => null,
            isDestroyedHost: () => false,
            isTouchSelectionMode: signal(false),
          },
        },
        { provide: GlobalConfigService, useValue: { cfg: () => undefined } },
        { provide: SnackService, useValue: { open: () => undefined } },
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
        { provide: TaskService, useValue: {} },
        { provide: TaskMoveToProjectService, useValue: {} },
        { provide: ProjectService, useValue: {} },
        { provide: MatDialog, useValue: {} },
        { provide: WorkContextService, useValue: {} },
        { provide: IssueSyncStateService, useValue: {} },
      ],
    });
    service = TestBed.inject(PanelTaskChangesService);
  });

  const moveToToday = async (dueWithTime: Date): Promise<Date> => {
    task = { ...DEFAULT_TASK, id: 'a', projectId: 'p1', dueWithTime: +dueWithTime };
    await service.applyDateChanges(['a'], () => ({ scheduleDay: TODAY }));
    expect(scheduleTask).toHaveBeenCalledTimes(1);
    return new Date(scheduleTask.calls.mostRecent().args[1]);
  };

  // #12616: the night after Sep 5 is Sep 6 on the calendar, not Sep 7
  it('puts a time before the day start on the night of the logical day', async () => {
    expect(await moveToToday(new Date(2026, 8, 10, 2))).toEqual(new Date(2026, 8, 6, 2));
  });

  it('puts a time at or after the day start on the day itself', async () => {
    expect(await moveToToday(new Date(2026, 8, 10, 4))).toEqual(new Date(2026, 8, 5, 4));
  });
});
