import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  forwardRef,
  HostListener,
  inject,
  input,
  OnDestroy,
  Signal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { TaskService } from '../task.service';
import { NestedTaskService } from '../nested-task.service';
import { TaskSchedulingService } from '../task-scheduling.service';
import { TaskDuplicateService } from '../task-duplicate.service';
import { VIEW_TASK_LIST } from '../view-task-list.token';
import { TaskMultiSelectService } from '../task-multi-select.service';
import { TaskMoveToProjectService } from '../task-move-to-project.service';
import { isMultiSelectModifierEvent } from '../../../util/is-multi-select-modifier-event';
import { Subscription } from 'rxjs';
import { first } from 'rxjs/operators';
import {
  HideSubTasksMode,
  SubmitTrigger,
  Task,
  TaskCopy,
  TaskDetailTargetPanel,
  TaskWithSubTasks,
} from '../task.model';
import { MatDialog } from '@angular/material/dialog';
import { DialogTimeEstimateComponent } from '../dialog-time-estimate/dialog-time-estimate.component';
import {
  expandFadeAnimation,
  expandInOnlyAnimation,
} from '../../../ui/animations/expand.ani';
import {
  ChecklistProgress,
  getChecklistProgress,
} from '../../markdown-checklist/get-checklist-progress';
import { getSubTaskProgress } from '../util/get-sub-task-progress';
import { GlobalConfigService } from '../../config/global-config.service';
import { DoneToggleComponent } from '../../../ui/done-toggle/done-toggle.component';
import { SwipeBlockComponent } from '../../../ui/swipe-block/swipe-block.component';
import {
  CollapsibleComponent,
  GROUP_NAV_SELECTOR,
} from '../../../ui/collapsible/collapsible.component';
import {
  findAdjacentFocusable,
  findLastTaskInSubtree,
  findNextTaskAfterSubtree,
} from '../../../util/find-adjacent-focusable';
import { TaskAttachmentService } from '../task-attachment/task-attachment.service';
import { DialogEditTaskAttachmentComponent } from '../task-attachment/dialog-edit-attachment/dialog-edit-task-attachment.component';
import { ProjectService } from '../../project/project.service';
import { Project } from '../../project/project.model';
import { DEFAULT_PROJECT_ICON } from '../../project/project.const';
import { T } from '../../../t.const';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { WorkContextService } from '../../work-context/work-context.service';
import { throttle } from '../../../util/decorators';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { openFullscreenMarkdownDialog } from '../../../ui/dialog-fullscreen-markdown/open-fullscreen-markdown-dialog';
import { Location } from '@angular/common';
import { DateAdapter } from '@angular/material/core';
import { getDbDateStr, isDBDateStr } from '../../../util/get-db-date-str';
import { combineDateAndTime } from '../../../util/combine-date-and-time';
import { getNextWeekDayOffset } from '../../../util/get-next-week-day-offset';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { DateService } from '../../../core/date/date.service';
import { isTouchActive } from '../../../util/input-intent';
import { IS_HYBRID_DEVICE } from '../../../util/is-mouse-primary';
import { DRAG_DELAY_FOR_TOUCH } from '../../../app.constants';
import {
  EMPTY_KEYBOARD_CONFIG,
  KeyboardConfig,
  keyboardConfigOrEmpty,
} from '@sp/keyboard-config';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { DialogScheduleTaskComponent } from '../../planner/dialog-schedule-task/dialog-schedule-task.component';
import { PlannerActions } from '../../planner/store/planner.actions';
import { PlannerService } from '../../planner/planner.service';
import { DialogDeadlineComponent } from '../dialog-deadline/dialog-deadline.component';
import { isDeadlineOverdue as isDeadlineOverdueFn } from '../util/is-deadline-overdue';
import { isDeadlineApproaching as isDeadlineApproachingFn } from '../util/is-deadline-approaching';
import { TaskContextMenuComponent } from '../task-context-menu/task-context-menu.component';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ICAL_TYPE, PLAINSPACE_TYPE } from '../../issue/issue.const';
import {
  getTaskDeleteConfirmData,
  isTaskDeleteConfirmRequired,
} from '../util/get-task-delete-confirm';
import { TaskTitleComponent } from '../../../ui/task-title/task-title.component';
import { MatIcon } from '@angular/material/icon';
import { MatIconButton, MatMiniFabButton } from '@angular/material/button';
import { TaskHoverControlsComponent } from './task-hover-controls/task-hover-controls.component';
import { TaskPriorityIndicatorComponent } from '../task-priority-indicator/task-priority-indicator.component';
import { ProgressBarComponent } from '../../../ui/progress-bar/progress-bar.component';
import { TaskListComponent } from '../task-list/task-list.component';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { ShortPlannedAtPipe } from '../../../ui/pipes/short-planned-at.pipe';
import { LocalDateStrPipe } from '../../../ui/pipes/local-date-str.pipe';
import { DateHasOtherYearPipe } from '../../../ui/pipes/date-has-other-year.pipe';
import { LocaleDatePipe } from '../../../ui/pipes/locale-date.pipe';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { SubTaskTotalTimeSpentPipe } from '../pipes/sub-task-total-time-spent.pipe';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { TagListComponent } from '../../tag/tag-list/tag-list.component';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { TagToggleMenuListComponent } from '../../tag/tag-toggle-menu-list/tag-toggle-menu-list.component';
import { Store } from '@ngrx/store';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { environment } from '../../../../environments/environment';
import { TODAY_TAG } from '../../tag/tag.const';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { TaskFocusService } from '../task-focus.service';
import { MatTooltip } from '@angular/material/tooltip';
import { millisecondsDiffToRemindOption } from '../util/remind-option-to-milliseconds';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { SelectOptionRowComponent } from '../../../ui/select-option-row/select-option-row.component';
import { SnackService } from '../../../core/snack/snack.service';
import {
  AddSubtaskInputComponent,
  AddSubtaskInputCloseReason,
} from '../add-subtask-input/add-subtask-input.component';
import { AddSubtaskInputService } from '../add-subtask-input/add-subtask-input.service';
import { getSubTaskTimeLeftForDisplay } from '../util/get-sub-task-time-left-for-display';
import {
  getScheduledDateColor,
  readClockUntilDue,
} from '../util/get-scheduled-date-color';
import { isWontDoTask } from '../util/is-wont-do-task';
import { IssueSyncStateService } from '../../issue/two-way-sync/issue-sync-state.service';
import { ProjectTitlePipe } from '../../../ui/pipes/project-title.pipe';

// Outside a view: tag-list hides the open context's tag, as before.
const NO_VIEW_TAGS_TO_HIDE = signal<string[] | undefined>(undefined).asReadonly();

const isInteractiveTarget = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  !!target.closest('a, button, textarea, input, select, [contenteditable="true"]');

@Component({
  selector: 'task',
  templateUrl: './task.component.html',
  styleUrls: ['./task.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [expandInOnlyAnimation, expandFadeAnimation],
  /* eslint-disable @typescript-eslint/naming-convention*/
  host: {
    '[id]': 'taskIdWithPrefix()',
    '[attr.data-task-id]': 'task().id',
    '[tabindex]': '0',
    '[class.isDone]': 'task().isDone',
    '[class.isCurrent]': 'isCurrent()',
    '[class.isSelected]': 'isSelected()',
    '[class.isMultiSelected]': 'isMultiSelected()',
    '[class.isTouchSelectionMode]': 'isTouchSelectionMode()',
    '[class.hasNoSubTasks]': '!hasChildTasks()',
    '[class.isDragReady]': 'isDragReady()',
    '[class.isOverdue]': 'isOverdue()',
    '(contextmenu)': 'onHostContextMenu($event)',
    '(mousedown)': 'onHostMouseDown($event)',
    '(click)': 'onHostClick($event)',
  },
  imports: [
    ProjectTitlePipe,
    MatIcon,
    MatMenuTrigger,
    MatIconButton,
    TaskTitleComponent,
    TaskHoverControlsComponent,
    TaskPriorityIndicatorComponent,
    ProgressBarComponent,
    MatMiniFabButton,
    forwardRef(() => TaskListComponent),
    TaskContextMenuComponent,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MsToStringPipe,
    LocalDateStrPipe,
    DateHasOtherYearPipe,
    TranslatePipe,
    MatTooltip,
    SubTaskTotalTimeSpentPipe,
    TagListComponent,
    ShortPlannedAtPipe,
    TagToggleMenuListComponent,
    DoneToggleComponent,
    SwipeBlockComponent,
    SelectOptionRowComponent,
    AddSubtaskInputComponent,
  ],
})
export class TaskComponent implements OnDestroy, AfterViewInit {
  private readonly _taskService = inject(TaskService);
  private readonly _nestedTaskService = inject(NestedTaskService);
  private readonly _taskSchedulingService = inject(TaskSchedulingService);
  private readonly _taskDuplicateService = inject(TaskDuplicateService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _location = inject(Location);
  private readonly _configService = inject(GlobalConfigService);
  private readonly _attachmentService = inject(TaskAttachmentService);
  private readonly _elementRef = inject(ElementRef);
  private readonly _dateAdapter = inject(DateAdapter);
  private readonly _store = inject(Store);
  private readonly _projectService = inject(ProjectService);
  private readonly _taskFocusService = inject(TaskFocusService);
  private readonly _dateService = inject(DateService);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _menuTreeService = inject(MenuTreeService);
  private readonly _snackService = inject(SnackService);
  private readonly _translateService = inject(TranslateService);
  private readonly _datePipe = inject(LocaleDatePipe);
  private readonly _plannerService = inject(PlannerService);
  private readonly _addSubtaskInputService = inject(AddSubtaskInputService);
  private readonly _multiSelect = inject(TaskMultiSelectService);
  private readonly _taskMoveToProjectService = inject(TaskMoveToProjectService);
  private readonly _issueSyncState = inject(IssueSyncStateService);
  /** The row this one sits in: for a nested subtask, that of its middle task. */
  private readonly _parentRow: TaskComponent | null = inject(TaskComponent, {
    optional: true,
    skipSelf: true,
  });

  readonly workContextService = inject(WorkContextService);
  readonly layoutService = inject(LayoutService);
  readonly globalTrackingIntervalService = inject(GlobalTrackingIntervalService);

  task = input.required<TaskWithSubTasks>();
  isBacklog = input<boolean>(false);
  isInSubTaskList = input<boolean>(false);
  showDoneAnimation = signal(false);
  showUndoneAnimation = signal(false);

  // Use shared signals from services to avoid creating 600+ subscriptions on initial render
  isCurrent = computed(() => this._taskService.currentTaskId() === this.task().id);
  isWontDo = computed(() => isWontDoTask(this.task()));
  // On touch the done box of the task being tracked pauses it, as the hover
  // button does with a mouse (#10122). Every other done box completes its task.
  // The task menu then offers "Mark as completed" (keep its condition in step).
  isTouchPauseToggle = computed(() => {
    const t = this.task();
    return (
      this.isCurrent() &&
      isTouchActive() &&
      this._taskService.isTimeTrackingEnabled() &&
      !t.isDone &&
      !t.subTasks?.length
    );
  });
  isSelected = computed(() => this._taskService.selectedTaskId() === this.task().id);
  // Part of the transient multi-selection (modifier click, Shift+Arrow, X,
  // Ctrl/Cmd+A, touch tap in selection mode).
  // One O(1) Set lookup per row per selection change; see TaskMultiSelectService.
  isMultiSelected = computed(() => this._multiSelect.selectedIds().has(this.task().id));
  isTouchSelectionMode = this._multiSelect.isTouchSelectionMode;
  isShowCloseButton = computed(() => {
    // Only show close button when task is selected AND not on mobile (bottom panel)
    return this.isSelected() && !this.layoutService.isXs();
  });

  // Determines if the toggle detail panel button should be visible
  isShowToggleButton = computed(() => {
    const t = this.task();
    // A checklist already shows its own badge (which opens the notes panel), so
    // suppress the redundant plain 'chat' notes indicator. The button is kept for
    // the 'close' (panel open) and 'update' (issue changed) states.
    if (this.checklistProgress() && this.toggleButtonIcon() === 'chat') {
      return false;
    }
    // iCal and Plainspace mirror all their issue data into native task fields, so
    // their detail panel only repeats what's already on the task. Don't surface the
    // button just because they carry an issueId — only for real notes, a remote
    // update (the 'update' icon), or when the panel is open.
    const isMirroredIssueType =
      t.issueType === ICAL_TYPE || t.issueType === PLAINSPACE_TYPE;
    return (
      !!t.notes ||
      (!!t.issueId && !isMirroredIssueType) ||
      !!t.issueWasUpdated ||
      this.isShowCloseButton()
    );
  });

  // Determines which icon to show in the toggle button
  toggleButtonIcon = computed((): 'chat' | 'close' | 'update' => {
    const t = this.task();
    if (t.issueWasUpdated) return 'update';
    if (this.isShowCloseButton()) return 'close';
    return 'chat';
  });

  // In a view (`VIEW_TASK_LIST`), the active context is a stale leftover from
  // the last list opened: rows then act as in any non-Today list.
  private readonly _viewTaskList = inject(VIEW_TASK_LIST, { optional: true });
  readonly isInView = !!this._viewTaskList;
  // The host's signal itself: no extra computed per row (hot path).
  readonly viewTagsToHide: Signal<string[] | undefined> =
    this._viewTaskList?.tagsToHide ?? NO_VIEW_TAGS_TO_HIDE;
  isTodayListActive = computed(
    () => !this._viewTaskList && this.workContextService.isTodayListSignal(),
  );
  taskIdWithPrefix = computed(() => 't-' + this.task().id);
  isRepeatTaskCreatedToday = computed(
    () => !!(this.task().repeatCfgId && this._dateService.isToday(this.task().created)),
  );
  isOverdue = computed(() => {
    const t = this.task();
    const todayStr = this.globalTrackingIntervalService.todayDateStr();
    if (this._configService.tasks()?.isOverdueByDeadlineOnly) {
      const nowMs = t.deadlineWithTime
        ? readClockUntilDue(
            this.globalTrackingIntervalService.clockTimestamp,
            this.globalTrackingIntervalService.clockMinute,
            t.deadlineWithTime,
          )
        : undefined;
      // The setting only takes the overdue mark away, it never adds one.
      if (!isDeadlineOverdueFn(t, todayStr, nowMs)) return false;
    }
    return (
      !t.isDone &&
      ((t.dueWithTime &&
        !this._dateService.isToday(t.dueWithTime) &&
        t.dueWithTime < Date.now()) ||
        // Note: String comparison works correctly here because dueDay is in YYYY-MM-DD format
        // which is lexicographically sortable. This avoids timezone conversion issues that occur
        // when creating Date objects from date strings.
        // Guard: only compare if dueDay is a valid YYYY-MM-DD string to avoid corrupted data
        // producing false overdue results (see #6908)
        (t.dueDay &&
          isDBDateStr(t.dueDay) &&
          t.dueDay !== todayStr &&
          t.dueDay < todayStr))
    );
  });
  isScheduledToday = computed(() => {
    const t = this.task();
    const todayStr = this.globalTrackingIntervalService.todayDateStr();
    return (
      (t.dueWithTime && this._dateService.isToday(t.dueWithTime)) ||
      (t.dueDay && t.dueDay === todayStr)
    );
  });
  scheduledDateColor = computed(() => {
    const task = this.task();
    if (task.isDone || this.isCurrent() || (!task.dueDay && !task.dueWithTime)) {
      return '';
    }
    if (this._configService.tasks()?.isOverdueByDeadlineOnly) {
      return this.isOverdue() ? 'overdue' : '';
    }
    return getScheduledDateColor(
      task,
      this.globalTrackingIntervalService.todayDateStr(),
      this._dateService.getStartOfNextDayDiffMs(),
      // Only timed tasks not yet due depend on the clock, with no per-row subscription.
      task.dueWithTime
        ? readClockUntilDue(
            this.globalTrackingIntervalService.clockTimestamp,
            this.globalTrackingIntervalService.clockMinute,
            task.dueWithTime,
          )
        : 0,
    );
  });
  hasTimeConflict = computed(() => {
    const task = this.task();
    return (
      typeof task.dueWithTime === 'number' &&
      this._taskService.timeConflictTaskIds().has(task.id)
    );
  });

  isShowDueDayBtn = computed(() => {
    const dueDay = this.task().dueDay;
    return (
      dueDay &&
      isDBDateStr(dueDay) &&
      (!this.isTodayListActive() ||
        this.isOverdue() ||
        dueDay !== this.globalTrackingIntervalService.todayDateStr())
    );
  });

  progress = computed<number>(() => {
    const t = this.task();
    return (t.timeEstimate && (t.timeSpent / t.timeEstimate) * 100) || 0;
  });

  // Display-only nested children of a middle task (a subtask other subtasks show
  // under). Only a subtask can be one, so top-level rows never read the index.
  readonly nestedSubTasks = computed<readonly Task[] | null>(() => {
    const t = this.task();
    const nested = t.parentId ? this._nestedTaskService.childrenById()[t.id] : undefined;
    const view = this._viewTaskList;
    if (!nested || !view) {
      return nested ?? null;
    }
    // A view lists a matching middle task and its children as rows of their own.
    const folded = view.isRow(t.id) ? [] : nested.filter((sub) => !view.isRow(sub.id));
    return folded.length ? folded : null;
  });

  // Rows rendered below this task: its stored subtasks or its nested children.
  // Never dispatched: delete, duplicate and estimate keep using `task()`.
  readonly childTasks = computed<readonly Task[]>(() => {
    const t = this.task();
    return t.subTasks?.length ? t.subTasks : (this.nestedSubTasks() ?? t.subTasks ?? []);
  });

  readonly hasChildTasks = computed(() => this.childTasks().length > 0);

  // Tasks summed for the parent-style time display. A stored parent's own time is
  // already the sum of its subtasks; a middle task adds its own to its children's.
  readonly sumTasks = computed<Task[]>(() => {
    const t = this.task();
    const nested = t.subTasks?.length ? null : this.nestedSubTasks();
    return nested ? [t, ...nested] : t.subTasks;
  });

  // A middle task without time of its own still shows its children's total.
  readonly hasNoTimeSpentOrEstimate = computed(
    () =>
      ![this.task(), ...(this.nestedSubTasks() ?? [])].some(
        (t) => t.timeSpent || t.timeEstimate,
      ),
  );

  // Derived from the pair rather than rounded on its own — see the helper's doc. #9190
  subTaskTimeLeft = computed<number>(() => getSubTaskTimeLeftForDisplay(this.sumTasks()));

  // Checklist progress derived from markdown checklist in task notes (null = no checklist)
  checklistProgress = computed<ChecklistProgress | null>(() =>
    getChecklistProgress(this.task().notes),
  );

  // Done/total badge on the toggle while sub tasks are collapsed (null = not shown). #7057
  subTaskProgress = computed<ChecklistProgress | null>(() => {
    const t = this.task();
    return t._hideSubTasksMode === HideSubTasksMode.HideAll
      ? getSubTaskProgress(this.childTasks())
      : null;
  });

  isShowRemoveFromToday = computed(() => {
    return (
      !this.isTodayListActive() &&
      !this.task().isDone &&
      this.task().dueDay === this.globalTrackingIntervalService.todayDateStr()
    );
  });

  isShowAddToToday = computed(() => {
    const task = this.task();
    const todayStr = this.globalTrackingIntervalService.todayDateStr();
    return this.isTodayListActive()
      ? (task.dueWithTime && !this._dateService.isToday(task.dueWithTime)) ||
          (task.dueDay && task.dueDay !== todayStr)
      : !this.isShowRemoveFromToday() &&
          task.dueDay !== todayStr &&
          (!task.dueWithTime || !this._dateService.isToday(task.dueWithTime));
  });

  isDeadlineOverdue = computed(() =>
    isDeadlineOverdueFn(this.task(), this.globalTrackingIntervalService.todayDateStr()),
  );

  isDeadlineApproaching = computed(() =>
    isDeadlineApproachingFn(
      this.task(),
      this.globalTrackingIntervalService.todayDateStr(),
      this._dateService.getStartOfNextDayDiffMs(),
    ),
  );

  hasDeadline = computed(() => {
    const t = this.task();
    return !!(t.deadlineDay || t.deadlineWithTime);
  });

  T: typeof T = T;
  readonly DEFAULT_PROJECT_ICON = DEFAULT_PROJECT_ICON;
  isTouchActive = isTouchActive;
  isDragOver: boolean = false;
  isDragReady = signal(false);
  private _dragReadyTimeout: number | undefined;
  private _touchListenerCleanups: (() => void)[] = [];
  ShowSubTasksMode: typeof HideSubTasksMode = HideSubTasksMode;
  isFirstLineHover: boolean = false;
  _nextFocusTaskEl?: HTMLElement;

  readonly taskTitleEditEl = viewChild<TaskTitleComponent>('taskTitleEditEl');
  readonly projectMenuTrigger = viewChild('projectMenuTriggerEl', {
    read: MatMenuTrigger,
  });
  readonly tagToggleMenuList = viewChild('tagToggleMenuList', {
    read: TagToggleMenuListComponent,
  });
  readonly taskContextMenu = viewChild('taskContextMenu', {
    read: TaskContextMenuComponent,
  });
  readonly addSubtaskInput = viewChild(AddSubtaskInputComponent);
  readonly isAddSubtaskInputVisible = signal(false);
  // Task the draft was opened from (may be a subtask), captured before focus
  // moves into the input, so Escape can return focus there. See onAddSubtaskInputClosed.
  private _subtaskInputOriginTaskId: string | null = null;

  private readonly _addSubtaskInputRequestEffect = effect(() => {
    const requestedParentId = this._addSubtaskInputService.openRequest();
    if (requestedParentId === null || requestedParentId !== untracked(this.task).id) {
      return;
    }

    window.setTimeout(() => this._openSubtaskInput());
  });

  // Lazy-loaded project list - only fetched when project menu opens
  moveToProjectList = signal<Project[] | undefined>(undefined);
  projectFolderMap = computed(() => this._menuTreeService.projectFolderMap());
  private _loadedProjectListForProjectId: string | null | undefined;
  private _moveToProjectListSub?: Subscription;

  // Parent title derived directly from task data when available in subtask model.
  // Falls back to a live store subscription only when needed (non-subtask-list with parentId).
  private _parentTaskTitle = signal<string | null>(null);
  parentTitle = computed(() => {
    const t = this.task();
    if (!t.parentId || this.isInSubTaskList()) {
      return null;
    }
    return this._parentTaskTitle();
  });

  isProjectMenuLoaded = signal(false);

  // A nested child shown on its own (e.g. in Today) names its middle task, the
  // parent it shows under everywhere else, not the stored parent.
  private readonly _displayParentId = computed(() => {
    const t = this.task();
    if (!t.parentId || this.isInSubTaskList()) {
      return null;
    }
    return this._nestedTaskService.targetById()[t.id] ?? t.parentId;
  });

  private _parentTitleEffect = effect((onCleanup) => {
    const parentId = this._displayParentId();
    if (!parentId) {
      this._parentTaskTitle.set(null);
      return;
    }
    // Only subscribe when this task has a parentId and is NOT in a subtask list
    const sub = this._taskService.getByIdLive$(parentId).subscribe((parent) => {
      this._parentTaskTitle.set(parent?.title ?? null);
    });
    onCleanup(() => sub.unsubscribe());
  });

  private _dragEnterTarget?: HTMLElement;
  private _doubleClickTimeout?: number;
  private _isTaskDeleteTriggered = false;
  isContextMenuLoaded = signal(false);

  // methods come last

  @HostListener('focusin', ['$event']) onFocus(ev: FocusEvent): void {
    // focusin bubbles, so events from nested <task> elements (subtasks) reach
    // every ancestor task host. Only the innermost task should claim focus.
    if (!this._isInnermostTaskFor(ev.target)) {
      return;
    }
    this._taskFocusService.focusedTaskId.set(this.task().id);
    this._taskFocusService.lastFocusedTaskComponent.set(this);

    // If detail panel is open for another task, update it to show this task (#6578)
    // Skip if this task is inside the detail panel (e.g. subtask list)
    if (this._elementRef.nativeElement.closest('task-detail-panel')) {
      return;
    }
    // Skip when focus came from clicking the toggle-detail-panel button itself —
    // the click handler owns that action; running both inverts the toggle (#7694).
    if (ev.target instanceof Element && ev.target.closest('.show-additional-info-btn')) {
      return;
    }
    // While a multi-selection exists, focus moves are selection mechanics
    // (Ctrl+click focuses the row); don't re-target an open detail panel.
    if (this._multiSelect.isSelecting()) {
      return;
    }
    const selectedTaskId = this._taskService.selectedTaskId();
    if (selectedTaskId && selectedTaskId !== this.task().id) {
      this._taskService.setSelectedId(this.task().id);
    }
  }

  /**
   * Multi-select mouse handling. A plain primary click anywhere on the row
   * selects "this one only" (file-manager standard) by clearing the set; the
   * modifier variants are handled on `click` in onHostClick. Shift+mousedown
   * also suppresses native text selection.
   */
  onHostMouseDown(ev: MouseEvent): void {
    if (ev.button !== 0 || !this._isInnermostTaskFor(ev.target)) {
      return;
    }
    if (isInteractiveTarget(ev.target)) {
      // Text selection / caret placement inside the title or subtask input.
      return;
    }
    if (ev.shiftKey) {
      ev.preventDefault();
    }
    if (
      !isMultiSelectModifierEvent(ev) &&
      this._multiSelect.isActive() &&
      !this._multiSelect.isTouchSelectionMode() &&
      !(
        this._multiSelect.has(this.task().id) &&
        !this.task().parentId &&
        this._multiSelect.count() > 1
      )
    ) {
      this._multiSelect.clear();
    }
  }

  /**
   * Ctrl/Cmd+click toggles this row in the multi-selection, Shift+click selects
   * the range from the anchor; in touch selection mode a plain tap toggles.
   * Child handlers (title, done toggle, estimate) bail on modifier clicks so the
   * event reaches the host by bubbling, and the title has pointer-events off
   * on touch; real controls (links, buttons, inputs) keep their own behaviour.
   */
  onHostClick(ev: MouseEvent): void {
    if (!this._isInnermostTaskFor(ev.target) || isInteractiveTarget(ev.target)) {
      return;
    }
    const isModifierClick = isMultiSelectModifierEvent(ev);
    // Defer clearing a selected parent until click so CDK can start a group drag.
    if (!isModifierClick && !this._multiSelect.isTouchSelectionMode())
      this._multiSelect.clear();
    const isTouchTap = !isModifierClick && this._multiSelect.isTouchSelectionMode();
    if (
      (!isModifierClick && !isTouchTap) ||
      // Detail-panel copies are never part of the selection.
      this._elementRef.nativeElement.closest('task-detail-panel')
    ) {
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    const id = this.task().id;
    if (isTouchTap) {
      this._multiSelect.toggle(id);
      return;
    }
    if (this._taskService.selectedTaskId()) {
      // The detail panel is single-task UI; close it on the first modifier click.
      this._taskService.setSelectedId(null);
    }
    if (ev.shiftKey) {
      this._multiSelect.selectRange(id, ev.ctrlKey || ev.metaKey);
    } else {
      this._multiSelect.toggle(id);
    }
    this.focusSelf();
  }

  @HostListener('focusout', ['$event']) onBlur(ev: FocusEvent): void {
    if (!this._isInnermostTaskFor(ev.target)) {
      return;
    }
    if (
      ev.relatedTarget instanceof Node &&
      this._elementRef.nativeElement.contains(ev.relatedTarget)
    ) {
      return;
    }
    this._taskFocusService.focusedTaskId.set(null);
  }

  private _isInnermostTaskFor(target: EventTarget | null): boolean {
    return (
      target instanceof Element &&
      target.closest('task') === this._elementRef.nativeElement
    );
  }

  @HostListener('dragenter', ['$event']) onDragEnter(ev: DragEvent): void {
    this._dragEnterTarget = ev.target as HTMLElement;
    ev.preventDefault();
    ev.stopPropagation();
    this.isDragOver = true;
  }

  @HostListener('dragleave', ['$event']) onDragLeave(ev: DragEvent): void {
    if (this._dragEnterTarget === (ev.target as HTMLElement)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.isDragOver = false;
    }
  }

  @HostListener('drop', ['$event']) onDrop(ev: DragEvent): void {
    ev.preventDefault();
    this.focusSelf();
    this._attachmentService.createFromDrop(ev, this.task().id, true);
    ev.stopPropagation();
    this.isDragOver = false;
  }

  ngAfterViewInit(): void {
    if (isTouchActive() || IS_HYBRID_DEVICE) {
      const el = this._elementRef.nativeElement;
      const onStart = (): void => this.onHostTouchStart();
      const onEnd = (): void => this.onHostTouchEnd();
      el.addEventListener('touchstart', onStart, { passive: true });
      el.addEventListener('touchend', onEnd, { passive: true });
      el.addEventListener('touchmove', onEnd, { passive: true });
      this._touchListenerCleanups = [
        () => el.removeEventListener('touchstart', onStart),
        () => el.removeEventListener('touchend', onEnd),
        () => el.removeEventListener('touchmove', onEnd),
      ];
    }

    // Dev-time sanity check: TODAY_TAG should NEVER be in task.tagIds (virtual tag pattern)
    // Membership is determined by task.dueDay. See: ARCHITECTURE-DECISIONS.md Decision #2
    if (!environment.production) {
      if (this.task().tagIds.includes(TODAY_TAG.id)) {
        throw new Error('Task should not have TODAY_TAG in tagIds - it is a virtual tag');
      }
    }

    // hacky but relatively performant
    const t = this.task();
    if (t.parentId && !t.title.length && Date.now() - 200 < t.created) {
      setTimeout(() => {
        // when there are multiple instances with the same task we should focus the last one, since it is the one in the
        // task side panel
        const otherTaskEl = document.querySelectorAll('#t-' + CSS.escape(t.id));
        if (
          otherTaskEl?.length <= 1 ||
          Array.from(otherTaskEl).findIndex(
            (item) => item === this._elementRef.nativeElement,
          ) ===
            otherTaskEl.length - 1
        ) {
          this.focusTitleForEdit();
        }
      });
    }
  }

  ngOnDestroy(): void {
    if (this._taskFocusService.lastFocusedTaskComponent() === this) {
      this._taskFocusService.lastFocusedTaskComponent.set(null);
    }
    // Possibly no longer rendered (checked after the DOM settles, since rows
    // re-mount when they change lists and the detail panel renders copies).
    this._multiSelect.removeWhenUnrendered(
      this.task().id,
      this._elementRef.nativeElement,
    );
    window.clearTimeout(this._doubleClickTimeout);
    window.clearTimeout(this._dragReadyTimeout);
    this._touchListenerCleanups.forEach((fn) => fn());
    this._moveToProjectListSub?.unsubscribe();
  }

  scheduleTask(): void {
    this._storeNextFocusEl();
    this._matDialog
      .open(DialogScheduleTaskComponent, {
        // we focus inside dialog instead
        autoFocus: false,
        data: { task: this.task() },
      })
      .afterClosed()
      .subscribe((isPlanned) => {
        this.focusSelfOrNextIfNotPossible();
      });
  }

  openDeadlineDialog(): void {
    this._storeNextFocusEl();
    this._matDialog
      .open(DialogDeadlineComponent, {
        autoFocus: false,
        data: { task: this.task() },
      })
      .afterClosed()
      .subscribe(() => {
        this.focusSelfOrNextIfNotPossible();
      });
  }

  async scheduleTaskTomorrow(): Promise<void> {
    const tDate = this._dateService.getLogicalTodayDate();
    tDate.setDate(tDate.getDate() + 1);
    await this._scheduleForDay(tDate);
  }

  async scheduleTaskNextWeek(): Promise<void> {
    const tDate = this._dateService.getLogicalTodayDate();
    const dayOffset = getNextWeekDayOffset(this._dateAdapter, tDate);
    tDate.setDate(tDate.getDate() + dayOffset);
    await this._scheduleForDay(tDate);
  }

  async scheduleTaskNextMonth(): Promise<void> {
    const tDate = this._dateService.getLogicalTodayDate();
    tDate.setDate(1);
    tDate.setMonth(tDate.getMonth() + 1);
    await this._scheduleForDay(tDate);
  }

  private async _scheduleForDay(dayDate: Date): Promise<void> {
    const day = getDbDateStr(dayDate);
    const task = this.task();
    if (task.dueWithTime) {
      const newDate = combineDateAndTime(
        dayDate,
        new Date(task.dueWithTime),
        this._dateService.getStartOfNextDayDiffMs(),
      );
      const remindCfg = task.reminderId
        ? millisecondsDiffToRemindOption(task.dueWithTime, task.remindAt)
        : (this._configService.cfg()?.reminder.defaultTaskRemindOption ??
          DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!);

      this._taskSchedulingService.scheduleTask(task, newDate.getTime(), remindCfg, false);
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.F.PLANNER.S.TASK_PLANNED_FOR,
        ico: 'today',
        translateParams: {
          date: this._dateService.isToday(newDate)
            ? this._translateService.instant(T.G.TODAY_TAG_TITLE)
            : (this._datePipe.transform(day, 'shortDate') as string),
          extra: await this._plannerService.getSnackExtraStr(day),
        },
      });
    } else {
      this._store.dispatch(
        PlannerActions.planTaskForDay({
          task: task as TaskCopy,
          day,
          isShowSnack: true,
        }),
      );
    }
    this.focusSelfOrNextIfNotPossible();
  }

  async editTaskRepeatCfg(): Promise<void> {
    const { DialogEditTaskRepeatCfgComponent } =
      // eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
      await import('../../task-repeat-cfg/dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component');
    this._matDialog
      .open(DialogEditTaskRepeatCfgComponent, {
        data: {
          task: this.task(),
          targetDate: this.task().dueDay || getDbDateStr(new Date(this.task().created)),
        },
      })
      .afterClosed()
      .subscribe(() => this.focusSelf());
  }

  deleteTask(isClick: boolean = false): void {
    // NOTE: prevents attempts to delete the same task multiple times
    if (this._isTaskDeleteTriggered) {
      return;
    }

    const isConfirmBeforeTaskDelete =
      this._configService.cfg()?.tasks?.isConfirmBeforeDelete ?? true;

    const isNoLongerListed = this._issueSyncState.isMissing(this.task().id);
    if (
      isTaskDeleteConfirmRequired(
        this.task(),
        isConfirmBeforeTaskDelete,
        isNoLongerListed,
      )
    ) {
      this._matDialog
        .open(DialogConfirmComponent, {
          data: getTaskDeleteConfirmData(this.task(), undefined, isNoLongerListed),
        })
        .afterClosed()
        .pipe(takeUntilDestroyed(this._destroyRef))
        .subscribe((isConfirm) => {
          if (isConfirm) {
            this._performDelete(isClick);
          }
        });
    } else {
      this._performDelete(isClick);
    }
  }

  private _performDelete(isClick: boolean): void {
    // NOTE: in case we want the focus behaviour on click we could use:
    // this.focusSelf();
    if (!isClick) {
      this.focusNext(true);
    }

    this._isTaskDeleteTriggered = true;
    this._taskService.remove(this.task());
  }

  startTask(): void {
    this._taskService.setCurrentId(this.task().id);
    this.focusSelf();
  }

  pauseTask(): void {
    this._taskService.pauseCurrent();
  }

  togglePlayPause(): void {
    if (this.isCurrent()) {
      this.pauseTask();
    } else {
      this.startTask();
    }
  }

  private _moveAndRefocus(
    move: (id: string, parentId: string | undefined, isBacklog: boolean) => void,
  ): void {
    const t = this.task();
    const isInSubTaskList = this.isInSubTaskList();
    // Done tasks in the main list are ordered by completion date, so a manual
    // reorder can't take effect — skip it to avoid emitting a spurious
    // taskIds-reorder op that would sync to other devices. Done subtasks under
    // their parent and backlog tasks are not auto-sorted, so they stay
    // reorderable.
    if (t.isDone && !isInSubTaskList && !this.isBacklog()) {
      return;
    }
    // A subtask shown on its own (e.g. in Today without its parent) moves within
    // the list it's shown in, not among its hidden siblings.
    move(t.id, isInSubTaskList ? t.parentId : undefined, this.isBacklog());
    // timeout required to let changes take place
    setTimeout(() => this.focusSelf());
    setTimeout(() => this.focusSelf(), 10);
  }

  moveTaskUp(): void {
    if (this._moveViewRow('up') || this._moveInFamily('up')) return;
    this._moveAndRefocus((id, parentId, isBacklog) =>
      this._taskService.moveUp(id, parentId, isBacklog, this._elementRef.nativeElement),
    );
  }

  moveTaskDown(): void {
    if (this._moveViewRow('down') || this._moveInFamily('down')) return;
    this._moveAndRefocus((id, parentId, isBacklog) =>
      this._taskService.moveDown(id, parentId, isBacklog, this._elementRef.nativeElement),
    );
  }

  moveTaskToTop(): void {
    if (this._moveViewRow('top')) return;
    this._moveAndRefocus((id, parentId, isBacklog) =>
      this._taskService.moveToTop(id, parentId, isBacklog),
    );
  }

  moveTaskToBottom(): void {
    if (this._moveViewRow('bottom')) return;
    this._moveAndRefocus((id, parentId, isBacklog) =>
      this._taskService.moveToBottom(id, parentId, isBacklog),
    );
  }

  /** A subtask moves among its displayed neighbours, then its family moves. */
  private _moveInFamily(direction: 'up' | 'down'): boolean {
    const result =
      this.isInSubTaskList() &&
      this._nestedTaskService.moveInDisplay(this.task().id, direction, {
        origin: this._elementRef.nativeElement,
        isBacklog: this.isBacklog(),
        view: this._viewTaskList,
      });
    if (!result) {
      return false;
    }
    if (result === 'MOVED') {
      setTimeout(() => this.focusSelf());
      setTimeout(() => this.focusSelf(), 10);
    }
    return true;
  }

  indentTask(): void {
    this._nestedTaskService.indent(this.task().id, this._elementRef.nativeElement);
  }

  outdentTask(): void {
    this._nestedTaskService.outdent(this.task().id, this._elementRef.nativeElement);
  }

  /**
   * A view's own rows (subtasks shown on their own included) are ordered by
   * the view, never by the stale active context. Nested subtasks keep their
   * normal order within the parent.
   */
  private _moveViewRow(to: 'up' | 'down' | 'top' | 'bottom'): boolean {
    const id = this.task().id;
    if (!this._viewTaskList?.isRow(id)) {
      return false;
    }
    // A row that moved into another section is leaving: the target section
    // focuses its new row instead.
    if (!this._viewTaskList.moveRow(id, to)) {
      setTimeout(() => this.focusSelf());
      setTimeout(() => this.focusSelf(), 10);
    }
    return true;
  }

  handleArrowUp(): void {
    if (this._focusGroupHeaderIfAtBoundary('prev')) {
      return;
    }
    this.focusPrevious();
  }

  handleArrowDown(): void {
    if (this._focusGroupHeaderIfAtBoundary('next')) {
      return;
    }
    this.focusNext();
  }

  private _focusGroupHeaderIfAtBoundary(direction: 'prev' | 'next'): boolean {
    const adjacent = findAdjacentFocusable(
      this._elementRef.nativeElement,
      direction,
      GROUP_NAV_SELECTOR,
    );
    if (adjacent?.matches('.collapsible-header')) {
      adjacent.focus();
      return true;
    }
    return false;
  }

  handleArrowLeft(): void {
    const t = this.task();
    const hasSubTasks = this.hasChildTasks();

    if (this.isSelected()) {
      this.hideDetailPanel();
      return;
    }
    if (hasSubTasks && t._hideSubTasksMode !== HideSubTasksMode.HideAll) {
      this._taskService.toggleSubTaskMode(t.id, true, false);
      return;
    }
    if (!t.parentId) {
      const group = CollapsibleComponent.findClosestGroup(this._elementRef.nativeElement);
      if (group?.isExpanded) {
        group.focusHeader();
        group.collapseIfExpanded();
        return;
      }
    }
    this.focusPrevious();
  }

  handleArrowRight(): void {
    const t = this.task();
    const hasSubTasks = this.hasChildTasks();

    if (hasSubTasks && t._hideSubTasksMode !== undefined) {
      this._taskService.toggleSubTaskMode(t.id, false, false);
    } else if (!this.isSelected()) {
      this.showDetailPanel();
    } else {
      this.focusNext();
    }
  }

  moveToBacklogWithFocus(): void {
    const t = this.task();
    // A view has no backlog of its own (and the active context is stale there).
    if (!t.projectId || t.parentId || this._viewTaskList) {
      return;
    }
    // Gated on the ACTIVE context, like the context menu's move-to-backlog item
    // (task-context-menu-inner.component.ts). Today and tag views have no backlog
    // of their own, so the menu offers nothing there and the shortcut now matches.
    //
    // What this is NOT: the task does not vanish from Today when moved. Since
    // #8592 the move is position-only and Today membership comes from
    // dueDay/dueWithTime, so pressing the key from Today used to shuffle the
    // task inside its project's lists with no visible effect in the view the
    // user was looking at — plus a focus jump. That invisible half-action is
    // what #9374 reported; making it a no-op is the answer, and reaching the
    // backlog stays a project-view operation (#9563's position-vs-schedule rule).
    //
    // Subscribed on keypress rather than per instance: this component renders once
    // per task in long lists. shareReplay(1) makes the emission synchronous, and
    // first() completes it, so there is nothing to clean up.
    this.workContextService.activeWorkContext$
      .pipe(first())
      .subscribe(({ isEnableBacklog }) => {
        if (!isEnableBacklog) {
          return;
        }
        this.focusPrevious(true);
        this.moveToBacklog();
      });
  }

  openProjectMenu(): void {
    if (this.task().parentId) {
      return;
    }
    this._loadProjectListIfNeeded();
    if (!this.isProjectMenuLoaded()) {
      this.isProjectMenuLoaded.set(true);
      setTimeout(() => this.projectMenuTrigger()?.openMenu());
      return;
    }
    this.projectMenuTrigger()?.openMenu();
  }

  _loadProjectListIfNeeded(): void {
    // Only load if not already loaded
    const currentProjectId = this.task().projectId || null;
    const isLoadedForCurrentProject =
      this._loadedProjectListForProjectId === currentProjectId &&
      this._moveToProjectListSub &&
      !this._moveToProjectListSub.closed;

    if (isLoadedForCurrentProject) {
      return;
    }

    this._moveToProjectListSub?.unsubscribe();
    this._loadedProjectListForProjectId = currentProjectId;

    this._moveToProjectListSub = this._projectService
      .getProjectsWithoutIdInTreeOrder$(currentProjectId)
      .subscribe((projects) => {
        this.moveToProjectList.set(projects);
      });
  }

  updateTaskTitleIfChanged({
    newVal,
    wasChanged,
    blurEvent,
    submitTrigger,
  }: {
    newVal: string;
    wasChanged: boolean;
    blurEvent?: FocusEvent;
    submitTrigger: SubmitTrigger;
  }): void {
    const task = this.task();

    if (wasChanged) {
      this._taskService.update(task.id, { title: newVal });
    }

    if (submitTrigger === 'modEnter') {
      this.addSubTask();
      return;
    }

    // Only focus self if no input/textarea is receiving focus next
    // This prevents stealing focus from any user input that was just clicked for editing
    const nextFocusTarget = blurEvent?.relatedTarget as HTMLElement | null;
    const isNextTargetInput =
      nextFocusTarget &&
      (nextFocusTarget.tagName.toLowerCase() === 'input' ||
        nextFocusTarget.tagName.toLowerCase() === 'textarea' ||
        nextFocusTarget.closest('task') !== null);

    if (!isNextTargetInput) {
      this.focusSelf();
    }
  }

  openNotesFullscreen(): void {
    const task = this.task();
    // Saves-and-closes on a navigation (resize across the mobile breakpoint,
    // Android back) instead of dropping the edit — see openFullscreenMarkdownDialog
    // (#8434).
    const dialogRef = openFullscreenMarkdownDialog(this._matDialog, this._location, {
      content: task.notes || '',
      taskId: task.id,
    });

    dialogRef.afterClosed().subscribe((result) => {
      if (result?.action === 'DELETE') {
        this._taskService.updateNotes(task, '');
      } else if (typeof result === 'string') {
        this._taskService.updateNotes(task, result);
      }
      this.focusSelf();
    });
  }

  onTimeWrapperClick(ev: MouseEvent): void {
    if (isMultiSelectModifierEvent(ev) || this._multiSelect.isTouchSelectionMode()) {
      return;
    }
    this.estimateTime();
  }

  estimateTime(): void {
    // A board can list a parent without its open subtasks: those are rows there.
    if (this.task().subTaskIds?.length || this.hasChildTasks()) {
      return;
    }

    this._matDialog
      .open(DialogTimeEstimateComponent, {
        data: { task: this.task() },
        delayFocusTrap: false,
      })
      .afterClosed()
      .subscribe(() => this.focusSelf());
  }

  addAttachment(): void {
    this._matDialog
      .open(DialogEditTaskAttachmentComponent, {
        data: { taskId: this.task().id },
      })
      .afterClosed()
      .subscribe((result) => {
        if (result) {
          this._attachmentService.addAttachment(this.task().id, result);
        }
        this.focusSelf();
      });
  }

  addSubTask(): void {
    if (this.openNestedGroupDraft()) {
      return;
    }
    const task = this.task();
    // On a subtask this adds a sibling; in a nested group, one in the same group.
    // The middle task's row opens that input. If it isn't on screen (a collapsed
    // family still shows its tracked task), the stored parent's row does.
    const middleId = this._nestedTaskService.targetById()[task.id];
    const isMiddleShown = !!middleId && !!document.getElementById('t-' + middleId);
    const parentId = isMiddleShown ? middleId : task.parentId || task.id;
    if (!task.parentId && task._hideSubTasksMode === HideSubTasksMode.HideAll) {
      this._taskService.showSubTasks(task.id);
    }
    this._addSubtaskInputService.requestOpen(parentId);
  }

  /**
   * Opens the draft of the nested group this row sits in; false if it sits in none.
   * Asks that very row: the middle task may have another one in the detail panel.
   */
  openNestedGroupDraft(): boolean {
    const middleId = this._nestedTaskService.targetById()[this.task().id];
    if (!middleId || this._parentRow?.task().id !== middleId) {
      return false;
    }
    this._parentRow._openSubtaskInput();
    return true;
  }

  /**
   * Adds under this task, where addSubTask() adds next to a subtask. Opens this
   * row's own draft: the task may also have a row in the detail panel.
   */
  addSubTaskUnder(): void {
    if (this._nestedTaskService.checkCanAddUnder(this.task().id)) {
      this._openSubtaskInput();
    }
  }

  private _openSubtaskInput(): void {
    // Focus is still on the originating task here (the input isn't shown yet),
    // so capture it now — once the input is focused, the parent row claims it.
    this._subtaskInputOriginTaskId =
      this._taskFocusService.focusedTaskId() ??
      this._taskFocusService.lastFocusedTaskComponent()?.task().id ??
      this.task().id;
    const currentTask = this.task();
    if (currentTask._hideSubTasksMode === HideSubTasksMode.HideAll) {
      this._taskService.showSubTasks(currentTask.id);
    }
    this.isAddSubtaskInputVisible.set(true);
    window.setTimeout(() => this.addSubtaskInput()?.focus());
  }

  duplicateTask(): void {
    this._taskDuplicateService.duplicate(this.task());
  }

  onAddSubtaskInputClosed(reason: AddSubtaskInputCloseReason): void {
    this.isAddSubtaskInputVisible.set(false);
    const originTaskId = this._subtaskInputOriginTaskId;
    this._subtaskInputOriginTaskId = null;
    if (reason === 'escape') {
      // Return focus to the task the draft was opened from (which may be a
      // subtask) so keyboard navigation continues from there after cancelling.
      this._refocusTaskAfterDraftCancel(originTaskId);
    } else if (reason === 'prev' || reason === 'next') {
      this._focusFromClosedSubtaskInput(reason);
    }
  }

  private _focusFromClosedSubtaskInput(direction: 'prev' | 'next'): void {
    // The input follows the rendered subtask list. Its previous row is therefore
    // the last visible subtask (or the parent), while its next row follows the
    // entire parent subtree in document order.
    window.setTimeout(() => {
      const host = this._elementRef.nativeElement as HTMLElement;
      const lastRow = findLastTaskInSubtree(host);
      const target =
        direction === 'prev' ? lastRow : (findNextTaskAfterSubtree(host) ?? lastRow);
      target.focus();
    });
  }

  private _refocusTaskAfterDraftCancel(taskId: string | null): void {
    if (isTouchActive()) {
      return;
    }
    const targetId = taskId ?? this.task().id;
    // Deferred so focus lands after the input's removal settles.
    window.setTimeout(() => this._focusTaskById(targetId));
  }

  private _focusTaskById(taskId: string): void {
    // A task can render in two places at once (main list + detail side panel);
    // prefer the last instance — the side-panel one — mirroring the inline-edit
    // focus resolution above.
    const els = document.querySelectorAll<HTMLElement>('#t-' + CSS.escape(taskId));
    els[els.length - 1]?.focus();
  }

  @throttle(200, { leading: true, trailing: false })
  toggleDoneKeyboard(): void {
    this.toggleTaskDone();
  }

  onSwipeRightTriggered(isTriggered: boolean): void {
    if (this.task().isDone) {
      this.showUndoneAnimation.set(isTriggered);
    } else {
      this.showDoneAnimation.set(isTriggered);
    }
  }

  toggleTaskDone(): void {
    if (!this._multiSelect.isTouchSelectionMode()) this._multiSelect.clear();
    this.focusNext(true, true);
    this._taskService.toggleDoneWithAnimation(this.task().id, this.task().isDone, (v) =>
      this.showDoneAnimation.set(v),
    );
  }

  showDetailPanel(): void {
    this._taskService.setSelectedId(this.task().id);
    this.focusSelf();
  }

  hideDetailPanel(): void {
    // Explicitly deselect to close the panel; do NOT re-select (that's showDetailPanel's job).
    this._taskService.setSelectedId(null);
    this.focusSelf();
  }

  private _wasClickedInDoubleClickRange = false;

  // Clicking the detail-panel toggle button while it shows the accent "issue
  // updated" icon also dismisses that badge (toggleButtonIcon() === 'update'
  // iff issueWasUpdated). This is the always-available way to clear it — unlike
  // the issue-content "mark as checked" button, it does not depend on the issue
  // data (re)loading, so the badge can never get stuck (e.g. removed remote issue).
  onToggleDetailPanelBtnClick(ev?: MouseEvent): void {
    const task = this.task();
    if (task.issueWasUpdated) {
      this._taskService.markIssueUpdatesAsRead(task.id);
    }
    // In its plain 'chat' state the button reads as a notes indicator (it also
    // shows for issue-linked tasks without notes, hence the notes guard), so
    // land on the notes section — expanded and scrolled into view — rather
    // than the collapsed accordion; on mobile that used to cost a second tap
    // on "Note" (#9850).
    const targetPanel =
      this.toggleButtonIcon() === 'chat' && task.notes
        ? TaskDetailTargetPanel.Notes
        : TaskDetailTargetPanel.Default;
    this.toggleShowDetailPanel(ev, targetPanel);
  }

  toggleShowDetailPanel(
    ev?: MouseEvent,
    targetPanel: TaskDetailTargetPanel = TaskDetailTargetPanel.Default,
  ): void {
    const isInTaskDetailPanel =
      this._elementRef.nativeElement.closest('task-detail-panel');
    if (isInTaskDetailPanel && !this._wasClickedInDoubleClickRange) {
      this._wasClickedInDoubleClickRange = true;
      window.clearTimeout(this._doubleClickTimeout);
      this._doubleClickTimeout = window.setTimeout(() => {
        this._wasClickedInDoubleClickRange = false;
      }, 400);
      return;
    }

    if (this.isSelected()) {
      this._taskService.setSelectedId(null);
    } else {
      this._taskService.setSelectedId(this.task().id, targetPanel);
    }
    if (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  }

  toggleShowAttachments(): void {
    this._taskService.setSelectedId(this.task().id, TaskDetailTargetPanel.Attachments);
    this.focusSelf();
  }

  openNotesPanel(): void {
    this._taskService.setSelectedId(this.task().id, TaskDetailTargetPanel.Notes);
    this.focusSelf();
  }

  toggleSubTaskMode(): void {
    this._taskService.toggleSubTaskMode(this.task().id, true, true);
    this.focusSelf();
  }

  isTagMenuVisible = signal(false);

  async editTags(): Promise<void> {
    this.isTagMenuVisible.set(true);
    setTimeout(() => {
      this.tagToggleMenuList()?.openMenu();
    });
  }

  toggleTag(tagId: string): void {
    const task = this.task();
    const tagIds = task.tagIds.includes(tagId)
      ? task.tagIds.filter((id) => id !== tagId)
      : [...task.tagIds, tagId];

    this.onTagsUpdated(tagIds);
  }

  addToMyDay(): void {
    const task = this.task();
    this._store.dispatch(
      TaskSharedActions.planTasksForToday({
        taskIds: [task.id],
        today: this._dateService.todayStr(),
        startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
        parentTaskMap: { [task.id]: task.parentId },
      }),
    );
  }

  unschedule(): void {
    this._store.dispatch(
      TaskSharedActions.unscheduleTask({
        id: this.task().id,
      }),
    );
  }

  clearSelectionOnTitleClick(event: MouseEvent): void {
    if (
      !isInteractiveTarget(event.target) &&
      !isMultiSelectModifierEvent(event) &&
      !this._multiSelect.isTouchSelectionMode()
    )
      this._multiSelect.clear();
  }

  titleBarClick(event: MouseEvent): void {
    if (isMultiSelectModifierEvent(event) || this._multiSelect.isTouchSelectionMode()) {
      return;
    }
    const targetEl = event.target as HTMLElement;
    if (targetEl.closest('task-title')) {
      return;
    }
    if (isTouchActive() && this.task().title.length) {
      this.toggleShowDetailPanel(event);
    } else {
      this.focusSelf();
    }
  }

  focusPrevious(isFocusReverseIfNotPossible: boolean = false): void {
    if (isTouchActive()) {
      return;
    }

    const taskEls = Array.from(document.querySelectorAll('task'));
    const activeEl =
      document.activeElement?.tagName.toLowerCase() === 'task'
        ? document.activeElement
        : document.activeElement?.closest('task');
    const currentIndex = taskEls.findIndex((el) => el === activeEl);
    const prevEl = taskEls[currentIndex - 1] as HTMLElement;

    if (prevEl) {
      prevEl.focus();
      // hacky but works
      setTimeout(() => {
        if (document.activeElement !== prevEl) {
          prevEl.focus();
        }
      });
    } else if (isFocusReverseIfNotPossible) {
      this.focusNext();
    }
  }

  focusNext(
    isFocusReverseIfNotPossible: boolean = false,
    isTaskMovedInList = false,
  ): void {
    if (isTouchActive()) {
      return;
    }

    const nextEl = this._getNextFocusEl(isTaskMovedInList);
    this._nextFocusTaskEl = undefined;

    if (nextEl) {
      nextEl.focus();
      // hacky but works
      setTimeout(() => {
        if (document.activeElement !== nextEl) {
          nextEl.focus();
        }
      });
    } else if (isFocusReverseIfNotPossible) {
      this.focusPrevious();
    }
  }

  focusSelf(): void {
    if (isTouchActive()) {
      return;
    }
    this._focusSelfElement();
  }

  focusSelfOrNextIfNotPossible(): void {
    if (isTouchActive()) {
      return;
    }

    this.focusSelf();
    // we don't clear the timeout since this should be executed if task is gone
    window.setTimeout(() => {
      if (
        !document.activeElement ||
        document.activeElement.tagName.toLowerCase() !== 'task'
      ) {
        this.focusNext(true);
      }
    }, 200);
  }

  private _focusSelfElement(): void {
    this._elementRef.nativeElement.focus();
  }

  private _getRowMenuPosition(): { x: number; y: number } {
    const rect = (this._elementRef.nativeElement as HTMLElement).getBoundingClientRect();
    return { x: rect.left + Math.min(rect.width / 2, 200), y: rect.bottom };
  }

  focusTitleForEdit(): void {
    const taskTitleEditEl = this.taskTitleEditEl();
    if (!taskTitleEditEl) {
      throw new Error('No el');
    }
    taskTitleEditEl.focusInput();
  }

  onHostTouchStart(): void {
    // Drag is disabled in touch selection mode; don't arm the lift visual.
    if (this._multiSelect.isTouchSelectionMode()) {
      return;
    }
    this._dragReadyTimeout = window.setTimeout(() => {
      this.isDragReady.set(true);
    }, DRAG_DELAY_FOR_TOUCH);
  }

  onHostTouchEnd(): void {
    this._cancelDragReady();
  }

  // A confirmed horizontal swipe (open menu / mark done) is not a drag, so
  // cancel the pending long-press drag-ready state before it can fire mid-swipe.
  onSwipeStart(): void {
    this._cancelDragReady();
  }

  private _cancelDragReady(): void {
    window.clearTimeout(this._dragReadyTimeout);
    this.isDragReady.set(false);
  }

  onHostContextMenu(event: MouseEvent): void {
    if (isTouchActive()) {
      event.preventDefault();
      return;
    }
    this.openContextMenu(event);
  }

  openContextMenu(event?: TouchEvent | MouseEvent | KeyboardEvent): void {
    this.taskTitleEditEl()?.cancelEditing();
    // A selected row opens the bulk menu for the whole selection; an unselected
    // row while a selection exists clears it and acts alone (file-manager rule).
    // In touch selection mode the menu only ever acts on the selection, so an
    // unselected row joins it first instead of silently ending the mode.
    if (this._multiSelect.isSelecting()) {
      if (
        this._multiSelect.isTouchSelectionMode() &&
        !this._multiSelect.has(this.task().id)
      ) {
        this._multiSelect.toggle(this.task().id);
      }
      if (this._multiSelect.has(this.task().id)) {
        event?.preventDefault();
        event?.stopPropagation();
        const pos =
          event instanceof MouseEvent
            ? { x: event.clientX, y: event.clientY }
            : this._getRowMenuPosition();
        this._multiSelect.requestMenuOpen(pos);
        return;
      }
      this._multiSelect.clear();
    }
    if (event) {
      event.preventDefault();
      event.stopPropagation();
      if ('stopImmediatePropagation' in event) {
        event.stopImmediatePropagation();
      }
    }

    if (!this.isContextMenuLoaded()) {
      this.isContextMenuLoaded.set(true);
      setTimeout(() => {
        this.taskContextMenu()?.open(event);
      });
      return;
    }

    this.taskContextMenu()?.open(event);
  }

  onTagsUpdated(tagIds: string[]): void {
    this._taskService.updateTags(this.task(), tagIds);
  }

  moveTaskToProject(projectId: string): void {
    const t = this.task();
    if (projectId === t.projectId) {
      return;
    }
    this._taskMoveToProjectService.moveToProject(t, projectId).then((isMoved) => {
      if (isMoved) {
        setTimeout(() => this.focusNext(true));
      } else {
        this.focusSelf();
      }
    });
  }

  moveToBacklog(): void {
    const t = this.task();
    if (t.projectId && !t.parentId) {
      // Moving to the backlog is a list-position change only; it must not
      // alter the task's schedule (#8592).
      this._projectService.moveTaskToBacklog(t.id, t.projectId);
    }
  }

  /**
   * `taskScheduleToday` (Shift+T, "Schedule task for today"). Schedules only —
   * it must never change list position, because #8592 asked for the
   * backlog→regular move to leave the schedule alone via BOTH the context menu
   * and this shortcut. Keeping the two intents apart is what stops #8592 and
   * #9563 from taking turns being broken; the context menu's own moveToToday()
   * owns the position-only move.
   *
   * A backlog task does not need the move to land on Today: membership is
   * computed from dueDay/dueWithTime alone (computeOrderedTaskIdsForToday),
   * never from project.backlogTaskIds.
   */
  scheduleForToday(): void {
    // Nothing to do, and doing it anyway is destructive: planTasksForToday
    // clears remindAt unconditionally, so this would drop the reminder of a
    // task due at a time today. The "Add to Today" button hides itself in this
    // state for the same reason.
    if (this.isScheduledToday()) {
      return;
    }
    // Completion never synthesizes a dueDay (see task-related-model.effects.ts):
    // done tasks reach Today's Done list via isDone, and dating one instead
    // inflates the daily summary's done count for today.
    if (this.task().isDone) {
      return;
    }
    this.addToMyDay();
  }

  scheduleForTodayWithFocus(): void {
    this._storeNextFocusEl();
    this.scheduleForToday();
    // Same focus handling as the sibling schedule shortcuts: keep focus on the
    // task, and only advance if scheduling removed the row from this list (the
    // Planner/work-view overdue panels).
    this.focusSelfOrNextIfNotPossible();
  }

  trackByProjectId(i: number, project: Project): string {
    return project.id;
  }

  private _storeNextFocusEl(): void {
    this._nextFocusTaskEl = this._getNextFocusEl();
  }

  private _getNextFocusEl(isTaskMovedInList = false): HTMLElement | undefined {
    if (this._nextFocusTaskEl) {
      return this._nextFocusTaskEl;
    }

    const taskEls = Array.from(document.querySelectorAll('task'));
    const activeEl =
      document.activeElement?.tagName.toLowerCase() === 'task'
        ? document.activeElement
        : document.activeElement?.closest('task');
    const currentIndex = taskEls.findIndex((el) => el === activeEl);
    const nextEl = isTaskMovedInList
      ? (() => {
          // if a parent task is moved in list, as it is for when toggling done,
          // we don't want to focus the next sub-task, but the next main task instead
          if (this.task().subTaskIds.length) {
            return taskEls.find((el, i) => {
              return i > currentIndex && el.parentElement?.closest('task');
            }) as HTMLElement | undefined;
          }
          return taskEls[currentIndex + 1] as HTMLElement;
        })()
      : (taskEls[currentIndex + 1] as HTMLElement);
    return nextEl;
  }

  get kb(): KeyboardConfig {
    if (isTouchActive()) {
      return EMPTY_KEYBOARD_CONFIG;
    }
    return keyboardConfigOrEmpty(this._configService.cfg()?.keyboard as KeyboardConfig);
  }

  protected readonly ICAL_TYPE = ICAL_TYPE;
}
