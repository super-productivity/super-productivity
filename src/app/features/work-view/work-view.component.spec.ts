import {
  ComponentFixture,
  discardPeriodicTasks,
  fakeAsync,
  TestBed,
  tick,
} from '@angular/core/testing';
import {
  Component,
  ElementRef,
  Input,
  NO_ERRORS_SCHEMA,
  OnInit,
  signal,
  WritableSignal,
} from '@angular/core';
import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { MatMenu } from '@angular/material/menu';
import { ActivatedRoute, Router } from '@angular/router';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { TranslatePipe, provideTranslateService } from '@ngx-translate/core';
import { BehaviorSubject, Observable, of, Subject } from 'rxjs';

import { WorkViewComponent } from './work-view.component';
import { OnboardingHintService } from '../onboarding/onboarding-hint.service';
import type { TaskAddEvent } from '../tasks/add-task-bar/add-task-bar.component';
import { TaskService } from '../tasks/task.service';
import { TaskArchiveOrchestratorService } from '../tasks/task-archive-orchestrator.service';
import { TakeABreakService } from '../take-a-break/take-a-break.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { TaskViewCustomizerService } from '../task-view-customizer/task-view-customizer.service';
import { WorkContextService } from '../work-context/work-context.service';
import { PluginBridgeService } from '../../plugins/plugin-bridge.service';
import { ProjectService } from '../project/project.service';
import { SectionService } from '../section/section.service';
import { Section } from '../section/section.model';
import { SnackService } from '../../core/snack/snack.service';
import { SnackParams } from '../../core/snack/snack.model';
import { GlobalConfigService } from '../config/global-config.service';
import { Task, TaskWithSubTasks } from '../tasks/task.model';
import { TaskFocusService } from '../tasks/task-focus.service';
import { AddSubtaskInputComponent } from '../tasks/add-subtask-input/add-subtask-input.component';
import { AddSubtaskInputService } from '../tasks/add-subtask-input/add-subtask-input.service';
import { PLAINSPACE_PROJECT_ROWS } from '../plainspace/plainspace-shared-task.model';
import { T } from '../../t.const';
import { DEFAULT_OPTIONS } from '../task-view-customizer/types';
import { DEFAULT_TASK_REPEAT_CFG } from '../task-repeat-cfg/task-repeat-cfg.model';
import {
  selectLaterTodayTasksWithSubTasks,
  selectOverdueTasksWithSubTasks,
  selectRepeatCfgIdsWithUndoneInstance,
} from '../tasks/store/task.selectors';
import {
  selectTaskRepeatCfgsByProjectId,
  selectTaskRepeatCfgsByTagId,
} from '../task-repeat-cfg/store/task-repeat-cfg.selectors';
import {
  selectStartOfNextDayDiffMs,
  selectTodayStr,
} from '../../root-store/app-state/app-state.selectors';
import { CalendarIntegrationService } from '../calendar-integration/calendar-integration.service';
import { TODAY_TAG } from '../tag/tag.const';
import { INBOX_PROJECT } from '../project/project.const';
import { LS } from '../../core/persistence/storage-keys.const';
import { getDbDateStr } from '../../util/get-db-date-str';
import { getEndOfTodayTime } from '../tasks/util/later-today-window';
import { CollapsibleComponent } from '../../ui/collapsible/collapsible.component';
import { MsToStringPipe } from '../../ui/duration/ms-to-string.pipe';
import { ScheduledDateGroupPipe } from '../../ui/pipes/scheduled-date-group.pipe';
import { provideEmptyNestedTaskService } from '../tasks/nested-task.test-helper';
import { NestedTaskService } from '../tasks/nested-task.service';

/** `listModelId` of every task-list with rows created while rendering the real template. */
const createdTaskListIds: string[] = [];

@Component({ selector: 'task-list', template: '' })
class TaskListStubComponent implements OnInit {
  @Input({ required: true }) listModelId!: string;
  @Input({ required: true }) tasks!: TaskWithSubTasks[];

  ngOnInit(): void {
    // On creation: projected content is created even when never rendered. The
    // drop target in the header of a collapsed section has no rows to build.
    if (this.tasks.length) {
      createdTaskListIds.push(this.listModelId);
    }
  }
}

/** Shape the customizer emits, narrowed to what these specs vary. */
type CustomizedStub = {
  list: TaskWithSubTasks[];
  grouped?: Record<string, TaskWithSubTasks[]>;
};

/**
 * Tests for the constructor effect() in WorkViewComponent that deselects the
 * currently selected task when it is no longer present in any visible task list
 * (undone / done / later / overdue / backlog). When the task view customizer
 * filters the undone list, the selected task must also be present in the
 * customized visible list. These tests exercise the real component; the
 * template is overridden to a no-op so we don't have to stand up every child
 * component.
 */

const buildTask = (id: string, subTasks: TaskWithSubTasks[] = []): TaskWithSubTasks =>
  ({ id, subTasks }) as unknown as TaskWithSubTasks;

type ServiceStub = Record<string, unknown>;

/**
 * Mutable so a spec can switch work context after the TestBed is configured —
 * the component reads `activeWorkContextId` as a plain property, and a spread
 * would freeze the value at configuration time.
 */
const activeContext = { id: 'ctx' };

/**
 * One TestBed setup for the whole file: each block overrides only the stub
 * members it exercises, and everything else stays the minimal surface the
 * component touches while constructing.
 */
const configureWorkViewTestBed = (
  overrides: {
    taskService?: ServiceStub;
    onboardingHintService?: ServiceStub;
    taskArchiveOrchestrator?: ServiceStub;
    customizerService?: ServiceStub;
    sectionService?: ServiceStub;
    projectService?: ServiceStub;
    queryParams$?: Observable<Record<string, string>>;
    /** Drives `isOnTodayList()`, which gates the Overdue/Later Today panels. */
    isTodayList?: boolean;
    /** Overrides the active list; defaults to TODAY or a plain project via `isTodayList`. */
    activeWorkContext?: { id: string; type: string };
    hasTasksToWorkOn?: boolean;
    /** Plugin id embedded in the work-view body; replaces the whole task list. */
    embedPluginId?: string | null;
    /** What "move done to archive" sweeps; may exceed the rendered Done list. */
    doneTasksToArchive?: TaskWithSubTasks[];
    /** Renders the real template with a stub task-list; other children are skipped. */
    isTemplateRendered?: boolean;
  } = {},
): void => {
  const workContextService = {
    get activeWorkContextId(): string {
      return activeContext.id;
    },
    undoneTasks$: of([]),
    doneTasksToArchive$: of(overrides.doneTasksToArchive ?? []),
    todayRemainingInProject$: of(0),
    estimateRemainingToday$: of(0),
    workingToday$: of(0),
    breakTimeToday$: of(0),
    isTodayList$: of(overrides.isTodayList ?? false),
    activeWorkContextId$: of('ctx'),
    activeWorkContextTypeAndId$: of({ activeType: 'PROJECT', activeId: 'ctx' }),
    activeWorkContext$: of(
      overrides.activeWorkContext ??
        (overrides.isTodayList
          ? { id: TODAY_TAG.id, type: 'TAG' }
          : { id: 'ctx', type: 'PROJECT' }),
    ),
    isActiveWorkContextProject$: of(true),
    isContextChanging$: of(false),
    isContextChangingWithDelay$: of(false),
    isHasTasksToWorkOn$: of(overrides.hasTasksToWorkOn ?? true),
    doneTodayArchived$: of(0),
    workingTodayArchived$: of(0),
  };

  // Reset the shared mutable context: a block that switched it to TODAY would
  // otherwise decide the starting context of every later block, since Jasmine
  // randomizes spec order.
  activeContext.id = 'ctx';

  TestBed.configureTestingModule({
    imports: [WorkViewComponent],
    providers: [
      provideTranslateService(),
      provideNoopAnimations(),
      provideMockStore({ initialState: {} }),
      provideEmptyNestedTaskService(),
      {
        provide: OnboardingHintService,
        useValue: {
          isAwaitingFirstTask: signal(false),
          ...overrides.onboardingHintService,
        },
      },
      {
        provide: TaskService,
        useValue: {
          selectedTaskId: signal<string | null>(null),
          setSelectedId: () => {},
          ...overrides.taskService,
        },
      },
      {
        provide: TaskArchiveOrchestratorService,
        useValue: {
          moveToArchive: () => Promise.resolve(),
          ...overrides.taskArchiveOrchestrator,
        },
      },
      {
        provide: TakeABreakService,
        useValue: { resetTimer: () => {}, timeWorkingWithoutABreak$: of(0) },
      },
      {
        provide: LayoutService,
        useValue: {
          isXs: signal(false),
          isWorkViewScrolled: { set: () => {} },
          showAddTaskBar: () => {},
          highlightTaskBriefly: () => {},
        },
      },
      {
        provide: TaskViewCustomizerService,
        useValue: {
          customizeUndoneTasks: () => of({ list: [] as TaskWithSubTasks[] }),
          isCustomized: signal(false),
          selectedFilter: signal({ type: null }),
          ...overrides.customizerService,
        },
      },
      { provide: WorkContextService, useValue: workContextService },
      {
        provide: PluginBridgeService,
        useValue: {
          workContextEmbedPluginId: signal<string | null>(
            overrides.embedPluginId ?? null,
          ),
        },
      },
      {
        provide: ProjectService,
        useValue: { onMoveToBacklog$: of(), ...overrides.projectService },
      },
      {
        provide: SectionService,
        useValue: {
          getSectionsByContextId$: () => of([] as readonly Section[]),
          ...overrides.sectionService,
        },
      },
      { provide: SnackService, useValue: { open: () => {} } },
      {
        provide: CalendarIntegrationService,
        useValue: { calendarEvents$: of([]) },
      },
      {
        provide: GlobalConfigService,
        useValue: {
          appFeatures: signal({ isFinishDayEnabled: false }),
          cfg: () => ({ keyboard: { addNewTask: 'Shift+A' } }),
          localization: () => undefined,
        },
      },
      {
        provide: ActivatedRoute,
        useValue: { queryParams: overrides.queryParams$ ?? of({}) },
      },
    ],
  });

  // Stub the template and imports so children (task-list, backlog, …) don't have
  // to be instantiated; everything under test runs without rendering.
  TestBed.overrideComponent(WorkViewComponent, {
    set: overrides.isTemplateRendered
      ? {
          imports: [
            AsyncPipe,
            NgTemplateOutlet,
            TranslatePipe,
            MsToStringPipe,
            ScheduledDateGroupPipe,
            CollapsibleComponent,
            MatMenu,
            TaskListStubComponent,
            AddSubtaskInputComponent,
          ],
          schemas: [NO_ERRORS_SCHEMA],
          styles: [''],
        }
      : { template: '', imports: [], styles: [''] },
  });
};

/** Selector defaults every block needs. */
const overrideDefaultSelectors = (store: MockStore): void => {
  store.overrideSelector(selectOverdueTasksWithSubTasks, []);
  store.overrideSelector(selectLaterTodayTasksWithSubTasks, []);
  store.overrideSelector(selectTaskRepeatCfgsByProjectId, []);
  store.overrideSelector(selectTaskRepeatCfgsByTagId, []);
  store.overrideSelector(selectRepeatCfgIdsWithUndoneInstance, []);
  // real today: the component re-applies the later-today cutoff against the
  // live clock, so a frozen day would put every fixture in the past
  store.overrideSelector(selectTodayStr, getDbDateStr());
  store.overrideSelector(selectStartOfNextDayDiffMs, 0);
};

describe('WorkViewComponent', () => {
  let store: MockStore;

  // overrideSelector() calls setResult() on the GLOBAL selector singletons, and
  // NgRx MockStore does not auto-clear them between specs. Without this, the
  // frozen today/offset values (selectTodayStr, selectStartOfNextDayDiffMs) leak
  // into later specs (e.g. planner.selectors, task.selectors) under Jasmine's
  // randomized spec order and make their "today" assertions fail intermittently.
  afterEach(() => {
    store?.resetSelectors();
  });

  describe('selected task retention effect', () => {
    let selectedTaskId: ReturnType<typeof signal<string | null>>;
    let setSelectedId: jasmine.Spy;
    let customized$: BehaviorSubject<{ list: TaskWithSubTasks[] }>;
    // Indirection so a single test can swap in a source that hasn't emitted yet
    // (a plain Subject) to exercise the sentinel/readiness guard.
    let customizeSource: () => Observable<{ list: TaskWithSubTasks[] }>;
    let isCustomized: ReturnType<typeof signal<boolean>>;
    let hiddenSubtaskId: WritableSignal<string | null>;

    const createComponent = async (
      inputs: {
        undone?: TaskWithSubTasks[];
        done?: TaskWithSubTasks[];
        backlog?: TaskWithSubTasks[];
        localSubtaskParents?: TaskWithSubTasks[];
      } = {},
    ): Promise<WorkViewComponent> => {
      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', inputs.undone ?? []);
      fixture.componentRef.setInput('doneTasks', inputs.done ?? []);
      fixture.componentRef.setInput('backlogTasks', inputs.backlog ?? []);
      fixture.componentRef.setInput(
        'localSubtaskParents',
        inputs.localSubtaskParents ?? [],
      );
      fixture.detectChanges();
      return fixture.componentInstance;
    };

    beforeEach(() => {
      selectedTaskId = signal<string | null>(null);
      setSelectedId = jasmine.createSpy('setSelectedId');
      customized$ = new BehaviorSubject<{ list: TaskWithSubTasks[] }>({ list: [] });
      customizeSource = () => customized$.asObservable();
      isCustomized = signal(false);
      hiddenSubtaskId = signal<string | null>(null);
      activeContext.id = 'some-project-id';

      configureWorkViewTestBed({
        taskService: { selectedTaskId, setSelectedId },
        customizerService: {
          customizeUndoneTasks: () => customizeSource(),
          isCustomized,
        },
      });
      TestBed.overrideProvider(PLAINSPACE_PROJECT_ROWS, {
        useValue: { hideNativeTask: (task: Task) => task.id === hiddenSubtaskId() },
      });

      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
    });

    it('deselects when the task is absent from every list', async () => {
      await createComponent();
      selectedTaskId.set('ghost');
      TestBed.flushEffects();

      expect(setSelectedId).toHaveBeenCalledOnceWith(null);
    });

    it('keeps the selection when the task is in undoneTasks (existing behaviour)', async () => {
      await createComponent({ undone: [buildTask('undone-1')] });
      selectedTaskId.set('undone-1');
      TestBed.flushEffects();

      expect(setSelectedId).not.toHaveBeenCalled();
    });

    it('deselects when the customizer filters the selected undone task out', async () => {
      isCustomized.set(true);
      customized$.next({ list: [buildTask('visible-1')] });

      await createComponent({ undone: [buildTask('hidden-1'), buildTask('visible-1')] });
      selectedTaskId.set('hidden-1');
      TestBed.flushEffects();

      expect(setSelectedId).toHaveBeenCalledOnceWith(null);
    });

    it('keeps the selection when the selected undone task remains in the customized list', async () => {
      isCustomized.set(true);
      customized$.next({ list: [buildTask('visible-1')] });

      await createComponent({ undone: [buildTask('hidden-1'), buildTask('visible-1')] });
      selectedTaskId.set('visible-1');
      TestBed.flushEffects();

      expect(setSelectedId).not.toHaveBeenCalled();
    });

    it('does not deselect while the customized list has not emitted yet, then deselects once it does', async () => {
      // isCustomized() flips synchronously, but customizeUndoneTasks defers the
      // customized branch by one animation frame, so the list can lag. Use a
      // source that has not emitted: the signal stays at the sentinel initial
      // value and the deselect must be skipped (returning null) rather than
      // firing against a not-yet-ready list.
      const pendingCustomized$ = new Subject<{ list: TaskWithSubTasks[] }>();
      customizeSource = () => pendingCustomized$;
      isCustomized.set(true);

      await createComponent({ undone: [buildTask('hidden-1')] });
      selectedTaskId.set('hidden-1');
      TestBed.flushEffects();

      // List not ready yet -> skip, do not close the panel on the selected task.
      expect(setSelectedId).not.toHaveBeenCalled();

      // The filtered list lands without the selected task -> now it deselects.
      pendingCustomized$.next({ list: [buildTask('other-1')] });
      TestBed.flushEffects();

      expect(setSelectedId).toHaveBeenCalledOnceWith(null);
    });

    it('keeps the selection when the task is in doneTasks (existing behaviour)', async () => {
      await createComponent({ done: [buildTask('done-1')] });
      selectedTaskId.set('done-1');
      TestBed.flushEffects();

      expect(setSelectedId).not.toHaveBeenCalled();
    });

    it('opens a retained local subtask while its handed-off parent is hidden', async () => {
      await createComponent({
        localSubtaskParents: [buildTask('handed-off', [buildTask('my-subtask')])],
      });
      selectedTaskId.set('my-subtask');
      TestBed.flushEffects();
      expect(setSelectedId).not.toHaveBeenCalled();

      selectedTaskId.set('handed-off');
      TestBed.flushEffects();
      expect(setSelectedId).toHaveBeenCalledOnceWith(null);
    });

    it('deselects a subtask hidden by Plainspace ownership under a visible parent', async () => {
      await createComponent({ undone: [buildTask('parent', [buildTask('child')])] });
      selectedTaskId.set('child');
      TestBed.flushEffects();
      expect(setSelectedId).not.toHaveBeenCalled();

      hiddenSubtaskId.set('child');
      TestBed.flushEffects();
      expect(setSelectedId).toHaveBeenCalledOnceWith(null);
    });

    it('keeps the selection when the task is in backlogTasks (existing behaviour)', async () => {
      await createComponent({ backlog: [buildTask('backlog-1')] });
      selectedTaskId.set('backlog-1');
      TestBed.flushEffects();

      expect(setSelectedId).not.toHaveBeenCalled();
    });

    it('keeps the selection when on TODAY_TAG and task is in overdueTasks', async () => {
      activeContext.id = TODAY_TAG.id;
      store.overrideSelector(selectOverdueTasksWithSubTasks, [buildTask('overdue-1')]);
      store.refreshState();

      await createComponent();
      selectedTaskId.set('overdue-1');
      TestBed.flushEffects();

      expect(setSelectedId).not.toHaveBeenCalled();
    });

    it('deselects when NOT on TODAY_TAG even if task is in overdueTasks', async () => {
      activeContext.id = 'some-project-id';
      store.overrideSelector(selectOverdueTasksWithSubTasks, [buildTask('overdue-1')]);
      store.refreshState();

      await createComponent();
      selectedTaskId.set('overdue-1');
      TestBed.flushEffects();

      expect(setSelectedId).toHaveBeenCalledOnceWith(null);
    });

    it('does nothing when selectedTaskId is null', async () => {
      await createComponent();
      selectedTaskId.set(null);
      TestBed.flushEffects();

      expect(setSelectedId).not.toHaveBeenCalled();
    });
  });

  describe('Plainspace team view', () => {
    const createComponent = async (
      taskService?: ServiceStub,
    ): Promise<ComponentFixture<WorkViewComponent>> => {
      configureWorkViewTestBed({ isTemplateRendered: true, taskService });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', []);
      fixture.componentRef.setInput('doneTasks', []);
      fixture.componentRef.setInput('backlogTasks', []);
      return fixture;
    };

    it('keeps focus on a connected detail-panel child when its team preview appears', async () => {
      const fixture = await createComponent();
      fixture.detectChanges();
      const replacement = document.createElement('button');
      replacement.id = 'task-focus-panel-child';
      replacement.classList.add('local-copy-button');
      const root = fixture.nativeElement as HTMLElement;
      root.querySelector('.today')!.append(replacement);
      const panel = document.createElement('task-detail-panel');
      const row = document.createElement('task');
      row.id = 't-panel-child';
      row.dataset['taskId'] = 'panel-child';
      row.tabIndex = 0;
      panel.append(row);
      document.body.append(panel);

      try {
        row.focus();
        fixture.componentRef.setInput('teamRows', [
          {
            id: 'remote',
            title: 'Team task',
            isDone: false,
            isRecurring: false,
            localTaskId: 'panel-child',
          },
        ]);
        fixture.detectChanges();
        await fixture.whenStable();

        expect(document.activeElement).toBe(row);
      } finally {
        panel.remove();
        replacement.remove();
      }
    });

    it('opens the standard input for a hidden parent and restores focus to the originating child on Escape', async () => {
      const focusTaskIfPossible = jasmine.createSpy('focusTaskIfPossible');
      const addSubTaskTo = jasmine.createSpy('addSubTaskTo');
      const fixture = await createComponent({ addSubTaskTo, focusTaskIfPossible });
      fixture.componentRef.setInput('undoneTasks', [buildTask('normal-parent')]);
      fixture.componentRef.setInput('localSubtaskParents', [
        buildTask('hidden-parent', [
          buildTask('first-child'),
          buildTask('focused-child'),
        ]),
      ]);
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      const requests = TestBed.inject(AddSubtaskInputService);
      requests.requestOpen('normal-parent');
      fixture.detectChanges();
      expect(root.querySelector('add-subtask-input')).toBeNull();

      TestBed.inject(TaskFocusService).focusedTaskId.set('focused-child');
      requests.requestOpen('hidden-parent');
      fixture.detectChanges();
      await fixture.whenStable();
      const input = root.querySelector<HTMLInputElement>('add-subtask-input input')!;
      expect(requests.openRequest()).toBeNull();
      expect(root.ownerDocument.activeElement).toBe(input);

      input.value = 'New child';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      fixture.detectChanges();
      expect(addSubTaskTo).toHaveBeenCalledOnceWith('hidden-parent', {
        title: 'New child',
      });

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      fixture.detectChanges();
      await fixture.whenStable();
      expect(root.querySelector('add-subtask-input')).toBeNull();
      expect(focusTaskIfPossible).toHaveBeenCalledOnceWith('focused-child');
    });

    it('shows status instead of an empty result while Only mine is loading or unavailable', async () => {
      const fixture = await createComponent();
      fixture.componentRef.setInput('onlyMine', true);
      const root = fixture.nativeElement as HTMLElement;
      for (const [status, message] of [
        ['loading', T.PLAINSPACE.TEAM_LOADING],
        ['unavailable', T.PLAINSPACE.TEAM_UNAVAILABLE],
        ['ready', T.PLAINSPACE.NO_OPEN_TASKS_MINE],
      ]) {
        fixture.componentRef.setInput('teamOverview', {
          status,
          tasks: [],
          providerId: 'ps',
        });
        fixture.detectChanges();
        const messages = root.querySelectorAll('.team-list-message');
        expect(messages.length).toBe(1);
        expect(messages[0].textContent?.trim()).toBe(message);
      }
    });
  });

  it('keeps an upcoming child when its expired middle row is absent from the filtered list', () => {
    const middle = { ...buildTask('M'), dueWithTime: Date.now() - 60000 };
    const child = {
      ...buildTask('G'),
      dueWithTime: getEndOfTodayTime(getDbDateStr(), 0),
    };
    const visible = new BehaviorSubject({ list: [middle] });
    configureWorkViewTestBed({
      isTodayList: true,
      customizerService: { customizeUndoneTasks: () => visible },
    });
    TestBed.overrideProvider(NestedTaskService, {
      useValue: { targetById: signal({ G: 'M' }) },
    });
    store = TestBed.inject(MockStore);
    overrideDefaultSelectors(store);
    store.overrideSelector(selectLaterTodayTasksWithSubTasks, [middle, child]);
    const fixture = TestBed.createComponent(WorkViewComponent);
    fixture.componentRef.setInput('undoneTasks', [middle]);
    fixture.componentRef.setInput('doneTasks', []);
    fixture.componentRef.setInput('backlogTasks', []);
    expect(fixture.componentInstance.laterTodayTasks()).toEqual([]);

    visible.next({ list: [] });
    expect(fixture.componentInstance.laterTodayTasks()).toEqual([child]);
  });

  describe('moveDoneToArchive', () => {
    it('archives every done task, not only the ones listed on Today', async () => {
      const moveToArchive = jasmine
        .createSpy('moveToArchive')
        .and.returnValue(Promise.resolve());
      const listed = buildTask('done-today');
      const earlier = buildTask('done-earlier');
      configureWorkViewTestBed({
        isTodayList: true,
        taskArchiveOrchestrator: { moveToArchive },
        doneTasksToArchive: [listed, earlier],
      });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);

      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', []);
      fixture.componentRef.setInput('doneTasks', [listed]);
      fixture.componentRef.setInput('backlogTasks', []);
      fixture.detectChanges();

      await fixture.componentInstance.moveDoneToArchive();

      expect(moveToArchive).toHaveBeenCalledOnceWith([listed, earlier]);
    });

    it('offers History, where the archived tasks can be found again', async () => {
      const done = buildTask('done');
      configureWorkViewTestBed({
        taskArchiveOrchestrator: { moveToArchive: () => Promise.resolve() },
        doneTasksToArchive: [done],
      });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);

      await TestBed.compileComponents();
      const open = spyOn(TestBed.inject(SnackService), 'open');
      const navigate = spyOn(TestBed.inject(Router), 'navigate');
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', []);
      fixture.componentRef.setInput('doneTasks', [done]);
      fixture.componentRef.setInput('backlogTasks', []);
      fixture.detectChanges();

      await fixture.componentInstance.moveDoneToArchive();

      const snack = open.calls.mostRecent().args[0] as SnackParams;
      expect(snack.actionStr).toBe('MH.HISTORY');
      snack.actionFn?.();
      expect(navigate).toHaveBeenCalledOnceWith(['/active/history']);
    });
  });

  describe('undoneTasksBySection', () => {
    const buildSection = (id: string, taskIds: string[]): Section =>
      ({
        id,
        title: id,
        contextId: 'ctx',
        contextType: 'PROJECT',
        taskIds,
      }) as unknown as Section;

    const setup = async (
      sections: Section[],
      undone: TaskWithSubTasks[],
    ): Promise<WorkViewComponent> => {
      configureWorkViewTestBed({
        sectionService: {
          getSectionsByContextId$: () => of(sections as readonly Section[]),
        },
      });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);

      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', undone);
      fixture.componentRef.setInput('doneTasks', []);
      fixture.componentRef.setInput('backlogTasks', []);
      fixture.detectChanges();
      return fixture.componentInstance;
    };

    it('orders tasks within a section by section.taskIds, not undoneTasks order', async () => {
      // undoneTasks order is [a, b, c] but section says [c, a]
      const cmp = await setup(
        [buildSection('s1', ['c', 'a'])],
        [buildTask('a'), buildTask('b'), buildTask('c')],
      );

      const result = cmp.undoneTasksBySection();
      expect(result.dict['s1'].map((t) => t.id)).toEqual(['c', 'a']);
      expect(result.noSection.map((t) => t.id)).toEqual(['b']);
    });

    it('filters out stale ids in section.taskIds (deleted/archived tasks)', async () => {
      const cmp = await setup(
        [buildSection('s1', ['ghost', 'a', 'also-gone'])],
        [buildTask('a'), buildTask('b')],
      );

      const result = cmp.undoneTasksBySection();
      expect(result.dict['s1'].map((t) => t.id)).toEqual(['a']);
      expect(result.noSection.map((t) => t.id)).toEqual(['b']);
    });

    it('falls through to noSection when a task is in no section', async () => {
      const cmp = await setup(
        [buildSection('s1', ['a'])],
        [buildTask('a'), buildTask('b'), buildTask('c')],
      );

      const result = cmp.undoneTasksBySection();
      expect(result.dict['s1'].map((t) => t.id)).toEqual(['a']);
      // noSection preserves undoneTasks order
      expect(result.noSection.map((t) => t.id)).toEqual(['b', 'c']);
    });

    it('returns empty array for empty sections and renders all tasks in noSection', async () => {
      const cmp = await setup(
        [buildSection('s1', []), buildSection('s2', [])],
        [buildTask('a'), buildTask('b')],
      );

      const result = cmp.undoneTasksBySection();
      expect(result.dict['s1']).toEqual([]);
      expect(result.dict['s2']).toEqual([]);
      expect(result.noSection.map((t) => t.id)).toEqual(['a', 'b']);
    });

    it('puts all tasks in noSection when there are no sections', async () => {
      const cmp = await setup([], [buildTask('a'), buildTask('b')]);

      const result = cmp.undoneTasksBySection();
      expect(result.dict).toEqual({});
      expect(result.noSection.map((t) => t.id)).toEqual(['a', 'b']);
    });
  });

  describe('addToSection', () => {
    const today = getDbDateStr();
    const buildSection = (
      id: string,
      taskIds: string[],
      contextType: 'PROJECT' | 'TAG' = 'PROJECT',
    ): Section =>
      ({
        id,
        title: id,
        contextId: contextType === 'PROJECT' ? 'ctx' : TODAY_TAG.id,
        contextType,
        taskIds,
      }) as unknown as Section;

    const setup = async (opts: {
      sections: Section[];
      undone: TaskWithSubTasks[];
      createdTask: Partial<TaskWithSubTasks>;
      backlogTaskIds?: string[];
    }): Promise<{ cmp: WorkViewComponent; addSpy: jasmine.Spy }> => {
      const addSpy = jasmine.createSpy('addTaskToSection');
      configureWorkViewTestBed({
        sectionService: {
          getSectionsByContextId$: () => of(opts.sections as readonly Section[]),
          addTaskToSection: addSpy,
          updateSection: () => {},
        },
        taskService: {
          getByIdOnce$: () => of({ id: 'new', ...opts.createdTask }),
        },
        projectService: {
          getByIdOnce$: () =>
            of({ id: 'ctx', backlogTaskIds: opts.backlogTaskIds ?? [] }),
        },
      });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', opts.undone);
      fixture.componentRef.setInput('doneTasks', []);
      fixture.componentRef.setInput('backlogTasks', []);
      fixture.detectChanges();
      return { cmp: fixture.componentInstance, addSpy };
    };

    const addEvent = (isAddToBottom: boolean): TaskAddEvent => ({
      taskId: 'new',
      isAddToBottom,
      isNewTask: true,
    });

    it('adds a project task to the top of the section', async () => {
      const section = buildSection('s1', ['a']);
      const { cmp, addSpy } = await setup({
        sections: [section],
        undone: [buildTask('a'), buildTask('new')],
        createdTask: { projectId: 'ctx' },
      });
      await cmp.addToSection(section, addEvent(false));
      expect(addSpy).toHaveBeenCalledOnceWith('s1', 'new', null, null);
    });

    it('appends after the last section task when adding to the bottom', async () => {
      const section = buildSection('s1', ['a', 'b']);
      const { cmp, addSpy } = await setup({
        sections: [section],
        undone: [buildTask('a'), buildTask('b'), buildTask('new')],
        createdTask: { projectId: 'ctx' },
      });
      await cmp.addToSection(section, addEvent(true));
      expect(addSpy).toHaveBeenCalledOnceWith('s1', 'new', 'b', null);
    });

    it('passes the source section when a picked task moves between sections', async () => {
      const target = buildSection('s1', []);
      const { cmp, addSpy } = await setup({
        sections: [target, buildSection('s2', ['new'])],
        undone: [buildTask('new')],
        createdTask: { projectId: 'ctx' },
      });
      await cmp.addToSection(target, addEvent(false));
      expect(addSpy).toHaveBeenCalledOnceWith('s1', 'new', null, 's2');
    });

    it('does nothing when the task is already in that section', async () => {
      const section = buildSection('s1', ['new']);
      const { cmp, addSpy } = await setup({
        sections: [section],
        undone: [buildTask('new')],
        createdTask: { projectId: 'ctx' },
      });
      await cmp.addToSection(section, addEvent(false));
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('skips a task the bar sent to another project', async () => {
      const section = buildSection('s1', []);
      const { cmp, addSpy } = await setup({
        sections: [section],
        undone: [],
        createdTask: { projectId: 'other' },
      });
      await cmp.addToSection(section, addEvent(false));
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('skips a task the bar sent to the backlog', async () => {
      const section = buildSection('s1', []);
      const { cmp, addSpy } = await setup({
        sections: [section],
        undone: [],
        createdTask: { projectId: 'ctx' },
        backlogTaskIds: ['new'],
      });
      await cmp.addToSection(section, addEvent(false));
      expect(addSpy).not.toHaveBeenCalled();
    });

    it('adds a task due today to a Today section', async () => {
      const section = buildSection('s1', [], 'TAG');
      const { cmp, addSpy } = await setup({
        sections: [section],
        undone: [buildTask('new')],
        createdTask: { dueDay: today },
      });
      await cmp.addToSection(section, addEvent(false));
      expect(addSpy).toHaveBeenCalledOnceWith('s1', 'new', null, null);
    });

    it("keeps the newly opened bar when the old bar's click-outside close fires", async () => {
      const { cmp } = await setup({ sections: [], undone: [], createdTask: {} });
      cmp.inlineAddKey.set('s:b');
      cmp.closeInlineAdd('s:a');
      expect(cmp.inlineAddKey()).toBe('s:b');
      cmp.closeInlineAdd('s:b');
      expect(cmp.inlineAddKey()).toBeNull();
    });

    it("collapsing a section drops its open bar but not another section's", async () => {
      const a = buildSection('a', []);
      const { cmp } = await setup({ sections: [a], undone: [], createdTask: {} });
      cmp.inlineAddKey.set('s:a');
      cmp.onSectionExpandedChange(a, true);
      expect(cmp.inlineAddKey()).toBe('s:a');
      cmp.onSectionExpandedChange(buildSection('b', []), false);
      expect(cmp.inlineAddKey()).toBe('s:a');
      cmp.onSectionExpandedChange(a, false);
      expect(cmp.inlineAddKey()).toBeNull();
    });

    it('skips a Today-section task the bar rescheduled away from today', async () => {
      const section = buildSection('s1', [], 'TAG');
      const { cmp, addSpy } = await setup({
        sections: [section],
        undone: [],
        createdTask: { dueDay: '2000-01-01' },
      });
      await cmp.addToSection(section, addEvent(false));
      expect(addSpy).not.toHaveBeenCalled();
    });
  });

  /**
   * A `collapsible` renders its content behind `@if (isExpanded)`, so a task in a
   * collapsed group or section has no DOM node at all and the `focusItem` retry
   * loop can only expire silently. Driven through the real entry point (the
   * `focusItem` query param) so the wiring is covered, not just the helper. (#8780)
   */
  describe('focusItem reveals collapsed containers (#8780)', () => {
    const buildCollapsibleSection = (id: string, taskIds: string[]): Section =>
      ({
        id,
        title: id,
        contextId: 'ctx',
        contextType: 'PROJECT',
        taskIds,
        isExpanded: false,
      }) as unknown as Section;

    // The focus retry loop keeps rescheduling for ~5s; destroy the fixture
    // before the MockStore resets so those timers stop with it.
    let fixture: ComponentFixture<WorkViewComponent> | undefined;
    /** Containers appended to the document by the success-branch spec. */
    const revealContainers: HTMLElement[] = [];
    afterEach(() => {
      fixture?.destroy();
      fixture = undefined;
      revealContainers.splice(0).forEach((el) => el.remove());
      // The panel signals persist to localStorage, and the component seeds them
      // from it at construction — a spec that left one collapsed would decide
      // the starting state of every later one under randomized spec order.
      localStorage.removeItem(LS.DONE_TASKS_HIDDEN);
      localStorage.removeItem(LS.OVERDUE_TASKS_HIDDEN);
      localStorage.removeItem(LS.LATER_TODAY_TASKS_HIDDEN);
    });

    const setup = (opts: {
      focusItem?: string;
      /** Marks the `focusItem` as search-originated, as `navigate()` does. */
      isFromSearch?: boolean;
      queryParams$?: Observable<Record<string, string>>;
      doneTasks?: TaskWithSubTasks[];
      overdueTasks?: TaskWithSubTasks[];
      laterTodayTasks?: TaskWithSubTasks[];
      panelGroups?: { key: string; tasks: TaskWithSubTasks[] }[] | null;
      undone?: TaskWithSubTasks[];
      grouped?: Record<string, TaskWithSubTasks[]>;
      /** Source for the customized list, for specs where it arrives late. */
      customized$?: Observable<CustomizedStub>;
      collapsedGroupIds?: string[];
      sections?: Section[];
      /** Source for the sections, for specs where they arrive late. */
      sections$?: Observable<readonly Section[]>;
      /** Defaults to "grouping is the only customization", as in the app. */
      isCustomized?: boolean;
      toggleUpdatesCollapsedGroupIds?: boolean;
      isTodayList?: boolean;
      embedPluginId?: string | null;
      /** An active customizer filter, e.g. `'priority'`. */
      filterType?: string;
    }): {
      cmp: WorkViewComponent;
      toggleGroupExpansion: jasmine.Spy;
      collapsedGroupIds: WritableSignal<string[]>;
      updateSection: jasmine.Spy;
      setFilter: jasmine.Spy;
    } => {
      const toggleGroupExpansion = jasmine.createSpy('toggleGroupExpansion');
      const collapsedGroupIds = signal(opts.collapsedGroupIds ?? []);
      const setFilter = jasmine.createSpy('setFilter');
      const updateSection = jasmine.createSpy('updateSection');
      const undone = opts.undone ?? [];
      if (opts.toggleUpdatesCollapsedGroupIds) {
        toggleGroupExpansion.and.callFake((key: string) => {
          collapsedGroupIds.set(collapsedGroupIds().filter((id) => id !== key));
        });
      }

      configureWorkViewTestBed({
        customizerService: {
          customizeUndoneTasks: () =>
            opts.customized$ ??
            of({
              list: undone,
              grouped: opts.grouped,
              groups:
                opts.grouped &&
                Object.entries(opts.grouped).map(([key, tasks]) => ({ key, tasks })),
            }),
          isCustomized: signal(opts.isCustomized ?? !!(opts.grouped || opts.customized$)),
          collapsedGroupIds,
          groupTasksBySelectedGroup: () => opts.panelGroups ?? null,
          selectedFilter: signal({ type: opts.filterType ?? null }),
          toggleGroupExpansion,
          setFilter,
        },
        sectionService: {
          getSectionsByContextId$: () =>
            opts.sections$ ?? of((opts.sections ?? []) as readonly Section[]),
          updateSection,
        },
        queryParams$:
          opts.queryParams$ ??
          (opts.focusItem
            ? of(
                (opts.isFromSearch
                  ? { focusItem: opts.focusItem, isFromSearch: 'true' }
                  : { focusItem: opts.focusItem }) as Record<string, string>,
              )
            : undefined),
        isTodayList: opts.isTodayList,
        embedPluginId: opts.embedPluginId,
      });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
      if (opts.overdueTasks) {
        store.overrideSelector(selectOverdueTasksWithSubTasks, opts.overdueTasks);
      }
      if (opts.laterTodayTasks) {
        // the component drops entries whose start time has passed, so pin the
        // fixtures to the very end of today
        store.overrideSelector(
          selectLaterTodayTasksWithSubTasks,
          opts.laterTodayTasks.map((task) => ({
            ...task,
            dueWithTime: getEndOfTodayTime(getDbDateStr(), 0),
          })),
        );
      }

      fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', undone);
      fixture.componentRef.setInput('doneTasks', opts.doneTasks ?? []);
      fixture.componentRef.setInput('backlogTasks', []);
      fixture.detectChanges();
      return {
        cmp: fixture.componentInstance,
        toggleGroupExpansion,
        collapsedGroupIds,
        updateSection,
        setFilter,
      };
    };

    /** Re-runs a focus attempt the way a freshly rendered split pane does. */
    const retriggerFocusAttempt = (cmp: WorkViewComponent): void => {
      cmp.splitTopElRef = new ElementRef(document.createElement('div'));
    };

    it('expands the collapsed group holding the focused task', () => {
      const { toggleGroupExpansion } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted'), buildTask('other')],
        grouped: { groupA: [buildTask('other')], groupB: [buildTask('wanted')] },
        collapsedGroupIds: ['groupA', 'groupB'],
      });

      expect(toggleGroupExpansion).toHaveBeenCalledOnceWith('groupB');
    });

    it('does not toggle a shared group twice for duplicate expansion events', () => {
      const { cmp, toggleGroupExpansion, collapsedGroupIds } = setup({
        collapsedGroupIds: [],
      });
      toggleGroupExpansion.and.callFake((key: string) => {
        const current = collapsedGroupIds();
        collapsedGroupIds.set(
          current.includes(key) ? current.filter((id) => id !== key) : [...current, key],
        );
      });

      cmp.onGroupExpandedChange('Project A', false);
      cmp.onGroupExpandedChange('Project A', false);
      expect(collapsedGroupIds()).toEqual(['Project A']);
      expect(toggleGroupExpansion).toHaveBeenCalledOnceWith('Project A');

      cmp.onGroupExpandedChange('Project A', true);
      expect(collapsedGroupIds()).toEqual([]);
      expect(toggleGroupExpansion).toHaveBeenCalledTimes(2);
    });

    it('expands the collapsed group when the focused task is a subtask inside it', () => {
      // The reporter's case combined with grouping: search results point at
      // subtasks, and the group lists only their parents.
      const parent = buildTask('parent', [buildTask('wanted-sub')]);
      const { toggleGroupExpansion } = setup({
        focusItem: 'wanted-sub',
        undone: [parent],
        grouped: { groupA: [parent] },
        collapsedGroupIds: ['groupA'],
      });

      expect(toggleGroupExpansion).toHaveBeenCalledOnceWith('groupA');
    });

    it('ignores a stale collapsed id that resolves off Object.prototype', () => {
      // Group keys are user-authored project/tag titles and the collapsed ids are
      // rehydrated from localStorage, so `constructor` is a reachable value.
      // Indexing `grouped` by it would yield a function rather than a task list.
      const { toggleGroupExpansion } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted')],
        grouped: { groupA: [buildTask('wanted')] },
        collapsedGroupIds: ['constructor', 'toString'],
      });

      expect(toggleGroupExpansion).not.toHaveBeenCalled();
    });

    it('does nothing when the target is in no group', () => {
      const { toggleGroupExpansion } = setup({
        focusItem: 'nope',
        undone: [buildTask('wanted')],
        grouped: { groupA: [buildTask('wanted')] },
        collapsedGroupIds: ['groupA'],
      });

      expect(toggleGroupExpansion).not.toHaveBeenCalled();
    });

    it('leaves already expanded groups alone', () => {
      const { toggleGroupExpansion } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted')],
        grouped: { groupA: [buildTask('wanted')] },
        collapsedGroupIds: [],
      });

      expect(toggleGroupExpansion).not.toHaveBeenCalled();
    });

    it('expands the collapsed section holding the focused task', () => {
      const { updateSection } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted'), buildTask('other')],
        sections: [
          buildCollapsibleSection('s1', ['other']),
          buildCollapsibleSection('s2', ['wanted']),
        ],
      });

      expect(updateSection).toHaveBeenCalledOnceWith('s2', { isExpanded: true });
    });

    it('never expands a section while the customizer is on, since none is rendered', () => {
      // Sort-only/filter-only customization: `grouped` is undefined but the
      // template renders the flat list, so no section collapsible exists.
      // Expanding one would push a synced op to every device for nothing.
      const { updateSection } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted')],
        isCustomized: true,
        sections: [buildCollapsibleSection('s1', ['wanted'])],
      });

      expect(updateSection).not.toHaveBeenCalled();
    });

    it('expands the collapsed Done panel for a done task', () => {
      // The Done/Overdue/Later panels are siblings of the undone list, so they
      // are checked whatever it renders — and a done task hidden behind one
      // reproduces the reported symptom exactly. Search can return done tasks
      // via its "include completed" option.
      const { cmp } = setup({
        focusItem: 'done-1',
        doneTasks: [buildTask('done-1')],
      });
      cmp.isDoneHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(cmp.isDoneHidden()).toBe(false);
    });

    it('expands the collapsed Overdue panel for an overdue task', () => {
      const { cmp } = setup({
        focusItem: 'overdue-1',
        overdueTasks: [buildTask('overdue-1')],
        isTodayList: true,
      });
      cmp.isOverdueHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(cmp.isOverdueHidden()).toBe(false);
    });

    it('expands the collapsed Overdue group holding the focused task', () => {
      const { cmp, toggleGroupExpansion } = setup({
        focusItem: 'overdue-1',
        overdueTasks: [buildTask('overdue-1')],
        panelGroups: [{ key: 'Project A', tasks: [buildTask('overdue-1')] }],
        collapsedGroupIds: ['Project A'],
        toggleUpdatesCollapsedGroupIds: true,
        isTodayList: true,
      });
      cmp.isOverdueHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(cmp.isOverdueHidden()).toBe(false);
      expect(toggleGroupExpansion).toHaveBeenCalledOnceWith('Project A');
    });

    it('expands the collapsed Later Today panel for a later-today task', () => {
      const { cmp } = setup({
        focusItem: 'later-1',
        laterTodayTasks: [buildTask('later-1')],
        isTodayList: true,
      });
      cmp.isLaterTodayHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(cmp.isLaterTodayHidden()).toBe(false);
    });

    it('expands the collapsed Later Today group holding the focused task', () => {
      const { cmp, toggleGroupExpansion } = setup({
        focusItem: 'later-1',
        laterTodayTasks: [buildTask('later-1')],
        panelGroups: [{ key: 'Project A', tasks: [buildTask('later-1')] }],
        collapsedGroupIds: ['Project A'],
        toggleUpdatesCollapsedGroupIds: true,
        isTodayList: true,
      });
      cmp.isLaterTodayHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(cmp.isLaterTodayHidden()).toBe(false);
      expect(toggleGroupExpansion).toHaveBeenCalledOnceWith('Project A');
    });

    it('leaves the Today-only panels alone outside the Today list', () => {
      // The overdue and later-today LISTS are global, but their panels only
      // render on Today. Flipping them from a project page would silently drop a
      // collapse preference for a panel that is not even on screen — and could
      // never reveal anything, since the row is not rendered here either.
      const { cmp } = setup({
        focusItem: 'overdue-1',
        overdueTasks: [buildTask('overdue-1')],
        laterTodayTasks: [buildTask('overdue-1')],
        isTodayList: false,
      });
      cmp.isOverdueHidden.set(true);
      cmp.isLaterTodayHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(cmp.isOverdueHidden()).toBe(true);
      expect(cmp.isLaterTodayHidden()).toBe(true);
    });

    it('opens only the first panel that holds the task, never all of them', () => {
      // A reveal that expanded every panel would undo collapse state the user set
      // deliberately. Here the three lists hold different tasks; the overlap case
      // is covered below.
      const { cmp } = setup({
        focusItem: 'done-1',
        doneTasks: [buildTask('done-1')],
        overdueTasks: [buildTask('overdue-1')],
        laterTodayTasks: [buildTask('later-1')],
        isTodayList: true,
      });
      cmp.isDoneHidden.set(true);
      cmp.isOverdueHidden.set(true);
      cmp.isLaterTodayHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(cmp.isDoneHidden()).toBe(false);
      expect(cmp.isOverdueHidden()).toBe(true);
      expect(cmp.isLaterTodayHidden()).toBe(true);
    });

    it('opens one panel when the task is in two lists at once', () => {
      // The panel lists genuinely overlap, because membership matches nested
      // subtasks and the selectors attach the whole subtask family: an undone
      // overdue subtask of a DONE parent is in doneTasks (nested) and in
      // overdueTasks (top-level). Opening Done alone is correct — the row renders
      // there under its parent — but it is a choice, so pin it.
      const doneParent = buildTask('done-parent', [buildTask('overdue-sub')]);
      const { cmp } = setup({
        focusItem: 'overdue-sub',
        doneTasks: [doneParent],
        overdueTasks: [buildTask('overdue-sub')],
        isTodayList: true,
      });
      cmp.isDoneHidden.set(true);
      cmp.isOverdueHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(cmp.isDoneHidden()).toBe(false);
      expect(cmp.isOverdueHidden()).toBe(true);
    });

    it('expands nothing while a plugin embed replaces the task list', () => {
      // `#splitTopEl` is outside the plugin `@if`, so the loop keeps its
      // container and runs its full budget with no rows to find. Expanding here
      // would push a synced updateSection for a section nobody can see.
      const { cmp, updateSection } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted')],
        sections: [buildCollapsibleSection('s1', ['wanted'])],
        doneTasks: [buildTask('done-1')],
        embedPluginId: 'some-plugin',
      });
      cmp.isDoneHidden.set(true);

      retriggerFocusAttempt(cmp);

      expect(updateSection).not.toHaveBeenCalled();
      expect(cmp.isDoneHidden()).toBe(true);
    });

    describe('task hidden by the active filter (#11482)', () => {
      const filteredOut$ = (): Observable<CustomizedStub> =>
        of({ list: [buildTask('other')] });

      it('stops retrying and offers to clear the filter', fakeAsync(() => {
        const { setFilter } = setup({
          focusItem: 'wanted',
          undone: [buildTask('wanted'), buildTask('other')],
          customized$: filteredOut$(),
          filterType: 'priority',
        });
        const open = spyOn(TestBed.inject(SnackService), 'open');

        tick(250);

        expect(open).toHaveBeenCalledOnceWith(
          jasmine.objectContaining({ msg: T.GLOBAL_SNACK.NAVIGATE_TO_TASK_FILTERED }),
        );
        // The filter is the user's: nothing changes until they ask.
        expect(setFilter).not.toHaveBeenCalled();
        tick(5000);
        expect(open).toHaveBeenCalledTimes(1);

        const params = open.calls.mostRecent().args[0] as unknown as {
          actionFn: () => void;
        };
        params.actionFn();
        expect(setFilter).toHaveBeenCalledOnceWith(DEFAULT_OPTIONS.filter);
        discardPeriodicTasks();
      }));

      it('ignores the action once the view is gone', fakeAsync(() => {
        const { setFilter } = setup({
          focusItem: 'wanted',
          undone: [buildTask('wanted'), buildTask('other')],
          customized$: filteredOut$(),
          filterType: 'priority',
        });
        const open = spyOn(TestBed.inject(SnackService), 'open');
        tick(250);
        const params = open.calls.mostRecent().args[0] as unknown as {
          actionFn: () => void;
        };

        fixture?.destroy();
        params.actionFn();

        expect(setFilter).not.toHaveBeenCalled();
        discardPeriodicTasks();
      }));

      it('still blames the filter off Today for an overdue task', fakeAsync(() => {
        // The overdue list is global, but its panel renders on Today only.
        setup({
          focusItem: 'wanted',
          undone: [buildTask('wanted')],
          overdueTasks: [buildTask('wanted')],
          customized$: filteredOut$(),
          filterType: 'priority',
          isTodayList: false,
        });
        const open = spyOn(TestBed.inject(SnackService), 'open');

        tick(250);

        expect(open).toHaveBeenCalledTimes(1);
        discardPeriodicTasks();
      }));

      it('does not blame the filter on Today for a task in the overdue panel', fakeAsync(() => {
        setup({
          focusItem: 'wanted',
          undone: [buildTask('wanted')],
          overdueTasks: [buildTask('wanted')],
          customized$: filteredOut$(),
          filterType: 'priority',
          isTodayList: true,
        });
        const open = spyOn(TestBed.inject(SnackService), 'open');

        tick(5250);

        expect(open).not.toHaveBeenCalled();
        discardPeriodicTasks();
      }));

      it('does not blame the filter while a plugin embed replaces the list', fakeAsync(() => {
        setup({
          focusItem: 'wanted',
          undone: [buildTask('wanted')],
          customized$: filteredOut$(),
          filterType: 'priority',
          embedPluginId: 'plugin',
        });
        const open = spyOn(TestBed.inject(SnackService), 'open');

        tick(5250);

        expect(open).not.toHaveBeenCalled();
        discardPeriodicTasks();
      }));

      it('does not blame the filter when the task passes it', fakeAsync(() => {
        setup({
          focusItem: 'wanted',
          undone: [buildTask('wanted')],
          customized$: of({ list: [buildTask('wanted')] }),
          filterType: 'priority',
        });
        const open = spyOn(TestBed.inject(SnackService), 'open');

        tick(5250);

        expect(open).not.toHaveBeenCalled();
        discardPeriodicTasks();
      }));

      it('does not blame the filter for a task shown in an unfiltered panel', fakeAsync(() => {
        // The done panel ignores the customizer filter, so the row is reachable.
        setup({
          focusItem: 'wanted',
          undone: [buildTask('wanted')],
          doneTasks: [buildTask('wanted')],
          customized$: filteredOut$(),
          filterType: 'priority',
        });
        const open = spyOn(TestBed.inject(SnackService), 'open');

        tick(5250);

        expect(open).not.toHaveBeenCalled();
        discardPeriodicTasks();
      }));
    });

    it('expands the group once the grouped list arrives on a later retry', fakeAsync(() => {
      // The customized list is deferred by one animation frame, so the first
      // attempt sees no groups at all. Retrying is the ONLY reason this case
      // works — the reveal has to survive data that arrives after it starts.
      const customized$ = new BehaviorSubject<CustomizedStub>({
        list: [buildTask('wanted')],
      });
      const { toggleGroupExpansion } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted')],
        customized$,
        collapsedGroupIds: ['groupA'],
      });
      expect(toggleGroupExpansion).not.toHaveBeenCalled();

      customized$.next({
        list: [buildTask('wanted')],
        grouped: { groupA: [buildTask('wanted')] },
      });
      tick(250);

      expect(toggleGroupExpansion).toHaveBeenCalledWith('groupA');
      discardPeriodicTasks();
    }));

    it('expands the section once the sections arrive on a later retry', fakeAsync(() => {
      const sections$ = new BehaviorSubject<readonly Section[]>([]);
      const { cmp, updateSection } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted')],
        sections$,
      });
      // No panel may be opened on the way: while the sections are still missing
      // the attempt falls through to the panel checks, and this task is in none
      // of those lists.
      cmp.isDoneHidden.set(true);
      expect(updateSection).not.toHaveBeenCalled();

      sections$.next([buildCollapsibleSection('s1', ['wanted'])]);
      tick(250);

      expect(updateSection).toHaveBeenCalledWith('s1', { isExpanded: true });
      expect(cmp.isDoneHidden()).toBe(true);
      discardPeriodicTasks();
    }));

    it('stops expanding once focusItem leaves the url', fakeAsync(() => {
      // The spy leaves collapsedGroupIds untouched, so an uncancelled loop keeps
      // re-expanding — which is what makes this observable at all.
      const queryParams$ = new BehaviorSubject<Record<string, string>>({
        focusItem: 'wanted',
      });
      const { toggleGroupExpansion } = setup({
        queryParams$,
        undone: [buildTask('wanted')],
        grouped: { groupA: [buildTask('wanted')] },
        collapsedGroupIds: ['groupA'],
      });
      tick(250);
      const callsWhileFocused = toggleGroupExpansion.calls.count();
      expect(callsWhileFocused).toBeGreaterThan(0);

      queryParams$.next({});
      tick(2000);

      expect(toggleGroupExpansion.calls.count()).toBe(callsWhileFocused);
      discardPeriodicTasks();
    }));

    it('does not replay the reveal on a later re-mount once it has given up', fakeAsync(() => {
      const { cmp, toggleGroupExpansion } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted')],
        grouped: { groupA: [buildTask('wanted')] },
        collapsedGroupIds: ['groupA'],
      });
      // Burn the whole retry budget (21 attempts × 250ms).
      tick(6000);
      const callsAfterGivingUp = toggleGroupExpansion.calls.count();

      // A context change re-creates splitTopEl, which restarts a pending reveal.
      cmp.splitTopElRef = new ElementRef(document.createElement('div'));
      tick(6000);

      expect(toggleGroupExpansion.calls.count()).toBe(callsAfterGivingUp);
      discardPeriodicTasks();
    }));

    /**
     * The success branch of the reveal — the one that scrolls, focuses and (for
     * a search jump) highlights. Every spec above stops in the retry/expansion
     * path, which never reaches it, so this needs a container that actually
     * holds a rendered row. (#5476)
     */
    const revealRenderedRow = (
      cmp: WorkViewComponent,
    ): { row: HTMLElement; highlightTaskBriefly: jasmine.Spy } => {
      const highlightTaskBriefly = spyOn(
        TestBed.inject(LayoutService),
        'highlightTaskBriefly',
      );

      // A real element: the reveal only accepts a row that is in the document
      // and has a non-zero height (_isTaskElementReady).
      const container = document.createElement('div');
      container.style.height = '100px';
      container.style.overflow = 'auto';
      const row = document.createElement('div');
      row.id = 't-wanted';
      row.style.height = '400px';
      container.appendChild(row);
      document.body.appendChild(container);
      revealContainers.push(container);
      spyOn(row, 'focus');

      // Mirrors the split pane rendering: the setter replays the pending reveal.
      cmp.splitTopElRef = new ElementRef(container);
      return { row, highlightTaskBriefly };
    };

    it('scrolls to, focuses and highlights the row of a search jump', () => {
      const { cmp } = setup({
        focusItem: 'wanted',
        isFromSearch: true,
        undone: [buildTask('wanted')],
      });

      const { row, highlightTaskBriefly } = revealRenderedRow(cmp);

      expect(row.focus).toHaveBeenCalledOnceWith({ preventScroll: true });
      expect(highlightTaskBriefly).toHaveBeenCalledOnceWith(row);
    });

    it('focuses but does not highlight a focusItem from any other caller', () => {
      // `focusItem` is also set by reminder snacks, the tracked-task pill, issue
      // creation and the calendar banner — none of those asked for attention.
      const { cmp } = setup({
        focusItem: 'wanted',
        undone: [buildTask('wanted')],
      });

      const { row, highlightTaskBriefly } = revealRenderedRow(cmp);

      expect(row.focus).toHaveBeenCalledOnceWith({ preventScroll: true });
      expect(highlightTaskBriefly).not.toHaveBeenCalled();
    });

    it('reveals a newly claimed main-list task inside a collapsed group', () => {
      const { cmp, toggleGroupExpansion } = setup({
        undone: [buildTask('wanted')],
        grouped: { groupA: [buildTask('wanted')] },
        collapsedGroupIds: ['groupA'],
      });

      cmp.focusClaimedTask('wanted');
      expect(toggleGroupExpansion).toHaveBeenCalledWith('groupA');
      const { row } = revealRenderedRow(cmp);
      expect(row.focus).toHaveBeenCalledOnceWith({ preventScroll: true });
    });

    it('does not touch any container without a focusItem', () => {
      const { toggleGroupExpansion, updateSection } = setup({
        undone: [buildTask('wanted')],
        grouped: { groupA: [buildTask('wanted')] },
        collapsedGroupIds: ['groupA'],
        sections: [buildCollapsibleSection('s1', ['wanted'])],
      });

      expect(toggleGroupExpansion).not.toHaveBeenCalled();
      expect(updateSection).not.toHaveBeenCalled();
    });
  });

  // Projected content is created even while its collapsible is closed, so without
  // a gate a collapsed panel still builds (and keeps checking) a row per task.
  describe('task lists of collapsed panels', () => {
    let fixture: ComponentFixture<WorkViewComponent>;

    // Set both ways: the persistence effect of a previous spec's fixture can
    // still write a key while it is torn down.
    const setHiddenPanels = (...hidden: LS[]): void =>
      [
        LS.DONE_TASKS_HIDDEN,
        LS.OVERDUE_TASKS_HIDDEN,
        LS.LATER_TODAY_TASKS_HIDDEN,
      ].forEach((key) =>
        hidden.includes(key)
          ? localStorage.setItem(key, 'true')
          : localStorage.removeItem(key),
      );

    const render = async (
      overrides: Parameters<typeof configureWorkViewTestBed>[0],
      undoneTasks = [buildTask('u1')],
    ): Promise<void> => {
      createdTaskListIds.length = 0;
      configureWorkViewTestBed({
        ...overrides,
        isTemplateRendered: true,
        customizerService: {
          customizeUndoneTasks: () => of({ list: undoneTasks }),
          ...overrides?.customizerService,
        },
      });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
      store.overrideSelector(selectOverdueTasksWithSubTasks, [buildTask('o1')]);
      store.overrideSelector(selectLaterTodayTasksWithSubTasks, [
        { ...buildTask('l1'), dueWithTime: getEndOfTodayTime(getDbDateStr(), 0) },
      ]);
      await TestBed.compileComponents();
      fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', undoneTasks);
      fixture.componentRef.setInput('doneTasks', [buildTask('d1')]);
      fixture.componentRef.setInput('backlogTasks', []);
      fixture.detectChanges();
    };

    const header = (title: string): HTMLElement =>
      Array.from(
        (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>(
          '.collapsible-header',
        ),
      ).find((el) => el.textContent?.includes(title)) as HTMLElement;

    const clickHeader = (title: string): void => {
      header(title).click();
      fixture.detectChanges();
    };

    afterEach(() => {
      fixture.destroy();
      setHiddenPanels();
    });

    [
      { listId: 'DONE', key: LS.DONE_TASKS_HIDDEN, title: T.WW.DONE_TASKS },
      { listId: 'OVERDUE', key: LS.OVERDUE_TASKS_HIDDEN, title: T.G.OVERDUE },
      {
        listId: 'LATER_TODAY',
        key: LS.LATER_TODAY_TASKS_HIDDEN,
        title: T.WW.LATER_TODAY,
      },
    ].forEach(({ listId, key, title }) => {
      it(`builds the ${listId} list on the first expand and keeps it`, async () => {
        setHiddenPanels(key);
        await render({
          isTodayList: true,
          customizerService: { groupTasksBySelectedGroup: () => null },
        });
        // the lists of the open panels prove that the template rendered
        const openLists = ['UNDONE', 'DONE', 'OVERDUE', 'LATER_TODAY'].filter(
          (id) => id !== listId,
        );
        expect(createdTaskListIds).toEqual(jasmine.arrayWithExactContents(openLists));

        clickHeader(title);
        expect(createdTaskListIds.filter((id) => id === listId).length).toBe(1);

        clickHeader(title);
        clickHeader(title);
        expect(createdTaskListIds.filter((id) => id === listId).length).toBe(1);
      });
    });

    it('builds the list of a collapsed section on the first expand', async () => {
      setHiddenPanels();
      const section = {
        id: 's1',
        title: 'My section',
        contextId: 'ctx',
        contextType: 'PROJECT',
        taskIds: ['u1'],
        isExpanded: false,
      } as unknown as Section;
      await render(
        {
          sectionService: {
            getSectionsByContextId$: () => of([section] as readonly Section[]),
            updateSection: () => {},
          },
        },
        [buildTask('u1'), buildTask('u2')],
      );
      expect(createdTaskListIds).toContain('UNDONE');
      expect(createdTaskListIds).not.toContain('s1');

      clickHeader('My section');
      expect(createdTaskListIds).toContain('s1');
    });

    it('builds the list of a collapsed group on the first expand', async () => {
      setHiddenPanels();
      const groups = ['open', 'closed'].map((key) => ({
        key,
        title: key,
        tasks: [buildTask(key)],
      }));
      const collapsedGroupIds = signal(['closed']);
      await render({
        customizerService: {
          customizeUndoneTasks: () => of({ list: [], groups }),
          isCustomized: signal(true),
          collapsedGroupIds,
        },
      });
      expect(createdTaskListIds.filter((id) => id === 'UNDONE').length).toBe(1);

      collapsedGroupIds.set([]);
      fixture.detectChanges();
      expect(createdTaskListIds.filter((id) => id === 'UNDONE').length).toBe(2);
    });

    [
      { listId: 'OVERDUE', key: LS.OVERDUE_TASKS_HIDDEN, title: T.G.OVERDUE },
      {
        listId: 'LATER_TODAY',
        key: LS.LATER_TODAY_TASKS_HIDDEN,
        title: T.WW.LATER_TODAY,
      },
    ].forEach(({ listId, key, title }) => {
      const renderGrouped = async (
        collapsedGroupIds: WritableSignal<string[]>,
      ): Promise<jasmine.Spy> => {
        setHiddenPanels(key);
        const toggleGroupExpansion = jasmine
          .createSpy('toggleGroupExpansion')
          .and.callFake((id: string) =>
            collapsedGroupIds.update((ids) => ids.filter((v) => v !== id)),
          );
        await render({
          isTodayList: true,
          customizerService: {
            groupTasksBySelectedGroup: (tasks: TaskWithSubTasks[]) => [
              { key: 'g1', title: 'g1', tasks },
            ],
            collapsedGroupIds,
            toggleGroupExpansion,
          },
        });
        return toggleGroupExpansion;
      };

      it(`does not build an open ${listId} group while its panel is collapsed`, async () => {
        await renderGrouped(signal([]));
        expect(createdTaskListIds).toContain('UNDONE');
        expect(createdTaskListIds).not.toContain(listId);

        clickHeader(title);
        expect(createdTaskListIds).toContain(listId);
      });

      it(`does not build a collapsed ${listId} group while its panel is open`, async () => {
        const collapsedGroupIds = signal(['g1']);
        await renderGrouped(collapsedGroupIds);
        clickHeader(title);
        expect(createdTaskListIds).not.toContain(listId);

        collapsedGroupIds.set([]);
        fixture.detectChanges();
        expect(createdTaskListIds).toContain(listId);
      });

      it(`still reaches a ${listId} group of a collapsed panel with "expand all"`, async () => {
        const toggleGroupExpansion = await renderGrouped(signal(['g1']));

        header(title).dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true }),
        );
        fixture.detectChanges();

        expect(toggleGroupExpansion).toHaveBeenCalledWith('g1');
        expect(createdTaskListIds).toContain(listId);
      });
    });

    describe('"+" in section and group headers', () => {
      const expectAddButtonOnlyWhileActive = (): void => {
        const hasAddButton = (): boolean =>
          !!(fixture.nativeElement as HTMLElement).querySelector(
            `button[aria-label="${T.F.BOARDS.V.ADD_TASK_TO}"]`,
          );
        expect(hasAddButton()).toBeTrue();
        fixture.componentRef.setInput('isArchivedProject', true);
        fixture.detectChanges();
        expect(hasAddButton()).toBeFalse();
      };

      it('is missing from the sections of an archived project', async () => {
        setHiddenPanels();
        const section = {
          id: 's1',
          title: 'My section',
          contextId: 'ctx',
          contextType: 'PROJECT',
          taskIds: ['u1'],
          isExpanded: true,
        } as unknown as Section;
        await render({
          sectionService: {
            getSectionsByContextId$: () => of([section] as readonly Section[]),
          },
        });
        expectAddButtonOnlyWhileActive();
      });

      it('is missing from the groups of an archived project', async () => {
        setHiddenPanels();
        const group = {
          key: 'g1',
          title: 'g1',
          tasks: [buildTask('u1')],
          newTaskPrefill: { fields: {} },
        };
        await render({
          customizerService: {
            customizeUndoneTasks: () => of({ list: [], groups: [group] }),
            isCustomized: signal(true),
            collapsedGroupIds: signal([]),
          },
        });
        expectAddButtonOnlyWhileActive();
      });
    });

    it('offers "move done to archive" once, inside the Done panel', async () => {
      setHiddenPanels();
      await render({});
      fixture.componentRef.setInput('hasNestedDoneTasks', true);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      expect(root.querySelectorAll('.e2e-move-done-to-archive').length).toBe(1);
      expect(root.querySelector('collapsible .e2e-move-done-to-archive')).toBeTruthy();
    });
  });

  describe('emptyStateHint', () => {
    it('invites a first task only during onboarding and keeps the completed state', async () => {
      const isAwaitingFirstTask = signal(true);
      const openImport = jasmine.createSpy('openImport');
      configureWorkViewTestBed({
        isTodayList: true,
        hasTasksToWorkOn: false,
        isTemplateRendered: true,
        onboardingHintService: { isAwaitingFirstTask, openImport },
      });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', []);
      fixture.componentRef.setInput('doneTasks', []);
      fixture.componentRef.setInput('backlogTasks', []);
      fixture.detectChanges();
      const view: HTMLElement = fixture.nativeElement;
      expect(view.textContent).toContain(T.WW.EMPTY_TODAY_TITLE);
      expect(view.textContent).toContain(T.WW.EMPTY_TODAY_HINT);
      expect(view.textContent).toContain(T.WW.ADD_FIRST_TASK);
      expect(view.querySelector('.first-task-options kbd')?.textContent).toBe('Shift+A');
      view.querySelector<HTMLButtonElement>('.first-task-options button')?.click();
      expect(openImport).toHaveBeenCalledTimes(1);

      isAwaitingFirstTask.set(false);
      fixture.detectChanges();
      expect(view.textContent).not.toContain(T.WW.ADD_FIRST_TASK);
      expect(view.querySelector('.first-task-options')).toBeNull();
      expect(view.textContent).toContain(T.F.TASK.ADD_TASK_BAR.TOOLTIP_ADD_TASK);

      // The parent stays open even though hasTasksToWorkOn() excludes it.
      const parent = buildTask('parent', [{ ...buildTask('child'), isDone: true }]);
      fixture.componentRef.setInput('undoneTasks', [parent]);
      fixture.detectChanges();
      await fixture.whenRenderingDone();
      expect(view.textContent).not.toContain(T.WW.EMPTY_TODAY_TITLE);

      fixture.componentRef.setInput('undoneTasks', []);
      fixture.componentRef.setInput('doneTasks', [buildTask('d1')]);
      fixture.detectChanges();
      expect(view.textContent).toContain(T.WW.NO_PLANNED_TASK_ALL_DONE);
      expect(view.textContent).toContain(T.WW.ADD_MORE);
      expect(view.textContent).not.toContain(T.WW.EMPTY_TODAY_TITLE);
    });

    const renderEmptyList = async (
      activeWorkContext: { id: string; type: string },
      tasks: { done?: TaskWithSubTasks[]; undone?: TaskWithSubTasks[] } = {},
      isArchivedProject = false,
    ): Promise<HTMLElement> => {
      configureWorkViewTestBed({
        activeWorkContext,
        hasTasksToWorkOn: false,
        isTemplateRendered: true,
      });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('isArchivedProject', isArchivedProject);
      fixture.componentRef.setInput('undoneTasks', tasks.undone ?? []);
      fixture.componentRef.setInput('doneTasks', tasks.done ?? []);
      fixture.componentRef.setInput('backlogTasks', []);
      fixture.detectChanges();
      return fixture.nativeElement as HTMLElement;
    };

    it('welcomes an empty project with its own heading', async () => {
      const view = await renderEmptyList({ id: 'p1', type: 'PROJECT' });
      expect(view.textContent).toContain(T.WW.EMPTY_PROJECT_TITLE);
      expect(view.textContent).toContain(T.WW.EMPTY_HINT_PROJECT);
      expect(view.textContent).not.toContain(T.WW.NO_PLANNED_TASKS);
    });

    it('offers no new task in an empty archived project', async () => {
      const view = await renderEmptyList({ id: 'p1', type: 'PROJECT' }, {}, true);
      expect(view.textContent).toContain(T.WW.NO_PLANNED_TASKS);
      expect(view.textContent).not.toContain(T.WW.EMPTY_PROJECT_TITLE);
      expect(view.textContent).not.toContain(T.WW.EMPTY_HINT_PROJECT);
      expect(view.querySelector('.add-more-or-finish button')).toBeNull();
    });

    it('offers no further task in an archived project whose tasks are done', async () => {
      const view = await renderEmptyList(
        { id: 'p1', type: 'PROJECT' },
        { done: [buildTask('d1')] },
        true,
      );
      expect(view.textContent).toContain(T.WW.NO_PLANNED_TASK_ALL_DONE);
      expect(view.textContent).not.toContain(T.WW.ADD_MORE);
    });

    it('keeps the all-done state for a project whose tasks are done', async () => {
      const view = await renderEmptyList(
        { id: 'p1', type: 'PROJECT' },
        { done: [buildTask('d1')] },
      );
      expect(view.textContent).toContain(T.WW.NO_PLANNED_TASK_ALL_DONE);
      expect(view.textContent).not.toContain(T.WW.EMPTY_PROJECT_TITLE);
      expect(view.querySelector('.welcome-illu .moon')).not.toBeNull();
    });

    it('skips the project welcome while an open parent is still listed', async () => {
      // hasTasksToWorkOn() excludes a parent whose subtasks are all done, but it stays on screen
      const parent = buildTask('parent', [{ ...buildTask('child'), isDone: true }]);
      const view = await renderEmptyList(
        { id: 'p1', type: 'PROJECT' },
        { undone: [parent] },
      );
      expect(view.textContent).not.toContain(T.WW.EMPTY_PROJECT_TITLE);
      expect(view.textContent).toContain(T.WW.NO_PLANNED_TASKS);
    });

    describe('Today with tasks further down', () => {
      const renderToday = async (
        tasks: { overdue?: TaskWithSubTasks[]; laterToday?: TaskWithSubTasks[] },
        doneTasks: TaskWithSubTasks[] = [],
      ): Promise<HTMLElement> => {
        configureWorkViewTestBed({
          isTodayList: true,
          hasTasksToWorkOn: false,
          isTemplateRendered: true,
          customizerService: { groupTasksBySelectedGroup: () => null },
        });
        store = TestBed.inject(MockStore);
        overrideDefaultSelectors(store);
        store.overrideSelector(selectOverdueTasksWithSubTasks, tasks.overdue ?? []);
        store.overrideSelector(
          selectLaterTodayTasksWithSubTasks,
          (tasks.laterToday ?? []).map((task) => ({
            ...task,
            dueWithTime: getEndOfTodayTime(getDbDateStr(), 0),
          })),
        );
        await TestBed.compileComponents();
        const fixture = TestBed.createComponent(WorkViewComponent);
        fixture.componentRef.setInput('undoneTasks', []);
        fixture.componentRef.setInput('doneTasks', doneTasks);
        fixture.componentRef.setInput('backlogTasks', []);
        fixture.detectChanges();
        return fixture.nativeElement as HTMLElement;
      };

      it('does not say "No tasks planned" above tasks from previous days', async () => {
        const view = await renderToday({ overdue: [buildTask('o1')] });
        expect(view.querySelector('.overdue-tasks')).not.toBeNull();
        expect(view.textContent).not.toContain(T.WW.NO_PLANNED_TASKS);
        expect(view.textContent).not.toContain(T.WW.EMPTY_TODAY_TITLE);
      });

      it('does not say "No tasks planned" above tasks for later today', async () => {
        const view = await renderToday({ laterToday: [buildTask('l1')] });
        expect(view.textContent).not.toContain(T.WW.NO_PLANNED_TASKS);
        expect(view.textContent).not.toContain(T.WW.EMPTY_TODAY_TITLE);
        expect(view.textContent).toContain(T.F.TASK.ADD_TASK_BAR.TOOLTIP_ADD_TASK);
      });

      it('still praises a finished list', async () => {
        const view = await renderToday({ overdue: [buildTask('o1')] }, [buildTask('d1')]);
        expect(view.textContent).toContain(T.WW.NO_PLANNED_TASK_ALL_DONE);
      });
    });

    it('keeps the plain empty state for the Inbox', async () => {
      const view = await renderEmptyList({ id: INBOX_PROJECT.id, type: 'PROJECT' });
      expect(view.textContent).toContain(T.WW.NO_INBOX_TASKS);
      expect(view.textContent).not.toContain(T.WW.EMPTY_PROJECT_TITLE);
      expect(view.querySelector('.welcome-illu')).toBeNull();
    });

    it('keeps the plain empty state for tags', async () => {
      const view = await renderEmptyList({ id: 't1', type: 'TAG' });
      expect(view.textContent).toContain(T.WW.NO_PLANNED_TASKS);
      expect(view.textContent).not.toContain(T.WW.EMPTY_PROJECT_TITLE);
      expect(view.querySelector('.welcome-illu')).toBeNull();
    });

    const setup = async (
      opts: {
        backlog?: TaskWithSubTasks[];
        isTodayList?: boolean;
        overdue?: TaskWithSubTasks[];
      } = {},
    ): Promise<WorkViewComponent> => {
      configureWorkViewTestBed({ isTodayList: opts.isTodayList });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
      store.overrideSelector(selectOverdueTasksWithSubTasks, opts.overdue ?? []);

      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.componentRef.setInput('undoneTasks', []);
      fixture.componentRef.setInput('doneTasks', []);
      fixture.componentRef.setInput('backlogTasks', opts.backlog ?? []);
      fixture.detectChanges();
      return fixture.componentInstance;
    };

    it('explains the list when nothing else is on screen', async () => {
      const component = await setup();
      expect(component.emptyStateHint()).toBe(T.WW.EMPTY_HINT_PROJECT);
    });

    it('stays hidden while the backlog holds tasks', async () => {
      const component = await setup({ backlog: [buildTask('b1')] });
      expect(component.emptyStateHint()).toBeNull();
    });

    it('stays hidden while the overdue panel shows tasks', async () => {
      const component = await setup({ isTodayList: true, overdue: [buildTask('o1')] });
      expect(component.emptyStateHint()).toBeNull();
    });
  });

  describe('recurring tasks panel', () => {
    const isPanelShown = async (customizerService: ServiceStub): Promise<boolean> => {
      configureWorkViewTestBed({ customizerService });
      store = TestBed.inject(MockStore);
      overrideDefaultSelectors(store);
      store.overrideSelector(selectTaskRepeatCfgsByProjectId, [
        { ...DEFAULT_TASK_REPEAT_CFG, id: 'cfg' },
      ]);

      await TestBed.compileComponents();
      const fixture = TestBed.createComponent(WorkViewComponent);
      fixture.detectChanges();
      return fixture.componentInstance.isShowRepeatCfgsPanel();
    };

    it('stays while the list is sorted or grouped', async () => {
      expect(await isPanelShown({ isCustomized: signal(true) })).toBeTrue();
    });

    it('is hidden while the list is filtered', async () => {
      expect(
        await isPanelShown({
          isCustomized: signal(true),
          selectedFilter: signal({ type: 'tag' }),
        }),
      ).toBeFalse();
    });
  });
});
