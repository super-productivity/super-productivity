import {
  Component,
  NO_ERRORS_SCHEMA,
  Pipe,
  PipeTransform,
  signal,
  WritableSignal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatIconButton, MatMiniFabButton } from '@angular/material/button';
import { DateAdapter } from '@angular/material/core';
import { MatDialog } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { MatTooltip } from '@angular/material/tooltip';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideMockStore } from '@ngrx/store/testing';
import { provideTranslateService, TranslatePipe } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { DateService } from '../../../core/date/date.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { SnackService } from '../../../core/snack/snack.service';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { LocalDateStrPipe } from '../../../ui/pipes/local-date-str.pipe';
import { LocaleDatePipe } from '../../../ui/pipes/locale-date.pipe';
import { GlobalConfigService } from '../../config/global-config.service';
import { PlannerService } from '../../planner/planner.service';
import { ProjectService } from '../../project/project.service';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { AddSubtaskInputService } from '../add-subtask-input/add-subtask-input.service';
import { SubTaskTotalTimeSpentPipe } from '../pipes/sub-task-total-time-spent.pipe';
import { TaskAttachmentService } from '../task-attachment/task-attachment.service';
import { TaskDuplicateService } from '../task-duplicate.service';
import { TaskFocusService } from '../task-focus.service';
import { TaskMultiSelectService } from '../task-multi-select.service';
import { TaskSchedulingService } from '../task-scheduling.service';
import { DEFAULT_TASK, TaskWithSubTasks } from '../task.model';
import { TaskService } from '../task.service';
import { TaskComponent } from './task.component';

@Component({ selector: 'task-title', template: '' })
class TaskTitleStubComponent {
  readonly isEditing = signal(false);
}

@Pipe({ name: 'shortPlannedAt' })
class ShortPlannedAtStubPipe implements PipeTransform {
  transform(value: unknown): string {
    return String(value);
  }
}

describe('TaskComponent hide planned dates setting', () => {
  let isHidePlannedDates: WritableSignal<boolean>;
  let timeConflictTaskIds: WritableSignal<Set<string>>;

  const mkTask = (patch: Partial<TaskWithSubTasks>): TaskWithSubTasks =>
    ({
      ...DEFAULT_TASK,
      id: 'task-1',
      title: 'Task',
      projectId: 'project-1',
      subTasks: [],
      subTaskIds: [],
      tagIds: [],
      ...patch,
    }) as TaskWithSubTasks;

  const render = (task: TaskWithSubTasks): HTMLElement => {
    const fixture = TestBed.createComponent(TaskComponent);
    fixture.componentRef.setInput('task', task);
    fixture.componentRef.setInput('isBacklog', false);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  beforeEach(async () => {
    isHidePlannedDates = signal(false);
    timeConflictTaskIds = signal(new Set<string>());

    await TestBed.configureTestingModule({
      imports: [TaskComponent],
      providers: [
        provideTranslateService(),
        provideMockStore(),
        provideNoopAnimations(),
        {
          provide: TaskService,
          useValue: {
            currentTaskId: signal<string | null>(null),
            selectedTaskId: signal<string | null>(null),
            todayListSet: signal(new Set<string>()),
            timeConflictTaskIds,
            getByIdWithSubTaskData$: () => of(undefined),
          },
        },
        {
          provide: TaskMultiSelectService,
          useValue: {
            selectedIds: signal(new Set<string>()),
            isActive: signal(false),
            isSelecting: signal(false),
            isTouchSelectionMode: signal(false),
            count: signal(0),
            menuOpenRequest: signal(null),
            has: () => false,
            removeWhenUnrendered: () => {},
          },
        },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: () => ({ keyboard: {}, tasks: {}, reminder: {} }),
            misc: () => ({}),
            localization: () => ({}),
            appFeatures: () => ({ isTimeTrackingEnabled: true }),
            isHidePlannedDates,
          },
        },
        {
          provide: DateService,
          useValue: {
            isToday: () => false,
            todayStr: () => '2026-05-05',
            getStartOfNextDayDiffMs: () => 0,
          },
        },
        {
          provide: GlobalTrackingIntervalService,
          useValue: {
            todayDateStr: signal('2026-05-05'),
            clockTimestamp: signal(new Date(2026, 4, 5, 12).getTime()),
            clockMinute: signal(Math.floor(new Date(2026, 4, 5, 12).getTime() / 60000)),
          },
        },
        {
          provide: WorkContextService,
          useValue: {
            isTodayListSignal: signal(false),
            activeWorkContext$: new BehaviorSubject({ isEnableBacklog: true }),
          },
        },
        { provide: LayoutService, useValue: { isXs: signal(false) } },
        {
          provide: TaskFocusService,
          useValue: {
            focusedTaskId: signal<string | null>(null),
            lastFocusedTaskComponent: signal<unknown | null>(null),
          },
        },
        {
          provide: AddSubtaskInputService,
          useValue: { openRequest: signal(null), consume: () => {} },
        },
        { provide: TaskSchedulingService, useValue: {} },
        { provide: TaskDuplicateService, useValue: {} },
        { provide: TaskRepeatCfgService, useValue: {} },
        { provide: TaskAttachmentService, useValue: {} },
        { provide: ProjectService, useValue: {} },
        { provide: PlannerService, useValue: {} },
        { provide: SnackService, useValue: { open: () => {} } },
        { provide: LocaleDatePipe, useValue: { transform: () => '' } },
        { provide: MatDialog, useValue: { open: () => {} } },
        {
          provide: DateAdapter,
          useValue: { getFirstDayOfWeek: () => 1, getDayOfWeek: () => 1 },
        },
      ],
    })
      .overrideComponent(TaskComponent, {
        set: {
          imports: [
            TaskTitleStubComponent,
            MatIcon,
            MatIconButton,
            MatMiniFabButton,
            MatMenu,
            MatMenuContent,
            MatMenuItem,
            MatMenuTrigger,
            MatTooltip,
            TranslatePipe,
            MsToStringPipe,
            LocalDateStrPipe,
            ShortPlannedAtStubPipe,
            SubTaskTotalTimeSpentPipe,
          ],
          schemas: [NO_ERRORS_SCHEMA],
        },
      })
      .compileComponents();
  });

  const PLANNED_TASKS: [string, Partial<TaskWithSubTasks>][] = [
    ['a planned day', { dueDay: '2026-05-08' }],
    ['a planned time', { dueWithTime: new Date(2026, 4, 8, 9).getTime() }],
    [
      'a reminder',
      {
        dueWithTime: new Date(2026, 4, 8, 9).getTime(),
        remindAt: new Date(2026, 4, 8, 9).getTime(),
      },
    ],
  ];

  PLANNED_TASKS.forEach(([name, patch]) => {
    it(`shows the planned date of a task with ${name} by default`, () => {
      expect(render(mkTask(patch)).querySelector('.schedule-btn')).not.toBeNull();
    });

    it(`hides the planned date of a task with ${name} when the setting is on`, () => {
      isHidePlannedDates.set(true);
      expect(render(mkTask(patch)).querySelector('.schedule-btn')).toBeNull();
    });
  });

  it('hides the time conflict icon when the setting is on', () => {
    timeConflictTaskIds.set(new Set(['task-1']));
    const task = mkTask({ dueWithTime: new Date(2026, 4, 8, 9).getTime() });
    expect(render(task).querySelector('.time-conflict-ico')).not.toBeNull();

    isHidePlannedDates.set(true);
    expect(render(task).querySelector('.time-conflict-ico')).toBeNull();
  });

  it('keeps the deadline visible when the setting is on', () => {
    isHidePlannedDates.set(true);
    const el = render(mkTask({ dueDay: '2026-05-08', deadlineDay: '2026-05-10' }));
    expect(el.querySelector('.schedule-btn')).toBeNull();
    expect(el.querySelector('.deadline-btn')).not.toBeNull();
  });
});
