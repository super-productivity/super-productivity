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
