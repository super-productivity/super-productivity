import { TaskPriorityIndicatorComponent } from '../../task-priority-indicator/task-priority-indicator.component';
import {
  TASK_PRIORITY_LABEL_KEY,
  TASK_PRIORITY_LEVELS,
  getTaskPriority,
} from '../../task-priority.const';
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  Input,
  OnDestroy,
  OnInit,
  output,
  signal,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import { AsyncPipe } from '@angular/common';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { MatIcon } from '@angular/material/icon';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { MatDivider } from '@angular/material/divider';
import { DateAdapter, MatRipple } from '@angular/material/core';
import { ESTIMATE_OPTIONS } from '../../add-task-bar/add-task-bar.const';
import {
  Task,
  TaskPriority,
  TaskReminderOptionId,
  TaskWithSubTasks,
} from '../../task.model';
import { VIEW_TASK_LIST, ViewTaskListHost } from '../../view-task-list.token';
import { ViewTaskListRegistry } from '../../view-task-list-registry.service';
import { from, Observable, of, ReplaySubject, Subject } from 'rxjs';
import {
  delay,
  distinctUntilChanged,
  first,
  map,
  switchMap,
  take,
  takeUntil,
} from 'rxjs/operators';
import { Project } from '../../../project/project.model';
import { TaskPromotionService } from '../../task-promotion.service';
import { TaskService } from '../../task.service';
import { TaskSchedulingService } from '../../task-scheduling.service';
import { findTaskFocusTarget } from '../../../../core-ui/layout/layout.service';
import { MatDialog } from '@angular/material/dialog';
import { IssueService } from '../../../issue/issue.service';
import { SnackService } from '../../../../core/snack/snack.service';
import { ProjectService } from '../../../project/project.service';
import { DEFAULT_PROJECT_ICON } from '../../../project/project.const';
import { WorkContextService } from '../../../work-context/work-context.service';
import { GlobalConfigService } from '../../../config/global-config.service';
import { KeyboardConfig } from '@sp/keyboard-config';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { DialogScheduleTaskComponent } from '../../../planner/dialog-schedule-task/dialog-schedule-task.component';
import { DialogDeadlineComponent } from '../../dialog-deadline/dialog-deadline.component';
import { DialogTimeEstimateComponent } from '../../dialog-time-estimate/dialog-time-estimate.component';
import { throttle } from '../../../../util/decorators';
import { DialogConfirmComponent } from '../../../../ui/dialog-confirm/dialog-confirm.component';
import {
  getTaskDeleteConfirmData,
  isTaskDeleteConfirmRequired,
} from '../../util/get-task-delete-confirm';
import { isTouchActive } from 'src/app/util/input-intent';
import { T } from 'src/app/t.const';
import { TranslateService, TranslatePipe } from '@ngx-translate/core';
import { Store } from '@ngrx/store';
import { selectTaskByIdWithSubTaskData } from '../../store/task.selectors';
import { MatTooltip } from '@angular/material/tooltip';
import { getDbDateStr, getDbDateStrWithOffset } from '../../../../util/get-db-date-str';
import { isImeKeyEvent } from '../../../../util/is-ime-key-event';
import { formatDayMonthStr } from '../../../../util/format-day-month-str';
import { DateTimeFormatService } from '../../../../core/date-time-format/date-time-format.service';
import { PlannerActions } from '../../../planner/store/planner.actions';
import { combineDateAndTime } from '../../../../util/combine-date-and-time';
import { getNextWeekDayOffset } from '../../../../util/get-next-week-day-offset';
import { DRAG_DELAY_FOR_TOUCH } from '../../../../app.constants';
import { ICAL_TYPE, PLAINSPACE_TYPE } from '../../../issue/issue.const';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { IssueIconPipe } from '../../../issue/issue-icon/issue-icon.pipe';
import { ShortcutGlyphsPipe } from '../../../../ui/pipes/shortcut-glyphs.pipe';
import { showFocusOverlay } from '../../../focus-mode/store/focus-mode.actions';
import { FocusModeService } from '../../../focus-mode/focus-mode.service';
import { toSignal } from '@angular/core/rxjs-interop';
import { TagService } from '../../../tag/tag.service';
import { DialogPromptComponent } from '../../../../ui/dialog-prompt/dialog-prompt.component';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { selectTodayTaskIds } from '../../../work-context/store/work-context.selectors';
import { DateService } from '../../../../core/date/date.service';
import { MenuTouchFixDirective } from '../menu-touch-fix.directive';
import { TaskLog } from '../../../../core/log';
import { toFixedPosition } from '../../../../util/to-fixed-position';
import { isTouchEventInstance } from '../../../../util/is-touch-event.util';
import { TaskFocusService } from '../../task-focus.service';
import { DEFAULT_GLOBAL_CONFIG } from 'src/app/features/config/default-global-config.const';
import { MenuTreeService } from '../../../menu-tree/menu-tree.service';
import { SelectOptionRowComponent } from '../../../../ui/select-option-row/select-option-row.component';
import { AddSubtaskInputService } from '../../add-subtask-input/add-subtask-input.service';
import { NestedTaskService } from '../../nested-task.service';
import { TaskDuplicateService } from '../../task-duplicate.service';
import { IS_ELECTRON } from '../../../../app.constants';
import { buildOpenTaskUrl } from '../../../../../../electron/shared-with-frontend/open-task-url';
import { TaskMoveToProjectService } from '../../task-move-to-project.service';
import { TaskMultiSelectService } from '../../task-multi-select.service';
import {
  PluginTaskContextMenuEntryView,
  PluginTaskContextMenuRegistryService,
} from '../../../../plugins/plugin-task-context-menu-registry.service';
import { PluginTaskContextMenuTarget } from '@super-productivity/plugin-api';
import { getWontDoChanges } from '../../util/is-wont-do-task';
import { Tag } from '../../../tag/tag.model';
import { isSingleEmoji } from '../../../../util/extract-first-emoji';
import { getQuickTags } from './get-quick-tags';
import {
  getQuickTimeDueDate,
  QuickTimeOptionId,
  QUICK_TIME_OPTIONS,
} from './quick-time-options';
import { IssueSyncStateService } from '../../../issue/two-way-sync/issue-sync-state.service';
import { PlainspaceHandoffService } from '../../../issue/providers/plainspace/plainspace-handoff.service';
import { PlainspaceMember } from '../../../issue/providers/plainspace/plainspace-api.service';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../../../util/dialog-auto-focus';
import { ProjectTitlePipe } from '../../../../ui/pipes/project-title.pipe';
import { millisecondsDiffToRemindOption } from '../../util/remind-option-to-milliseconds';

// At most three short names fit before the "all tags" arrow at the menu's
// width; with longer names fewer show (see `.tag-chips`). The touch menu runs
// the screen's width, so it offers more; those that don't fit stay hidden.
const QUICK_TAG_COUNT = 3;
const QUICK_TAG_COUNT_TOUCH = 6;

/** quickAccessBtnClick's items: today, tomorrow, first day of next week. */
type QuickDateItem = 1 | 2 | 3;
interface QuickDate {
  item: QuickDateItem;
  icon: string;
  labelKey: string;
}
const QUICK_DATES: readonly QuickDate[] = [
  { item: 1, icon: 'wb_sunny', labelKey: T.G.TODAY },
  { item: 2, icon: 'wb_twilight', labelKey: T.G.TOMORROW },
  { item: 3, icon: 'next_week', labelKey: T.G.NEXT_WEEK },
];

// Tag chips that don't fit wrap onto a clipped second line; arrow keys and the
// row's entry focus skip them. shortcut: screen readers still reach them (they
// work, just unseen) — render only the chips that fit if that confuses anyone.
const getShownButtons = (row: Element | null | undefined): HTMLButtonElement[] => {
  const btns = Array.from(row?.querySelectorAll('button') ?? []);
  return btns.filter((b) => b.offsetTop === btns[0].offsetTop);
};

@Component({
  selector: 'task-context-menu-inner',
  imports: [
    ProjectTitlePipe,
    AsyncPipe,
    MatIcon,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatDivider,
    MatRipple,
    TranslatePipe,
    MatMenuTrigger,
    MatTooltip,
    IssueIconPipe,
    MenuTouchFixDirective,
    SelectOptionRowComponent,
    TaskPriorityIndicatorComponent,
    ShortcutGlyphsPipe,
  ],
  templateUrl: './task-context-menu-inner.component.html',
  styleUrl: './task-context-menu-inner.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.Emulated,
})
export class TaskContextMenuInnerComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly _datePipe = inject(LocaleDatePipe);
  private readonly _taskService = inject(TaskService);
  private readonly _taskPromotionService = inject(TaskPromotionService);
  private readonly _taskSchedulingService = inject(TaskSchedulingService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _issueService = inject(IssueService);
  private readonly _elementRef = inject(ElementRef);
  private readonly _snackService = inject(SnackService);
  private readonly _projectService = inject(ProjectService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _issueSyncState = inject(IssueSyncStateService);
  private readonly _plainspaceHandoff = inject(PlainspaceHandoffService);
  private readonly _store = inject(Store);
  private readonly _dateAdapter = inject(DateAdapter);
  private readonly _tagService = inject(TagService);
  private readonly _translateService = inject(TranslateService);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _taskFocusService = inject(TaskFocusService);
  private readonly _dateService = inject(DateService);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);
  private readonly _menuTreeService = inject(MenuTreeService);
  private readonly _addSubtaskInputService = inject(AddSubtaskInputService);
  private readonly _nestedTaskService = inject(NestedTaskService);
  private readonly _taskDuplicateService = inject(TaskDuplicateService);
  private readonly _taskMoveToProjectService = inject(TaskMoveToProjectService);
  private readonly _taskMultiSelectService = inject(TaskMultiSelectService);
  private readonly _focusModeService = inject(FocusModeService);
  private readonly _pluginTaskContextMenuRegistry = inject(
    PluginTaskContextMenuRegistryService,
  );
  private readonly _pluginTaskContextMenuTarget =
    signal<PluginTaskContextMenuTarget>('TASK');

  protected readonly isTouchActive = isTouchActive;
  protected readonly T = T;
  /** Only desktop registers the `superproductivity://` scheme a link opens with. */
  protected readonly isElectron = IS_ELECTRON;
  protected readonly PRIORITY_LEVELS = TASK_PRIORITY_LEVELS;
  protected readonly PRIORITY_LABEL_KEY = TASK_PRIORITY_LABEL_KEY;
  readonly ESTIMATE_OPTIONS = ESTIMATE_OPTIONS;
  readonly DEFAULT_PROJECT_ICON = DEFAULT_PROJECT_ICON;

  isAdvancedControls = input<boolean>(false);
  todayList = toSignal(this._store.select(selectTodayTaskIds), { initialValue: [] });
  isOnTodayList = computed(() => this.task && this.todayList().includes(this.task.id));
  readonly isTimeTrackingEnabled = computed(
    () => this._globalConfigService.appFeatures().isTimeTrackingEnabled,
  );
  readonly isFocusModeEnabled = computed(
    () => this._globalConfigService.appFeatures().isFocusModeEnabled,
  );
  readonly pluginTaskContextMenuEntries = computed(() =>
    this._pluginTaskContextMenuRegistry.entriesFor(this._pluginTaskContextMenuTarget()),
  );

  // eslint-disable-next-line @angular-eslint/no-output-native
  close = output();

  contextMenuPosition: { x: string; y: string } = { x: '100px', y: '100px' };

  readonly contextMenuTrigger = viewChild('contextMenuTriggerEl', {
    read: MatMenuTrigger,
  });

  private readonly _contextMenuTriggerElRef = viewChild.required<
    unknown,
    ElementRef<HTMLElement>
  >('contextMenuTriggerEl', { read: ElementRef });

  readonly contextMenu = viewChild('contextMenu', { read: MatMenu });
  readonly quickTimeRow = viewChild<ElementRef<HTMLElement>>('quickTimeRow');

  task!: TaskWithSubTasks | Task;
  priority: TaskPriority | null = null;
  /** The date shortcut (quickAccessBtnClick item) the task is due on, else 0. */
  activeQuickDate: QuickDateItem | 0 = 0;
  /** The date shortcuts; their tooltips name the day, as the captions don't. */
  quickDates: (QuickDate & { dayStr: string })[] = [];
  readonly quickTimeOptions = QUICK_TIME_OPTIONS;
  activeQuickTimeDate = signal<QuickDateItem | null>(null);

  isCurrent: boolean = false;
  // A middle task shows its children's sum, so its estimate isn't set from the
  // menu (as with any parent); the detail panel edits its own value.
  hasChildTasks: boolean = false;
  /** A sub-subtask: shows under a sibling subtask (display-only third level). */
  isNested: boolean = false;
  canAddSubTask: boolean = false;
  canIndent: boolean = false;
  /** A linked Plainspace task still assigned to me: it can be handed off. */
  isPlainspaceHandoff: boolean = false;
  readonly plainspaceMembers = signal<PlainspaceMember[] | null>(null);
  isBacklog: boolean = false;
  isInSubTaskList: boolean = false;
  /** Multi-select needs a rendered `<task>` row outside the detail panel. */
  isInTaskRow: boolean = false;
  /** Opened from the detail panel's header, which has its own subtask, estimate and tags. */
  isInDetailPanel: boolean = false;

  private _task$: ReplaySubject<TaskWithSubTasks | Task> = new ReplaySubject(1);
  issueUrl$: Observable<string | null> = this._task$.pipe(
    switchMap((v) => {
      return v.issueType && v.issueId && v.issueProviderId
        ? from(this._issueService.issueLink(v.issueType, v.issueId, v.issueProviderId))
        : of(null);
    }),
    take(1),
  );
  moveToProjectList$: Observable<Project[]> = this._task$.pipe(
    map((t) => t.projectId),
    distinctUntilChanged(),
    switchMap((pid) =>
      this._projectService.getProjectsWithoutIdInTreeOrder$(pid || null),
    ),
  );
  toggleTagList = this._tagService.tagsNoMyDayAndNoListInTreeOrder;
  quickTags: { tag: Tag; isEmojiIcon: boolean }[] = [];
  /** Every tag is a chip already: offer to add one where a chip would go next. */
  isEveryTagQuick: boolean = false;
  projectFolderMap = computed(() => this._menuTreeService.projectFolderMap());
  tagFolderMap = computed(() => this._menuTreeService.tagFolderMap());

  // In a view the active context is stale and there's no backlog of its own.
  private readonly _viewTaskList = inject(VIEW_TASK_LIST, { optional: true });
  private readonly _viewTaskListRegistry = inject(ViewTaskListRegistry);
  isShowMoveFromAndToBacklogBtns$: Observable<boolean> = this._viewTaskList
    ? of(false)
    : this._workContextService.activeWorkContext$.pipe(
        take(1),
        map((ctx) => !!ctx.isEnableBacklog),
      );

  private _destroy$: Subject<boolean> = new Subject<boolean>();
  private _isTaskDeleteTriggered: boolean = false;
  private _isOpenedFromKeyboard = false;
  private _restoreFocusTo?: HTMLElement;
  private _touchMenuTimeout: ReturnType<typeof setTimeout> | undefined;
  private _touchMenuRafId: number | undefined;
  private _quickTimeFocusTimeout: ReturnType<typeof setTimeout> | undefined;
  private _quickDateHoldTimeout: ReturnType<typeof setTimeout> | undefined;
  private _quickDateClickSuppressionTimeout: ReturnType<typeof setTimeout> | undefined;
  private _quickDateHoldItem: QuickDateItem | null = null;
  private _didQuickDateHold = false;
  private _suppressQuickDateClick = false;
  private readonly _closeContextMenu = (): void => {
    this.contextMenuTrigger()?.closeMenu();
  };

  // TODO: Skipped for migration because:
  //  Accessor inputs cannot be migrated as they are too complex.
  @Input('task') set taskSet(v: TaskWithSubTasks | Task) {
    this.task = v;
    this.priority = getTaskPriority(v.priority);
    this.activeQuickDate = this._getActiveQuickDate(v);
    this.activeQuickTimeDate.set(null);
    this._cancelQuickDateHold();
    this._pluginTaskContextMenuTarget.set(v.parentId ? 'SUBTASK' : 'TASK');
    this.isCurrent = this._taskService.currentTaskId() === v.id;
    this.hasChildTasks =
      v.subTaskIds.length > 0 ||
      (!!v.parentId && !!this._nestedTaskService.childrenById()[v.id]);
    this.isNested = !!v.parentId && !!this._nestedTaskService.targetById()[v.id];
    this.canAddSubTask = this._nestedTaskService.canAddUnder(v.id);
    this.isPlainspaceHandoff =
      v.issueType === PLAINSPACE_TYPE &&
      !!v.issueId &&
      !!v.issueProviderId &&
      !this._issueSyncState.isMissing(v.id);
    this._task$.next(v);
  }

  ngOnInit(): void {
    // Picked once per open: chips that re-sorted on toggle would jump under the pointer.
    const allTags = this.toggleTagList();
    this.quickTags = getQuickTags(
      allTags,
      this.task.tagIds,
      isTouchActive() ? QUICK_TAG_COUNT_TOUCH : QUICK_TAG_COUNT,
    ).map((tag) => ({ tag, isEmojiIcon: !!tag.icon && isSingleEmoji(tag.icon) }));
    this.isEveryTagQuick =
      this.quickTags.length > 0 && this.quickTags.length === allTags.length;
    // Weekday in the UI language (ISO 8601 is persisted as `sv`); the date
    // month-first under ISO 8601, like other compact dates (#11348).
    const locale = this._dateTimeFormatService.monthDayLocale();
    const textLocale = this._dateTimeFormatService.textLocale();
    this.quickDates = QUICK_DATES.map((quickDate) => ({
      ...quickDate,
      dayStr: formatDayMonthStr(
        getDbDateStr(this._getQuickDate(quickDate.item)),
        locale,
        textLocale,
      ),
    }));
  }

  ngAfterViewInit(): void {
    this.isBacklog = !!this._elementRef.nativeElement.closest('.backlog');
    // Subtask reorder only changes the parent's subTaskIds, so move to
    // top/bottom is only offered where that order is on screen — a subtask
    // rendered flat in a tag or Today list would reorder invisibly.
    this.isInSubTaskList = !!this._elementRef.nativeElement.closest('.sub-tasks');
    const host = this._elementRef.nativeElement as HTMLElement;
    this.isInDetailPanel = !!host.closest('task-detail-panel');
    this.isInTaskRow =
      !!host.closest('task, planner-task[data-task-selectable="true"]') &&
      !this.isInDetailPanel;
    this.canIndent =
      !!this.task.parentId && this._nestedTaskService.canIndent(this.task.id, host);

    setTimeout(() => {
      if (!this._isOpenedFromKeyboard) {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      }
    });
  }

  ngOnDestroy(): void {
    this._clearActiveContextMenu();
    this._destroy$.next(true);
    this._destroy$.complete();
    if (this._touchMenuTimeout !== undefined) {
      clearTimeout(this._touchMenuTimeout);
    }
    if (this._touchMenuRafId !== undefined) {
      cancelAnimationFrame(this._touchMenuRafId);
    }
    if (this._quickTimeFocusTimeout !== undefined) {
      clearTimeout(this._quickTimeFocusTimeout);
    }
    this._cancelQuickDateHold();
    if (this._quickDateClickSuppressionTimeout !== undefined) {
      clearTimeout(this._quickDateClickSuppressionTimeout);
    }
  }

  open(
    ev?: MouseEvent | KeyboardEvent | TouchEvent,
    isOpenedFromKeyBoard = false,
    restoreFocusTo?: HTMLElement,
  ): void {
    this._restoreFocusTo = restoreFocusTo;

    if (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();

      if (!isTouchActive() && (ev instanceof MouseEvent || isTouchEventInstance(ev))) {
        const clientX = 'touches' in ev ? ev.touches[0].clientX : ev.clientX;
        const clientY = 'touches' in ev ? ev.touches[0].clientY : ev.clientY;
        const rawY = clientY - 48;
        const safeAreaTop =
          parseInt(
            getComputedStyle(document.documentElement).getPropertyValue(
              '--safe-area-inset-top',
            ),
            10,
          ) || 0;
        const { x, y } = toFixedPosition(this._contextMenuTriggerElRef().nativeElement, {
          x: clientX + 10,
          y: Math.max(rawY, safeAreaTop),
        });
        this.contextMenuPosition.x = x + 'px';
        this.contextMenuPosition.y = y + 'px';
      }
    }

    this._isOpenedFromKeyboard = isOpenedFromKeyBoard;
    this.contextMenuTrigger()?.openMenu();
    this._taskFocusService.isTaskContextMenuOpen.set(true);
    this._taskFocusService.closeActiveTaskContextMenu.set(this._closeContextMenu);

    if (isTouchActive()) {
      this._touchMenuTimeout = setTimeout(() => {
        const boxes = document.querySelectorAll(
          '.cdk-overlay-connected-position-bounding-box',
        );
        const boundingBox = boxes[boxes.length - 1] as HTMLElement | undefined;
        if (!boundingBox) {
          return;
        }
        // A sheet along the bottom edge, within thumb reach; submenus stay
        // flyouts. Layout only — CDK backdrop handles scrim + click-to-close;
        // pointer-events: none so taps pass through to the backdrop sibling.
        // The box is a column (CDK's own style), so justify-content is the
        // vertical axis: `center` there left the menu floating mid-screen.
        boundingBox.style.position = 'fixed';
        boundingBox.style.inset = '0';
        boundingBox.style.width = '';
        boundingBox.style.height = '';
        boundingBox.style.display = 'flex';
        boundingBox.style.flexDirection = 'column';
        boundingBox.style.justifyContent = 'flex-end';
        boundingBox.style.alignItems = 'center';
        boundingBox.style.pointerEvents = 'none';

        const pane = boundingBox.querySelector('.cdk-overlay-pane') as HTMLElement;
        if (pane) {
          pane.style.position = 'static';
          pane.style.width = '100%';
          pane.style.display = 'flex';
          pane.style.justifyContent = 'center';
          pane.style.pointerEvents = 'none';
        }

        const menuPanel = boundingBox.querySelector('.mat-mdc-menu-panel') as HTMLElement;
        if (menuPanel) {
          // Re-enable pointer events on the menu panel itself
          menuPanel.style.pointerEvents = 'auto';
          // Full width on a phone; a tablet keeps a readable column.
          menuPanel.style.maxWidth = '560px';
          menuPanel.style.width = '100%';
          menuPanel.style.borderRadius =
            'var(--card-border-radius) var(--card-border-radius) 0 0';
          menuPanel.style.maxHeight = '85vh';
          // Clear of the home indicator / gesture bar on edge-to-edge screens.
          // A little air above the first row, now that it meets the screen's
          // edge; side insets for a phone in landscape.
          menuPanel.style.paddingTop = 'var(--s-half)';
          menuPanel.style.paddingBottom = 'var(--safe-area-bottom, 0px)';
          menuPanel.style.paddingLeft = 'var(--safe-area-left, 0px)';
          menuPanel.style.paddingRight = 'var(--safe-area-right, 0px)';
          menuPanel.style.animation = 'none';
          menuPanel.style.transform = 'translateY(24px)';
          menuPanel.style.opacity = '0';
          void menuPanel.offsetHeight;
          menuPanel.style.transition =
            'transform 250ms cubic-bezier(0.2, 0, 0, 1), opacity 150ms ease-out';
          this._touchMenuRafId = requestAnimationFrame(() => {
            menuPanel.style.transform = 'translateY(0)';
            menuPanel.style.opacity = '1';
          });
        }
      });
      this._highlightSourceTask();
    }
  }

  focusRelatedTaskOrNext(): void {
    const restoreFocusTo = this._restoreFocusTo;
    this._restoreFocusTo = undefined;

    // Focus the task element after context menu closes
    // Use setTimeout to ensure menu has fully closed and DOM is settled
    setTimeout(() => {
      // Nesting re-renders the row and focuses the new one; the old row has the
      // same id and stays in the DOM while it animates out.
      if (document.activeElement?.id === 't-' + this.task.id) {
        return;
      }
      if (restoreFocusTo?.isConnected) {
        restoreFocusTo.focus({ preventScroll: true });
        return;
      }

      const taskElement = findTaskFocusTarget(this.task.id);
      if (taskElement) {
        // Restore focus to the acted-on task (keyboard continuity) WITHOUT
        // scrolling: an action that relocates the task (e.g. Overdue -> Today)
        // would otherwise yank the viewport to the moved task's new position,
        // breaking "schedule several in a row" triage. The user acted at their
        // current scroll position, so keep them anchored there. See issue #8533.
        taskElement.focus({ preventScroll: true });
        // Ensure focusedTaskId is set even if focus event doesn't fire
        this._taskFocusService.focusedTaskId.set(this.task.id);
      }
    }, 0);
  }

  onClose(): void {
    this.activeQuickTimeDate.set(null);
    this._cancelQuickDateHold();
    this._suppressQuickDateClick = false;
    // Don't manually set focusedTaskId to null here - let the task component's
    // focus/blur handlers manage it automatically to avoid race conditions
    this._clearActiveContextMenu();
    this.focusRelatedTaskOrNext();
    this.close.emit();
  }

  private _clearActiveContextMenu(): void {
    if (this._taskFocusService.closeActiveTaskContextMenu() !== this._closeContextMenu) {
      return;
    }

    this._taskFocusService.closeActiveTaskContextMenu.set(null);
    this._taskFocusService.isTaskContextMenuOpen.set(false);
  }

  get kb(): KeyboardConfig {
    if (isTouchActive() || !this.isAdvancedControls()) {
      return {} as any;
    }
    return (this._globalConfigService.cfg()?.keyboard as KeyboardConfig) || {};
  }

  quickAccessKeydown(ev: KeyboardEvent): void {
    const t = ev.target as HTMLElement;
    const btns = getShownButtons(t?.closest('.quick-access, .tag-chips')).filter(
      (btn) => !btn.disabled,
    );

    const currentIndex = btns.indexOf(t as HTMLButtonElement);

    if (ev.key === 'ArrowRight' && currentIndex < btns.length - 1) {
      (btns[currentIndex + 1] as HTMLElement).focus();
    } else if (ev.key === 'ArrowLeft' && currentIndex > 0) {
      (btns[currentIndex - 1] as HTMLElement).focus();
    }
  }

  /** A click between a row's options, not on one, leaves the menu open. */
  keepMenuOpenOnRowClick(ev: MouseEvent): void {
    if (ev.target === ev.currentTarget) {
      ev.stopPropagation();
    }
  }

  /**
   * Moves focus from a zero-height anchor item into the quick-access row after
   * it, onto the current choice so Enter keeps it, else onto the first button.
   */
  focusQuickAccessRow(ev: FocusEvent): void {
    const btns = getShownButtons((ev.target as HTMLElement)?.nextElementSibling);
    const enabledBtns = btns.filter((b) => !b.disabled);
    const btn =
      enabledBtns.find((b) => b.getAttribute('aria-pressed') === 'true') ??
      enabledBtns[0];
    btn?.focus();
  }

  focusFirstSubmenuItem(menu: MatMenu): void {
    menu.focusFirstItem('program');
  }

  /** Touch entry point into multi-selection (there is no modifier key). */
  enterSelectionMode(): void {
    // The detail panel is single-task UI (a bottom sheet on touch); close it.
    if (this._taskService.selectedTaskId()) {
      this._taskService.setSelectedId(null);
    }
    this._taskMultiSelectService.enterTouchSelectionMode(this.task.id);
  }

  runPluginTaskContextMenuEntry(entry: PluginTaskContextMenuEntryView): Promise<void> {
    return this._pluginTaskContextMenuRegistry.execute(
      entry.pluginId,
      entry.entryId,
      this.task.id,
    );
  }

  goToFocusMode(): void {
    if (this._focusModeService.tryStartSessionForTask(this.task)) {
      return;
    }
    this._taskService.setCurrentId(this.task.id);
    this._store.dispatch(showFocusOverlay());
  }

  scheduleTask(targetDay?: string): void {
    this.activeQuickTimeDate.set(null);
    this._cancelQuickDateHold();
    this._matDialog
      .open(DialogScheduleTaskComponent, {
        // we focus inside dialog instead
        autoFocus: false,
        data: { task: this.task, ...(targetDay ? { targetDay } : {}) },
      })
      .afterClosed()
      // .pipe(takeUntil(this._destroy$))
      .subscribe((isPlanned) => {
        this.focusRelatedTaskOrNext();
      });
  }

  openDeadlineDialog(): void {
    this._matDialog
      .open(DialogDeadlineComponent, {
        autoFocus: false,
        data: { task: this.task },
      })
      .afterClosed()
      .subscribe(() => {
        this.focusRelatedTaskOrNext();
      });
  }

  removeDeadline(): void {
    this._store.dispatch(
      TaskSharedActions.removeDeadline({
        taskId: this.task.id,
      }),
    );
  }

  updateIssueData(): void {
    this._issueService.refreshIssueTask(this.task, true, true);
  }

  async loadPlainspaceMembers(): Promise<void> {
    this.plainspaceMembers.set(null);
    const members = await this._plainspaceHandoff.getMembers(this.task);
    if (members) {
      this.plainspaceMembers.set(members);
    } else {
      this._closeContextMenu();
    }
  }

  /** Hands the task to `member`, or releases it to the Space when null. */
  handOffPlainspaceTask(member: PlainspaceMember | null): void {
    void this._plainspaceHandoff.handOff(this.task, member);
  }

  async deleteTask(): Promise<void> {
    // NOTE: prevents attempts to delete the same task multiple times
    if (this._isTaskDeleteTriggered) {
      return;
    }

    const isConfirmBeforeDelete =
      this._globalConfigService.cfg()?.tasks?.isConfirmBeforeDelete ?? true;

    const isNoLongerListed = this._issueSyncState.isMissing(this.task.id);
    if (isTaskDeleteConfirmRequired(this.task, isConfirmBeforeDelete, isNoLongerListed)) {
      this._matDialog
        .open(DialogConfirmComponent, {
          data: getTaskDeleteConfirmData(this.task, undefined, isNoLongerListed),
        })
        .afterClosed()
        .subscribe(async (isConfirm) => {
          if (isConfirm) {
            await this._performDelete();
          }
        });
    } else {
      await this._performDelete();
    }
  }

  private async _performDelete(): Promise<void> {
    this._isTaskDeleteTriggered = true;
    const taskWithSubTasks = await this._getTaskWithSubtasks();
    if (!taskWithSubTasks) {
      return;
    }
    this._taskService.remove(taskWithSubTasks);
  }

  startTask(): void {
    this._taskService.setCurrentId(this.task.id);
  }

  pauseTask(): void {
    this._taskService.pauseCurrent();
  }

  estimateTime(): void {
    this._matDialog
      .open(DialogTimeEstimateComponent, {
        data: { task: this.task },
      })
      .afterClosed()
      .subscribe(() => this.focusRelatedTaskOrNext());
  }

  setEstimate(ms: number): void {
    if (ms === this.task.timeEstimate) {
      return;
    }
    this._taskService.update(this.task.id, { timeEstimate: ms });
  }

  setPriority(priority: TaskPriority | null): void {
    if (priority === this.priority) {
      return;
    }
    this._taskService.update(this.task.id, { priority });
  }

  /** On a level-2 task, the row's draft adds a sub-subtask under it. */
  addSubTask(): void {
    this._addSubtaskInputService.requestOpen(this.task.id);
  }

  indentTask(): void {
    this._nestedTaskService.indent(this.task.id, this._elementRef.nativeElement);
  }

  outdentTask(): void {
    this._nestedTaskService.outdent(this.task.id, this._elementRef.nativeElement);
  }

  async duplicate(): Promise<void> {
    const taskWithSubtasks = this.task.subTaskIds.length
      ? await this._getTaskWithSubtasks()
      : { ...this.task, subTasks: [] };
    if (!taskWithSubtasks) {
      return;
    }
    this._taskDuplicateService.duplicate(taskWithSubtasks);
  }

  /**
   * Copies a `superproductivity://open-task?id=` link (wiki 3.01 §4) so the
   * task can be referenced from notes or other tools.
   */
  async copyTaskLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(buildOpenTaskUrl(this.task.id));
      this._snackService.open(T.GLOBAL_SNACK.COPY_TO_CLIPPBOARD);
    } catch {
      this._snackService.open({ type: 'ERROR', msg: T.PS.FAILED_TO_COPY_TO_CLIPBOARD });
    }
  }

  moveToTop(): void {
    const view = this._viewHostForRow();
    if (view) {
      view.moveRow(this.task.id, 'top');
      return;
    }
    this._taskService.moveToTop(this.task.id, this.task.parentId, this.isBacklog);
  }

  moveToBottom(): void {
    const view = this._viewHostForRow();
    if (view) {
      view.moveRow(this.task.id, 'bottom');
      return;
    }
    this._taskService.moveToBottom(this.task.id, this.task.parentId, this.isBacklog);
  }

  // The row's own view column, or, from outside the rows (the task detail
  // panel), the open view's column showing it.
  private _viewHostForRow(): ViewTaskListHost | null {
    if (this._viewTaskList) {
      return this._viewTaskList.isRow(this.task.id) ? this._viewTaskList : null;
    }
    return this._viewTaskListRegistry.hostForRow(this.task.id);
  }

  @throttle(200, { leading: true, trailing: false })
  toggleDoneKeyboard(): void {
    this.toggleTaskDone();
  }

  toggleTaskDone(): void {
    if (this.task.isDone) {
      this._taskService.setUnDone(this.task.id);
    } else {
      this._taskService.setDone(this.task.id);
    }
  }

  // Finishing as won't do still marks the task done; only the reason differs.
  setWontDo(): void {
    this._taskService.update(this.task.id, getWontDoChanges(Date.now()));
  }

  addToMyDay(): void {
    this._store.dispatch(
      TaskSharedActions.planTasksForToday({
        taskIds: [this.task.id],
        today: this._dateService.todayStr(),
        startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
        parentTaskMap: { [this.task.id]: this.task.parentId },
        isShowSnack: true,
      }),
    );
  }

  unschedule(): void {
    this._store.dispatch(
      TaskSharedActions.unscheduleTask({
        id: this.task.id,
      }),
    );
  }

  convertToMainTask(): void {
    this._taskPromotionService.convertToMainTask(this.task);
  }

  onTagsUpdated(tagIds: string[]): void {
    this._taskService.updateTags(this.task, tagIds);
  }

  toggleTag(tagId: string): void {
    const task = this.task;
    const tagIds = task.tagIds.includes(tagId)
      ? task.tagIds.filter((id) => id !== tagId)
      : [...task.tagIds, tagId];

    this.onTagsUpdated(tagIds);
  }

  openAddNewTag(): void {
    this._matDialog
      .open(DialogPromptComponent, {
        autoFocus: DIALOG_AUTO_FOCUS_TYPING,
        data: {
          placeholder: T.F.TAG.TTL.ADD_NEW_TAG,
        },
      })
      .afterClosed()
      .subscribe((val) => {
        if (val) {
          const t = this.task;
          const newTagId = this._tagService.addTag({
            title: val,
          });
          this._taskService.updateTags(t, [...t.tagIds, newTagId]);
        }
        // The chip the dialog would return focus to is gone with the menu.
        this.focusRelatedTaskOrNext();
      });
    // After opening, like the submenu item whose click closes the menu: the
    // tag row's chip stops its click, so it would leave the menu open.
    this._closeContextMenu();
  }

  async moveTaskToProject(projectId: string): Promise<void> {
    if (projectId === this.task.projectId) {
      return;
    }
    const taskWithSubTasks = await this._getTaskWithSubtasks();
    if (!taskWithSubTasks) {
      return;
    }
    await this._taskMoveToProjectService.moveToProject(taskWithSubTasks, projectId);
    this.onClose();
  }

  moveToBacklog(): void {
    if (this.task.projectId && !this.task.parentId) {
      // Moving to the backlog is a list-position change only; it must not
      // alter the task's schedule (#8592).
      this._projectService.moveTaskToBacklog(this.task.id, this.task.projectId);
    }
  }

  moveToToday(): void {
    if (this.task.projectId && !this.task.parentId) {
      // Moving to the regular list is a list-position change only; it must not
      // schedule the task for today (#8592).
      this._projectService.moveTaskToTodayList(this.task.id, this.task.projectId);
    }
  }

  trackByProjectId(i: number, project: Project): string {
    return project.id;
  }

  private _highlightSourceTask(): void {
    const taskEl = findTaskFocusTarget(this.task.id);
    if (!taskEl) {
      return;
    }
    taskEl.classList.add('context-menu-highlight');
    this.contextMenu()
      ?.closed.pipe(takeUntil(this._destroy$), first())
      .subscribe(() => {
        taskEl.classList.remove('context-menu-highlight');
      });
  }

  private async _getTaskWithSubtasks(): Promise<TaskWithSubTasks | undefined> {
    return await this._store
      .select(selectTaskByIdWithSubTaskData, { id: this.task.id })
      .pipe(
        first(),
        // NOTE without the delay selectTaskByIdWithSubTaskData triggers twice for unknown reasons
        delay(50),
      )
      .toPromise();
  }

  /** Schedules the shortcut's day; on the day the task is already due, only says so. */
  quickAccessBtnClick(item: QuickDateItem): void {
    if (this._suppressQuickDateClick) {
      this._suppressQuickDateClick = false;
      if (this._quickDateClickSuppressionTimeout !== undefined) {
        clearTimeout(this._quickDateClickSuppressionTimeout);
        this._quickDateClickSuppressionTimeout = undefined;
      }
      return;
    }
    this._cancelQuickDateHold();
    this.activeQuickTimeDate.set(null);
    this._schedule(this._getQuickDate(item));
  }

  onQuickDatePointerDown(item: QuickDateItem): void {
    if (!isTouchActive()) {
      return;
    }
    this._cancelQuickDateHold();
    this._quickDateHoldItem = item;
    this._quickDateHoldTimeout = setTimeout(() => {
      if (this._quickDateHoldItem === item) {
        this.activeQuickTimeDate.set(item);
        this._didQuickDateHold = true;
        this._quickDateHoldTimeout = undefined;
      }
    }, DRAG_DELAY_FOR_TOUCH);
  }

  onQuickDatePointerUp(): void {
    const didHold = this._didQuickDateHold;
    this._cancelQuickDateHold();
    if (!didHold) {
      return;
    }
    this._suppressQuickDateClick = true;
    if (this._quickDateClickSuppressionTimeout !== undefined) {
      clearTimeout(this._quickDateClickSuppressionTimeout);
    }
    this._quickDateClickSuppressionTimeout = setTimeout(() => {
      this._suppressQuickDateClick = false;
      this._quickDateClickSuppressionTimeout = undefined;
    });
  }

  private _cancelQuickDateHold(): void {
    if (this._quickDateHoldTimeout !== undefined) {
      clearTimeout(this._quickDateHoldTimeout);
    }
    this._quickDateHoldTimeout = undefined;
    this._quickDateHoldItem = null;
    this._didQuickDateHold = false;
  }

  onQuickDateKeydown(ev: KeyboardEvent, item: QuickDateItem): void {
    if (isImeKeyEvent(ev)) {
      return;
    }
    if (ev.shiftKey && ev.key === 'Enter') {
      ev.preventDefault();
      ev.stopPropagation();
      this.activeQuickTimeDate.set(item);
      if (this._quickTimeFocusTimeout !== undefined) {
        clearTimeout(this._quickTimeFocusTimeout);
      }
      this._quickTimeFocusTimeout = setTimeout(() => {
        this._focusFirstQuickTimeOption();
        this._quickTimeFocusTimeout = undefined;
      });
    }
  }

  private _focusFirstQuickTimeOption(): void {
    const buttons = getShownButtons(this.quickTimeRow()?.nativeElement).filter(
      (button) => !button.disabled,
    );
    buttons[0]?.focus();
  }

  isQuickTimeOptionDisabled(
    option: QuickTimeOptionId,
    item = this.activeQuickTimeDate(),
  ): boolean {
    if (
      item === null ||
      ((option === 'previous' || option === 'oneHourBefore') && !this.task.dueWithTime)
    ) {
      return true;
    }

    if (
      (option === 'morning' || option === 'evening') &&
      getDbDateStr(this._getQuickDate(item)) === this._dateService.todayStr()
    ) {
      const selectedDay = this._getQuickDate(item);
      const dueDate = getQuickTimeDueDate({
        option,
        selectedDay,
        startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
      });
      return !dueDate || dueDate.getTime() < Date.now();
    }

    return false;
  }

  quickTimeOptionClick(
    option: QuickTimeOptionId,
    item = this.activeQuickTimeDate(),
  ): void {
    if (!item || this.isQuickTimeOptionDisabled(option, item)) {
      return;
    }

    if (option === 'custom') {
      this.activeQuickTimeDate.set(null);
      this.scheduleTask(getDbDateStr(this._getQuickDate(item)));
      return;
    }

    const selectedDay = this._getQuickDate(item);
    const dueDate = getQuickTimeDueDate({
      option,
      selectedDay,
      startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
      existingDueWithTime: this.task.dueWithTime,
    });
    if (!dueDate) {
      return;
    }

    const reminderOption =
      option === 'oneHourBefore'
        ? TaskReminderOptionId.h1
        : this.task.dueWithTime
          ? millisecondsDiffToRemindOption(this.task.dueWithTime, this.task.remindAt)
          : (this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
            DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!);
    this._taskSchedulingService.scheduleTask(
      this.task,
      dueDate.getTime(),
      reminderOption,
      false,
    );
    this.activeQuickTimeDate.set(null);
  }

  // Today, tomorrow, or the first day of next week, on the logical day:
  // _schedule combines times on a logical day (#12012).
  private _getQuickDate(item: QuickDateItem): Date {
    const date = this._dateService.getLogicalTodayDate();
    date.setMinutes(0, 0, 0);
    if (item === 2) {
      date.setDate(date.getDate() + 1);
    } else if (item === 3) {
      date.setDate(date.getDate() + getNextWeekDayOffset(this._dateAdapter, date));
    }
    return date;
  }

  // The first match wins: when next week starts tomorrow, only Tomorrow is pressed.
  private _getActiveQuickDate(task: Task): QuickDateItem | 0 {
    const dueDay = task.dueWithTime
      ? getDbDateStrWithOffset(
          task.dueWithTime,
          this._dateService.getStartOfNextDayDiffMs(),
        )
      : task.dueDay;
    if (!dueDay) {
      return 0;
    }
    return (
      QUICK_DATES.find(({ item }) => getDbDateStr(this._getQuickDate(item)) === dueDay)
        ?.item ?? 0
    );
  }

  private async _schedule(selectedDate: Date, isRemoveFromToday = false): Promise<void> {
    if (!selectedDate) {
      TaskLog.err('no selected date');
      return;
    }

    const newDayDate = new Date(selectedDate);
    const newDay = getDbDateStr(newDayDate);

    // If task is already scheduled for today with time and we're planning for today,
    // just add to my day (which clears the reminder) instead of rescheduling
    if (
      this.task.dueWithTime &&
      this._dateService.isToday(this.task.dueWithTime) &&
      newDay === this._dateService.todayStr()
    ) {
      this.addToMyDay();
      return;
    }

    if (isRemoveFromToday) {
      this.unschedule();
    } else if (this.task.dueDay === newDay) {
      const formattedDate =
        newDay === this._dateService.todayStr()
          ? this._translateService.instant(T.G.TODAY_TAG_TITLE)
          : (this._datePipe.transform(newDay, 'shortDate') as string);
      this._snackService.open({
        type: 'CUSTOM',
        ico: 'info',
        msg: T.F.PLANNER.S.TASK_ALREADY_PLANNED,
        translateParams: { date: formattedDate },
      });
      return;
    } else if (this.task.dueWithTime) {
      const task = this.task;
      const newDate = combineDateAndTime(
        newDayDate,
        new Date(this.task.dueWithTime),
        this._dateService.getStartOfNextDayDiffMs(),
      );
      this._taskSchedulingService.scheduleTask(
        task,
        newDate.getTime(),
        this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
          DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!,
        false,
      );
    } else {
      if (newDay === this._dateService.todayStr()) {
        this.addToMyDay();
      } else {
        this._store.dispatch(
          PlannerActions.planTaskForDay({
            task: this.task,
            day: newDay,
            isShowSnack: true,
          }),
        );
      }
    }
  }

  unscheduleTask(): void {
    this._store.dispatch(
      TaskSharedActions.unscheduleTask({
        id: this.task.id,
      }),
    );
  }

  protected readonly ICAL_TYPE = ICAL_TYPE;
}
