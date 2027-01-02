import { INBOX_PROJECT } from '../../project/project.const';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BoardPanelComponent } from './board-panel.component';
import { BoardPanelCardsComponent } from './board-panel-cards.component';
import { BoardPanelRowsComponent } from './board-panel-rows.component';
import { By } from '@angular/platform-browser';
import {
  BoardPanelCfg,
  BoardPanelCfgTaskDoneState,
  BoardPanelCfgTaskTypeFilter,
} from '../boards.model';
import { TaskCopy } from '../../tasks/task.model';
import { Store } from '@ngrx/store';
import { TaskService } from '../../tasks/task.service';
import { MatDialog } from '@angular/material/dialog';
import { BehaviorSubject, of, ReplaySubject } from 'rxjs';
import {
  TranslateNoOpLoader,
  TranslateService,
  provideTranslateService,
  provideTranslateLoader,
} from '@ngx-translate/core';
import { provideMockStore } from '@ngrx/store/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { PlannerTaskComponent } from '../../planner/planner-task/planner-task.component';
import { selectUnarchivedProjects } from '../../project/store/project.selectors';
import {
  selectAllTasksInActiveProjects,
  selectTaskById,
  selectTaskFeatureState,
} from '../../tasks/store/task.selectors';
import { WorkContextService } from '../../work-context/work-context.service';
import { ProjectService } from '../../project/project.service';
import { NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { TaskListComponent } from '../../tasks/task-list/task-list.component';
import { CollapsibleComponent } from '../../../ui/collapsible/collapsible.component';
import type { Signal, WritableSignal } from '@angular/core';
import { selectTodayStr } from '../../../root-store/app-state/app-state.selectors';
import { IMPORTANT_TAG, TODAY_TAG, URGENT_TAG } from '../../tag/tag.const';
import { RepeatSeriesOfferService } from '../../task-repeat-cfg/repeat-series-offer.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { DateService } from '../../../core/date/date.service';
import { DateAdapter } from '@angular/material/core';
import { DEFAULT_PANEL_CFG } from '../boards.const';
import { getPanelHeaderCount, matchPanelTasks } from '../boards.util';
import { BoardsActions } from '../store/boards.actions';
import { PANEL_SHOWN_LIMIT } from './panel-rules';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { ShortTimeHtmlPipe } from '../../../ui/pipes/short-time-html.pipe';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { TaskBulkActionService } from '../../tasks/task-bulk-action.service';
import { SnackService } from '../../../core/snack/snack.service';
import { T } from '../../../t.const';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { selectAllTagIds } from '../../tag/store/tag.reducer';
import { AddTaskBarComponent } from '../../tasks/add-task-bar/add-task-bar.component';
import { provideNoopAnimations } from '@angular/platform-browser/animations';

// The tags the tests' rules name exist; the guard against missing tags has
// its own tests.
const TEST_TAG_IDS = [
  'a',
  'b',
  'c',
  'in-progress',
  'important-tag',
  'need',
  'required',
  'keep',
  'other',
  'x',
  'y',
  TODAY_TAG.id,
];

// The panel reads the logical day from the store for its due-date rule, and
// the existing tags.
const storeSignal = (selector: unknown, tagIds: Signal<string[]>): Signal<unknown> =>
  selector === selectAllTagIds
    ? tagIds
    : signal(selector === selectTodayStr ? '2026-09-12' : 0);
const daySelectSignal = (selector: unknown): Signal<unknown> =>
  storeSignal(selector, signal(TEST_TAG_IDS));

const PLANNER_TASK_PROVIDERS = [
  {
    provide: GlobalConfigService,
    useValue: {
      cfg: () => null,
      localization: () => ({}),
      appFeatures: () => ({ isTimeTrackingEnabled: false }),
    },
  },
  {
    provide: DateService,
    useValue: {
      todayStr: () => '2026-09-12',
      getStartOfNextDayDiffMs: () => 0,
      isToday: () => false,
    },
  },
  {
    provide: GlobalTrackingIntervalService,
    useFactory: () => ({
      todayDateStr: signal('2026-09-12'),
      clockTimestamp: signal(new Date(2026, 8, 12, 12).getTime()),
      clockMinute: signal(Math.floor(new Date(2026, 8, 12, 12).getTime() / 60000)),
    }),
  },
  {
    provide: DateAdapter,
    useValue: { getFirstDayOfWeek: () => 1, getDayOfWeek: () => 1 },
  },
];

describe('BoardPanelComponent - Backlog Feature', () => {
  let component: BoardPanelComponent;
  let fixture: ComponentFixture<BoardPanelComponent>;
  let actions$: ReplaySubject<any>;
  let tasks$: BehaviorSubject<TaskCopy[]>;

  const mockBacklogTaskId = 'backlog-task-1';
  const mockNonBacklogTaskId = 'regular-task-1';

  const mockPanelCfg: Partial<BoardPanelCfg> = {
    id: 'panel-1',
    title: 'Backlog Panel',
    taskIds: [mockBacklogTaskId, mockNonBacklogTaskId],
    backlogState: BoardPanelCfgTaskTypeFilter.OnlyBacklog,
    includedTagIds: [],
    excludedTagIds: [],
    isParentTasksOnly: false,
    projectIds: [''],
  };

  const mockTasks: TaskCopy[] = [
    {
      id: mockBacklogTaskId,
      title: 'Backlog Task',
      projectId: 'p1',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      tagIds: [],
      created: Date.now(),
      subTaskIds: [],
      dueDay: '2026-09-12',
      deadlineDay: '2026-09-20',
    } as TaskCopy,
    {
      id: mockNonBacklogTaskId,
      title: 'Regular Task',
      projectId: 'p1',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      tagIds: [],
      created: Date.now(),
      subTaskIds: [],
    } as TaskCopy,
  ];

  const mockProjects = [
    { id: 'p1', backlogTaskIds: [mockBacklogTaskId] },
    { id: 'p2', backlogTaskIds: [] },
  ];

  beforeEach(async () => {
    actions$ = new ReplaySubject(1);
    tasks$ = new BehaviorSubject(mockTasks);

    const storeMock = {
      selectSignal: daySelectSignal,
      select: (selectorFn: any) => {
        if (selectorFn === selectUnarchivedProjects) {
          return of(mockProjects);
        } else if (selectorFn === selectAllTasksInActiveProjects) {
          return tasks$;
        }
        return of([]);
      },
      dispatch: jasmine.createSpy('dispatch'),
    };

    const workContextServiceMock = {};

    const projectServiceMock = {
      getProjectsWithoutId$: () => of([]),
    };

    await TestBed.configureTestingModule({
      imports: [BoardPanelComponent],
      providers: [
        provideTranslateService({ loader: provideTranslateLoader(TranslateNoOpLoader) }),
        ...PLANNER_TASK_PROVIDERS,
        provideMockStore({}),
        provideMockActions(() => actions$),
        { provide: Store, useValue: storeMock },
        { provide: TaskService, useValue: { currentTaskId: signal(null) } },
        { provide: MatDialog, useValue: {} },
        { provide: WorkContextService, useValue: workContextServiceMock },
        { provide: ProjectService, useValue: projectServiceMock },
        { provide: ShortTimeHtmlPipe, useValue: { transform: () => '' } },
      ],
    })
      .overrideComponent(PlannerTaskComponent, {
        set: {
          template: '<ng-content></ng-content><div>Mock Task</div>',
          inputs: ['task'],
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(BoardPanelComponent);
    component = fixture.componentInstance;

    fixture.componentRef.setInput('panelCfg', mockPanelCfg as BoardPanelCfg);
    fixture.detectChanges();
  });

  const cards = (): BoardPanelCardsComponent =>
    fixture.debugElement.query(By.directive(BoardPanelCardsComponent)).componentInstance;

  it('keeps Board Today controls at the default color', () => {
    const task = component.tasks()[0];
    expect(cards().scheduledDateColor(task)).toBe('');

    const button = fixture.nativeElement.querySelector(
      '.schedule-btn',
    ) as HTMLElement | null;
    expect(button).not.toBeNull();
    expect(button!.getAttribute('data-scheduled-date-color')).toBe('');
    const icon = button!.querySelector('mat-icon') as HTMLElement;
    const badge = button!.querySelector('.time-badge') as HTMLElement;
    expect(getComputedStyle(badge).color).toBe(getComputedStyle(icon).color);
  });

  it('refreshes timed Board colors at expiry and suppresses them while tracking', () => {
    const interval = TestBed.inject(GlobalTrackingIntervalService) as unknown as {
      clockTimestamp: WritableSignal<number>;
    };
    const currentTaskId = TestBed.inject(TaskService).currentTaskId as WritableSignal<
      string | null
    >;
    const dueWithTime = new Date(2026, 8, 12, 12, 1).getTime();
    const task = { ...component.tasks()[0], dueDay: undefined, dueWithTime };
    expect(cards().scheduledDateColor(task)).toBe('');
    interval.clockTimestamp.set(dueWithTime);
    expect(cards().scheduledDateColor(task)).toBe('overdue');
    currentTaskId.set(task.id);
    expect(cards().scheduledDateColor(task)).toBe('');
    currentTaskId.set(null);
    expect(cards().scheduledDateColor(task)).toBe('overdue');
    expect(cards().scheduledDateColor({ ...task, isDone: true })).toBe('');
    expect(cards().scheduledDateColor({ ...task, dueWithTime: undefined })).toBe('');
  });

  const deadlineBtn = (): HTMLElement => {
    const buttons = fixture.nativeElement.querySelectorAll('.schedule-btn');
    expect(buttons.length).toBe(2);
    expect(buttons[1].querySelector('mat-icon').textContent).toBe('flag');
    return buttons[1];
  };

  it('shows the deadline day against the logical today', () => {
    const interval = TestBed.inject(GlobalTrackingIntervalService) as unknown as {
      todayDateStr: WritableSignal<string>;
    };
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', { G: { TODAY_TAG_TITLE: 'Today' } });
    translate.use('en');

    interval.todayDateStr.set('2026-09-20');
    fixture.detectChanges();
    expect(deadlineBtn().getAttribute('data-scheduled-date-color')).toBe('');
    expect(deadlineBtn().querySelector('.time-badge')!.textContent!.trim()).toBe('Today');

    interval.todayDateStr.set('2026-09-21');
    fixture.detectChanges();
    expect(deadlineBtn().getAttribute('data-scheduled-date-color')).toBe('overdue');
    expect(deadlineBtn().querySelector('.time-badge')!.textContent!.trim()).not.toBe(
      'Today',
    );
    expect(cards().deadlineColor({ ...mockTasks[0], isDone: true })).toBe('');
  });

  it('recolors a timed deadline at expiry without other changes', () => {
    const interval = TestBed.inject(GlobalTrackingIntervalService) as unknown as {
      clockTimestamp: WritableSignal<number>;
    };
    const deadlineWithTime = new Date(2026, 8, 12, 12, 1).getTime();
    tasks$.next([
      { ...mockTasks[0], deadlineDay: undefined, deadlineWithTime },
      mockTasks[1],
    ]);
    fixture.detectChanges();
    expect(deadlineBtn().getAttribute('data-scheduled-date-color')).toBe('');

    interval.clockTimestamp.set(deadlineWithTime);
    fixture.detectChanges();
    expect(deadlineBtn().getAttribute('data-scheduled-date-color')).toBe('overdue');
  });

  it('should only include backlog tasks when backlogState is OnlyBacklog', () => {
    fixture.componentRef.setInput('panelCfg', {
      ...mockPanelCfg,
      backlogState: BoardPanelCfgTaskTypeFilter.OnlyBacklog,
    } as BoardPanelCfg);
    fixture.detectChanges();
    const tasks = component.tasks();
    expect(tasks.length).toBe(1);
    expect(tasks[0].id).toBe(mockBacklogTaskId);
  });

  it('should exclude backlog tasks when backlogState is NoBacklog', () => {
    fixture.componentRef.setInput('panelCfg', {
      ...mockPanelCfg,
      backlogState: BoardPanelCfgTaskTypeFilter.NoBacklog,
    } as BoardPanelCfg);
    fixture.detectChanges();
    const tasks = component.tasks();
    expect(tasks.length).toBe(1);
    expect(tasks[0].id).toBe(mockNonBacklogTaskId);
  });

  it('should include all tasks regardless of backlog when backlogState is All', () => {
    fixture.componentRef.setInput('panelCfg', {
      ...mockPanelCfg,
      backlogState: BoardPanelCfgTaskTypeFilter.All,
    } as BoardPanelCfg);
    fixture.detectChanges();
    const tasks = component.tasks();
    expect(tasks.length).toBe(2);
    expect(tasks.find((t) => t.id === mockBacklogTaskId)).toBeTruthy();
    expect(tasks.find((t) => t.id === mockNonBacklogTaskId)).toBeTruthy();
  });
});

describe('BoardPanelComponent - Hidden Project Backlog', () => {
  let component: BoardPanelComponent;
  let fixture: ComponentFixture<BoardPanelComponent>;
  let actions$: ReplaySubject<any>;

  const hiddenProjectBacklogTaskId = 'hidden-backlog-task';
  const hiddenProjectRegularTaskId = 'hidden-regular-task';
  const regularTaskId = 'regular-task';

  const mockPanelCfg: Partial<BoardPanelCfg> = {
    id: 'panel-1',
    title: 'Test Panel',
    taskIds: [],
    backlogState: BoardPanelCfgTaskTypeFilter.NoBacklog,
    includedTagIds: [],
    excludedTagIds: [],
    isParentTasksOnly: false,
    projectIds: [''],
  };

  const mockTasks: TaskCopy[] = [
    {
      id: hiddenProjectBacklogTaskId,
      title: 'Task from hidden project backlog',
      projectId: 'hidden-project',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      tagIds: ['important-tag'],
      created: Date.now(),
      subTaskIds: [],
    } as TaskCopy,
    {
      id: hiddenProjectRegularTaskId,
      title: 'Regular task from hidden project',
      projectId: 'hidden-project',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      tagIds: ['important-tag'],
      created: Date.now(),
      subTaskIds: [],
    } as TaskCopy,
    {
      id: regularTaskId,
      title: 'Regular Task',
      projectId: 'visible-project',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      tagIds: ['important-tag'],
      created: Date.now(),
      subTaskIds: [],
    } as TaskCopy,
  ];

  // Include hidden project in the list (simulates selectUnarchivedProjects including it)
  const mockProjects = [
    { id: 'visible-project', backlogTaskIds: [], isHiddenFromMenu: false },
    {
      id: 'hidden-project',
      backlogTaskIds: [hiddenProjectBacklogTaskId],
      isHiddenFromMenu: true,
    },
  ];

  beforeEach(async () => {
    actions$ = new ReplaySubject(1);

    const storeMock = {
      selectSignal: daySelectSignal,
      select: (selectorFn: any) => {
        if (selectorFn === selectUnarchivedProjects) {
          return of(mockProjects);
        } else if (selectorFn === selectAllTasksInActiveProjects) {
          return of(mockTasks);
        }
        return of([]);
      },
      dispatch: jasmine.createSpy('dispatch'),
    };

    await TestBed.configureTestingModule({
      imports: [BoardPanelComponent],
      providers: [
        provideTranslateService({ loader: provideTranslateLoader(TranslateNoOpLoader) }),
        ...PLANNER_TASK_PROVIDERS,
        provideMockStore({}),
        provideMockActions(() => actions$),
        { provide: Store, useValue: storeMock },
        { provide: TaskService, useValue: { currentTaskId: signal(null) } },
        { provide: MatDialog, useValue: {} },
        { provide: WorkContextService, useValue: {} },
        { provide: ProjectService, useValue: { getProjectsWithoutId$: () => of([]) } },
      ],
    })
      .overrideComponent(PlannerTaskComponent, {
        set: { template: '<div>Mock Task</div>', inputs: ['task'] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(BoardPanelComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('panelCfg', mockPanelCfg as BoardPanelCfg);
    fixture.detectChanges();
  });

  it('should include regular tasks from hidden projects when backlogState is NoBacklog', () => {
    fixture.componentRef.setInput('panelCfg', {
      ...mockPanelCfg,
      backlogState: BoardPanelCfgTaskTypeFilter.NoBacklog,
    } as BoardPanelCfg);
    fixture.detectChanges();

    const tasks = component.tasks();
    expect(tasks.map((task) => task.id)).toEqual([
      hiddenProjectRegularTaskId,
      regularTaskId,
    ]);
    expect(tasks.find((t) => t.id === hiddenProjectBacklogTaskId)).toBeFalsy();
  });

  it('should include backlog tasks from hidden projects when backlogState is OnlyBacklog', () => {
    fixture.componentRef.setInput('panelCfg', {
      ...mockPanelCfg,
      backlogState: BoardPanelCfgTaskTypeFilter.OnlyBacklog,
    } as BoardPanelCfg);
    fixture.detectChanges();

    const tasks = component.tasks();
    expect(tasks.length).toBe(1);
    expect(tasks[0].id).toBe(hiddenProjectBacklogTaskId);
  });
});

describe('BoardPanelComponent - Tag match mode, sort, inline-create computeds', () => {
  let component: BoardPanelComponent;
  let fixture: ComponentFixture<BoardPanelComponent>;
  let actions$: ReplaySubject<any>;

  const mkTask = (overrides: Partial<TaskCopy>): TaskCopy =>
    ({
      id: overrides.id || 't',
      title: 'Task',
      projectId: 'p1',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      tagIds: [],
      created: Date.now(),
      subTaskIds: [],
      ...overrides,
    }) as TaskCopy;

  const setup = async (tasks: TaskCopy[]): Promise<void> => {
    actions$ = new ReplaySubject(1);
    const storeMock = {
      selectSignal: daySelectSignal,
      select: (selectorFn: any) => {
        if (selectorFn === selectUnarchivedProjects)
          return of([{ id: 'p1', backlogTaskIds: [] }]);
        if (selectorFn === selectAllTasksInActiveProjects) return of(tasks);
        return of([]);
      },
      dispatch: jasmine.createSpy('dispatch'),
    };

    await TestBed.configureTestingModule({
      imports: [BoardPanelComponent],
      providers: [
        provideTranslateService({ loader: provideTranslateLoader(TranslateNoOpLoader) }),
        ...PLANNER_TASK_PROVIDERS,
        provideMockStore({}),
        provideMockActions(() => actions$),
        { provide: Store, useValue: storeMock },
        { provide: TaskService, useValue: { currentTaskId: signal(null) } },
        { provide: MatDialog, useValue: {} },
        { provide: WorkContextService, useValue: {} },
        { provide: ProjectService, useValue: { getProjectsWithoutId$: () => of([]) } },
      ],
    })
      .overrideComponent(PlannerTaskComponent, {
        set: { template: '<div>Mock Task</div>', inputs: ['task'] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(BoardPanelComponent);
    component = fixture.componentInstance;
  };

  describe('includedTagsMatch', () => {
    it('defaults to "all" — task must have every required tag', async () => {
      await setup([
        mkTask({ id: 'hasBoth', tagIds: ['a', 'b'] }),
        mkTask({ id: 'hasOne', tagIds: ['a'] }),
      ]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: ['a', 'b'],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tasks().map((t) => t.id)).toEqual(['hasBoth']);
    });

    it('"any" admits a task that matches a single required tag', async () => {
      await setup([
        mkTask({ id: 'hasA', tagIds: ['a'] }),
        mkTask({ id: 'hasB', tagIds: ['b'] }),
        mkTask({ id: 'hasNone', tagIds: ['c'] }),
      ]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: ['a', 'b'],
        includedTagsMatch: 'any',
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      const ids = component.tasks().map((t) => t.id);
      expect(ids).toContain('hasA');
      expect(ids).toContain('hasB');
      expect(ids).not.toContain('hasNone');
    });
  });

  describe('excludedTagsMatch', () => {
    it('defaults to "any" — any excluded tag disqualifies', async () => {
      await setup([
        mkTask({ id: 'keep', tagIds: ['a'] }),
        mkTask({ id: 'drop', tagIds: ['x'] }),
      ]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: ['x', 'y'],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tasks().map((t) => t.id)).toEqual(['keep']);
    });

    it('"all" excludes only tasks carrying every excluded tag', async () => {
      await setup([
        mkTask({ id: 'some', tagIds: ['x'] }),
        mkTask({ id: 'all', tagIds: ['x', 'y'] }),
      ]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: ['x', 'y'],
        excludedTagsMatch: 'all',
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tasks().map((t) => t.id)).toEqual(['some']);
    });
  });

  describe('multi-project filtering', () => {
    it('should include tasks matching any of the specified projectIds', async () => {
      await setup([
        mkTask({ id: 'p1-task', projectId: 'p1' }),
        mkTask({ id: 'p2-task', projectId: 'p2' }),
        mkTask({ id: 'other-task', projectId: 'other' }),
      ]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: ['p1', 'p2'],
      } as BoardPanelCfg);
      fixture.detectChanges();

      const ids = component.tasks().map((t) => t.id);
      expect(ids).toContain('p1-task');
      expect(ids).toContain('p2-task');
      expect(ids).not.toContain('other-task');
    });
  });

  describe('additionalTaskFields - projectId assignment', () => {
    it('assigns the first specific projectId when only specific projects are selected', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: ['p1', 'p2'],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.additionalTaskFields().projectId).toBe('p1');
    });

    it('does NOT assign a projectId when only "All Projects" ("") is selected', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.additionalTaskFields().projectId).toBeUndefined();
    });
  });

  describe('sortBy', () => {
    for (const sortBy of [undefined, 'title'] as const) {
      it(`preserves saved order and appends new tasks with sortBy=${sortBy}`, async () => {
        await setup([
          mkTask({ id: 'new-a' }),
          mkTask({ id: 'a' }),
          mkTask({ id: 'b' }),
          mkTask({ id: 'new-b' }),
        ]);
        fixture.componentRef.setInput('panelCfg', {
          ...DEFAULT_PANEL_CFG,
          taskIds: ['missing', 'b', 'a', 'b'],
          sortBy,
        });
        fixture.detectChanges();

        // All titles are equal: explicit sorting must retain the manual tie order.
        expect(component.tasks().map((t) => t.id)).toEqual(['b', 'a', 'new-a', 'new-b']);
      });
    }

    it('sorts by title ascending', async () => {
      await setup([
        mkTask({ id: 'c', title: 'Charlie' }),
        mkTask({ id: 'a', title: 'Alpha' }),
        mkTask({ id: 'b', title: 'Bravo' }),
      ]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
        sortBy: 'title',
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tasks().map((t) => t.id)).toEqual(['a', 'b', 'c']);
    });

    it('sorts by timeEstimate descending', async () => {
      await setup([
        mkTask({ id: 'small', timeEstimate: 100 }),
        mkTask({ id: 'big', timeEstimate: 500 }),
        mkTask({ id: 'mid', timeEstimate: 300 }),
      ]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
        sortBy: 'timeEstimate',
        sortDir: 'desc',
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tasks().map((t) => t.id)).toEqual(['big', 'mid', 'small']);
    });
  });

  describe('isManualOrder', () => {
    it('is true when sortBy is absent', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.isManualOrder()).toBe(true);
    });

    it('is false when sortBy is set', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
        sortBy: 'title',
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.isManualOrder()).toBe(false);
    });
  });

  describe('tagsToAddForInlineCreate', () => {
    it('returns all required tags in default (all) mode', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: ['a', 'b'],
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tagsToAddForInlineCreate()).toEqual(['a', 'b']);
    });

    it('returns only the first required tag in "any" mode', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: ['a', 'b'],
        includedTagsMatch: 'any',
        excludedTagIds: [],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tagsToAddForInlineCreate()).toEqual(['a']);
    });
  });

  describe('tagsToRemoveForInlineCreate', () => {
    it('returns all excluded tags in default (any) mode', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: ['x', 'y'],
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tagsToRemoveForInlineCreate()).toEqual(['x', 'y']);
    });

    it('returns [] in "all" mode — avoids stripping tags the user types', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        id: 'p',
        title: 'P',
        taskIds: [],
        includedTagIds: [],
        excludedTagIds: ['x', 'y'],
        excludedTagsMatch: 'all',
        taskDoneState: 1,
        scheduledState: 1,
        isParentTasksOnly: false,
        projectIds: [''],
      } as BoardPanelCfg);
      fixture.detectChanges();

      expect(component.tagsToRemoveForInlineCreate()).toEqual([]);
    });
  });
});

describe('BoardPanelComponent - drop()', () => {
  let component: BoardPanelComponent;
  let fixture: ComponentFixture<BoardPanelComponent>;
  let actions$: ReplaySubject<any>;
  let dispatchSpy: jasmine.Spy;
  let scheduleForSpy: jasmine.Spy;
  let snackOpenSpy: jasmine.Spy;
  let updateTagsSpy: jasmine.Spy;
  let offerTagChangeSpy: jasmine.Spy;
  // The ids of the tags that exist; a test may remove one before `setup`.
  let existingTagIds: WritableSignal<string[]>;

  beforeEach(() => {
    existingTagIds = signal(TEST_TAG_IDS);
  });

  const mkTask = (overrides: Partial<TaskCopy>): TaskCopy =>
    ({
      id: overrides.id || 't',
      title: 'Task',
      projectId: 'p1',
      timeSpentOnDay: {},
      attachments: [],
      timeEstimate: 0,
      timeSpent: 0,
      isDone: false,
      tagIds: [],
      created: Date.now(),
      subTaskIds: [],
      ...overrides,
    }) as TaskCopy;

  // Tag writes go out in the one `updateTask` a move sends per task.
  const dispatchedTagIds = (): string[][] =>
    dispatchSpy.calls
      .allArgs()
      .map(([action]) => action)
      .filter(
        (action) =>
          action.type === TaskSharedActions.updateTask.type && action.task.changes.tagIds,
      )
      .map((action) => action.task.changes.tagIds);

  // Minimal CdkDragDrop-shaped event — drop() only reads these fields.
  const mkDropEvent = (opts: {
    panelCfg: BoardPanelCfg;
    task: TaskCopy;
    previousContainerId?: string;
    containerId?: string;
    previousIndex?: number;
    currentIndex?: number;
    sourceTasks?: TaskCopy[];
  }): any => ({
    container: {
      id: opts.containerId ?? 'target',
      data: opts.panelCfg,
    },
    previousContainer: {
      id: opts.previousContainerId ?? 'source',
      data: opts.sourceTasks ?? [opts.task],
    },
    item: { data: opts.task },
    previousIndex: opts.previousIndex ?? 0,
    currentIndex: opts.currentIndex ?? 0,
  });

  const setup = async (tasks: TaskCopy[]): Promise<void> => {
    actions$ = new ReplaySubject(1);
    dispatchSpy = jasmine.createSpy('dispatch');
    scheduleForSpy = jasmine.createSpy('scheduleFor').and.resolveTo();
    snackOpenSpy = jasmine.createSpy('open');
    updateTagsSpy = jasmine.createSpy('updateTags');
    offerTagChangeSpy = jasmine.createSpy('offerTagChange');

    const storeMock = {
      // The list layout builds rows from the task entities.
      selectSignal: (selector: unknown) =>
        selector === selectTaskFeatureState
          ? signal({ entities: Object.fromEntries(tasks.map((task) => [task.id, task])) })
          : storeSignal(selector, existingTagIds),
      select: (selectorFn: any, props?: { id: string }) => {
        if (selectorFn === selectUnarchivedProjects)
          return of([{ id: 'p1', backlogTaskIds: [] }]);
        if (selectorFn === selectAllTasksInActiveProjects) return of(tasks);
        if (selectorFn === selectTaskById)
          return of(tasks.find((task) => task.id === props?.id));
        return of([]);
      },
      pipe: () => ({ toPromise: () => Promise.resolve(undefined) }),
      dispatch: dispatchSpy,
    };

    await TestBed.configureTestingModule({
      imports: [BoardPanelComponent],
      providers: [
        provideTranslateService({ loader: provideTranslateLoader(TranslateNoOpLoader) }),
        ...PLANNER_TASK_PROVIDERS,
        // The done group's collapsible animates.
        provideNoopAnimations(),
        provideMockStore({}),
        provideMockActions(() => actions$),
        { provide: Store, useValue: storeMock },
        {
          provide: TaskService,
          useValue: {
            currentTaskId: signal(null),
            updateTags: updateTagsSpy,
          },
        },
        { provide: MatDialog, useValue: {} },
        { provide: WorkContextService, useValue: {} },
        { provide: ProjectService, useValue: { getProjectsWithoutId$: () => of([]) } },
        { provide: TaskBulkActionService, useValue: { scheduleFor: scheduleForSpy } },
        { provide: SnackService, useValue: { open: snackOpenSpy } },
        {
          provide: RepeatSeriesOfferService,
          useValue: { offerTagChange: offerTagChangeSpy },
        },
      ],
    })
      // The list layout's rows are covered by the task-list and task specs,
      // the add-task bar by its own.
      .overrideComponent(BoardPanelRowsComponent, {
        remove: {
          imports: [TaskListComponent, CollapsibleComponent, AddTaskBarComponent],
        },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      })
      .overrideComponent(BoardPanelCardsComponent, {
        remove: { imports: [AddTaskBarComponent] },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      })
      .overrideComponent(PlannerTaskComponent, {
        set: { template: '<div>Mock Task</div>', inputs: ['task'] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(BoardPanelComponent);
    component = fixture.componentInstance;
  };

  it('returns early in sorted mode on intra-panel drop (no dispatch, no updateTags)', async () => {
    // Arrange — sortBy set → isManualOrder false; same container id on both sides
    await setup([mkTask({ id: 'a', tagIds: ['keep'] })]);
    const panelCfg = {
      id: 'p',
      title: 'P',
      taskIds: ['a'],
      includedTagIds: [],
      excludedTagIds: [],
      taskDoneState: 1,
      scheduledState: 1,
      isParentTasksOnly: false,
      projectIds: [''],
      sortBy: 'title',
    } as BoardPanelCfg;
    fixture.componentRef.setInput('panelCfg', panelCfg);
    fixture.detectChanges();

    // Act
    await component.drop(
      mkDropEvent({
        panelCfg,
        task: mkTask({ id: 'a', tagIds: ['keep'] }),
        previousContainerId: 'same',
        containerId: 'same',
      }),
    );

    // Assert
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(dispatchedTagIds()).toEqual([]);
  });

  it('leaves the card where it was when the system takes the touch over', async () => {
    const task = mkTask({ id: 'a' });
    await setup([task, mkTask({ id: 'b' })]);
    const panelCfg = { ...DEFAULT_PANEL_CFG, id: 'p' };
    fixture.componentRef.setInput('panelCfg', panelCfg);
    fixture.detectChanges();
    const ev = mkDropEvent({
      panelCfg,
      task,
      previousContainerId: 'same',
      containerId: 'same',
      currentIndex: 1,
    });

    await component.drop({ ...ev, event: new Event('touchcancel') });
    expect(dispatchSpy).not.toHaveBeenCalled();
    await component.drop({ ...ev, event: new Event('touchend') });
    expect(dispatchSpy).toHaveBeenCalledTimes(1);
  });

  it('reorders selected rows in this panel using one order action', async () => {
    await setup(['a', 'b', 'c', 'd'].map((id) => mkTask({ id })));
    fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
    fixture.detectChanges();
    component.multiSelect.toggle('b');
    component.multiSelect.toggle('c');
    component.reorder('b', 'down');
    expect(dispatchSpy).toHaveBeenCalledOnceWith(
      BoardsActions.updatePanelCfgTaskIds({
        panelId: 'p',
        taskIds: ['a', 'd', 'b', 'c'],
      }),
    );
    expect(dispatchedTagIds()).toEqual([]);
  });

  for (const scenario of [
    { selected: ['a', 'b'], dragged: 'a', index: 2, expected: ['c', 'a', 'b', 'd', 'e'] },
    { selected: ['d', 'e'], dragged: 'e', index: 1, expected: ['a', 'd', 'e', 'b', 'c'] },
    { selected: ['b'], dragged: 'b', index: 3, expected: ['a', 'c', 'd', 'b', 'e'] },
    { selected: ['a', 'b'], dragged: 'a', index: 0, expected: ['a', 'b', 'c', 'd', 'e'] },
  ]) {
    it(`drops ${scenario.selected.join(',')} at the marker for row ${scenario.index}`, async () => {
      const tasks = ['a', 'b', 'c', 'd', 'e'].map((id) => mkTask({ id }));
      await setup(tasks);
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();
      scenario.selected.forEach((id) => component.multiSelect.toggle(id));

      await component.drop(
        mkDropEvent({
          panelCfg: component.panelCfg(),
          task: tasks.find((task) => task.id === scenario.dragged)!,
          sourceTasks: tasks,
          previousContainerId: 'same',
          containerId: 'same',
          currentIndex: scenario.index,
        }),
      );

      expect(dispatchSpy).toHaveBeenCalledOnceWith(
        BoardsActions.updatePanelCfgTaskIds({
          panelId: 'p',
          taskIds: scenario.expected,
        }),
      );
    });
  }

  it('accounts for selected rows already above a drop marker in another panel', async () => {
    const tasks = ['a', 'b', 'c', 'd'].map((id) => mkTask({ id }));
    await setup(tasks);
    fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
    fixture.detectChanges();
    component.multiSelect.toggle('a');
    component.multiSelect.toggle('b');

    await component.drop(
      mkDropEvent({
        panelCfg: component.panelCfg(),
        task: tasks[0],
        sourceTasks: tasks.slice(0, 2),
        currentIndex: 3,
      }),
    );

    expect(dispatchSpy).toHaveBeenCalledOnceWith(
      BoardsActions.updatePanelCfgTaskIds({
        panelId: 'p',
        taskIds: ['c', 'a', 'b', 'd'],
      }),
    );
  });

  it('does not keyboard-reorder a sorted panel', async () => {
    await setup(['a', 'b'].map((id) => mkTask({ id })));
    fixture.componentRef.setInput('panelCfg', {
      ...DEFAULT_PANEL_CFG,
      id: 'p',
      sortBy: 'title',
    });
    fixture.detectChanges();
    component.reorder('b', 'up');
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('does not move or reorder a selection spanning panels', async () => {
    await setup(['a', 'b', 'c'].map((id) => mkTask({ id })));
    fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
    fixture.detectChanges();
    component.multiSelect.toggle('a');
    component.multiSelect.toggle('other-panel-task');
    const adjacentSpy = spyOn(component.adjacentPanel, 'emit');

    component.moveToAdjacent('a', 1);
    component.reorder('a', 'down');
    component.reorder('a', 'up');
    await component.drop(
      mkDropEvent({
        panelCfg: component.panelCfg(),
        task: mkTask({ id: 'a' }),
        sourceTasks: component.tasks(),
      }),
    );

    expect(adjacentSpy).not.toHaveBeenCalled();
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(dispatchedTagIds()).toEqual([]);
  });

  it('moves a single-panel selection in source order, including duplicate cards', async () => {
    await setup(['a', 'b', 'c'].map((id) => mkTask({ id })));
    fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
    fixture.detectChanges();
    component.multiSelect.toggle('c');
    component.multiSelect.toggle('a');
    const adjacentSpy = spyOn(component.adjacentPanel, 'emit');

    component.moveToAdjacent('a', 1);

    expect(adjacentSpy).toHaveBeenCalledOnceWith({
      direction: 1,
      rowIndex: 0,
      taskIds: ['a', 'c'],
      focusTaskId: 'a',
    });
    await component.drop(
      mkDropEvent({
        panelCfg: component.panelCfg(),
        task: mkTask({ id: 'a' }),
        sourceTasks: component.tasks(),
        currentIndex: 0,
      }),
    );
    expect(dispatchSpy).toHaveBeenCalledOnceWith(
      BoardsActions.updatePanelCfgTaskIds({ panelId: 'p', taskIds: ['a', 'c', 'b'] }),
    );
  });

  it('places duplicated incoming tasks once without reordering an unrelated target row', async () => {
    await setup(['a', 'b', 'c'].map((id) => mkTask({ id })));
    fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
    fixture.detectChanges();
    const reanchorSpy = spyOn(
      component.multiSelect,
      'reanchorAfterMove',
    ).and.callThrough();
    await component.moveTasks(['c', 'c'], 0);
    expect(reanchorSpy).toHaveBeenCalledOnceWith(['c'], component.rows());
    expect(dispatchSpy).toHaveBeenCalledOnceWith(
      BoardsActions.updatePanelCfgTaskIds({
        panelId: 'p',
        taskIds: ['c', 'a', 'b'],
      }),
    );
    expect(component.multiSelect.isBulkFeedbackSuppressed()).toBeFalse();
  });

  for (const direction of ['up', 'down'] as const) {
    it(`requests the adjacent vertical panel when moving ${direction} at the boundary`, async () => {
      await setup(['a', 'b', 'c'].map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();
      const focusTaskId = direction === 'up' ? 'a' : 'c';
      component.multiSelect.toggle(focusTaskId);
      component.multiSelect.toggle('b');
      const adjacentSpy = spyOn(component.adjacentPanel, 'emit');

      component.reorder(focusTaskId, direction);

      expect(adjacentSpy).toHaveBeenCalledOnceWith({
        direction,
        rowIndex: 0,
        taskIds: direction === 'up' ? ['a', 'b'] : ['b', 'c'],
        focusTaskId,
      });
      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  }

  it('uses the same destination tags and completion rule for every selected task', async () => {
    const tasks = ['a', 'b'].map((id) => mkTask({ id }));
    await setup(tasks);
    fixture.componentRef.setInput('panelCfg', {
      ...DEFAULT_PANEL_CFG,
      id: 'p',
      includedTagIds: ['in-progress'],
      taskDoneState: 2,
    });
    fixture.detectChanges();
    await component.moveTasks(['a', 'b']);
    // One updateTask per task carries both the tags and the done state.
    for (const task of tasks) {
      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: task.id, changes: { tagIds: ['in-progress'], isDone: true } },
        }),
      );
    }
    expect(dispatchSpy.calls.mostRecent().args[0]).toEqual(
      BoardsActions.updatePanelCfgTaskIds({ panelId: 'p', taskIds: ['a', 'b'] }),
    );
  });

  // A column is the state of this copy (e.g. "In Progress"), not something
  // every new copy should start with, so the move makes no series offer.
  it('moves a repeating task into a tag panel without the series offer', async () => {
    const task = mkTask({ id: 'a', repeatCfgId: 'cfg1' });
    await setup([task]);
    fixture.componentRef.setInput('panelCfg', {
      ...DEFAULT_PANEL_CFG,
      id: 'p',
      includedTagIds: ['in-progress'],
    });
    fixture.detectChanges();
    await component.moveTasks(['a']);
    expect(dispatchSpy).toHaveBeenCalledWith(
      TaskSharedActions.updateTask({
        task: { id: 'a', changes: { tagIds: ['in-progress'] } },
      }),
    );
    // updateTags is the user tag edit that offers the change to the series
    expect(updateTagsSpy).not.toHaveBeenCalled();
    expect(offerTagChangeSpy).not.toHaveBeenCalled();
  });

  describe('series offer for urgent and important', () => {
    const setupQuadrant = async (
      tasks: TaskCopy[],
      includedTagIds: string[],
    ): Promise<void> => {
      await setup(tasks);
      existingTagIds.set([...existingTagIds(), URGENT_TAG.id, IMPORTANT_TAG.id]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        includedTagIds,
      });
      fixture.detectChanges();
    };

    it('offers the change after a single move, once bulk feedback is back on', async () => {
      const task = mkTask({ id: 'a', repeatCfgId: 'cfg1', tagIds: ['keep'] });
      await setupQuadrant([task], [URGENT_TAG.id, IMPORTANT_TAG.id]);
      offerTagChangeSpy.and.callFake(() =>
        // the real service stays silent while this is on
        expect(component.multiSelect.isBulkFeedbackSuppressed()).toBe(false),
      );
      await component.moveTasks(['a']);
      expect(offerTagChangeSpy).toHaveBeenCalledOnceWith(task, [
        'keep',
        URGENT_TAG.id,
        IMPORTANT_TAG.id,
      ]);
    });

    it('stays silent when the move also changes another tag', async () => {
      await setupQuadrant(
        [mkTask({ id: 'a', repeatCfgId: 'cfg1' })],
        [URGENT_TAG.id, 'in-progress'],
      );
      await component.moveTasks(['a']);
      expect(offerTagChangeSpy).not.toHaveBeenCalled();
    });

    it('stays silent when several tasks move', async () => {
      await setupQuadrant(
        ['a', 'b'].map((id) => mkTask({ id, repeatCfgId: 'cfg1' })),
        [URGENT_TAG.id],
      );
      await component.moveTasks(['a', 'b']);
      expect(offerTagChangeSpy).not.toHaveBeenCalled();
    });
  });

  it('asks for one schedule before mutations and cancels the whole placement', async () => {
    await setup(['a', 'b'].map((id) => mkTask({ id })));
    fixture.componentRef.setInput('panelCfg', {
      ...DEFAULT_PANEL_CFG,
      id: 'p',
      includedTagIds: ['required'],
      scheduledState: 2,
    });
    fixture.detectChanges();
    const open = jasmine
      .createSpy('open')
      .and.returnValue({ afterClosed: () => of(undefined) });
    TestBed.inject(MatDialog).open = open;
    expect(await component.moveTasks(['a', 'b'])).toBeFalse();
    expect(open).toHaveBeenCalledTimes(1);
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(dispatchedTagIds()).toEqual([]);
    expect(component.isMoving()).toBeFalse();
  });

  describe('list layout', () => {
    const listPanel = (overrides: Partial<BoardPanelCfg> = {}): BoardPanelCfg =>
      ({ ...DEFAULT_PANEL_CFG, id: 'p', taskIds: [], ...overrides }) as BoardPanelCfg;

    it('shows parents with their subtasks, lone subtasks as rows, done tasks after them', async () => {
      const tasks = [
        mkTask({ id: 'parent', subTaskIds: ['child'] }),
        mkTask({ id: 'child', parentId: 'parent' }),
        mkTask({ id: 'lone', parentId: 'otherParent' }),
        mkTask({ id: 'done', isDone: true }),
      ];
      await setup(tasks);
      fixture.componentRef.setInput('panelCfg', listPanel());
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();

      expect(component.mainRows().map((row) => row.id)).toEqual(['parent', 'lone']);
      expect(component.mainRows()[0].subTasks.map((st) => st.id)).toEqual(['child']);
      // Done rows follow the open ones; the header counts the open ones.
      expect(component.doneRows().map((row) => row.id)).toEqual(['done']);
      expect(component.isRow('lone')).toBeTrue();
      expect(component.isRow('child')).toBeFalse();
      expect(component.headerCount()).toBe(2);
      // Multi-select scopes to the task list, not the board.
      expect(fixture.nativeElement.getAttribute('data-board-selection-scope')).toBeNull();
    });

    it('sums the estimate of the open rows only', async () => {
      await setup([
        mkTask({ id: 'parent', subTaskIds: ['child'], timeEstimate: 60_000 }),
        // Already part of its parent's estimate.
        mkTask({ id: 'child', parentId: 'parent', timeEstimate: 60_000 }),
        mkTask({ id: 'other', timeEstimate: 30_000 }),
        mkTask({ id: 'done', isDone: true, timeEstimate: 120_000 }),
      ]);
      fixture.componentRef.setInput('panelCfg', listPanel());
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();

      expect(component.totalEstimate()).toBe(90_000);
    });

    it('keeps row objects when nothing about them changed', async () => {
      await setup([mkTask({ id: 'a' }), mkTask({ id: 'b' })]);
      fixture.componentRef.setInput('panelCfg', listPanel());
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();
      const before = component.mainRows();

      // A new panel config object (e.g. a re-emit) rebuilds the computeds.
      fixture.componentRef.setInput('panelCfg', listPanel());
      fixture.detectChanges();

      expect(component.mainRows()).toBe(before);
    });

    it('reorders rows in the view order, by anchor and by keyboard move', async () => {
      await setup(['a', 'b', 'c'].map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', listPanel({ taskIds: ['a', 'b', 'c'] }));
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();

      component.placeRow('c', null);
      expect(dispatchSpy).toHaveBeenCalledWith(
        BoardsActions.updatePanelCfgTaskIds({ panelId: 'p', taskIds: ['c', 'a', 'b'] }),
      );
      component.moveRow('a', 'down');
      expect(dispatchSpy).toHaveBeenCalledWith(
        BoardsActions.updatePanelCfgTaskIds({ panelId: 'p', taskIds: ['b', 'a', 'c'] }),
      );
      component.moveRow('a', 'bottom');
      expect(dispatchSpy).toHaveBeenCalledWith(
        BoardsActions.updatePanelCfgTaskIds({ panelId: 'p', taskIds: ['b', 'c', 'a'] }),
      );
    });

    it('moves a row past the section edge into the next section, also when sorted', async () => {
      await setup(['a', 'b', 'done'].map((id) => mkTask({ id, isDone: id === 'done' })));
      fixture.componentRef.setInput('panelCfg', listPanel({ sortBy: 'title' }));
      fixture.componentRef.setInput('isListLayout', true);
      fixture.componentRef.setInput('isSection', true);
      fixture.detectChanges();
      const emitted: unknown[] = [];
      component.adjacentPanel.subscribe((ev) => emitted.push(ev));

      expect(component.moveRow('b', 'down')).toBeTrue();
      expect(component.moveRow('a', 'up')).toBeTrue();
      expect(emitted).toEqual([
        { direction: 'down', rowIndex: 0, taskIds: ['b'], focusTaskId: 'b' },
        { direction: 'up', rowIndex: 0, taskIds: ['a'], focusTaskId: 'a' },
      ]);
      // Sorted: no reorder inside the section. Done rows stay in their section.
      expect(component.moveRow('a', 'down')).toBeFalse();
      expect(component.moveRow('done', 'down')).toBeFalse();
      expect(emitted.length).toBe(2);
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('keeps a row in a single-panel list at its edge', async () => {
      await setup(['a', 'b'].map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', listPanel({ taskIds: ['a', 'b'] }));
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();
      const emit = spyOn(component.adjacentPanel, 'emit');

      expect(component.moveRow('a', 'up')).toBeFalse();
      expect(emit).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('takes the selection along past the edge, only when all of it is in the section', async () => {
      await setup(['a', 'b', 'c'].map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', listPanel({ taskIds: ['a', 'b', 'c'] }));
      fixture.componentRef.setInput('isListLayout', true);
      fixture.componentRef.setInput('isSection', true);
      fixture.detectChanges();
      const emit = spyOn(component.adjacentPanel, 'emit');

      component.multiSelect.toggle('c');
      component.multiSelect.toggle('a');
      expect(component.moveRow('c', 'down')).toBeTrue();
      expect(emit).toHaveBeenCalledOnceWith({
        direction: 'down',
        rowIndex: 0,
        taskIds: ['a', 'c'],
        focusTaskId: 'c',
      });

      // A selected task from another section: nothing moves, the row stays.
      emit.calls.reset();
      component.multiSelect.toggle('elsewhere');
      expect(component.moveRow('c', 'down')).toBeFalse();
      expect(emit).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('focuses the moved row of this section, skipping rows that are animating out', async () => {
      await setup([mkTask({ id: 'a' })]);
      fixture.componentRef.setInput('panelCfg', listPanel());
      fixture.componentRef.setInput('isListLayout', true);
      fixture.componentRef.setInput('isSection', true);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      const mkRow = (id: string, parent: HTMLElement = host): HTMLElement => {
        const row = document.createElement('task');
        row.dataset.taskId = id;
        row.tabIndex = 0;
        parent.appendChild(row);
        return row;
      };
      const leaving = mkRow('a');
      component.multiSelect.removeWhenUnrendered('a', leaving);
      const other = mkRow('other');
      const live = mkRow('a');
      const nested = mkRow('sub', mkRow('parent'));

      expect(component.rows()).toEqual([
        other,
        live,
        host.lastElementChild as HTMLElement,
      ]);

      // Collapsed: expanded first, focused after the next render.
      component.isSectionExpanded.set(false);
      component.focusRow(0, 'a');
      expect(component.isSectionExpanded()).toBeTrue();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(live);

      // Moved under its parent: the nested row, not the first one.
      component.focusRow(0, 'sub');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(nested);
    });

    it('counts in the header what it renders, for the view editor (both layouts)', async () => {
      const tasks = [
        mkTask({ id: 'parent', subTaskIds: ['child', 'doneChild'] }),
        mkTask({ id: 'child', parentId: 'parent' }),
        mkTask({ id: 'doneChild', parentId: 'parent', isDone: true }),
        mkTask({ id: 'doneParent', isDone: true, subTaskIds: ['openSub'] }),
        mkTask({ id: 'openSub', parentId: 'doneParent' }),
        mkTask({ id: 'lone', parentId: 'elsewhere' }),
        mkTask({ id: 'done', isDone: true }),
      ];
      await setup(tasks);
      const matches = (): TaskCopy[] =>
        matchPanelTasks(tasks, component.criteria(), component.criteriaCtx());
      for (const taskDoneState of [
        BoardPanelCfgTaskDoneState.All,
        BoardPanelCfgTaskDoneState.Done,
        BoardPanelCfgTaskDoneState.UnDone,
      ]) {
        const panel = listPanel({ taskDoneState });
        fixture.componentRef.setInput('panelCfg', panel);
        fixture.componentRef.setInput('isListLayout', true);
        fixture.detectChanges();
        expect(component.headerCount()).toBe(component.mainRows().length);
        expect(getPanelHeaderCount(matches(), panel, true)).toBe(
          component.mainRows().length,
        );
        // Cards: the open cards (done ones are in their collapsed group).
        // Not rendered here (subtasks need more of the task service).
        fixture.componentRef.setInput('isListLayout', false);
        const cards = component.shownMain().length;
        expect(cards).toBe(
          matches().filter(
            (task) => taskDoneState === BoardPanelCfgTaskDoneState.Done || !task.isDone,
          ).length,
        );
        expect(component.headerCount()).toBe(cards);
        expect(getPanelHeaderCount(matches(), panel, false)).toBe(cards);
      }
    });

    it('shows an open subtask of a done parent among the open rows', async () => {
      await setup([
        mkTask({ id: 'parent', isDone: true, subTaskIds: ['open', 'closed'] }),
        mkTask({ id: 'open', parentId: 'parent' }),
        mkTask({ id: 'closed', parentId: 'parent', isDone: true }),
      ]);
      fixture.componentRef.setInput('panelCfg', listPanel());
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();

      expect(component.mainRows().map((row) => row.id)).toEqual(['open']);
      expect(component.doneRows().map((row) => row.id)).toEqual(['parent']);
      // Not repeated inside its done parent; the row object stays stable.
      expect(component.doneRows()[0].subTasks.map((st) => st.id)).toEqual(['closed']);
      const doneRow = component.doneRows()[0];
      fixture.componentRef.setInput('panelCfg', listPanel());
      fixture.detectChanges();
      expect(component.doneRows()[0]).toBe(doneRow);
      expect(component.isRow('open')).toBeTrue();
      expect(component.isRow('closed')).toBeFalse();
    });

    it('gives the add-task bar an explicit project, and nothing for unreachable rules', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', listPanel({ priorityRule: '3' }));
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();

      expect(component.newTaskTarget()).toEqual(
        jasmine.objectContaining({
          additionalFields: { priority: 3, projectId: INBOX_PROJECT.id },
          tagsToRemove: [],
          taskIdsToExclude: [],
        }),
      );

      fixture.componentRef.setInput('panelCfg', listPanel({ dueState: 'overdue' }));
      fixture.detectChanges();
      expect(component.newTaskTarget()).toBeNull();
    });

    it('builds a collapsed section without its rows', async () => {
      await setup([mkTask({ id: 'a' })]);
      fixture.componentRef.setInput('panelCfg', listPanel({ title: 'Later' }));
      fixture.componentRef.setInput('isListLayout', true);
      fixture.componentRef.setInput('isSection', true);
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('collapsible')).not.toBeNull();
      expect(el.querySelector('task-list')).not.toBeNull();
      expect(el.querySelector('header')).toBeNull();

      component.isSectionExpanded.set(false);
      fixture.detectChanges();
      expect(el.querySelector('task-list')).toBeNull();
      expect(el.querySelector('add-task-inline')).toBeNull();
    });

    it('has no header, add row or "+" as the only list of a view', async () => {
      await setup([mkTask({ id: 'a' })]);
      fixture.componentRef.setInput('panelCfg', listPanel());
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('header')).toBeNull();
      expect(el.querySelector('add-task-inline')).toBeNull();
      expect(component.addButton()).toBeNull();
      expect(el.querySelector('.list-status')?.textContent).toContain('1');
    });

    it("leaves a sorted column's order alone", async () => {
      await setup(['a', 'b'].map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', listPanel({ sortBy: 'title' }));
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();

      component.moveRow('a', 'down');
      component.placeRow('b', null);
      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });

  describe('cards', () => {
    const ids = (n: number, prefix = 't'): string[] =>
      Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    const cardEls = (): NodeListOf<HTMLElement> =>
      (fixture.nativeElement as HTMLElement).querySelectorAll('planner-task');
    const showAllButtons = (): HTMLButtonElement[] =>
      Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
          '.show-all-btn',
        ),
      );

    it('renders the first 100 cards of a long column until "Show all"', async () => {
      await setup(ids(150).map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();

      expect(cardEls().length).toBe(100);
      // The header counts the whole column.
      expect(component.headerCount()).toBe(150);
      expect(showAllButtons().length).toBe(1);
      showAllButtons()[0].click();
      fixture.detectChanges();
      expect(cardEls().length).toBe(150);
      expect(showAllButtons().length).toBe(0);
    });

    it('shows the whole column for a task past the limit that is focused or added', async () => {
      await setup(ids(150).map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();

      component.focusRow(0, 't50');
      expect(component.isShowAll()).toBeFalse();
      component.focusRow(0, 't120');
      expect(component.isShowAll()).toBeTrue();

      component.isShowAll.set(false);
      await component.afterTaskAdd({
        taskId: 't149',
        isAddToBottom: true,
        isNewTask: true,
      });
      // Once the new order has reached the panel.
      fixture.detectChanges();
      await fixture.whenStable();
      expect(component.isShowAll()).toBeTrue();
    });

    it('drops by the rendered card before the marker, in the whole order', async () => {
      const tasks = [...ids(100), 'hidden', 'done'].map((id) =>
        mkTask({ id, isDone: id === 'done' }),
      );
      await setup(tasks);
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();
      // t0 dragged below the last rendered card: the hidden one stays after it.
      await component.drop(
        mkDropEvent({
          panelCfg: component.panelCfg(),
          task: tasks[0],
          sourceTasks: component.mainItems(),
          previousContainerId: 'same',
          containerId: 'same',
          currentIndex: 99,
        }),
      );
      expect(dispatchSpy).toHaveBeenCalledOnceWith(
        BoardsActions.updatePanelCfgTaskIds({
          panelId: 'p',
          taskIds: [...ids(100).slice(1), 't0', 'hidden', 'done'],
        }),
      );
    });

    const lastPlacement = (): string[] =>
      (
        dispatchSpy.calls
          .allArgs()
          .map(([action]) => action)
          .filter((action) => action.type === BoardsActions.updatePanelCfgTaskIds.type)
          .pop() as { taskIds: string[] }
      ).taskIds;

    it('drops a card from another panel below the last card shown as the last one shown', async () => {
      const tasks = ids(101).map((id) => mkTask({ id }));
      const incoming = mkTask({ id: 'x' });
      await setup([...tasks, incoming]);
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();
      // `x` matches here too (a duplicate): it moves, it isn't counted.
      await component.drop(
        mkDropEvent({
          panelCfg: component.panelCfg(),
          task: incoming,
          currentIndex: 100,
        }),
      );
      const order = lastPlacement();
      expect(order.indexOf('x')).toBe(99);
      expect(order.slice(0, 100)).toContain('x');
    });

    describe('a move without an index into a long column', () => {
      const setupLong = async (count: number): Promise<void> => {
        // The column's tasks carry its tag; the incoming ones get it.
        const tasks = [
          ...ids(count).map((id) => mkTask({ id, tagIds: ['in-progress'] })),
          mkTask({ id: 'x' }),
          mkTask({ id: 'y' }),
        ];
        await setup(tasks);
        fixture.componentRef.setInput('panelCfg', {
          ...DEFAULT_PANEL_CFG,
          id: 'p',
          includedTagIds: ['in-progress'],
        });
        fixture.detectChanges();
      };

      it('goes to the end of a short column', async () => {
        await setupLong(3);
        expect(await component.moveTasks(['x'])).toBeTrue();
        expect(lastPlacement()).toEqual(['t0', 't1', 't2', 'x']);
      });

      it('lands as the last item shown, keeping the column capped', async () => {
        await setupLong(150);
        expect(await component.moveTasks(['x'])).toBeTrue();
        expect(lastPlacement().indexOf('x')).toBe(PANEL_SHOWN_LIMIT - 1);
      });

      // A column of exactly 100 is cut off by the move.
      it('stays shown when the column only reaches the limit with it', async () => {
        await setupLong(PANEL_SHOWN_LIMIT);
        expect(await component.moveTasks(['x'])).toBeTrue();
        expect(lastPlacement().indexOf('x')).toBe(PANEL_SHOWN_LIMIT - 1);
      });

      it('keeps a whole selection among the items shown', async () => {
        await setupLong(150);
        expect(await component.moveTasks(['x', 'y'])).toBeTrue();
        const order = lastPlacement();
        expect(order.indexOf('x')).toBe(PANEL_SHOWN_LIMIT - 2);
        expect(order.indexOf('y')).toBe(PANEL_SHOWN_LIMIT - 1);
      });
    });

    it('"Show all" focuses the first card it revealed', async () => {
      await setup(ids(150).map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();
      const cards = ids(150).map((id) => {
        const el = document.createElement('div');
        el.dataset.taskId = id;
        el.tabIndex = 0;
        return el;
      });
      const host = document.createElement('div');
      host.append(...cards);
      document.body.appendChild(host);
      spyOn(component, 'rows').and.returnValue(cards);
      try {
        component.showAll();
        expect(component.isShowAll()).toBeTrue();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(document.activeElement).toBe(cards[100]);
      } finally {
        host.remove();
      }
    });

    it('moves a selection that reaches past the rendered cards whole', async () => {
      const tasks = ids(101).map((id) => mkTask({ id }));
      await setup(tasks);
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();
      component.multiSelect.toggle('t0');
      component.multiSelect.toggle('t100');
      const emit = spyOn(component.adjacentPanel, 'emit');

      component.moveToAdjacent('t0', 1);
      expect(emit).toHaveBeenCalledOnceWith({
        direction: 1,
        rowIndex: 0,
        taskIds: ['t0', 't100'],
        focusTaskId: 't0',
      });
    });

    it('shows done cards after the open ones, where they stay put', async () => {
      const tasks = [
        mkTask({ id: 'a' }),
        mkTask({ id: 'd1', isDone: true }),
        mkTask({ id: 'b' }),
        mkTask({ id: 'd2', isDone: true }),
      ];
      await setup(tasks);
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;

      expect(el.querySelectorAll('.drop-list planner-task').length).toBe(2);
      // Outside the drop list, after the open cards, in their order.
      const done = el.querySelectorAll('.task-items > planner-task');
      expect(done.length).toBe(2);
      expect(component.shownDone().map((task) => task.id)).toEqual(['d1', 'd2']);
      expect(component.headerCount()).toBe(2);

      // Done cards don't move; open ones reorder among themselves, the done
      // ones keeping their places in the order.
      const emit = spyOn(component.adjacentPanel, 'emit');
      component.reorder('d1', 'up');
      component.moveToAdjacent('d2', 1);
      expect(emit).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
      component.reorder('b', 'up');
      expect(dispatchSpy).toHaveBeenCalledOnceWith(
        BoardsActions.updatePanelCfgTaskIds({
          panelId: 'p',
          taskIds: ['b', 'd1', 'a', 'd2'],
        }),
      );
    });

    it('caps open and done cards together until "Show all"', async () => {
      await setup([
        ...ids(90).map((id) => mkTask({ id })),
        ...ids(20, 'd').map((id) => mkTask({ id, isDone: true })),
      ]);
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();

      expect(component.shownMain().length).toBe(90);
      expect(component.shownDone().length).toBe(PANEL_SHOWN_LIMIT - 90);
      expect(component.hasHiddenItems()).toBeTrue();
      component.isShowAll.set(true);
      expect(component.shownDone().length).toBe(20);
      expect(component.hasHiddenItems()).toBeFalse();
    });

    it('shows done cards inline in a column of done tasks', async () => {
      await setup([mkTask({ id: 'd1', isDone: true })]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        taskDoneState: BoardPanelCfgTaskDoneState.Done,
      });
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelectorAll('.drop-list planner-task').length).toBe(1);
      expect(el.querySelectorAll('.task-items > planner-task').length).toBe(0);
      expect(component.headerCount()).toBe(1);
    });

    it('leaves a column past its first or last card for the panel above or below', async () => {
      await setup(['a', 'b'].map((id) => mkTask({ id })));
      fixture.componentRef.setInput('panelCfg', { ...DEFAULT_PANEL_CFG, id: 'p' });
      fixture.detectChanges();
      const card = (id: string): HTMLElement => {
        const el = document.createElement('planner-task');
        el.dataset.taskId = id;
        return el;
      };
      spyOn(component, 'rows').and.returnValue([card('a'), card('b')]);
      const emitted: unknown[] = [];
      component.adjacentPanel.subscribe((ev) => emitted.push(ev));

      component.navigate('b', 'ArrowDown');
      component.navigate('a', 'ArrowUp');
      component.navigate('b', 'ArrowLeft');
      expect(emitted).toEqual([
        { direction: 'down', rowIndex: 0 },
        { direction: 'up', rowIndex: Number.MAX_SAFE_INTEGER },
        { direction: -1, rowIndex: 1 },
      ]);
    });
  });

  // A view's rules can name a tag that doesn't exist (the default views' tags
  // before they are created). No move or add may write such an id into a task:
  // it would fail the related-data check and trigger data repair.
  describe('a rule naming a tag that does not exist', () => {
    const drag = (task: TaskCopy): any => ({ data: task });
    const panel = (overrides: Partial<BoardPanelCfg>): BoardPanelCfg =>
      ({ ...DEFAULT_PANEL_CFG, id: 'p', taskIds: [], ...overrides }) as BoardPanelCfg;

    beforeEach(() => {
      existingTagIds.set(TEST_TAG_IDS.filter((id) => id !== 'need'));
    });

    it('refuses moves and existing tasks, and takes no new ones, when it is required', async () => {
      const task = mkTask({ id: 'a', tagIds: ['keep'] });
      await setup([task]);
      fixture.componentRef.setInput('panelCfg', panel({ includedTagIds: ['need'] }));
      fixture.componentRef.setInput('isListLayout', true);
      fixture.detectChanges();

      expect(component.canEnter(task)).toBeFalse();
      expect(component.canEnterCard(drag(task))).toBeFalse();
      expect(await component.moveTasks(['a'])).toBeFalse();
      expect(snackOpenSpy).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ msg: T.F.BOARDS.V.S_CANT_MOVE_HERE }),
      );
      // An existing task picked in an add bar is left unchanged.
      await component.afterTaskAdd({
        taskId: 'a',
        isAddToBottom: false,
        isNewTask: false,
      });
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(component.isAddTaskHidden()).toBeTrue();
      expect(component.newTaskTarget()).toBeNull();
    });

    it('takes the task once the tag exists (created here or on another device)', async () => {
      const task = mkTask({ id: 'a', tagIds: ['keep'] });
      await setup([task]);
      fixture.componentRef.setInput('panelCfg', panel({ includedTagIds: ['need'] }));
      fixture.detectChanges();
      expect(component.canEnter(task)).toBeFalse();

      existingTagIds.set(TEST_TAG_IDS);
      expect(component.canEnter(task)).toBeTrue();
      expect(component.isAddTaskHidden()).toBeFalse();
      expect(await component.moveTasks(['a'])).toBeTrue();
      expect(dispatchedTagIds()).toEqual([['keep', 'need']]);
    });

    it('accepts tasks when the missing tag is only excluded', async () => {
      const task = mkTask({ id: 'a', tagIds: ['keep'] });
      await setup([task]);
      fixture.componentRef.setInput('panelCfg', panel({ excludedTagIds: ['need'] }));
      fixture.detectChanges();

      expect(component.canEnter(task)).toBeTrue();
      expect(component.isAddTaskHidden()).toBeFalse();
      expect(await component.moveTasks(['a'])).toBeTrue();
      expect(snackOpenSpy).not.toHaveBeenCalled();
    });

    it('with "any of" required tags admits a task that has an existing one', async () => {
      const tagged = mkTask({ id: 'a', tagIds: ['keep'] });
      const untagged = mkTask({ id: 'b', tagIds: [] });
      await setup([tagged, untagged]);
      fixture.componentRef.setInput(
        'panelCfg',
        panel({ includedTagIds: ['need', 'keep'], includedTagsMatch: 'any' }),
      );
      fixture.detectChanges();

      expect(component.canEnter(tagged)).toBeTrue();
      // It would get the first required tag, the missing one.
      expect(component.canEnter(untagged)).toBeFalse();
      expect(await component.moveTasks(['a'])).toBeTrue();
      expect(dispatchedTagIds()).toEqual([]);
    });
  });

  describe('section "+"', () => {
    const section = (overrides: Partial<BoardPanelCfg> = {}): BoardPanelCfg =>
      ({
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        title: 'Later',
        taskIds: [],
        ...overrides,
      }) as BoardPanelCfg;

    const render = async (panel: BoardPanelCfg): Promise<HTMLElement> => {
      await setup([mkTask({ id: 'a' })]);
      fixture.componentRef.setInput('panelCfg', panel);
      fixture.componentRef.setInput('isListLayout', true);
      fixture.componentRef.setInput('isSection', true);
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    };

    it('replaces the add row with a header "+" that opens the add bar, also when collapsed', async () => {
      const el = await render(section());
      expect(el.querySelector('add-task-inline')).toBeNull();
      const add = component.addButton()!;
      expect(add.getAttribute('aria-label')).toBe(T.F.BOARDS.V.ADD_TASK_TO);
      expect(el.querySelector('add-task-bar')).toBeNull();

      component.isSectionExpanded.set(false);
      fixture.detectChanges();
      let headerClick: Event | undefined;
      el.querySelector('collapsible')!.addEventListener('click', (ev) => {
        headerClick = ev;
      });
      add.click();
      fixture.detectChanges();

      // The click goes on (an open add bar elsewhere closes on it), marked as
      // handled so the section header doesn't toggle.
      expect(headerClick?.defaultPrevented).toBeTrue();
      expect(component.isSectionExpanded()).toBeTrue();
      const bar = el.querySelector('add-task-bar')!;
      expect(bar).not.toBeNull();
      // At the top of the section body, above its rows.
      expect(bar.compareDocumentPosition(el.querySelector('task-list')!)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it('closes the add bar on Escape and focuses the "+"', async () => {
      const el = await render(section());
      document.body.appendChild(el);
      const add = component.addButton()!;
      add.click();
      fixture.detectChanges();

      el.querySelector('add-task-bar')!.dispatchEvent(new CustomEvent('closed'));
      fixture.detectChanges();
      expect(el.querySelector('add-task-bar')).toBeNull();
      expect(document.activeElement).toBe(add);
      el.remove();
    });

    it('drops the open add bar when the section collapses', async () => {
      const el = await render(section());
      component.addButton()!.click();
      fixture.detectChanges();
      expect(el.querySelector('add-task-bar')).not.toBeNull();

      component.onSectionExpandedChange(false);
      fixture.detectChanges();
      component.onSectionExpandedChange(true);
      fixture.detectChanges();
      expect(component.isAddOpen()).toBeFalse();
      expect(el.querySelector('add-task-bar')).toBeNull();
    });

    it('has no "+" where the section takes no new tasks', async () => {
      const el = await render(section({ dueState: 'overdue' }));
      expect(component.addButton()).toBeNull();
      expect(el.querySelector('[data-add-task-btn]')).toBeNull();
    });
  });

  describe('due date rule', () => {
    // The mocked logical today is 2026-09-12.
    it('schedules moved tasks for the panel day without the schedule dialog', async () => {
      const tasks = ['a', 'b'].map((id) => mkTask({ id }));
      await setup(tasks);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        dueState: 'tomorrow',
        scheduledState: 2,
      });
      fixture.detectChanges();
      const open = jasmine.createSpy('open');
      TestBed.inject(MatDialog).open = open;

      expect(await component.moveTasks(['a', 'b'])).toBeTrue();

      expect(open).not.toHaveBeenCalled();
      expect(scheduleForSpy).toHaveBeenCalledOnceWith(
        { date: dateStrToUtcDate('2026-09-13'), time: null, remindOption: null },
        tasks,
        true,
      );
    });

    it('marks the date an "unscheduled" panel clears as not picked by the user', async () => {
      await setup([mkTask({ id: 'a', dueDay: '2026-09-15' })]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        scheduledState: 3,
      });
      fixture.detectChanges();

      expect(await component.moveTasks(['a'])).toBeTrue();
      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.unscheduleTask({
          id: 'a',
          isSkipToast: true,
          isIndirectDateChange: true,
        }),
      );
    });

    it('leaves tasks that already match where they are', async () => {
      await setup([mkTask({ id: 'a', dueDay: '2026-09-15' })]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        dueState: 'next7Days',
      });
      fixture.detectChanges();

      expect(await component.moveTasks(['a'])).toBeTrue();
      expect(scheduleForSpy).not.toHaveBeenCalled();
    });

    it('refuses the whole move when one task cannot become overdue', async () => {
      await setup([mkTask({ id: 'a', dueDay: '2026-09-01' }), mkTask({ id: 'b' })]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        dueState: 'overdue',
      });
      fixture.detectChanges();

      expect(await component.moveTasks(['a', 'b'])).toBeFalse();
      expect(snackOpenSpy).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ msg: T.F.BOARDS.V.S_CANT_MOVE_HERE }),
      );
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(dispatchedTagIds()).toEqual([]);
      expect(scheduleForSpy).not.toHaveBeenCalled();
      expect(component.isMoving()).toBeFalse();
    });

    it('schedules an existing task added inline for the panel day; a new one keeps the bar day', async () => {
      const tasks = [mkTask({ id: 'new' }), mkTask({ id: 'old' })];
      await setup(tasks);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        dueState: 'today',
      });
      fixture.detectChanges();
      const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

      await component.afterTaskAdd({
        taskId: 'new',
        isAddToBottom: true,
        isNewTask: true,
      });
      await flush();
      await component.afterTaskAdd({
        taskId: 'old',
        isAddToBottom: true,
        isNewTask: false,
      });

      const today = {
        date: dateStrToUtcDate('2026-09-12'),
        time: null,
        remindOption: null,
      };
      expect(scheduleForSpy.calls.allArgs()).toEqual([[today, [tasks[1]], true]]);
    });

    it('prefills the panel day and tags as chips, and tells when a change hides the task', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        dueState: 'today',
        priorityRule: '3',
      });
      fixture.detectChanges();

      const prefill = component.newTaskPrefill();
      expect(prefill.fields).toEqual({ dueDay: '2026-09-12', priority: 3 });
      // A different bar priority hides the task in this panel (#11976).
      expect(prefill.isHidden({ ...prefill.fields, priority: 2 })).toBeTrue();
      expect(prefill.isHidden({ ...prefill.fields, priority: null })).toBeTrue();
      expect(component.newTaskBarFields()).toEqual(
        jasmine.objectContaining({ priority: 3 }),
      );
      expect(prefill.isHidden(prefill.fields)).toBeFalse();
      // No project picked in the bar: the default one, not none.
      expect(prefill.isHidden({ ...prefill.fields, projectId: undefined })).toBeFalse();
      expect(prefill.isHidden({})).toBeTrue();
      expect(prefill.isHidden({ dueDay: '2026-09-20' })).toBeTrue();
    });

    it('prefills the tags all of which a section needs; removing one hides the task', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        includedTagIds: ['need', 'keep'],
      });
      fixture.detectChanges();

      const prefill = component.newTaskPrefill();
      expect(prefill.fields).toEqual({ tagIds: ['need', 'keep'] });
      expect(prefill.isHidden(prefill.fields)).toBeFalse();
      expect(prefill.isHidden({ tagIds: ['keep', 'need', 'x'] })).toBeFalse();
      expect(prefill.isHidden({ tagIds: ['keep'] })).toBeTrue();
    });

    it('sets priority (in the task update) and the deadline a column asks for', async () => {
      const task = mkTask({ id: 'a' });
      await setup([task]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        priorityRule: '3',
        // Week of 2026-09-07 (weeks start on Monday here): "due by" its last day.
        deadlineState: 'thisWeek',
      });
      fixture.detectChanges();

      expect(await component.moveTasks(['a'])).toBeTrue();

      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({ task: { id: 'a', changes: { priority: 3 } } }),
      );
      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.setDeadline({
          taskId: 'a',
          deadlineDay: '2026-09-13',
          isSkipSnack: true,
          isIndirectDateChange: true,
        }),
      );
      // New tasks get the priority on creation.
      expect(component.additionalTaskFields()).toEqual(
        jasmine.objectContaining({ priority: 3 }),
      );
    });

    // #11976: in a Priority view the global add bar adds into the first
    // (High) panel, whose priority rule must not overwrite the priority the
    // bar parsed from a p2/p3 token (or picked) for the new task.
    ([2, 1] as const).forEach((priority) => {
      it(`keeps a new task's priority ${priority} instead of forcing the panel's High`, async () => {
        const task = mkTask({ id: 'a', priority });
        await setup([task]);
        fixture.componentRef.setInput('panelCfg', {
          ...DEFAULT_PANEL_CFG,
          id: 'p',
          priorityRule: '3',
        });
        fixture.detectChanges();

        await component.afterTaskAdd({
          taskId: 'a',
          isAddToBottom: false,
          isNewTask: true,
        });

        const priorityChanges = dispatchSpy.calls
          .allArgs()
          .map(([action]) => action)
          .filter(
            (action) =>
              action.type === TaskSharedActions.updateTask.type &&
              action.task.changes.priority !== undefined,
          );
        expect(priorityChanges).toEqual([]);
      });
    });

    it('still sets the panel priority on an existing task added to the panel', async () => {
      const task = mkTask({ id: 'a', priority: 2 });
      await setup([task]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        priorityRule: '3',
      });
      fixture.detectChanges();

      await component.afterTaskAdd({
        taskId: 'a',
        isAddToBottom: false,
        isNewTask: false,
      });

      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({ task: { id: 'a', changes: { priority: 3 } } }),
      );
    });

    it('clears priority with null (so it syncs), removes the deadline and tags', async () => {
      const task = mkTask({
        id: 'a',
        priority: 3,
        deadlineDay: '2026-09-20',
        tagIds: ['x'],
      });
      await setup([task]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        priorityRule: 'none',
        deadlineState: 'none',
        isUntagged: true,
      });
      fixture.detectChanges();

      expect(await component.moveTasks(['a'])).toBeTrue();

      // `undefined` would be dropped from the synced op (#9776).
      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.updateTask({
          task: { id: 'a', changes: { tagIds: [], priority: null } },
        }),
      );
      expect(dispatchSpy).toHaveBeenCalledWith(
        TaskSharedActions.removeDeadline({
          taskId: 'a',
          isSkipSnack: true,
          isIndirectDateChange: true,
        }),
      );
    });

    it('hides the "+" where a new task can never match', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        estimateRule: '3600000',
      });
      fixture.detectChanges();
      expect(component.isAddTaskHidden()).toBeTrue();
    });

    it('lets only already overdue tasks enter an overdue panel and hides its "+"', async () => {
      await setup([]);
      fixture.componentRef.setInput('panelCfg', {
        ...DEFAULT_PANEL_CFG,
        id: 'p',
        dueState: 'overdue',
      });
      fixture.detectChanges();

      const drag = (task: TaskCopy): any => ({ data: task });
      expect(component.canEnterCard(drag(mkTask({ dueDay: '2026-09-01' })))).toBeTrue();
      expect(component.canEnterCard(drag(mkTask({ dueDay: '2026-09-12' })))).toBeFalse();
      expect(component.isAddTaskHidden()).toBeTrue();
    });
  });

  it('cross-panel drop with AND-excluded strips only the FIRST excluded and adds first missing included', async () => {
    // Arrange — target panel: includes 'need' (any), excludes ['x','y'] (all)
    const task = mkTask({ id: 't1', tagIds: ['x', 'y', 'keep'] });
    await setup([task]);
    const panelCfg = {
      id: 'target',
      title: 'Target',
      taskIds: [],
      includedTagIds: ['need'],
      includedTagsMatch: 'any',
      excludedTagIds: ['x', 'y'],
      excludedTagsMatch: 'all',
      taskDoneState: 1,
      scheduledState: 1,
      isParentTasksOnly: false,
      projectIds: [''],
    } as BoardPanelCfg;
    fixture.componentRef.setInput('panelCfg', panelCfg);
    fixture.detectChanges();

    // Act
    await component.drop(mkDropEvent({ panelCfg, task }));

    // Assert — only 'x' stripped (first excluded), 'need' appended
    expect(dispatchedTagIds()).toEqual([['y', 'keep', 'need']]);
  });

  it('cross-panel drop with OR-included and no exclusion adds the first required tag', async () => {
    // Arrange — target panel: includes ['need'] in 'any' mode, no exclusions
    const task = mkTask({ id: 't1', tagIds: ['other'] });
    await setup([task]);
    const panelCfg = {
      id: 'target',
      title: 'Target',
      taskIds: [],
      includedTagIds: ['need'],
      includedTagsMatch: 'any',
      excludedTagIds: [],
      taskDoneState: 1,
      scheduledState: 1,
      isParentTasksOnly: false,
      projectIds: [''],
    } as BoardPanelCfg;
    fixture.componentRef.setInput('panelCfg', panelCfg);
    fixture.detectChanges();

    // Act
    await component.drop(mkDropEvent({ panelCfg, task }));

    // Assert — 'need' appended, 'other' preserved
    expect(dispatchedTagIds()).toEqual([['other', 'need']]);
  });

  // TODAY_TAG is selectable in the board tag picker (isShowMyDayTag), but it is
  // virtual — writing it to task.tagIds violates ARCHITECTURE-DECISIONS #2 and
  // syncs the corruption to every device.
  it('cross-panel drop never writes the virtual TODAY_TAG into the task', async () => {
    // Arrange
    const task = mkTask({ id: 't1', tagIds: ['other'] });
    await setup([task]);
    const panelCfg = {
      id: 'target',
      title: 'Target',
      taskIds: [],
      includedTagIds: [TODAY_TAG.id, 'need'],
      excludedTagIds: [],
      taskDoneState: 1,
      scheduledState: 1,
      isParentTasksOnly: false,
      projectIds: [''],
    } as BoardPanelCfg;
    fixture.componentRef.setInput('panelCfg', panelCfg);
    fixture.detectChanges();

    // Act
    await component.drop(mkDropEvent({ panelCfg, task }));

    // Assert — no task can carry the virtual Today tag, so no change makes it
    // match this column: the move is refused instead of writing 'need' alone.
    expect(dispatchedTagIds()).toEqual([]);
    expect(snackOpenSpy).toHaveBeenCalled();
  });

  // The AND-exclude list contains My Day, which `doesTaskMatchPanel` can never
  // see on a task — so that exclusion is already inert and no real tag ('x'/'y')
  // may be stripped to satisfy it. Only the legacy TODAY_TAG on the task itself
  // and the missing required tag are rewritten.
  it('adds an existing task by rewriting real tags without updating board order', async () => {
    const task = mkTask({
      id: 't1',
      tagIds: [TODAY_TAG.id, 'x', 'y', 'keep'],
    });
    await setup([task]);
    const panelCfg = {
      id: 'target',
      title: 'Target',
      taskIds: [],
      includedTagIds: [TODAY_TAG.id, 'need'],
      includedTagsMatch: 'any',
      excludedTagIds: [TODAY_TAG.id, 'x', 'y'],
      excludedTagsMatch: 'all',
      taskDoneState: 1,
      scheduledState: 3,
      isParentTasksOnly: false,
      projectIds: [''],
    } as BoardPanelCfg;
    fixture.componentRef.setInput('panelCfg', panelCfg);
    fixture.detectChanges();

    await component.afterTaskAdd({
      taskId: task.id,
      isAddToBottom: false,
      isNewTask: false,
    });

    expect(dispatchedTagIds()).toEqual([['x', 'y', 'keep', 'need']]);
    expect(dispatchSpy).not.toHaveBeenCalledWith(
      jasmine.objectContaining({ type: BoardsActions.updatePanelCfgTaskIds.type }),
    );
  });

  it('never writes the virtual TODAY_TAG into a task when the column requires My Day', async () => {
    const task = mkTask({ id: 't1', tagIds: ['keep'] });
    await setup([task]);
    const panelCfg = {
      id: 'target',
      title: 'Target',
      taskIds: [],
      includedTagIds: [TODAY_TAG.id, 'need'],
      includedTagsMatch: 'all',
      excludedTagIds: [],
      taskDoneState: 1,
      scheduledState: 3,
      isParentTasksOnly: false,
      projectIds: [''],
    } as BoardPanelCfg;
    fixture.componentRef.setInput('panelCfg', panelCfg);
    fixture.detectChanges();

    await component.afterTaskAdd({
      taskId: task.id,
      isAddToBottom: false,
      isNewTask: false,
    });

    // No task can carry the virtual Today tag, so nothing makes it match.
    expect(dispatchedTagIds()).toEqual([]);
  });
});

/**
 * `addButton()` feeds focus recovery and `onAddButtonKeydown`, which turns
 * ArrowLeft/Right into a jump to the neighbouring panel. It is the column's
 * header "+"; a button of the open add-task bar must never be mistaken for it,
 * or arrow keys typed while adding a task would jump panels.
 */
describe('BoardPanelComponent - add button lookup', () => {
  const setupColumn = async (
    panel: Partial<BoardPanelCfg> = {},
  ): Promise<ComponentFixture<BoardPanelComponent>> => {
    await TestBed.configureTestingModule({
      imports: [BoardPanelComponent],
      providers: [
        provideTranslateService({ loader: provideTranslateLoader(TranslateNoOpLoader) }),
        ...PLANNER_TASK_PROVIDERS,
        provideMockStore({}),
        provideMockActions(() => new ReplaySubject(1)),
        {
          provide: Store,
          useValue: {
            select: () => of([]),
            selectSignal: daySelectSignal,
            dispatch: jasmine.createSpy('dispatch'),
          },
        },
        { provide: TaskService, useValue: { currentTaskId: signal(null) } },
        { provide: MatDialog, useValue: {} },
        { provide: WorkContextService, useValue: {} },
        { provide: ProjectService, useValue: { getProjectsWithoutId$: () => of([]) } },
      ],
    })
      .overrideComponent(BoardPanelCardsComponent, {
        remove: { imports: [AddTaskBarComponent] },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      })
      .overrideComponent(BoardPanelRowsComponent, {
        remove: { imports: [AddTaskBarComponent] },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      })
      .overrideComponent(PlannerTaskComponent, {
        set: { template: '<div>Mock Task</div>', inputs: ['task'] },
      })
      .compileComponents();

    const fixture = TestBed.createComponent(BoardPanelComponent);
    fixture.componentRef.setInput('panelCfg', {
      ...DEFAULT_PANEL_CFG,
      id: 'panel',
      title: 'Todo',
      taskIds: [],
      ...panel,
    } as BoardPanelCfg);
    fixture.detectChanges();
    return fixture;
  };

  it('is the header "+", at its end, also while the add-task bar is open', async () => {
    const fixture = await setupColumn();
    const component = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;
    const add = component.addButton()!;
    expect(add.parentElement?.tagName).toBe('HEADER');
    // The column's title edits it; there is no separate edit button.
    expect(add.parentElement?.lastElementChild).toBe(add);
    expect(el.querySelector(`header [aria-label="${T.G.EDIT}"]`)).toBeNull();
    expect(add.getAttribute('aria-label')).toBe(T.F.BOARDS.V.ADD_TASK_TO);
    expect(el.querySelector('add-task-inline')).toBeNull();

    add.click();
    fixture.detectChanges();
    const bar = el.querySelector('add-task-bar')!;
    // Between the header and the cards.
    expect(bar.previousElementSibling?.tagName).toBe('HEADER');
    expect(bar.nextElementSibling?.classList).toContain('task-items');
    bar.appendChild(document.createElement('button'));
    expect(component.addButton()).toBe(add);
  });

  it('returns focus to the "+" after Escape, not after a click outside', async () => {
    const fixture = await setupColumn();
    const component = fixture.componentInstance;
    const el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    const add = component.addButton()!;

    add.click();
    fixture.detectChanges();
    el.querySelector('add-task-bar')!.dispatchEvent(new CustomEvent('done'));
    fixture.detectChanges();
    expect(el.querySelector('add-task-bar')).toBeNull();
    expect(document.activeElement).not.toBe(add);

    add.click();
    fixture.detectChanges();
    el.querySelector('add-task-bar')!.dispatchEvent(new CustomEvent('closed'));
    fixture.detectChanges();
    expect(el.querySelector('add-task-bar')).toBeNull();
    expect(document.activeElement).toBe(add);
    el.remove();
  });

  it('is absent where the column takes no new tasks', async () => {
    const fixture = await setupColumn({ dueState: 'overdue' });
    expect(fixture.componentInstance.addButton()).toBeNull();
  });

  describe("the column's title", () => {
    it('is a button named by the title that edits the column', async () => {
      const fixture = await setupColumn();
      const el = fixture.nativeElement as HTMLElement;
      const edits: unknown[] = [];
      fixture.componentInstance.editColumn.subscribe((v) => edits.push(v));
      const title = el.querySelector<HTMLElement>('header > .title')!;
      expect(title.getAttribute('role')).toBe('button');
      expect(title.getAttribute('tabindex')).toBe('0');
      expect(title.hasAttribute('aria-label')).toBeFalse();
      expect(title.textContent?.trim()).toBe('Todo');

      title.click();
      title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      const space = new KeyboardEvent('keydown', { key: ' ', cancelable: true });
      title.dispatchEvent(space);
      expect(edits.length).toBe(3);
      expect(space.defaultPrevented).toBeTrue();
    });

    it('takes the focus in an empty column without a "+"', async () => {
      const fixture = await setupColumn({ dueState: 'overdue' });
      const el = fixture.nativeElement as HTMLElement;
      document.body.appendChild(el);
      fixture.componentInstance.focusRow(0);
      expect(document.activeElement).toBe(el.querySelector('header > .title'));
      el.remove();
    });

    it('leaves sideways with the arrow keys', async () => {
      const fixture = await setupColumn();
      const el = fixture.nativeElement as HTMLElement;
      const jumps: unknown[] = [];
      fixture.componentInstance.adjacentPanel.subscribe((v) => jumps.push(v));
      el.querySelector('header > .title')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      expect(jumps).toEqual([{ direction: 1, rowIndex: 0 }]);
    });
  });
});
