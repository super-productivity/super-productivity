/* eslint-disable @typescript-eslint/naming-convention */
import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  HostListener,
  inject,
  input,
  OnDestroy,
  OnInit,
  output,
  signal,
  viewChild,
} from '@angular/core';
import {
  isScheduleCalendarEvent,
  ScheduleDayTray,
  ScheduleEvent,
} from '../schedule.model';
import { ScheduleTrayComponent } from '../schedule-tray/schedule-tray.component';
import { CdkDragMove, CdkDragRelease, CdkDragStart } from '@angular/cdk/drag-drop';
import { FH, SVEType } from '../schedule.const';
import { isDraggableSE } from '../map-schedule-data/is-schedule-types-type';
import { throttle } from '../../../util/decorators';
import { CreateTaskPlaceholderComponent } from '../create-task-placeholder/create-task-placeholder.component';
import { ScheduleEventComponent } from '../schedule-event/schedule-event.component';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { MatIcon } from '@angular/material/icon';
import { T } from '../../../t.const';
import { dragDelayForTouch } from '../../../util/input-intent';
import { MatTooltip } from '@angular/material/tooltip';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { parseDbDateStr } from '../../../util/parse-db-date-str';
import { safeFormatDate } from '../../../util/safe-format-date';
import { formatMonthDay } from '../../../util/format-month-day.util';
import {
  getDraggedEventHours,
  ScheduleWeekDragService,
} from './schedule-week-drag.service';
import { ScheduleEdgeAutoScrollService } from './schedule-edge-auto-scroll.service';
import {
  buildPlaceholder,
  calculatePlaceholderForGridMove,
  getClickRange,
  getDragRange,
  getGridPointerPosition,
  getMinutesAtClientY,
  GridPointerPosition,
  PlaceholderInfo,
} from './schedule-week-placeholder.util';
import { formatScheduleDragPreviewLabel } from './format-schedule-drag-preview-label.util';
import { truncate } from '../../../util/truncate';
import { LS } from '../../../core/persistence/storage-keys.const';
import { CalendarEventActionsService } from '../../calendar-integration/calendar-event-actions.service';
import { TaskCopy } from '../../tasks/task.model';

const D_HOURS = 24;
const DEFAULT_ROW_HEIGHT_PX = 9;
const DEFAULT_MOBILE_ROW_HEIGHT_PX = 7;
const MIN_ROW_HEIGHT_PX = 5;
const MAX_ROW_HEIGHT_PX = 24;
const ROW_HEIGHT_STEP_PX = 1;
const MOBILE_ROW_HEIGHT_FACTOR = DEFAULT_MOBILE_ROW_HEIGHT_PX / DEFAULT_ROW_HEIGHT_PX;
// A press that moves less than this is a click, not a drag that sizes the block.
const CREATE_DRAG_THRESHOLD_PX = 4;
// Two of these can have the same id on one day, such as the end of last night's
// repeat and the start of tonight's. Only where they start tells them apart.
const TYPES_WITH_SHARED_IDS: ReadonlySet<SVEType> = new Set([
  SVEType.CalendarEvent,
  SVEType.ScheduledRepeatProjection,
  SVEType.RepeatProjectionSplitContinued,
  SVEType.RepeatProjectionSplitContinuedLast,
]);

interface CreateDragState {
  readonly pointerId: number;
  readonly anchor: GridPointerPosition;
  // Where the press was on the grid, which the wheel can scroll under the pointer.
  readonly startGridY: number;
  // The press closed a new task that was open: as a click, it creates nothing.
  readonly isClosingOpenTask: boolean;
  pointer: { x: number; y: number };
  // Once past the threshold, the press stays a drag even if it comes back.
  isDrag: boolean;
}

interface ScheduleTaskDataLike {
  id?: string;
  plannedForDay?: string;
  dueDay?: string | null;
}

@Component({
  selector: 'schedule-week',
  imports: [
    ScheduleEventComponent,
    ScheduleTrayComponent,
    CreateTaskPlaceholderComponent,
    MatIcon,
    TranslatePipe,
    MatTooltip,
  ],
  templateUrl: './schedule-week.component.html',
  styleUrl: './schedule-week.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  providers: [ScheduleWeekDragService, ScheduleEdgeAutoScrollService],
  host: {
    '[class.isCtrlKeyPressed]': 'isCtrlPressed()',
    '[class.isShiftKeyPressed]': 'isShiftNoScheduleMode()',
    '[class.is-dragging]': 'isDragging()',
    '[class.is-not-dragging]': '!isDragging()',
    '[class.is-resizing-event]': 'isAnyEventResizing()',
    '[class.is-creating-task]': 'isCreateDragActive()',
    '[class]': 'dragEventTypeClass()',
    '[attr.data-horizontal-scroll]': 'isHorizontalScrollMode() || null',
    '[attr.data-hscrolled]': 'isHScrolled() || null',
  },
})
export class ScheduleWeekComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly _service = inject(ScheduleWeekDragService);
  private readonly _edgeAutoScroll = inject(ScheduleEdgeAutoScrollService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _translateService = inject(TranslateService);
  private _calendarEventActions = inject(CalendarEventActionsService);

  isInPanel = input<boolean>(false);
  isHorizontalScrollMode = input<boolean>(false);
  isHScrolled = input<boolean>(false);
  events = input<ScheduleEvent[] | null>([]);
  beyondBudget = input<ScheduleEvent[][] | null>([]);
  // set in tray mode only: tasks without a time, by day
  trays = input<Record<string, ScheduleDayTray> | null>(null);
  openDay = output<string>();
  daysToShow = input<string[]>([]);
  workStartEnd = input<{ workStartRow: number; workEndRow: number } | null>(null);
  // CSS grid rows start at 1, but the rounded current time is 0 just after midnight.
  currentTimeRow = input<number | null, number | null>(null, {
    transform: (row) => (row === null ? null : Math.max(1, row)),
  });
  todayDateStr = input<string | undefined>(undefined);
  todayColIndex = computed(() => {
    const today = this.todayDateStr();
    if (!today) return 0;
    const idx = this.daysToShow().indexOf(today);
    return idx >= 0 ? idx : 0;
  });
  deadlineTasksByDay = input<Record<string, TaskCopy[]> | null>(null);
  isCtrlPressed = signal<boolean>(false);
  isTaskDragActive = input<boolean>(false);
  scheduleRowHeightPx = signal<number>(readStoredScheduleRowHeight());
  scheduleRowHeightCss = computed(() => `${this.scheduleRowHeightPx()}px`);
  scheduleRowHeightMobileCss = computed(
    () =>
      `${Math.max(4, Math.round(this.scheduleRowHeightPx() * MOBILE_ROW_HEIGHT_FACTOR))}px`,
  );

  // Shift mode changes drag behavior: instead of scheduling at a time,
  // tasks are planned for the day or reordered relative to other tasks.
  readonly isShiftNoScheduleMode = this._service.isShiftMode;

  FH = FH;
  SVEType: typeof SVEType = SVEType;
  T: typeof T = T;
  protected readonly isDraggableSE = isDraggableSE;
  // Touch drags must wait out the app-wide long press. A shorter delay turns any
  // deliberate (= slow) vertical swipe that starts on an event into a task move,
  // which makes a densely filled schedule unscrollable on mobile (#9675).
  protected readonly dragDelayForTouch = dragDelayForTouch;

  rowsByNr = Array.from({ length: D_HOURS * FH }, (_, index) => index).filter(
    (_, index) => index % FH === 0,
  );

  times = computed(() => {
    const uses24Hour = this._dateTimeFormatService.is24HourFormat();
    const formatter = new Intl.DateTimeFormat(
      this._dateTimeFormatService.currentLocale(),
      {
        hour: uses24Hour ? '2-digit' : 'numeric',
        minute: '2-digit',
        hour12: !uses24Hour,
      },
    );

    return this.rowsByNr.map((_, hourIndex) => {
      const date = new Date(2000, 0, 1, hourIndex, 0, 0);
      return formatter.format(date);
    });
  });

  // Precompute the day-number ('d') and weekday ('EEE') header labels for each
  // visible day, keyed on the day list + numeric/text locales. Replaces two
  // per-column `| localeDate` pipes so no date formatting runs during change
  // detection; recomputes only when the days or either locale change.
  readonly dayHeaderLabels = computed<Record<string, { num: string; day: string }>>(
    () => {
      const locale = this._dateTimeFormatService.currentLocale();
      const isoTextLocale = this._dateTimeFormatService.isoTextLocale();
      const weekdayFormatter = isoTextLocale
        ? new Intl.DateTimeFormat(isoTextLocale, { weekday: 'short' })
        : null;
      const map: Record<string, { num: string; day: string }> = {};
      for (const day of this.daysToShow()) {
        map[day] = {
          num: safeFormatDate(day, 'd', locale),
          day: weekdayFormatter
            ? weekdayFormatter.format(parseDbDateStr(day))
            : safeFormatDate(day, 'EEE', locale),
        };
      }
      return map;
    },
  );

  endOfDayColRowStart = signal<number>(D_HOURS * 0.5 * FH);

  safeEvents = computed(() => this.events() || []);
  safeBeyondBudget = computed(() => this.beyondBudget() || []);
  beyondBudgetStats = computed(() => {
    const beyondBudget = this.safeBeyondBudget();
    const visibleEvents = this.safeEvents();
    return (this.daysToShow() || []).map((day, index) => {
      const beyondBudgetDay = beyondBudget[index] || [];
      const taskIds = new Set<string>();

      visibleEvents.forEach((event) => {
        if (!event.isBeyondBudget || getEventDay(event) !== day) {
          return;
        }
        const taskId = getEventTaskId(event);
        if (!taskId) {
          return;
        }
        taskIds.add(taskId);
      });

      beyondBudgetDay.forEach((event) => {
        const taskId = getEventTaskId(event);
        if (!taskId) {
          return;
        }
        taskIds.add(taskId);
      });

      return {
        count: taskIds.size,
      };
    });
  });
  beyondBudgetTooltips = computed(() =>
    this.beyondBudgetStats().map((stats) =>
      this._translateService.instant(
        stats.count === 1
          ? T.F.SCHEDULE.EXCESS_TASKS_DAY_TOOLTIP_ONE
          : T.F.SCHEDULE.EXCESS_TASKS_DAY_TOOLTIP,
        {
          count: stats.count,
        },
      ),
    ),
  );

  deadlineStats = computed(() => {
    const deadlinesByDay = this.deadlineTasksByDay() || {};
    return (this.daysToShow() || []).map((day) => {
      const deadlineTasks = deadlinesByDay[day] || [];
      return {
        count: deadlineTasks.length,
        tasks: deadlineTasks,
      };
    });
  });

  deadlineTooltips = computed(() =>
    this.deadlineStats().map((stats) => {
      if (stats.count === 0) return '';
      const titles = stats.tasks.map((task) => task.title).join(', ');
      return this._translateService.instant(
        stats.count === 1
          ? T.F.SCHEDULE.DEADLINE_TASKS_TOOLTIP_ONE
          : T.F.SCHEDULE.DEADLINE_TASKS_TOOLTIP,
        {
          count: stats.count,
          titles,
        },
      );
    }),
  );

  // Blocks without a fixed time start later with every minute. They keep their
  // element then: a new one would end a drag, a resize or an open menu.
  trackEventKey(ev: ScheduleEvent): string {
    const key = `${ev.id}_${ev.plannedForDay ?? ''}`;
    return TYPES_WITH_SHARED_IDS.has(ev.type) ? `${key}_${ev.startHours}` : key;
  }

  canDragEvent(ev: ScheduleEvent): boolean {
    if (isScheduleCalendarEvent(ev)) {
      return this._calendarEventActions.canMoveEvent(ev.data);
    }
    if (isDraggableSE(ev)) {
      return true;
    }
    return false;
  }

  newTaskPlaceholder = signal<PlaceholderInfo | null>(null);
  // Mouse press on an empty slot: dragging sizes the new block (see onGridPointerDown).
  isCreateDragActive = signal(false);
  // The press has moved past the threshold and is drawing the block.
  isDrawingNewTask = signal(false);
  private _createDrag: CreateDragState | null = null;
  private _isClickAfterCreateDrag = false;
  private _lastPointerType: string | null = null;

  isDragging = this._service.isDragging;
  dragOverTrayDay = this._service.dragOverTrayDay;
  isAnyEventResizing = signal(false);
  isCreateTaskActive = signal(false);
  // The new-task block follows the pointer, but shows only while a task is
  // being created: drawn by a drag, or open for typing. Holding Ctrl shows
  // where a click would create one, also over other blocks.
  shownNewTaskPlaceholder = computed(() => {
    const isCtrlPressed = this.isCtrlPressed();
    const isCreating = this.isDrawingNewTask() || this.isCreateTaskActive();
    if (!isCtrlPressed && (!isCreating || this.isTaskDragActive())) {
      return null;
    }
    return this.newTaskPlaceholder();
  });
  currentDragEvent = this._service.currentDragEvent;
  dragPreviewStyle = this._service.dragPreviewStyle;
  // Show shift key info tooltip
  showShiftKeyInfo = this._service.showShiftKeyInfo;

  // Apply CSS class based on dragged event type to enable type-specific styling,
  // such as different colors or visual treatments for tasks vs split tasks.
  dragEventTypeClass = computed(() => {
    const currentEvent = this.currentDragEvent();
    return currentEvent ? currentEvent.type : '';
  });

  readonly gridContainer = viewChild.required<ElementRef>('gridContainer');
  private readonly _weekHeader =
    viewChild.required<ElementRef<HTMLElement>>('weekHeader');
  private readonly _trayRef = viewChild(ScheduleTrayComponent, {
    read: ElementRef<HTMLElement>,
  });

  /**
   * The tray's element while it takes up space in the sticky header; undefined
   * outside tray mode and while the shown days have no task without a time
   * (an empty tray renders nothing).
   */
  getVisibleTrayEl(): HTMLElement | undefined {
    const el = this._trayRef()?.nativeElement;
    return el?.offsetHeight ? el : undefined;
  }

  // Drag preview properties for time indicator
  private readonly _dragPreviewContext = this._service.dragPreviewContext;
  readonly dragPreviewContext = this._service.dragPreviewContext;
  private readonly _dragOverTaskId = this._service.dragOverTaskId;

  dragPreviewLabel = computed(() => {
    // Check if we're hovering over a task for reordering (shift mode)
    const dragOverTaskId = this._dragOverTaskId();
    const currentDraggedEvent = this.currentDragEvent();

    if (dragOverTaskId && currentDraggedEvent) {
      // Find the hovered task from events to display its title
      const allEvents = this.safeEvents();
      const targetEvent = allEvents.find((ev) => {
        const task = ev.data as any;
        return task?.id === dragOverTaskId;
      });

      if (targetEvent && targetEvent.data) {
        const targetTask = targetEvent.data as any;
        const taskTitle = truncate(targetTask.title || 'task', 20);
        const insertBeforeLabel = this._translateService.instant(
          T.F.SCHEDULE.INSERT_BEFORE,
        );
        return `⤷ ${insertBeforeLabel}: ${taskTitle}`;
      }
    }

    const ctx = this._dragPreviewContext();
    if (!ctx) {
      return null;
    }
    if (ctx.kind === 'time') {
      return formatScheduleDragPreviewLabel({
        startTimestamp: ctx.timestamp,
        durationInHours: currentDraggedEvent
          ? getDraggedEventHours(currentDraggedEvent)
          : undefined,
        formatTime: (timestamp) => this._dateTimeFormatService.formatTime(timestamp),
      });
    }
    if (ctx.kind === 'shift-column') {
      const dateLabel = this._formatDateLabel(ctx.day);
      return (
        (ctx.isEndOfDay ? '⇩' : '⇧') +
        this._translateService.instant(
          ctx.isEndOfDay ? T.F.SCHEDULE.PLAN_END_DAY : T.F.SCHEDULE.PLAN_START_DAY,
          { date: dateLabel },
        )
      );
    }
    if (ctx.kind === 'shift-task') {
      return null;
    }
    return ctx.label;
  });

  private _currentAniTimeout: number | undefined;
  private _resizeObserver?: MutationObserver;

  ngOnInit(): void {
    const workStartEnd = this.workStartEnd();
    // Position the "end of day" planning area based on work hours config,
    // or default to noon if not specified.
    this.endOfDayColRowStart.set(workStartEnd?.workStartRow || D_HOURS * 0.5 * FH);
    // Provide the live days signal so the drag service can map drops to columns.
    this._service.setDaysToShowAccessor(() => this.daysToShow() || []);
  }

  ngAfterViewInit(): void {
    // Use an accessor function to safely provide grid access without holding
    // a stale reference if the component re-renders or the grid is recreated.
    this._service.setGridContainer(() => {
      try {
        return this.gridContainer().nativeElement as HTMLElement;
      } catch {
        return null;
      }
    });
    this._edgeAutoScroll.setElements(() => ({
      grid: this.gridContainer().nativeElement as HTMLElement,
      header: this._weekHeader().nativeElement,
    }));
    this._setupResizeObserver();
  }

  ngOnDestroy(): void {
    window.clearTimeout(this._currentAniTimeout);
    // Clean up resize observer
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = undefined;
    }
    this.isAnyEventResizing.set(false);
    this._endCreateDrag();
    this._service.destroy();
  }

  @HostListener('wheel', ['$event'])
  onWheel(ev: WheelEvent): void {
    if (!ev.ctrlKey || ev.deltaY === 0) {
      return;
    }

    ev.preventDefault();
    ev.stopPropagation();

    const direction = ev.deltaY < 0 ? 1 : -1;
    const rowHeightDelta = direction * ROW_HEIGHT_STEP_PX;
    const nextValue = clampScheduleRowHeight(this.scheduleRowHeightPx() + rowHeightDelta);

    if (nextValue === this.scheduleRowHeightPx()) {
      return;
    }

    this.scheduleRowHeightPx.set(nextValue);
    localStorage.setItem(LS.SCHEDULE_WEEK_ROW_HEIGHT, String(nextValue));
  }

  onGridClick(ev: MouseEvent): void {
    if (this.isAnyEventResizing()) {
      return;
    }
    // A mouse press placed the block (onGridPointerDown/Up), also when the drag
    // ended over an event or outside its column; the click opens it for typing.
    if (this._isClickAfterCreateDrag) {
      this._isClickAfterCreateDrag = false;
      if (this.newTaskPlaceholder()) {
        this.isCreateTaskActive.set(true);
      }
      return;
    }
    if (this._lastPointerType === 'mouse') {
      return;
    }
    // A tap: its compatibility mousemove placed the block (onMoveOverGrid).
    if (ev.target instanceof HTMLElement) {
      if (ev.target.classList.contains('col')) {
        this.isCreateTaskActive.set(true);
      }
    }
  }

  // Throttle to 30ms to reduce computational overhead during rapid mouse movements.
  @throttle(30)
  onMoveOverGrid(ev: MouseEvent): void {
    // Prevent showing the "create task" placeholder during or right after a drag
    // to avoid confusing visual feedback during the reset animation.
    if (this.isDragging()) {
      return;
    }
    if (this.isAnyEventResizing()) {
      this.newTaskPlaceholder.set(null);
      return;
    }
    if (this.isCreateTaskActive()) {
      return;
    }
    if (this._createDrag) {
      this._updateCreateDrag({ x: ev.clientX, y: ev.clientY });
      return;
    }

    const gridRef = this.gridContainer();
    const gridElement = gridRef?.nativeElement as HTMLElement | undefined;
    if (!gridElement) {
      this.newTaskPlaceholder.set(null);
      return;
    }

    const placeholder = calculatePlaceholderForGridMove({
      event: ev,
      gridElement,
      days: this.daysToShow() || [],
    });

    this.newTaskPlaceholder.set(placeholder);
  }

  // Mouse only: on touch, moving a finger over the grid scrolls it, and a tap
  // still opens the default-sized block through onGridClick.
  onGridPointerDown(ev: PointerEvent): void {
    this._lastPointerType = ev.pointerType;
    this._isClickAfterCreateDrag = false;
    // A drag whose release never reached the grid must not carry over.
    this.onGridPointerCancel();
    if (
      ev.pointerType !== 'mouse' ||
      ev.button !== 0 ||
      this.isDragging() ||
      this.isAnyEventResizing()
    ) {
      return;
    }
    const gridElement = this.gridContainer().nativeElement as HTMLElement;
    const anchor = getGridPointerPosition({
      event: ev,
      gridElement,
      days: this.daysToShow() || [],
    });
    if (!anchor) {
      return;
    }
    // A press beside an open new task closes it, as any click away does; if
    // the press becomes a drag, it draws the next block right away.
    const isClosingOpenTask = this.isCreateTaskActive();
    this.isCreateTaskActive.set(false);
    this._createDrag = {
      pointerId: ev.pointerId,
      anchor,
      startGridY: ev.clientY - gridElement.getBoundingClientRect().top,
      isClosingOpenTask,
      pointer: { x: ev.clientX, y: ev.clientY },
      isDrag: false,
    };
    this._edgeAutoScroll.follow(this._createDrag.pointer, this._onScrollDuringCreateDrag);
    this.isCreateDragActive.set(true);
    this.newTaskPlaceholder.set(
      buildPlaceholder(anchor, getClickRange(anchor.minutes), false),
    );
    // Keeps move and up events coming while the pointer leaves the column.
    gridElement.setPointerCapture(ev.pointerId);
  }

  onGridPointerUp(ev: PointerEvent): void {
    if (!this._createDrag || ev.pointerId !== this._createDrag.pointerId) {
      return;
    }
    this._updateCreateDrag({ x: ev.clientX, y: ev.clientY });
    const { isDrag, isClosingOpenTask } = this._createDrag;
    this._endCreateDrag();
    if (isClosingOpenTask && !isDrag) {
      this.newTaskPlaceholder.set(null);
      return;
    }
    // The click that follows opens the editor. Opening it here would let that
    // same click close it again (see CreateTaskPlaceholderComponent.onDocumentClick).
    this._isClickAfterCreateDrag = true;
  }

  onNewTaskEditEnd(): void {
    this.isCreateTaskActive.set(false);
    // A press that closed the open task may be drawing the next block.
    if (!this._createDrag) {
      this.newTaskPlaceholder.set(null);
    }
  }

  // Also bound to lostpointercapture: if the grid loses the pointer without a
  // pointerup (it runs after a normal pointerup too, when no drag is left).
  onGridPointerCancel(): void {
    if (this._createDrag) {
      this._endCreateDrag();
      this.newTaskPlaceholder.set(null);
    }
  }

  // Throttle drag updates to avoid excessive re-renders and DOM queries.
  @throttle(30)
  dragMoved(ev: CdkDragMove<ScheduleEvent>): void {
    this._service.handleDragMoved(ev);
  }

  dragPressed(ev: PointerEvent): void {
    this._service.handleDragPressed(ev);
  }

  dragStarted(ev: CdkDragStart<ScheduleEvent>): void {
    this._service.handleDragStarted(ev);
  }

  dragReleased(ev: CdkDragRelease): void {
    this._service.handleDragReleased(ev);
  }

  // Listen for modifier keys globally so users can switch drag modes mid-drag.
  // Document-level because key events must work even when focus is elsewhere.
  @HostListener('document:keydown', ['$event'])
  onDocumentKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Shift') {
      this._service.setShiftMode(true);
      // Update preview immediately to reflect the mode change.
      this._service.refreshPreviewForCurrentPointer();
    }
    if (event.key === 'Control' || event.ctrlKey) {
      this.isCtrlPressed.set(true);
    }
    // Escape drops a block that is being drawn.
    if (event.key === 'Escape' && this._createDrag) {
      this._endCreateDrag();
      this.newTaskPlaceholder.set(null);
    }
  }

  @HostListener('document:keyup', ['$event'])
  onDocumentKeyUp(event: KeyboardEvent): void {
    if (event.key === 'Shift') {
      this._service.setShiftMode(false);
      // Update preview immediately to reflect the mode change.
      this._service.refreshPreviewForCurrentPointer();
    }
    if (event.key === 'Control' || !event.ctrlKey) {
      this.isCtrlPressed.set(false);
    }
  }

  // The grid scrolls under the held pointer, at the edge or by the wheel: the
  // block follows it.
  private readonly _onScrollDuringCreateDrag = (): void => {
    if (this._createDrag) {
      this._updateCreateDrag(this._createDrag.pointer);
    }
  };

  private _updateCreateDrag(pointer: { x: number; y: number }): void {
    const drag = this._createDrag;
    if (!drag) {
      return;
    }
    drag.pointer = pointer;
    this._edgeAutoScroll.follow(pointer, this._onScrollDuringCreateDrag);
    const clientY = pointer.y;
    const { anchor } = drag;
    const gridElement = this.gridContainer().nativeElement as HTMLElement;
    if (!drag.isDrag) {
      const gridY = clientY - gridElement.getBoundingClientRect().top;
      if (Math.abs(gridY - drag.startGridY) < CREATE_DRAG_THRESHOLD_PX) {
        // Still a click: the block it opens was placed on press.
        return;
      }
      drag.isDrag = true;
      this.isDrawingNewTask.set(true);
    }
    const minutes = getMinutesAtClientY(clientY, gridElement);
    if (minutes === null) {
      return;
    }
    this.newTaskPlaceholder.set(
      buildPlaceholder(anchor, getDragRange(anchor.minutes, minutes), true),
    );
  }

  private _endCreateDrag(): void {
    this._edgeAutoScroll.stop();
    this._createDrag = null;
    this.isCreateDragActive.set(false);
    this.isDrawingNewTask.set(false);
  }

  private _setupResizeObserver(): void {
    const gridRef = this.gridContainer();
    const gridElement = gridRef?.nativeElement as HTMLElement | undefined;
    if (!gridElement) {
      this.isAnyEventResizing.set(false);
      return;
    }

    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
    }

    this._resizeObserver = new MutationObserver(() => {
      const resizingElements = gridElement.querySelectorAll('schedule-event.is-resizing');
      this.isAnyEventResizing.set(resizingElements.length > 0);
    });

    this._resizeObserver.observe(gridElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  private _formatDateLabel(dayStr: string): string {
    if (!dayStr) {
      return '';
    }
    const date = parseDbDateStr(dayStr);
    if (Number.isNaN(date.getTime())) {
      return dayStr;
    }
    return formatMonthDay(date, this._dateTimeFormatService.monthDayLocale());
  }

  // Public methods for external preview control (used by schedule-day-panel)
  showExternalPreview(event: ScheduleEvent, style: string, timestamp: number): void {
    this._service.showExternalPreview(event, style, timestamp);
  }

  updateExternalPreview(style: string, timestamp: number): void {
    this._service.updateExternalPreview(style, timestamp);
  }

  // Scrolls the week while the drag holds the pointer near its top or bottom.
  followExternalDrag(pointer: { x: number; y: number }, onScroll: () => void): void {
    this._edgeAutoScroll.follow(pointer, onScroll);
  }

  hideExternalPreview(): void {
    this._edgeAutoScroll.stop();
    this._service.hideExternalPreview();
  }
}

const clampScheduleRowHeight = (value: number): number =>
  Math.min(MAX_ROW_HEIGHT_PX, Math.max(MIN_ROW_HEIGHT_PX, value));

const readStoredScheduleRowHeight = (): number => {
  const rawValue = localStorage.getItem(LS.SCHEDULE_WEEK_ROW_HEIGHT);
  const parsedValue = rawValue === null ? DEFAULT_ROW_HEIGHT_PX : Number(rawValue);

  return Number.isFinite(parsedValue)
    ? clampScheduleRowHeight(parsedValue)
    : DEFAULT_ROW_HEIGHT_PX;
};

const getEventTaskData = (event: ScheduleEvent): ScheduleTaskDataLike | null =>
  typeof event.data === 'object' && event.data !== null
    ? (event.data as ScheduleTaskDataLike)
    : null;

const getEventTaskId = (event: ScheduleEvent): string | null => {
  const data = getEventTaskData(event);
  return typeof data?.id === 'string' ? data.id : event.id;
};

const getEventDay = (event: ScheduleEvent): string | null => {
  const data = getEventTaskData(event);
  return event.plannedForDay ?? data?.plannedForDay ?? data?.dueDay ?? null;
};
