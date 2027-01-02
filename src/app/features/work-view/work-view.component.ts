import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  afterNextRender,
  inject,
  Injector,
  input,
  linkedSignal,
  model,
  OnChanges,
  OnDestroy,
  OnInit,
  signal,
  SimpleChanges,
  untracked,
  ViewChild,
  viewChild,
} from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatMenuModule } from '@angular/material/menu';

import { TaskService } from '../tasks/task.service';
import { IssueProviderService } from '../issue/issue-provider.service';
import { TaskArchiveOrchestratorService } from '../tasks/task-archive-orchestrator.service';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { DialogPromptComponent } from '../../ui/dialog-prompt/dialog-prompt.component';
import { expandAnimation, expandFadeAnimation } from '../../ui/animations/expand.ani';
import { findTaskFocusTarget, LayoutService } from '../../core-ui/layout/layout.service';
import { TakeABreakService } from '../take-a-break/take-a-break.service';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  animationFrameScheduler,
  firstValueFrom,
  from,
  fromEvent,
  Observable,
  ReplaySubject,
  Subscription,
  timer,
  zip,
} from 'rxjs';
import { Task, TaskWithSubTasks } from '../tasks/task.model';
import { TaskFocusService } from '../tasks/task-focus.service';
import { NestedTaskService } from '../tasks/nested-task.service';
import {
  AddSubtaskInputComponent,
  AddSubtaskInputCloseReason,
} from '../tasks/add-subtask-input/add-subtask-input.component';
import { AddSubtaskInputService } from '../tasks/add-subtask-input/add-subtask-input.service';
import { delay, filter, map, observeOn, switchMap } from 'rxjs/operators';
import { of } from 'rxjs';
import { fadeAnimation } from '../../ui/animations/fade.ani';
import { T } from '../../t.const';
import { INBOX_PROJECT } from '../project/project.const';
import { workViewProjectChangeAnimation } from '../../ui/animations/work-view-project-change.ani';
import { WorkContextService } from '../work-context/work-context.service';
import { ProjectService } from '../project/project.service';
import {
  CustomizedTaskGroup,
  CustomizedUndoneTasks,
  TaskViewCustomizerService,
} from '../task-view-customizer/task-view-customizer.service';
import { DEFAULT_OPTIONS } from '../task-view-customizer/types';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { SectionService } from '../section/section.service';
import { Section } from '../section/section.model';
import { groupTasksBySection } from '../section/section.util';
import { WorkContextType } from '../work-context/work-context.model';
import {
  AddTaskBarComponent,
  TaskAddEvent,
} from '../tasks/add-task-bar/add-task-bar.component';
import {
  CdkDrag,
  CdkDragDrop,
  CdkDropList,
  CdkDropListGroup,
  moveItemInArray,
} from '@angular/cdk/drag-drop';
import { CdkScrollable } from '@angular/cdk/scrolling';
import { MatTooltip } from '@angular/material/tooltip';
import { MatIcon } from '@angular/material/icon';
import { MatButton, MatIconButton, MatMiniFabButton } from '@angular/material/button';
import { CompactSegmentedControlComponent } from '../../ui/compact-segmented-control/compact-segmented-control.component';
import { TaskListComponent } from '../tasks/task-list/task-list.component';
import { SplitComponent } from './split/split.component';
import { BacklogComponent } from './backlog/backlog.component';
import { AsyncPipe, CommonModule } from '@angular/common';
import { MsToStringPipe } from '../../ui/duration/ms-to-string.pipe';
import { TranslatePipe } from '@ngx-translate/core';
import {
  selectLaterTodayTasksWithSubTasks,
  selectOverdueTasksWithSubTasks,
  selectRepeatCfgIdsWithUndoneInstance,
} from '../tasks/store/task.selectors';
import {
  selectStartOfNextDayDiffMs,
  selectTodayStr,
} from '../../root-store/app-state/app-state.selectors';
import { CalendarIntegrationService } from '../calendar-integration/calendar-integration.service';
import { PlannerCalendarEventComponent } from '../planner/planner-calendar-event/planner-calendar-event.component';
import { ScheduleCalendarMapEntry } from '../schedule/schedule.model';
import { getLaterTodayCalendarEvents } from './get-later-today-calendar-events';
import {
  getEndOfTodayTime,
  isLaterTodayEntryUpcoming,
} from '../tasks/util/later-today-window';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { fastArrayCompare } from '../../util/fast-array-compare';
import { filterOutNestedRows } from '../../util/nested-task';
import { CollapsibleComponent } from '../../ui/collapsible/collapsible.component';
import { SnackService } from '../../core/snack/snack.service';
import { GlobalConfigService } from '../config/global-config.service';
import { Store } from '@ngrx/store';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { TODAY_TAG } from '../tag/tag.const';
import { getEmptyStateHint } from './get-empty-state-hint';
import { OnboardingHintService } from '../onboarding/onboarding-hint.service';
import { LS } from '../../core/persistence/storage-keys.const';
import { FinishDayBtnComponent } from './finish-day-btn/finish-day-btn.component';
import { ScheduledDateGroupPipe } from '../../ui/pipes/scheduled-date-group.pipe';
import {
  selectTaskRepeatCfgsByProjectId,
  selectTaskRepeatCfgsByTagId,
} from '../task-repeat-cfg/store/task-repeat-cfg.selectors';
import { TaskRepeatCfg } from '../task-repeat-cfg/task-repeat-cfg.model';
import { getRepeatCfgRows } from '../task-repeat-cfg/get-repeat-cfg-rows.util';
import { RepeatCfgPreviewComponent } from '../task-repeat-cfg/repeat-cfg-preview/repeat-cfg-preview.component';
import { recordSearchNavDebug } from '../../util/search-nav-debug';
import { dragDelayForTouch, isTouchActive } from '../../util/input-intent';
import {
  findLastTaskInSubtree,
  findNextTaskAfterSubtree,
} from '../../util/find-adjacent-focusable';
import { DateService } from '../../core/date/date.service';
import { PluginIndexComponent } from '../../plugins/ui/plugin-index/plugin-index.component';
import { PluginBridgeService } from '../../plugins/plugin-bridge.service';
import { PlainspaceClaimPoolComponent } from '../plainspace/claim-pool/claim-pool.component';
import {
  PLAINSPACE_PROJECT_ROWS,
  PlainspaceSharedTask,
  PlainspaceTeamOverview,
} from '../plainspace/plainspace-shared-task.model';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../util/dialog-auto-focus';

// Stable reference used as the toSignal initial value below so the deselect
// effect can tell "the customized list hasn't emitted yet" apart from a
// genuinely empty filtered result. See _getVisibleUndoneTasksForSelection.
const INITIAL_CUSTOMIZED_UNDONE_TASKS: CustomizedUndoneTasks = { list: [] };

@Component({
  selector: 'work-view',
  templateUrl: './work-view.component.html',
  styleUrls: ['./work-view.component.scss'],
  animations: [
    expandFadeAnimation,
    expandAnimation,
    fadeAnimation,
    workViewProjectChangeAnimation,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CdkDropListGroup,
    CdkDropList,
    CdkDrag,
    CdkScrollable,
    MatTooltip,
    MatIcon,
    MatMiniFabButton,
    MatButton,
    MatIconButton,
    RouterLink,
    TaskListComponent,
    SplitComponent,
    BacklogComponent,
    AsyncPipe,
    MsToStringPipe,
    TranslatePipe,
    CollapsibleComponent,
    CommonModule,
    MatMenuModule,
    FinishDayBtnComponent,
    ScheduledDateGroupPipe,
    RepeatCfgPreviewComponent,
    PluginIndexComponent,
    PlainspaceClaimPoolComponent,
    CompactSegmentedControlComponent,
    PlannerCalendarEventComponent,
    AddTaskBarComponent,
    AddSubtaskInputComponent,
  ],
})
export class WorkViewComponent implements OnInit, OnChanges, OnDestroy {
  private static readonly _FOCUS_ITEM_RETRY_DELAY = 250;
  private static readonly _FOCUS_ITEM_MAX_RETRIES = 20;

  taskService = inject(TaskService);
  private readonly _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  takeABreakService = inject(TakeABreakService);
  // A signal, not `| async`: it ticks every second, and markForCheck would
  // re-render every ancestor up to the app root each time.
  readonly timeWorkingWithoutABreak = toSignal(
    this.takeABreakService.timeWorkingWithoutABreak$,
  );
  layoutService = inject(LayoutService);
  readonly onboardingHintService = inject(OnboardingHintService);
  readonly isAwaitingFirstTask = this.onboardingHintService.isAwaitingFirstTask;
  sectionService = inject(SectionService);
  customizerService = inject(TaskViewCustomizerService);
  workContextService = inject(WorkContextService);
  private _activatedRoute = inject(ActivatedRoute);
  private _router = inject(Router);
  private _projectService = inject(ProjectService);
  private _cd = inject(ChangeDetectorRef);
  private _store = inject(Store);
  private _snackService = inject(SnackService);
  private _globalConfigService = inject(GlobalConfigService);
  private _matDialog = inject(MatDialog);
  private _issueProviderService = inject(IssueProviderService);
  private _destroyRef = inject(DestroyRef);
  private readonly _injector = inject(Injector);
  private readonly _addSubtaskInputService = inject(AddSubtaskInputService);
  private readonly _taskFocusService = inject(TaskFocusService);
  private readonly _plainspaceProjectRows = inject(PLAINSPACE_PROJECT_ROWS, {
    optional: true,
  });
  private _dateService = inject(DateService);
  private _pluginBridge = inject(PluginBridgeService);
  private _calendarIntegrationService = inject(CalendarIntegrationService);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private _nestedTaskService = inject(NestedTaskService);
  protected readonly dragDelayForTouch = dragDelayForTouch;

  isProjectContext = toSignal(this.workContextService.isActiveWorkContextProject$, {
    initialValue: false,
  });

  private _activeWorkContext = toSignal(this.workContextService.activeWorkContext$);
  isInbox = computed(() => this._activeWorkContext()?.id === INBOX_PROJECT.id);

  private _isTodayContext = computed(
    () => this._activeWorkContext()?.id === TODAY_TAG.id,
  );

  /**
   * Whether the current work context allows a plugin embed in the work-view
   * body. Mirrors the restriction documented on `PluginAPI.showInWorkContext`:
   * project and TODAY contexts only — a plugin embed is never shown for a
   * regular tag or a non-work-view route.
   */
  private _isEmbeddableContext = computed(
    () => this.isProjectContext() || this._isTodayContext(),
  );

  /**
   * Plugin id currently embedded in the work-view body, or null. The plugin
   * iframe replaces the task list when a plugin has requested the embed
   * (`showInWorkContext`) AND the active context is embeddable.
   */
  pluginEmbedId = computed(() => {
    const id = this._pluginBridge.workContextEmbedPluginId();
    if (!id) return null;
    return this._isEmbeddableContext() ? id : null;
  });

  isFinishDayEnabled = computed(
    () => this._globalConfigService.appFeatures().isFinishDayEnabled,
  );

  // TODO refactor all to signals
  private _overdueTaskCandidates = toSignal(
    this._store.select(selectOverdueTasksWithSubTasks),
    { initialValue: [] as TaskWithSubTasks[] },
  );
  overdueTasks = computed(() =>
    filterOutNestedRows(
      this._overdueTaskCandidates(),
      this._nestedTaskService.targetById(),
    ),
  );
  private _laterTodayTaskCandidates = toSignal(
    this._store.select(selectLaterTodayTasksWithSubTasks),
    { initialValue: [] as TaskWithSubTasks[] },
  );
  // Calendar events are not in the store — sourced live (cached + polled,
  // shareReplay/refCount) from the calendar integration. Shown as read-only
  // outlines in the "Later Today" section, mirroring the planner.
  private _calendarEventEntries = toSignal(
    this._calendarIntegrationService.calendarEvents$,
    { initialValue: [] as ScheduleCalendarMapEntry[] },
  );
  private _todayStr = toSignal(this._store.select(selectTodayStr), {
    initialValue: '',
  });
  // Exposed for the `scheduledDateGroup` pipe (now pure): passing today as an
  // arg lets the pipe stay pure while still resolving the "Today" group label.
  readonly todayStr = this._todayStr;
  private _startOfNextDayDiffMs = toSignal(
    this._store.select(selectStartOfNextDayDiffMs),
    { initialValue: 0 },
  );
  // Re-evaluate the now/end-of-today window on a coarse tick so tasks and events
  // drop out of "Later Today" once they start. Nothing is dispatched when a start
  // time passes, so without this both lists would keep showing an appointment
  // that is already running (and the main list would keep hiding it).
  private _refreshTick = toSignal(this._globalTrackingIntervalService.minuteTick$);
  // `equal: fastArrayCompare` keeps the array ref stable across ticks that
  // change nothing, so OnPush children are not re-rendered every minute.
  laterTodayCalendarEvents = computed(
    () => {
      this._refreshTick();
      return getLaterTodayCalendarEvents(
        this._calendarEventEntries(),
        this._todayStr(),
        this._startOfNextDayDiffMs(),
        Date.now(),
      );
    },
    { equal: fastArrayCompare },
  );
  // The selector's cutoff is only as fresh as the last task-state change, so
  // re-apply it here against the current clock. It can only ever include too
  // much, which makes this filter enough to keep the panel exact.
  laterTodayTasks = computed(
    () => {
      this._refreshTick();
      const endOfTodayTime = getEndOfTodayTime(
        this._todayStr(),
        this._startOfNextDayDiffMs(),
      );
      const now = Date.now();
      const upcoming = this._laterTodayTaskCandidates().filter((task) =>
        isLaterTodayEntryUpcoming(task, now, endOfTodayTime),
      );
      if (!upcoming.length || !this.isOnTodayList()) {
        return upcoming;
      }
      // Fold across both open lists before counts and grouping can separate
      // a nested child from its middle task. A filtered-out middle task
      // cannot show the child, so keep its own upcoming row in that case.
      return filterOutNestedRows(upcoming, this._nestedTaskService.targetById(), [
        ...upcoming,
        ...this.customizedUndoneTasks().list,
      ]);
    },
    { equal: fastArrayCompare },
  );
  overdueGroups = computed(() =>
    this.customizerService.groupTasksBySelectedGroup(this.overdueTasks()),
  );
  laterTodayGroups = computed(() =>
    this.customizerService.groupTasksBySelectedGroup(this.laterTodayTasks()),
  );
  undoneTasks = input.required<TaskWithSubTasks[]>();
  doneTasks = input.required<TaskWithSubTasks[]>();

  // Merge only the rows supplied by the page, before filtering and grouping.
  // Today can also show completions from elsewhere without a slot in this list.
  private readonly _displayRows = computed(() => {
    const open = this.undoneTasks();
    const done = this.doneTasks();
    if (
      !this._globalConfigService.cfg()?.misc?.isKeepCompletedInPlace ||
      !done.length ||
      this.pluginEmbedId()
    ) {
      return { main: open, separate: done };
    }
    const order = this._activeWorkContext()?.taskIds;
    if (!order?.length) {
      return { main: open, separate: done };
    }
    const byId = new Map<string, TaskWithSubTasks>();
    for (const task of done) {
      byId.set(task.id, task);
    }
    for (const task of open) {
      byId.set(task.id, task);
    }
    const main: TaskWithSubTasks[] = [];
    for (const id of order) {
      const row = byId.get(id);
      if (row) {
        main.push(row);
        byId.delete(id);
      }
    }
    // Preserve any unmatched rows during a context change.
    for (const task of open) {
      if (byId.delete(task.id)) {
        main.push(task);
      }
    }
    return { main, separate: done.filter((task) => byId.has(task.id)) };
  });
  readonly mainRows = computed(() => this._displayRows().main);
  readonly separateDoneRows = computed(() => this._displayRows().separate);
  customizedUndoneTasks = toSignal(
    this.customizerService.customizeUndoneTasks(toObservable(this.mainRows)),
    { initialValue: INITIAL_CUSTOMIZED_UNDONE_TASKS },
  );
  backlogTasks = input.required<TaskWithSubTasks[]>();
  isShowBacklog = input<boolean>(false);

  hasNestedDoneTasks = input(false);
  hasDoneTasks = computed(() => this.doneTasks().length > 0 || this.hasNestedDoneTasks());

  /** An empty Today can still list tasks from previous days or for later today below. */
  isTodayContinuedBelow = computed(
    () =>
      this.isShowOverduePanel() ||
      (this.isOnTodayList() &&
        (this.laterTodayTasks().length > 0 ||
          this.laterTodayCalendarEvents().length > 0)),
  );

  // Only when the list is truly empty: overdue, later-today or backlog tasks
  // on screen would contradict a sentence telling the user to add tasks.
  emptyStateHint = computed(() => {
    const ctx = this._activeWorkContext();
    if (!ctx || this.isTodayContinuedBelow() || (this.backlogTasks()?.length ?? 0) > 0) {
      return null;
    }
    return getEmptyStateHint(ctx);
  });

  /** Which illustrated welcome an empty list gets; the Inbox and tags keep the plain hint. */
  emptyWelcome = computed((): 'today' | 'project' | null => {
    // projects reach the empty state with an open parent whose subtasks are all done still listed
    if (this.mainRows().length) {
      return null;
    }
    if (this._isTodayContext()) {
      return 'today';
    }
    const isProject = this._activeWorkContext()?.type === WorkContextType.PROJECT;
    return isProject && !this.isInbox() ? 'project' : null;
  });

  /** Named below the welcome's button while the first task is missing. */
  readonly addTaskShortcut = computed(() =>
    isTouchActive() ? null : this._globalConfigService.cfg()?.keyboard?.addNewTask,
  );

  todayRemainingInProject = toSignal(this.workContextService.todayRemainingInProject$, {
    initialValue: 0,
  });
  estimateRemainingToday = toSignal(this.workContextService.estimateRemainingToday$, {
    initialValue: 0,
  });
  workingToday = toSignal(this.workContextService.workingToday$, { initialValue: 0 });
  breakTimeToday = toSignal(this.workContextService.breakTimeToday$, {
    initialValue: 0,
  });
  selectedTaskId = this.taskService.selectedTaskId;
  isOnTodayList = toSignal(this.workContextService.isTodayList$, { initialValue: false });
  isDoneHidden = signal(!!localStorage.getItem(LS.DONE_TASKS_HIDDEN));
  isLaterTodayHidden = signal(!!localStorage.getItem(LS.LATER_TODAY_TASKS_HIDDEN));
  isOverdueHidden = signal(!!localStorage.getItem(LS.OVERDUE_TASKS_HIDDEN));
  isRepeatCfgsHidden = signal(!!localStorage.getItem(LS.REPEAT_CFGS_HIDDEN));

  readonly teamPool = viewChild(PlainspaceClaimPoolComponent);
  readonly teamOverview = input<PlainspaceTeamOverview | null>(null);
  readonly teamRows = input<PlainspaceSharedTask[]>([]);
  readonly localSubtaskParents = input<TaskWithSubTasks[]>([]);
  readonly localSubtaskDraft = linkedSignal<
    TaskWithSubTasks[],
    { parentId: string; originTaskId: string } | null
  >({
    source: this.localSubtaskParents,
    computation: (parents, previous) => {
      const draft = previous?.value ?? null;
      return draft && parents.some((parent) => parent.id === draft.parentId)
        ? draft
        : null;
    },
  });
  private readonly _localSubtaskInput = viewChild(AddSubtaskInputComponent);
  readonly teamFilterOptions = [
    { value: false, labelKey: T.PLAINSPACE.EVERYONE },
    { value: true, labelKey: T.PLAINSPACE.ONLY_MINE },
  ];
  readonly onlyMine = model(false);

  repeatCfgsForContext = toSignal(
    this.workContextService.activeWorkContextTypeAndId$.pipe(
      switchMap(({ activeType, activeId }) =>
        activeType === 'PROJECT'
          ? this._store.select(selectTaskRepeatCfgsByProjectId, {
              projectId: activeId,
            })
          : this._store.select(selectTaskRepeatCfgsByTagId, { tagId: activeId }),
      ),
    ),
    { initialValue: [] as TaskRepeatCfg[] },
  );

  // The series are not filtered themselves, so they would contradict a filter.
  isShowRepeatCfgsPanel = computed(
    () =>
      !this.customizerService.selectedFilter().type &&
      this.repeatCfgsForContext().length > 0,
  );

  private _repeatCfgIdsWithOpenCopy = toSignal(
    this._store.select(selectRepeatCfgIdsWithUndoneInstance),
    // The selector runs on every task change, e.g. each second while tracking.
    { initialValue: [] as string[], equal: fastArrayCompare },
  );

  repeatCfgRows = computed(() =>
    getRepeatCfgRows(
      this.repeatCfgsForContext(),
      this._repeatCfgIdsWithOpenCopy(),
      this._todayStr(),
    ),
  );

  // Section Logic
  sections = toSignal(
    this.workContextService.activeWorkContextId$.pipe(
      switchMap((id) =>
        id
          ? this.sectionService.getSectionsByContextId$(id)
          : of([] as readonly Section[]),
      ),
    ),
    { initialValue: [] as readonly Section[] },
  );

  undoneTasksBySection = computed(() =>
    groupTasksBySection(this.mainRows(), this.sections()),
  );

  /**
   * The section (`s:<id>`) or group (`g:<key>`) whose header "+" opened its
   * inline add bar; one at a time. Local UI state, never persisted.
   */
  inlineAddKey = signal<string | null>(null);

  isShowOverduePanel = computed(
    () => this.isOnTodayList() && this.overdueTasks().length > 0,
  );

  isShowTimeWorkedWithoutBreak: boolean = true;
  splitInputPos: number = 100;
  T: typeof T = T;

  // NOTE: not perfect but good enough for now
  isTriggerBacklogIconAni$: Observable<boolean> =
    this._projectService.onMoveToBacklog$.pipe(
      switchMap(() => zip(from([true, false]), timer(1, 200))),
      map((v) => v[0]),
    );
  splitTopEl$: ReplaySubject<HTMLElement> = new ReplaySubject(1);

  // TODO make this work for tag page without backlog
  upperContainerScroll$: Observable<Event> =
    this.workContextService.isContextChanging$.pipe(
      filter((isChanging) => !isChanging),
      delay(50),
      switchMap(() => this.splitTopEl$),
      switchMap((el) =>
        // Defer scroll reactions to the next frame so layoutService.isWorkViewScrolled
        // toggles happen in sync with the browser repaint.
        fromEvent(el, 'scroll').pipe(observeOn(animationFrameScheduler)),
      ),
    );

  private _subs: Subscription = new Subscription();
  private _pendingFocusItemTaskId: string | null = null;
  /**
   * Whether the pending reveal came from global search. Kept as a field rather
   * than a parameter because the `splitTopEl` setter replays the reveal without
   * going through the query params again. (#5476)
   */
  private _isPendingFocusItemFromSearch = false;
  private _pendingFocusItemTimeout?: number;
  private _splitTopElement?: HTMLElement;
  private _switchListAnimationTimeout?: number;

  // TODO: Skipped for migration because:
  //  Accessor queries cannot be migrated as they are too complex.
  @ViewChild('splitTopEl', { read: ElementRef }) set splitTopElRef(ref: ElementRef) {
    if (ref) {
      this._splitTopElement = ref.nativeElement;
      recordSearchNavDebug('workView:splitTopElReady', {
        selectedTaskId: this.selectedTaskId(),
        clientHeight: ref.nativeElement.clientHeight,
        scrollHeight: ref.nativeElement.scrollHeight,
      });
      this.splitTopEl$.next(ref.nativeElement);
      if (this._pendingFocusItemTaskId) {
        this._focusItemInWorkViewWhenReady(this._pendingFocusItemTaskId);
      }
    }
  }

  constructor() {
    // Setup effect to track task changes
    effect(() => {
      const currentSelectedId = this.selectedTaskId();
      if (!currentSelectedId) return;

      const visibleUndoneTasks = this._getVisibleUndoneTasksForSelection();
      if (!visibleUndoneTasks) return;

      const hasVisibleTask = (tasks: TaskWithSubTasks[]): boolean =>
        this._hasTaskInList(
          tasks,
          currentSelectedId,
          (child) => !this._plainspaceProjectRows?.hideNativeTask(child),
        );
      if (hasVisibleTask(visibleUndoneTasks)) return;
      if (hasVisibleTask(this.separateDoneRows())) return;
      if (hasVisibleTask(this.laterTodayTasks())) return;

      if (
        this.workContextService.activeWorkContextId === TODAY_TAG.id &&
        hasVisibleTask(this.overdueTasks())
      )
        return;

      // Check if task is in backlog
      if (hasVisibleTask(this.backlogTasks())) return;
      if (this.teamRows().some((task) => task.localTaskId === currentSelectedId)) return;
      if (
        this.localSubtaskParents().some((parent) =>
          parent.subTasks.some((child) => child.id === currentSelectedId),
        )
      )
        return;

      // if task really is gone
      this.taskService.setSelectedId(null);
    });

    effect(() => {
      const parentId = this._addSubtaskInputService.openRequest();
      if (!parentId) return;

      untracked(() => {
        const parent = this.localSubtaskParents().find((task) => task.id === parentId);
        if (!parent?.subTasks.length) return;

        const focusedId =
          this._taskFocusService.focusedTaskId() ??
          this._taskFocusService.lastFocusedTaskComponent()?.task().id;
        const origin =
          parent.subTasks.find((child) => child.id === focusedId) ?? parent.subTasks[0];
        const wasOpen = this.localSubtaskDraft()?.parentId === parentId;
        this.localSubtaskDraft.set({ parentId, originTaskId: origin.id });
        if (wasOpen) this._localSubtaskInput()?.focus();
      });
    });

    effect(() => {
      const isExpanded = this.isDoneHidden();
      if (isExpanded) {
        localStorage.setItem(LS.DONE_TASKS_HIDDEN, 'true');
      } else {
        localStorage.removeItem(LS.DONE_TASKS_HIDDEN);
      }
    });

    effect(() => {
      const isExpanded = this.isLaterTodayHidden();
      if (isExpanded) {
        localStorage.setItem(LS.LATER_TODAY_TASKS_HIDDEN, 'true');
      } else {
        localStorage.removeItem(LS.LATER_TODAY_TASKS_HIDDEN);
      }
    });

    effect(() => {
      const isExpanded = this.isOverdueHidden();
      if (isExpanded) {
        localStorage.setItem(LS.OVERDUE_TASKS_HIDDEN, 'true');
      } else {
        localStorage.removeItem(LS.OVERDUE_TASKS_HIDDEN);
      }
    });

    effect(() => {
      const isHidden = this.isRepeatCfgsHidden();
      if (isHidden) {
        localStorage.setItem(LS.REPEAT_CFGS_HIDDEN, 'true');
      } else {
        localStorage.removeItem(LS.REPEAT_CFGS_HIDDEN);
      }
    });

    afterNextRender(() => this._initScrollTracking());
  }

  closeLocalSubtaskInput(
    parentId: string,
    reason: AddSubtaskInputCloseReason,
    group: HTMLElement,
  ): void {
    const draft = this.localSubtaskDraft();
    if (draft?.parentId !== parentId) return;
    this.localSubtaskDraft.set(null);
    if (reason === 'blur') return;

    afterNextRender(
      () => {
        if (reason === 'escape') {
          if (!isTouchActive()) this.taskService.focusTaskIfPossible(draft.originTaskId);
          return;
        }
        const lastRow = findLastTaskInSubtree(group);
        const target =
          reason === 'prev' ? lastRow : (findNextTaskAfterSubtree(group) ?? lastRow);
        target.focus();
      },
      { injector: this._injector },
    );
  }

  focusClaimedTask(taskId: string): void {
    if (this._activeWorkContext()?.backlogTaskIds?.includes(taskId)) {
      if (this.splitInputPos === 100) {
        this.splitInputPos = 50;
      }
      this.layoutService.focusTaskInViewWhenReady(taskId);
    } else {
      this._revealMainListTask(taskId);
    }
  }

  ngOnChanges(changes: SimpleChanges<WorkViewComponent>): void {
    if (!changes.teamRows) return;

    // Search can focus the native list row before the team preview replaces it.
    const focused = document.activeElement;
    const row = focused?.closest<HTMLElement>('task[data-task-id]');
    const taskId = row?.dataset['taskId'];
    if (
      !row ||
      row.closest('task-detail-panel') ||
      !taskId ||
      !this.teamRows().some((task) => task.localTaskId === taskId)
    ) {
      return;
    }

    const wasHighlighted = row.classList.contains('highlight-searched-task');
    afterNextRender(
      () => {
        if (
          document.activeElement !== focused &&
          document.activeElement !== document.body
        ) {
          return;
        }
        const container = this._splitTopElement;
        const target = container && findTaskFocusTarget(taskId, container);
        if (!target?.classList.contains('local-copy-button')) return;
        target.focus();
        if (wasHighlighted) this.layoutService.highlightTaskBriefly(target);
      },
      { injector: this._injector },
    );
  }

  ngOnInit(): void {
    // preload
    // TODO check
    // this._subs.add(this.workContextService.backlogTasks$.subscribe());

    this._subs.add(
      this._activatedRoute.queryParams.subscribe((params) => {
        if (params && params.backlogPos) {
          this.splitInputPos = +params.backlogPos;
        } else if (params.isInBacklog === 'true') {
          this.splitInputPos = 50;
        }
        if (params?.focusItem) {
          recordSearchNavDebug('workView:focusQueryParam', {
            focusItem: params.focusItem,
            selectedTaskId: this.selectedTaskId(),
            splitInputPos: this.splitInputPos,
          });
          this._revealMainListTask(params.focusItem, params.isFromSearch === 'true');
        } else {
          // Cancel the chain too, not just the marker: a still-running loop
          // would keep expanding containers for a task the user has navigated
          // away from (e.g. the backlog shortcut drops `focusItem`).
          if (this._pendingFocusItemTimeout) {
            window.clearTimeout(this._pendingFocusItemTimeout);
            this._pendingFocusItemTimeout = undefined;
          }
          this._pendingFocusItemTaskId = null;
          this._isPendingFocusItemFromSearch = false;
        }
        // NOTE: otherwise this is not triggered right away
        this._cd.detectChanges();
      }),
    );
  }

  ngOnDestroy(): void {
    if (this._pendingFocusItemTimeout) {
      window.clearTimeout(this._pendingFocusItemTimeout);
    }
    if (this._switchListAnimationTimeout) {
      window.clearTimeout(this._switchListAnimationTimeout);
    }
    this._subs.unsubscribe();
    this.layoutService.isWorkViewScrolled.set(false);
  }

  openSectionAddTask(section: Section): void {
    if (!section.isExpanded) {
      this.sectionService.updateSection(section.id, { isExpanded: true });
    }
    this.inlineAddKey.set('s:' + section.id);
  }

  openGroupAddTask(key: string): void {
    if (this.customizerService.collapsedGroupIds().includes(key)) {
      this.customizerService.toggleGroupExpansion(key);
    }
    this.inlineAddKey.set('g:' + key);
  }

  /** Moves the task the section's add bar created (or picked) into the section. */
  async addToSection(
    section: Section,
    { taskId, isAddToBottom }: TaskAddEvent,
  ): Promise<void> {
    const sectionId = section.id;
    // The bar's chips (project, date, backlog toggle) can send the task out of
    // the section's list; a section entry for it would be stale.
    if (!(await this._isShownInSectionContext(section, taskId))) {
      return;
    }
    const sourceSectionId =
      this.sections().find((s) => s.taskIds.includes(taskId))?.id ?? null;
    if (sourceSectionId === sectionId) {
      return;
    }
    const sectionTasks = this.undoneTasksBySection().dict[sectionId] ?? [];
    const afterTaskId = isAddToBottom ? (sectionTasks.at(-1)?.id ?? null) : null;
    this.sectionService.addTaskToSection(sectionId, taskId, afterTaskId, sourceSectionId);
  }

  /**
   * Closes only the given bar: clicking another header's "+" while a bar is open
   * makes the old bar's click-outside `done` fire after the new key is set.
   */
  closeInlineAdd(key: string): void {
    if (this.inlineAddKey() === key) {
      this.inlineAddKey.set(null);
    }
  }

  /** A collapsed section or group drops its add bar, so it doesn't come back on expand. */
  onSectionExpandedChange(section: Section, isExpanded: boolean): void {
    this.sectionService.updateSection(section.id, { isExpanded });
    if (!isExpanded) {
      this.closeInlineAdd('s:' + section.id);
    }
  }

  onGroupExpandedChange(key: string, isExpanded: boolean): void {
    if (this.customizerService.collapsedGroupIds().includes(key) === isExpanded) {
      this.customizerService.toggleGroupExpansion(key);
    }
    this.closeInlineAdd('g:' + key);
  }

  private async _isShownInSectionContext(
    section: Section,
    taskId: string,
  ): Promise<boolean> {
    const task = await firstValueFrom(this.taskService.getByIdOnce$(taskId));
    if (!task) {
      return false;
    }
    if (section.contextType === WorkContextType.PROJECT) {
      const project = await firstValueFrom(
        this._projectService.getByIdOnce$(section.contextId),
      );
      return (
        task.projectId === section.contextId && !project?.backlogTaskIds.includes(taskId)
      );
    }
    // TODAY is the only tag with sections; its membership is the due date.
    return (
      task.dueDay === this._dateService.todayStr() ||
      (!!task.dueWithTime && this._dateService.isToday(task.dueWithTime))
    );
  }

  deleteSection(id: string): void {
    this._matDialog
      .open(DialogConfirmComponent, {
        data: {
          message: T.CONFIRM.DELETE_SECTION,
        },
      })
      .afterClosed()
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((isConfirm: boolean) => {
        if (isConfirm) {
          this.sectionService.deleteSection(id);
        }
      });
  }

  editSection(id: string, title: string): void {
    this._matDialog
      .open(DialogPromptComponent, {
        autoFocus: DIALOG_AUTO_FOCUS_TYPING,
        data: {
          placeholder: T.WW.ADD_SECTION_TITLE,
          txtValue: title,
        },
      })
      .afterClosed()
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((newTitle: string | undefined) => {
        if (newTitle?.trim()) {
          this.sectionService.updateSection(id, { title: newTitle });
        }
      });
  }

  /** The bound Space was deleted or left (#12202): unbind it, keeping its tasks. */
  removePlainspaceLink(issueProviderId: string): void {
    void this._issueProviderService.confirmAndDelete(issueProviderId);
  }

  resetBreakTimer(): void {
    this.takeABreakService.resetTimer();
  }

  async moveDoneToArchive(): Promise<void> {
    // not this.doneTasks(): on Today that hides done tasks from earlier days,
    // which should still be swept
    const doneTasks = await firstValueFrom(this.workContextService.doneTasksToArchive$);

    if (!doneTasks || doneTasks.length === 0) {
      return;
    }

    await this._taskArchiveOrchestrator.moveToArchive(doneTasks);
    this._snackService.open({
      msg: T.F.TASK.S.MOVED_TO_ARCHIVE,
      type: 'SUCCESS',
      ico: 'done_all',
      translateParams: {
        nr: doneTasks.length,
      },
      // archived tasks leave every list; History is where they can be viewed and restored
      actionStr: T.MH.HISTORY,
      actionFn: () => this._router.navigate(['/active/history']),
    });
  }

  addAllOverdueToMyDay(): void {
    // A nested child shares a row with its middle task but has its own due date.
    const overdueTasks = this._overdueTaskCandidates();
    this._store.dispatch(
      TaskSharedActions.planTasksForToday({
        taskIds: overdueTasks.map((t) => t.id),
        today: this._dateService.todayStr(),
        startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
      }),
    );
  }

  // Reject task drags into the section-reorder list (cdkDropListGroup
  // shares targets). `contextType` is section-exclusive.
  acceptSectionDragOnly = (drag: CdkDrag): boolean => {
    const data = drag.data as Section | undefined;
    return !!data && 'contextType' in data;
  };

  dropSection(event: CdkDragDrop<Section[]>): void {
    if (event.previousIndex === event.currentIndex) return;
    const contextId = this.workContextService.activeWorkContextId;
    if (!contextId) return;

    const ids = this.sections().map((s) => s.id);
    moveItemInArray(ids, event.previousIndex, event.currentIndex);
    this.sectionService.updateSectionOrder(contextId, ids);
  }

  private _initScrollTracking(): void {
    this._subs.add(
      this.upperContainerScroll$.subscribe(({ target }) => {
        if ((target as HTMLElement).scrollTop !== 0) {
          this.layoutService.isWorkViewScrolled.set(true);
        } else {
          this.layoutService.isWorkViewScrolled.set(false);
        }
      }),
    );
  }

  /**
   * The list of undone tasks actually visible to the user, used by the deselect
   * effect to decide whether the selected task has been filtered out of view.
   * Returns `null` while a customizer filter is active but its list has not
   * emitted yet — the caller then skips deselecting for this run.
   *
   * `isCustomized()` is synchronous, but `customizeUndoneTasks` defers the
   * customized branch by one animation frame (observeOn(animationFrameScheduler)),
   * so the two can be momentarily out of step. Until the first emission `toSignal`
   * still holds the exact INITIAL_CUSTOMIZED_UNDONE_TASKS reference; compare by
   * identity (not by length) so a genuinely empty filtered result `{ list: [] }`
   * still counts as "ready" and correctly deselects a now-hidden task.
   */
  private _getVisibleUndoneTasksForSelection(): TaskWithSubTasks[] | null {
    if (!this.customizerService.isCustomized()) {
      return this.mainRows();
    }

    const customized = this.customizedUndoneTasks();
    const isCustomizedListReady = customized !== INITIAL_CUSTOMIZED_UNDONE_TASKS;
    return isCustomizedListReady ? customized.list : null;
  }

  private _revealMainListTask(taskId: string, isFromSearch = false): void {
    this._pendingFocusItemTaskId = taskId;
    this._isPendingFocusItemFromSearch = isFromSearch;
    this._focusItemInWorkViewWhenReady(taskId);
  }

  private _focusItemInWorkViewWhenReady(
    taskId: string,
    retriesLeft: number = WorkViewComponent._FOCUS_ITEM_MAX_RETRIES,
  ): void {
    if (this._pendingFocusItemTimeout) {
      window.clearTimeout(this._pendingFocusItemTimeout);
      this._pendingFocusItemTimeout = undefined;
    }

    const container = this._splitTopElement;
    const directMatch = container ? findTaskFocusTarget(taskId, container) : null;
    const selectedMatch =
      this.selectedTaskId() === taskId
        ? ((container?.querySelector('task.isSelected') as HTMLElement | null) ?? null)
        : null;
    const matchedElement = directMatch ?? selectedMatch;
    const el =
      matchedElement && this._isTaskElementReady(matchedElement) ? matchedElement : null;
    recordSearchNavDebug('workView:focusAttempt', {
      taskId,
      retriesLeft,
      selectedTaskId: this.selectedTaskId(),
      hasContainer: !!container,
      hasDirectMatch: !!directMatch,
      hasSelectedMatch: !!selectedMatch,
      matchedElementHeight: matchedElement?.getBoundingClientRect().height ?? null,
      containerScrollTop: container?.scrollTop ?? null,
      containerClientHeight: container?.clientHeight ?? null,
      containerScrollHeight: container?.scrollHeight ?? null,
    });
    if (container && el) {
      const relativeTop = this._getRelativeTopWithinContainer(el, container);
      const containerCenterOffset = container.clientHeight / 2;
      const elementCenterOffset = el.offsetHeight / 2;
      const centeredTop = relativeTop - containerCenterOffset + elementCenterOffset;
      container.scrollTop = Math.max(centeredTop, 0);
      el.focus({ preventScroll: true });
      // Search only: every other `focusItem` caller (reminder snacks, tracked-task
      // pill, issue creation, calendar banner) navigates without the user having
      // asked where the task is. (#5476)
      if (this._isPendingFocusItemFromSearch) {
        this.layoutService.highlightTaskBriefly(el);
      }
      recordSearchNavDebug('workView:focusSuccess', {
        taskId,
        selectedTaskId: this.selectedTaskId(),
        matchedElementId: el.id,
        relativeTop,
        elementOffsetHeight: el.offsetHeight,
        centeredTop,
        appliedScrollTop: container.scrollTop,
      });
      window.setTimeout(() => {
        recordSearchNavDebug('workView:focusPostTick', {
          taskId,
          selectedTaskId: this.selectedTaskId(),
          matchedElementId: el.id,
          containerScrollTop: container.scrollTop,
          containerClientHeight: container.clientHeight,
          containerScrollHeight: container.scrollHeight,
        });
      }, 0);
      this._pendingFocusItemTaskId = null;
      this._isPendingFocusItemFromSearch = false;
      return;
    }

    // Skip the first attempt: the customized list trails `undoneTasks` by an
    // animation frame, so right after a route change the two can disagree.
    if (
      retriesLeft < WorkViewComponent._FOCUS_ITEM_MAX_RETRIES &&
      this._isTaskHiddenByFilter(taskId)
    ) {
      this._offerToClearFilterFor(taskId);
      return;
    }

    if (retriesLeft <= 0) {
      // Give up for good: leaving the id pending would let the `splitTopEl`
      // setter replay the whole loop on every later context change, re-opening
      // containers the user has since collapsed by hand.
      this._pendingFocusItemTaskId = null;
      this._isPendingFocusItemFromSearch = false;
      return;
    }

    // A collapsed container unmounts its whole task-list, so retrying alone
    // would poll for a row that can never appear. Below the give-up guard: on
    // the final attempt there is no retry left to use the expansion, and
    // expanding then would only persist a collapse change the user never sees
    // resolved. Idempotent — an already-expanded container no longer matches.
    this._expandCollapsedContainerFor(taskId);

    this._pendingFocusItemTimeout = window.setTimeout(() => {
      this._pendingFocusItemTimeout = undefined;
      this._focusItemInWorkViewWhenReady(taskId, retriesLeft - 1);
    }, WorkViewComponent._FOCUS_ITEM_RETRY_DELAY);
  }

  /**
   * A filtered-out task has no row in any container, so no amount of expanding
   * or retrying can reveal it. Panels outside the undone list ignore the
   * filter, so a task listed there is still reachable. (#11482)
   */
  private _isTaskHiddenByFilter(taskId: string): boolean {
    const customized = this.customizedUndoneTasks();
    return (
      // A plugin embed replaces the undone list: clearing the filter can't help.
      !this.pluginEmbedId() &&
      !!this.customizerService.selectedFilter().type &&
      customized !== INITIAL_CUSTOMIZED_UNDONE_TASKS &&
      this._hasTaskInList(this.mainRows(), taskId) &&
      !this._hasTaskInList(customized.list, taskId) &&
      !this._hasTaskInList(this.separateDoneRows(), taskId) &&
      // Global lists, but their panels render on Today only.
      !(this.isShowOverduePanel() && this._hasTaskInList(this.overdueTasks(), taskId)) &&
      !(this.isOnTodayList() && this._hasTaskInList(this.laterTodayTasks(), taskId))
    );
  }

  /**
   * Keeps the user's filter and says why the reveal stopped, instead of
   * expiring silently; clearing the filter is their call. (#11482)
   */
  private _offerToClearFilterFor(taskId: string): void {
    const isFromSearch = this._isPendingFocusItemFromSearch;
    const contextId = this.workContextService.activeWorkContextId;
    this._pendingFocusItemTaskId = null;
    this._isPendingFocusItemFromSearch = false;
    recordSearchNavDebug('workView:hiddenByFilter', { taskId });
    this._snackService.open({
      msg: T.GLOBAL_SNACK.NAVIGATE_TO_TASK_FILTERED,
      actionStr: T.GLOBAL_SNACK.NAVIGATE_TO_TASK_FILTERED_BTN,
      actionFn: (): void => {
        // The snack outlives the view: never reset another context's filter or
        // cancel a reveal the user started since.
        if (
          this._destroyRef.destroyed ||
          this.workContextService.activeWorkContextId !== contextId ||
          (this._pendingFocusItemTaskId !== null &&
            this._pendingFocusItemTaskId !== taskId)
        ) {
          return;
        }
        this.customizerService.setFilter(DEFAULT_OPTIONS.filter);
        this._revealMainListTask(taskId, isFromSearch);
      },
    });
  }

  /**
   * Opens whichever collapsed container holds the target task, if any.
   *
   * `collapsible` renders its content behind `@if (isExpanded)`, so a collapsed
   * container leaves the task with no DOM node at all and the retry loop above
   * can never succeed — it just expires silently. Runs on every failed attempt
   * because the grouped/section data can arrive after the first one; it never
   * re-opens a container it already opened, since only containers still listed
   * as collapsed are candidates. (#8780)
   */
  private _expandCollapsedContainerFor(taskId: string): void {
    // A plugin embed replaces the entire task list, but `#splitTopEl` sits
    // OUTSIDE that `@if` — so the loop keeps its container, runs its full budget
    // and would expand containers that are not rendered at all, including a
    // synced `updateSection` for a section nobody can see.
    if (this.pluginEmbedId()) {
      return;
    }

    if (this._expandCollapsedUndoneContainerFor(taskId)) {
      return;
    }

    // The done/overdue/later panels are siblings of the undone list, not
    // alternatives to it, so they are checked whatever it renders. Nothing here
    // is synced — but the collapse state is still a preference the user set, so
    // each check mirrors the panel's own `@if`. That matters because the overdue
    // and later-today lists are GLOBAL while their panels are Today-only: plain
    // membership would flip a Today panel from a project page that never shows it.
    //
    // These lists DO overlap: `_hasTaskInList` matches nested subtasks too, and
    // every selector attaches the full, unfiltered subtask family — so an undone
    // overdue subtask of a done parent sits in `doneTasks` (nested under its
    // parent) AND in `overdueTasks` (top-level). The `else if` therefore picks a
    // winner rather than stating an impossibility, and opening only the first
    // match is correct: the row is rendered in that panel too.
    if (this.isDoneHidden() && this._hasTaskInList(this.separateDoneRows(), taskId)) {
      this.isDoneHidden.set(false);
    } else if (
      this.isShowOverduePanel() &&
      this._hasTaskInList(this.overdueTasks(), taskId)
    ) {
      this.isOverdueHidden.set(false);
      this._expandCollapsedPanelGroupFor(this.overdueGroups(), taskId);
    } else if (
      this.isOnTodayList() &&
      this._hasTaskInList(this.laterTodayTasks(), taskId)
    ) {
      this.isLaterTodayHidden.set(false);
      this._expandCollapsedPanelGroupFor(this.laterTodayGroups(), taskId);
    }
  }

  private _expandCollapsedPanelGroupFor(
    groups: CustomizedTaskGroup[] | null,
    taskId: string,
  ): void {
    if (!groups) {
      return;
    }

    const collapsedGroupIds = this.customizerService.collapsedGroupIds();
    const group = groups.find(
      ({ key, tasks }) =>
        collapsedGroupIds.includes(key) && this._hasTaskInList(tasks, taskId),
    );
    if (group) {
      this.customizerService.toggleGroupExpansion(group.key);
    }
  }

  /**
   * The undone list renders as EITHER groups, sections or a flat list, so this
   * half must follow the template's `@if` chain: expanding a section is a synced
   * write, and firing it for a section that is not on screen would push a
   * pointless op to every device. Returns whether it opened something.
   */
  private _expandCollapsedUndoneContainerFor(taskId: string): boolean {
    // Same order as the template's `@if` chain: `grouped` first, sections only
    // when there is no grouping. Testing `isCustomized()` first would diverge
    // while the customizer is switched off — that signal flips synchronously
    // while the grouped list lags by an animation frame, so the view would still
    // be showing groups when this decided to expand a section.
    const grouped = this.customizedUndoneTasks().grouped;
    if (grouped) {
      const collapsedGroupIds = this.customizerService.collapsedGroupIds();
      // Iterate the record's OWN keys rather than indexing it by the collapsed
      // ids: group keys are user-authored project/tag titles, so a stale id like
      // `constructor` would otherwise resolve off Object.prototype.
      const groupKey = Object.keys(grouped).find(
        (key) =>
          collapsedGroupIds.includes(key) && this._hasTaskInList(grouped[key], taskId),
      );
      if (!groupKey) {
        return false;
      }
      // Never log groupKey: it is a project/tag TITLE, and log history is
      // exportable. Its index is enough to read a reporter's trace. (rule 9)
      recordSearchNavDebug('workView:expandCollapsedGroup', {
        taskId,
        groupIndex: Object.keys(grouped).indexOf(groupKey),
      });
      this.customizerService.toggleGroupExpansion(groupKey);
      return true;
    }

    // `grouped` is also undefined for a sort-only/filter-only customization, and
    // on the first attempt of a grouped view (the list is deferred by a frame).
    // Neither renders sections.
    if (this.customizerService.isCustomized()) {
      return false;
    }

    const bySection = this.undoneTasksBySection();
    for (const section of this.sections()) {
      if (section.isExpanded) {
        continue;
      }
      if (this._hasTaskInList(bySection.dict[section.id], taskId)) {
        this.sectionService.updateSection(section.id, { isExpanded: true });
        return true;
      }
    }
    return false;
  }

  private _getRelativeTopWithinContainer(
    el: HTMLElement,
    container: HTMLElement,
  ): number {
    let relativeTop = 0;
    let current: HTMLElement | null = el;

    while (current && current !== container) {
      relativeTop += current.offsetTop;
      current = current.offsetParent as HTMLElement | null;
    }

    return relativeTop;
  }

  private _isTaskElementReady(el: HTMLElement): boolean {
    return (
      document.body.contains(el) &&
      el.getClientRects().length > 0 &&
      el.getBoundingClientRect().height > 0
    );
  }

  private _hasTaskInList(
    taskList: TaskWithSubTasks[] | null | undefined,
    taskId: string,
    isSubTaskVisible?: (subTask: Task) => boolean,
  ): boolean {
    // Array check, not just truthiness: callers index plain object literals by
    // a key that may be stale, and an inherited Object.prototype member would
    // otherwise reach the `for…of` below and throw.
    if (!Array.isArray(taskList) || !taskList.length) {
      return false;
    }
    // A sub-subtask renders inside its middle task's row, wherever that row is.
    const middleId = this._nestedTaskService.targetById()[taskId];

    for (const task of taskList) {
      if (!task) {
        continue;
      }

      if (task.id === taskId || (middleId && task.id === middleId)) {
        return true;
      }

      const subTasks = task.subTasks;
      if (Array.isArray(subTasks) && subTasks.length) {
        for (const subTask of subTasks) {
          if (subTask && subTask.id === taskId && (isSubTaskVisible?.(subTask) ?? true)) {
            return true;
          }
        }
      }
    }

    return false;
  }
}
