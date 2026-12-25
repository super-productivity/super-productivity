import { computed, inject, Injectable } from '@angular/core';
import { TaskFocusService } from './task-focus.service';
import { TaskService } from './task.service';
import { GlobalConfigService } from '../config/global-config.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { checkKeyCombo } from '../../util/check-key-combo';
import { Log } from '../../core/log';
import { TaskComponent } from './task/task.component';
import { TaskContextMenuComponent } from './task-context-menu/task-context-menu.component';
import { TaskContextMenuInnerComponent } from './task-context-menu/task-context-menu-inner/task-context-menu-inner.component';
import { KeyboardConfig } from '@sp/keyboard-config';
import { isInputElement } from '../../util/dom-element';
import { getDomFocusedTaskId } from './get-dom-focused-task-id';
import { BulkSubmenu, TaskMultiSelectService } from './task-multi-select.service';
import { TaskBulkActionService } from './task-bulk-action.service';
import { taskToMarkdownChecklist } from './task-to-markdown-checklist';
import { GROUP_NAV_SELECTOR } from '../../ui/collapsible/collapsible.component';
import { findAdjacentFocusable } from '../../util/find-adjacent-focusable';

type TaskId = string;

/**
 * What has the focus when J and K may enter the list: nothing, after a start or
 * a click on an empty spot (in a team project the list's wrapper), or the side
 * nav after a change of page.
 */
const LIST_ENTRY_SELECTOR = 'body, .task-list-wrapper, magic-side-nav :is(button, a)';

const isNativeContextMenuKey = (ev: KeyboardEvent): boolean =>
  !ev.ctrlKey &&
  !ev.altKey &&
  !ev.metaKey &&
  !ev.shiftKey &&
  (ev.key === 'ContextMenu' || ev.key === 'Menu' || ev.code === 'ContextMenu');

/**
 * Available methods on the task component for keyboard shortcut delegation.
 * These correspond to actual methods implemented in the TaskComponent.
 */
type TaskComponentMethod = keyof TaskComponent;

/**
 * Service for handling global task keyboard shortcuts.
 *
 * This service provides comprehensive keyboard shortcut support for task management:
 * - Delegates shortcut actions to appropriate task component methods
 * - Manages context menu state to prevent conflicts with navigation shortcuts
 * - Supports conditional shortcut execution based on UI state
 * - Provides type-safe component interaction through well-defined interfaces
 *
 * Key features:
 * - Arrow navigation (disabled when context menus are open)
 * - Task editing shortcuts (title, tags, scheduling, etc.)
 * - Project and context management shortcuts
 * - Automatic context menu closing when executing shortcuts
 */
@Injectable({
  providedIn: 'root',
})
export class TaskShortcutService {
  private readonly _taskFocusService = inject(TaskFocusService);
  private readonly _taskService = inject(TaskService);
  private readonly _configService = inject(GlobalConfigService);
  private readonly _layoutService = inject(LayoutService);
  private readonly _multiSelect = inject(TaskMultiSelectService);
  private readonly _bulkActions = inject(TaskBulkActionService);
  readonly isTimeTrackingEnabled = computed(
    () => this._configService.appFeatures().isTimeTrackingEnabled,
  );

  /**
   * Handles task actions and navigation from focused task rows or group headers.
   *
   * @param ev - The keyboard event
   * @returns True if the shortcut was handled, false otherwise
   */
  handleTaskShortcuts(ev: KeyboardEvent): boolean {
    const cfg = this._configService.cfg();
    if (!cfg) return false;

    const keys = cfg.keyboard;
    const focusedTaskId: TaskId | null = getDomFocusedTaskId();
    const plannerRow = document.activeElement?.closest<HTMLElement>(
      'planner-task[data-task-selectable="true"]',
    );
    const shortcutTargetId =
      focusedTaskId ?? plannerRow?.getAttribute('data-task-id') ?? null;
    if (plannerRow && ev.target instanceof HTMLElement && isInputElement(ev.target)) {
      return false;
    }

    // Multi-selection: Esc clears; Shift+Arrow extends from the focused row;
    // the bulk-capable task shortcuts act on the whole selection. These run
    // before the focused-task gate so they also work when focus sits on the
    // selection bar or a dialog just closed. (ShortcutService already bails
    // out for inputs and open overlays, so Esc/typing there are untouched.)
    if (this._handleMultiSelectShortcuts(ev, keys, shortcutTargetId)) {
      return true;
    }

    if (plannerRow) {
      const plannerEvent = new CustomEvent('planner-task-shortcut', {
        cancelable: true,
        detail: { keyboardEvent: ev },
      });
      plannerRow.dispatchEvent(plannerEvent);
      if (plannerEvent.defaultPrevented) {
        ev.preventDefault();
        ev.stopPropagation();
        return true;
      }
    }

    // Schedule for today (Shift+T). This is the one task shortcut wired to work
    // without a live <task> component, so it also fires from views that render
    // <planner-task> (the Planner overdue list). When a real <task> is focused
    // we delegate instead, because that path also keeps keyboard focus sane when
    // scheduling removes the row from the current list. (#8851)
    // Neither path changes the task's list position — that stays the context
    // menu's job, so #8592 keeps holding. (#9563)
    if (checkKeyCombo(ev, keys.taskScheduleToday)) {
      if (focusedTaskId) {
        this._handleTaskShortcut(focusedTaskId, 'scheduleForTodayWithFocus');
        ev.preventDefault();
        ev.stopPropagation();
        return true;
      }
      const idBasedTaskId = this._resolveTaskIdFromDom();
      if (idBasedTaskId) {
        this._taskService.scheduleForTodayById(idBasedTaskId);
        ev.preventDefault();
        ev.stopPropagation();
        return true;
      }
    }

    // Handle togglePlay specially - it works with focusedTaskId OR selectedTaskId
    // This allows starting time tracking from Schedule view where tasks are selected but not focused
    if (checkKeyCombo(ev, keys.togglePlay) && this.isTimeTrackingEnabled()) {
      if (focusedTaskId) {
        // Focused task exists - delegate to the task component
        this._handleTaskShortcut(focusedTaskId, 'togglePlayPause');
        ev.preventDefault();
        return true;
      }
      // If no focused task, return false to let ShortcutService handle global fallback
      return false;
    }

    // Group headers are part of task navigation but have no focused task id.
    const focusedElement = document.activeElement;
    if (
      focusedElement instanceof HTMLElement &&
      focusedElement.matches('collapsible.is-group > .collapsible-header')
    ) {
      const direction = checkKeyCombo(ev, keys.selectPreviousTask)
        ? 'prev'
        : checkKeyCombo(ev, keys.selectNextTask)
          ? 'next'
          : null;
      if (direction) {
        findAdjacentFocusable(focusedElement, direction, GROUP_NAV_SELECTOR)?.focus();
        ev.preventDefault();
        return true;
      }
    }

    // All other shortcuts require a focused task; J and K can find one
    if (!focusedTaskId) {
      return this._focusTaskOnNavigationKey(ev, keys);
    }

    // Ctrl+C / Cmd+C: copy the focused task and its sub tasks as a markdown
    // checklist. Match on `code` (physical position) so the shortcut still
    // fires on non-Latin layouts, mirroring how native copy is bound.
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && !ev.shiftKey && ev.code === 'KeyC') {
      const target = ev.target;
      const hasTextSelected = !!window.getSelection()?.toString();
      if (
        !(target instanceof HTMLElement && isInputElement(target)) &&
        !hasTextSelected
      ) {
        // Read from the store rather than lastFocusedTaskComponent, which can
        // lag behind the DOM-derived focusedTaskId — the task under the focus
        // border must always be the one that lands on the clipboard.
        this._copyTaskAsMarkdownChecklist(focusedTaskId);
        ev.preventDefault();
        return true;
      }
    }

    const isShiftOrCtrlPressed = ev.shiftKey || ev.ctrlKey;

    // Check if the focused task's context menu is open - if so, skip arrow navigation shortcuts
    const isContextMenuOpen = this._isTaskContextMenuOpen(focusedTaskId);

    // Ctrl/Cmd+Enter on a focused (but not editing) task: same as the `a`
    // shortcut — create a new subtask. Must run before the plain-Enter
    // "edit title" handler below. A user-bound `togglePlay` is checked
    // earlier (line ~74), so remapping `togglePlay` to Mod+Enter takes
    // precedence over this hardcoded combo.
    // eslint-disable-next-line local-rules/require-ime-check -- skipped in inputs
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      this._handleTaskShortcut(focusedTaskId, 'addSubTask');
      ev.preventDefault();
      return true;
    }

    // Basic task actions that work through component delegation
    if (
      !isContextMenuOpen &&
      // eslint-disable-next-line local-rules/require-ime-check -- skipped in inputs
      (checkKeyCombo(ev, keys.taskEditTitle) || ev.key === 'Enter')
    ) {
      this._handleTaskShortcut(focusedTaskId, 'focusTitleForEdit');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskToggleDetailPanelOpen)) {
      this._handleTaskShortcut(focusedTaskId, 'toggleShowDetailPanel');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskOpenNotesPanel)) {
      this._handleTaskShortcut(focusedTaskId, 'openNotesPanel');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskOpenNotesFullscreen)) {
      this._handleTaskShortcut(focusedTaskId, 'openNotesFullscreen');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskOpenEstimationDialog)) {
      this._handleTaskShortcut(focusedTaskId, 'estimateTime');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskSchedule)) {
      this._handleTaskShortcut(focusedTaskId, 'scheduleTask');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskScheduleTomorrow)) {
      this._handleTaskShortcut(focusedTaskId, 'scheduleTaskTomorrow');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskScheduleNextWeek)) {
      this._handleTaskShortcut(focusedTaskId, 'scheduleTaskNextWeek');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskScheduleNextMonth)) {
      this._handleTaskShortcut(focusedTaskId, 'scheduleTaskNextMonth');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskScheduleDeadline)) {
      this._handleTaskShortcut(focusedTaskId, 'openDeadlineDialog');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskUnschedule)) {
      this._handleTaskShortcut(focusedTaskId, 'unschedule');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskToggleDone)) {
      this._handleTaskShortcut(focusedTaskId, 'toggleDoneKeyboard');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskToggleWontDo)) {
      this._handleTaskShortcut(focusedTaskId, 'toggleWontDoKeyboard');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskAddSubTask)) {
      this._handleTaskShortcut(focusedTaskId, 'addSubTask');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskAddSubTaskUnder)) {
      this._handleTaskShortcut(focusedTaskId, 'addSubTaskUnder');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskDuplicate)) {
      this._handleTaskShortcut(focusedTaskId, 'duplicateTask');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskAddAttachment)) {
      this._handleTaskShortcut(focusedTaskId, 'addAttachment');
      ev.preventDefault();
      return true;
    }
    if (checkKeyCombo(ev, keys.taskDelete)) {
      this._handleTaskShortcut(focusedTaskId, 'deleteTask');
      ev.preventDefault();
      return true;
    }

    // Move to project / Open project menu for project selection (only for non-sub-tasks)
    if (!isContextMenuOpen && checkKeyCombo(ev, keys.taskMoveToProject)) {
      this._handleTaskShortcut(focusedTaskId, 'openProjectMenu');
      ev.preventDefault();
      return true;
    }

    // Edit tags
    if (checkKeyCombo(ev, keys.taskEditTags)) {
      this._handleTaskShortcut(focusedTaskId, 'editTags');
      ev.preventDefault();
      return true;
    }

    // Toggle context menu
    if (checkKeyCombo(ev, keys.taskOpenContextMenu) || isNativeContextMenuKey(ev)) {
      this._handleTaskShortcut(focusedTaskId, 'openContextMenu', ev);
      ev.preventDefault();
      return true;
    }

    // Move to backlog/today (only for project tasks, not sub-tasks)
    if (checkKeyCombo(ev, keys.moveToBacklog)) {
      this._handleTaskShortcut(focusedTaskId, 'moveToBacklogWithFocus');
      ev.preventDefault();
      ev.stopPropagation();
      return true;
    }

    // Navigation shortcuts - only work if context menu is not open
    if (
      !isContextMenuOpen &&
      ((!isShiftOrCtrlPressed && ev.key === 'ArrowUp') ||
        checkKeyCombo(ev, keys.selectPreviousTask))
    ) {
      this._handleTaskShortcut(focusedTaskId, 'handleArrowUp');
      ev.preventDefault();
      return true;
    }

    if (
      !isContextMenuOpen &&
      ((!isShiftOrCtrlPressed && ev.key === 'ArrowDown') ||
        checkKeyCombo(ev, keys.selectNextTask))
    ) {
      this._handleTaskShortcut(focusedTaskId, 'handleArrowDown');
      ev.preventDefault();
      return true;
    }

    // Before the expand/collapse branches, which take ArrowLeft/Right with any
    // modifier. Top-level tasks don't nest, so there the arrows keep doing that.
    const isSubTask = !!this._taskFocusService.lastFocusedTaskComponent()?.task()
      .parentId;
    if (isSubTask && checkKeyCombo(ev, keys.taskIndent)) {
      this._handleTaskShortcut(focusedTaskId, 'indentTask');
      ev.preventDefault();
      return true;
    }
    if (isSubTask && checkKeyCombo(ev, keys.taskOutdent)) {
      this._handleTaskShortcut(focusedTaskId, 'outdentTask');
      ev.preventDefault();
      return true;
    }

    // Arrow navigation for expand/collapse - only work if context menu is not open
    if (
      !isContextMenuOpen &&
      (ev.key === 'ArrowLeft' || checkKeyCombo(ev, keys.collapseSubTasks))
    ) {
      this._handleTaskShortcut(focusedTaskId, 'handleArrowLeft');
      ev.preventDefault();
      return true;
    }

    if (
      !isContextMenuOpen &&
      (ev.key === 'ArrowRight' || checkKeyCombo(ev, keys.expandSubTasks))
    ) {
      this._handleTaskShortcut(focusedTaskId, 'handleArrowRight');
      ev.preventDefault();
      return true;
    }

    // Task movement shortcuts
    if (checkKeyCombo(ev, keys.moveTaskUp)) {
      this._handleTaskShortcut(focusedTaskId, 'moveTaskUp');
      ev.preventDefault();
      ev.stopPropagation();
      return true;
    }

    if (checkKeyCombo(ev, keys.moveTaskDown)) {
      this._handleTaskShortcut(focusedTaskId, 'moveTaskDown');
      ev.preventDefault();
      ev.stopPropagation();
      return true;
    }

    if (checkKeyCombo(ev, keys.moveTaskToTop)) {
      this._handleTaskShortcut(focusedTaskId, 'moveTaskToTop');
      ev.preventDefault();
      ev.stopPropagation();
      return true;
    }

    if (checkKeyCombo(ev, keys.moveTaskToBottom)) {
      this._handleTaskShortcut(focusedTaskId, 'moveTaskToBottom');
      ev.preventDefault();
      ev.stopPropagation();
      return true;
    }

    // Escape releases the task row: keyboard focus goes back to the page, so the
    // focus border disappears and arrow keys stop navigating the list. Runs last
    // so every configured task shortcut wins over it. Deliberately no
    // preventDefault: returning true already stops ShortcutService, while other
    // document-level Escape handlers (the onboarding hint skips on Escape, but
    // only when the event was not defaultPrevented) must still get their turn.
    if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
      (document.activeElement as HTMLElement | null)?.blur();
      return true;
    }

    return false;
  }

  /**
   * J and K without a focused task return to the one that had the focus last,
   * else go to the first. The arrow keys keep scrolling the page. While the
   * detail panel is open they go to its task only, as the panel follows the
   * focused row.
   */
  private _focusTaskOnNavigationKey(ev: KeyboardEvent, keys: KeyboardConfig): boolean {
    if (
      !document.activeElement?.matches(LIST_ENTRY_SELECTOR) ||
      // These two cover the list.
      this._layoutService.isShowAddTaskBar() ||
      this._layoutService.isMobileSideNavOpen() ||
      (!checkKeyCombo(ev, keys.selectNextTask) &&
        !checkKeyCombo(ev, keys.selectPreviousTask))
    ) {
      return false;
    }
    // A user or plugin binding on the same combo keeps precedence.
    const otherKeys = { ...keys, selectNextTask: null, selectPreviousTask: null };
    if (this._isAnyConfiguredCombo(ev, otherKeys)) {
      return false;
    }
    const selectedTaskId = this._taskService.selectedTaskId();
    if (selectedTaskId) {
      this._taskService.focusTaskIfPossible(selectedTaskId);
    } else {
      this._taskService.focusLastFocusedTask();
      if (!getDomFocusedTaskId()) {
        this._taskService.focusFirstTaskIfVisible();
      }
    }
    if (!getDomFocusedTaskId()) {
      return false;
    }
    ev.preventDefault();
    return true;
  }

  private _handleMultiSelectShortcuts(
    ev: KeyboardEvent,
    keys: KeyboardConfig,
    focusedTaskId: TaskId | null,
  ): boolean {
    // Selection keys act on the focused main-list row only; detail-panel copies
    // are never part of the selection (see TaskMultiSelectService.focusedRowId).
    const selectableRowId = this._multiSelect.focusedRowId();

    if (ev.key === 'Escape' && this._multiSelect.isSelecting()) {
      this._multiSelect.clear();
      ev.preventDefault();
      return true;
    }

    if (
      selectableRowId &&
      ev.shiftKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') &&
      // A user who bound a task shortcut to Shift+Arrow keeps it.
      !checkKeyCombo(ev, keys.moveTaskUp) &&
      !checkKeyCombo(ev, keys.moveTaskDown)
    ) {
      this._extendSelectionThrottled(ev.key === 'ArrowDown' ? 'down' : 'up');
      ev.preventDefault();
      return true;
    }

    // `X` toggles the focused row in the selection (Linear / Gmail convention).
    // A user or plugin binding on the same combo keeps precedence.
    if (
      selectableRowId &&
      !ev.repeat &&
      checkKeyCombo(ev, keys.taskToggleSelect) &&
      !this._isAnyConfiguredCombo(ev, { ...keys, taskToggleSelect: null })
    ) {
      this._multiSelect.toggle(selectableRowId);
      ev.preventDefault();
      return true;
    }

    // Ctrl/Cmd+A on a focused row selects every row of its list. Goes through
    // checkKeyCombo so the user's keyboard-layout map applies. The global
    // handler lets Cmd+key through from inputs, so guard against a title edit.
    if (
      selectableRowId &&
      (checkKeyCombo(ev, 'Ctrl+A') || checkKeyCombo(ev, 'Meta+A')) &&
      !(ev.target instanceof HTMLElement && isInputElement(ev.target)) &&
      // A user who bound a shortcut to Ctrl/Cmd+A keeps it.
      !this._isAnyConfiguredCombo(ev, keys)
    ) {
      this._multiSelect.selectAllInListOfFocused();
      ev.preventDefault();
      return true;
    }

    if (!this._multiSelect.isActive()) {
      return false;
    }

    // A shortcut on a focused row that is *not* part of the selection acts on
    // that row alone (file-manager rule): drop the selection and fall through.
    if (focusedTaskId && !this._multiSelect.has(focusedTaskId)) {
      if (this._findBulkHandler(ev, keys, focusedTaskId) || isNativeContextMenuKey(ev)) {
        this._multiSelect.clear();
      }
      return false;
    }

    const bulkHandler = this._findBulkHandler(ev, keys, focusedTaskId);
    if (bulkHandler) {
      bulkHandler();
      ev.preventDefault();
      ev.stopPropagation();
      return true;
    }
    if (isNativeContextMenuKey(ev)) {
      this._requestBulkMenu(focusedTaskId);
      ev.preventDefault();
      return true;
    }
    return false;
  }

  /** Bulk allowlist: only these shortcuts act on the whole selection. */
  private _findBulkHandler(
    ev: KeyboardEvent,
    keys: KeyboardConfig,
    focusedTaskId: TaskId | null,
  ): (() => unknown) | undefined {
    const bulkHandlers: [string | null | undefined, () => unknown][] = [
      [keys.taskToggleDone, () => this._bulkActions.toggleDone()],
      [keys.taskDelete, () => this._bulkActions.deleteSelected()],
      [keys.taskDuplicate, () => this._bulkActions.duplicateSelected()],
      [keys.taskSchedule, () => this._bulkActions.openScheduleDialog()],
      [keys.taskScheduleDeadline, () => this._bulkActions.openDeadlineDialog()],
      [keys.taskScheduleToday, () => this._bulkActions.addToToday()],
      [keys.taskUnschedule, () => this._bulkActions.unschedule()],
      [keys.moveToBacklog, () => this._bulkActions.moveToBacklog()],
      [keys.taskMoveToProject, () => this._requestBulkMenu(focusedTaskId, 'project')],
      [keys.taskEditTags, () => this._requestBulkMenu(focusedTaskId, 'tags')],
      [
        keys.taskOpenEstimationDialog,
        () => this._requestBulkMenu(focusedTaskId, 'estimate'),
      ],
      [keys.taskOpenContextMenu, () => this._requestBulkMenu(focusedTaskId)],
    ];
    return bulkHandlers.find(([combo]) => combo && checkKeyCombo(ev, combo))?.[1];
  }

  /** True when any configured combo (task, global or plugin) matches `ev`. */
  private _isAnyConfiguredCombo(ev: KeyboardEvent, keys: KeyboardConfig): boolean {
    return Object.values(keys).some(
      (combo) => typeof combo === 'string' && !!combo && checkKeyCombo(ev, combo),
    );
  }

  private _lastExtendAt = 0;

  /** Key repeat over a long list would re-check every row per event; ~30/s → 10/s. */
  private _extendSelectionThrottled(direction: 'up' | 'down'): void {
    const now = Date.now();
    if (now - this._lastExtendAt < 100) {
      return;
    }
    this._lastExtendAt = now;
    this._multiSelect.extendFromFocused(direction);
  }

  /** Opens the bulk actions menu next to the focused row (or the bar). */
  private _requestBulkMenu(focusedTaskId: TaskId | null, submenu?: BulkSubmenu): void {
    const rowEl = focusedTaskId
      ? (document.activeElement?.closest(
          'task, planner-task[data-task-selectable="true"]',
        ) as HTMLElement | null)
      : null;
    const rect = rowEl?.getBoundingClientRect();
    this._multiSelect.requestMenuOpen(
      rect
        ? { x: rect.left + Math.min(rect.width / 2, 200), y: rect.bottom }
        : { x: window.innerWidth / 2, y: window.innerHeight - 80 },
      submenu,
    );
  }

  /**
   * Handles togglePlay shortcut as a fallback when no task is focused.
   *
   * @param ev - The keyboard event
   * @returns True if handled, false otherwise
   */
  handleTogglePlayFallback(ev: KeyboardEvent): boolean {
    const cfg = this._configService.cfg();
    if (!cfg) return false;

    if (checkKeyCombo(ev, cfg.keyboard.togglePlay) && this.isTimeTrackingEnabled()) {
      // Check for selected task (e.g., from Schedule view)
      const selectedId = this._taskService.selectedTaskId();
      if (selectedId) {
        const currentTaskId = this._taskService.currentTaskId();
        if (currentTaskId === selectedId) {
          // Already tracking this task - stop tracking
          this._taskService.setCurrentId(null);
        } else {
          // Start tracking the selected task
          this._taskService.setCurrentId(selectedId);
        }
      } else {
        // Neither focused nor selected - use global toggle
        this._taskService.toggleStartTask();
      }
      ev.preventDefault();
      return true;
    }
    return false;
  }

  /**
   * Writes the task and its sub tasks to the clipboard as a markdown checklist.
   */
  private _copyTaskAsMarkdownChecklist(taskId: TaskId): void {
    this._taskService
      .getByIdWithSubTaskData$(taskId)
      // getByIdWithSubTaskData$ is a `take(1)` store select, so this resolves
      // synchronously — no cleanup needed.
      .subscribe((task) => {
        // The selector returns undefined for an unknown id (#9946).
        if (!task) {
          Log.warn('No task data to copy for focused task');
          return;
        }
        void navigator.clipboard
          ?.writeText(taskToMarkdownChecklist(task))
          .catch((err) => {
            Log.warn('Failed to copy task to clipboard:', err);
          });
      });
  }

  /**
   * Resolves a task id from the focused element, matching `<planner-task>` as
   * well as `<task>`, so the id-based shortcut path can act on a task without a
   * live `<task>` component. (#8851)
   */
  private _resolveTaskIdFromDom(): TaskId | null {
    return getDomFocusedTaskId('[data-task-id]');
  }

  /**
   * Calls a method on the currently focused task component.
   *
   * @param taskId - The ID of the task (must match lastFocusedTaskComponent;
   *   guards against the recovery path delegating to a stale component when
   *   the active element belongs to a different task than the one tracked).
   * @param method - The method name to call on the task component
   * @param args - Arguments to pass to the method
   * @returns True if the method was found and called, false otherwise
   */
  private _handleTaskShortcut(
    taskId: TaskId,
    method: TaskComponentMethod,
    ...args: unknown[]
  ): boolean {
    const taskComponent = this._taskFocusService.lastFocusedTaskComponent();
    if (!taskComponent) {
      Log.warn(`No focused task component available for ID: ${taskId}`);
      return false;
    }
    if (taskComponent.task().id !== taskId) {
      Log.warn(
        `Focused task component (${taskComponent.task().id}) does not match shortcut target (${taskId})`,
      );
      return false;
    }

    if (typeof taskComponent[method] === 'function') {
      // Close context menu if open before executing the shortcut
      this._closeContextMenuIfOpen(taskComponent);

      (taskComponent[method] as (...args: unknown[]) => unknown)(...args);
      return true;
    } else {
      Log.warn(`Method ${method} not found on task component`);
      return false;
    }
  }

  /**
   * Checks if the context menu is open for the currently focused task.
   *
   * @param taskId - The task ID to check
   * @returns True if the context menu is open, false otherwise
   */
  private _isTaskContextMenuOpen(taskId: TaskId): boolean {
    try {
      const taskComponent = this._taskFocusService.lastFocusedTaskComponent();
      if (!taskComponent) return false;

      const contextMenu: TaskContextMenuComponent | undefined =
        taskComponent.taskContextMenu();
      return contextMenu?.isOpen() ?? false;
    } catch (error) {
      return false;
    }
  }

  /**
   * Closes the context menu if it's currently open for the given task component.
   *
   * @param taskComponent - The task component instance
   */
  private _closeContextMenuIfOpen(taskComponent: TaskComponent): void {
    try {
      const contextMenu: TaskContextMenuComponent | undefined =
        taskComponent.taskContextMenu();

      if (contextMenu?.isOpen()) {
        const innerComponent: TaskContextMenuInnerComponent | undefined =
          contextMenu.taskContextMenuInner?.();
        if (innerComponent) {
          innerComponent.onClose();
        } else {
          contextMenu.onClose();
        }
      }
    } catch (error) {
      // Silently ignore errors - context menu might not exist or be accessible
      Log.warn('Failed to close context menu:', error);
    }
  }
}
