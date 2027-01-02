import { computed, inject, Injectable, signal } from '@angular/core';
import {
  hideAddTaskBar,
  hideIssuePanel,
  hideNonTaskSidePanelContent,
  showAddTaskBar,
  toggleIssuePanel,
  toggleShowNotes,
  toggleScheduleDayPanel,
  hideScheduleDayPanel,
} from './store/layout.actions';
import { Observable } from 'rxjs';
import { select, Store } from '@ngrx/store';
import {
  LayoutState,
  selectActivePluginId,
  selectIsShowAddTaskBar,
  selectIsShowIssuePanel,
  selectIsShowNotes,
  selectIsShowPluginPanel,
  selectIsShowScheduleDayPanel,
} from './store/layout.reducer';
import { filter, map, startWith } from 'rxjs/operators';
import { BreakpointObserver } from '@angular/cdk/layout';
import { toSignal } from '@angular/core/rxjs-interop';
import { isInputElement } from '../../util/dom-element';
import { NavigationEnd, Router } from '@angular/router';
import { LS } from '../../core/persistence/storage-keys.const';
import { Log } from '../../core/log';

const XS_BREAKPOINT = 600;
const XXXS_BREAKPOINT = 398;
const maxWidthMediaQuery = (breakpoint: number): string =>
  `(max-width: ${breakpoint - 1}px)`;
const XS_MEDIA_QUERY = maxWidthMediaQuery(XS_BREAKPOINT);
const XXXS_MEDIA_QUERY = maxWidthMediaQuery(XXXS_BREAKPOINT);
const initialXsMatch =
  typeof window !== 'undefined' ? window.matchMedia(XS_MEDIA_QUERY).matches : false;
const TASK_ROW_ID_PREFIX = 't-';
export const REPLACEMENT_TASK_ID_PREFIX = 'task-focus-';

export const findTaskFocusTarget = (
  taskId: string,
  container?: HTMLElement,
): HTMLElement | null => {
  // A replacement can appear while the native row is still animating out.
  const replacement = document.getElementById(REPLACEMENT_TASK_ID_PREFIX + taskId);
  if (replacement && (!container || container.contains(replacement))) return replacement;
  const row = document.getElementById(TASK_ROW_ID_PREFIX + taskId);
  return row && (!container || container.contains(row)) ? row : null;
};

@Injectable({
  providedIn: 'root',
})
export class LayoutService {
  private static readonly _TASK_ACTION_DELAY = 50;
  private static readonly _TASK_FOCUS_RETRY_DELAY = 250;
  private static readonly _TASK_FOCUS_MAX_RETRIES = 16;
  private static readonly _TASK_HIGHLIGHT_DURATION = 3000;
  private static readonly _TASK_HIGHLIGHT_CLASS = 'highlight-searched-task';

  private _store$ = inject<Store<LayoutState>>(Store);
  private _breakPointObserver = inject(BreakpointObserver);
  private _router = inject(Router);
  private _suppressPinnedAutoSelect = false;
  private _previouslyFocusedTask: { element: HTMLElement; id: string } | null = null;
  private _pendingFocusTaskId: string | null = null; // store new task id until user closes the bar
  private _pendingTaskRevealTimeout?: number;
  private _pendingTaskHighlightTimeout?: number;
  private _highlightedTaskEl: HTMLElement | null = null;

  // Signal to trigger sidebar focus
  private _focusSideNavTrigger = signal(0);
  readonly focusSideNavTrigger = this._focusSideNavTrigger.asReadonly();

  // Signal to trigger sidebar compact/full mode toggle
  private _toggleSideNavModeTrigger = signal(0);
  readonly toggleSideNavModeTrigger = this._toggleSideNavModeTrigger.asReadonly();

  // Observable versions (needed for shepherd)
  readonly isShowAddTaskBar$: Observable<boolean> = this._store$.pipe(
    select(selectIsShowAddTaskBar),
  );
  readonly isShowIssuePanel$: Observable<boolean> = this._store$.pipe(
    select(selectIsShowIssuePanel),
  );

  readonly selectedTimeView = signal<'week' | 'month' | 'day'>('week');
  readonly isWorkViewScrolled = signal<boolean>(false);
  /** The side nav is open as the phone layout's overlay menu. */
  readonly isMobileSideNavOpen = signal<boolean>(false);
  readonly isShowAddTaskBar = toSignal(this.isShowAddTaskBar$, { initialValue: false });

  readonly isXs = toSignal(
    this._breakPointObserver
      .observe(XS_MEDIA_QUERY)
      .pipe(map((result) => result.matches)),
    { initialValue: initialXsMatch },
  );

  readonly isXxxs = toSignal(
    this._breakPointObserver
      .observe(XXXS_MEDIA_QUERY)
      .pipe(map((result) => result.matches)),
    { initialValue: false },
  );

  // Computed signal for mobile bottom nav visibility
  // Shows bottom nav on small screens (< 600px)
  readonly isShowMobileBottomNav = computed(() => {
    return this.isXs();
  });

  private readonly _currentRoute = toSignal(
    this._router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map((event) => event.urlAfterRedirects),
      startWith(this._router.url),
    ),
    { initialValue: this._router.url },
  );

  private readonly _isPinTaskDetailPanel = signal<boolean>(
    this._loadPinTaskDetailPanelFromStorage(),
  );
  readonly isPinTaskDetailPanel = this._isPinTaskDetailPanel.asReadonly();

  setIsPinTaskDetailPanel(isPinned: boolean): void {
    this._isPinTaskDetailPanel.set(isPinned);
    if (typeof localStorage === 'undefined') {
      return;
    }
    try {
      localStorage.setItem(LS.IS_PIN_TASK_DETAIL_PANEL, String(isPinned));
    } catch (e) {
      Log.err('Failed to persist pinned task detail panel setting to localStorage', e);
    }
  }

  private _loadPinTaskDetailPanelFromStorage(): boolean {
    if (typeof localStorage === 'undefined') {
      return false;
    }
    try {
      return localStorage.getItem(LS.IS_PIN_TASK_DETAIL_PANEL) === 'true';
    } catch (e) {
      Log.err('Failed to read pinned task detail panel setting from localStorage', e);
      return false;
    }
  }

  isWorkViewUrl(url: string): boolean {
    return url.includes('/active/') || url.includes('/tag/') || url.includes('/project/');
  }

  isTaskDetailPanelPinnedForUrl(url: string): boolean {
    return this.isPinTaskDetailPanel() && !this.isXs() && this.isWorkViewUrl(url);
  }

  readonly isPinnedTaskDetailPanelActive = computed<boolean>(
    () =>
      this.isTaskDetailPanelPinnedForUrl(this._currentRoute()) &&
      !this.isShowNotes() &&
      !this.isShowIssuePanel() &&
      !this.isShowScheduleDayPanel() &&
      !this.isShowPluginPanel(),
  );

  runWithoutPinnedAutoSelect(fn: () => void): void {
    this._suppressPinnedAutoSelect = true;
    try {
      fn();
    } finally {
      this._suppressPinnedAutoSelect = false;
    }
  }

  isPinnedAutoSelectSuppressed(): boolean {
    return this._suppressPinnedAutoSelect;
  }

  readonly isShowNotes = toSignal(this._store$.pipe(select(selectIsShowNotes)), {
    initialValue: false,
  });

  readonly isShowIssuePanel = toSignal(this.isShowIssuePanel$, { initialValue: false });

  readonly isShowScheduleDayPanel = toSignal(
    this._store$.pipe(select(selectIsShowScheduleDayPanel)),
    { initialValue: false },
  );

  // The plugin side panel's open state and which plugin owns it. Exposed for
  // the header's action-row reveal: a plugin panel's toggle sits at the row's
  // end exactly like the built-in panel toggles do.
  readonly isShowPluginPanel = toSignal(
    this._store$.pipe(select(selectIsShowPluginPanel)),
    { initialValue: false },
  );

  readonly activePluginId = toSignal(this._store$.pipe(select(selectActivePluginId)), {
    initialValue: null,
  });

  // Signal to track if any panel is currently being resized
  readonly isPanelResizing = signal(false);

  showAddTaskBar(): void {
    const activeElement = document.activeElement;
    if (activeElement instanceof HTMLElement) {
      const prefix = [TASK_ROW_ID_PREFIX, REPLACEMENT_TASK_ID_PREFIX].find((value) =>
        activeElement.id.startsWith(value),
      );
      if (prefix) {
        this._previouslyFocusedTask = {
          element: activeElement,
          id: activeElement.id.slice(prefix.length),
        };
      }
    }
    this._store$.dispatch(showAddTaskBar());
  }

  setPendingFocusTaskId(taskId: string | null): void {
    // Add-task bar can emit multiple creations before user closes it; remember the last one.
    this._pendingFocusTaskId = taskId;
  }

  /** @param newTaskId Task to focus; `null` focuses none. */
  hideAddTaskBar(newTaskId?: string | null): void {
    this._store$.dispatch(hideAddTaskBar());
    const focusTaskId = newTaskId ?? this._pendingFocusTaskId ?? undefined;
    this._pendingFocusTaskId = null;
    if (newTaskId === null) {
      this._previouslyFocusedTask = null;
      return;
    }

    // Focus the last-created (or previously-focused) task with preventScroll
    // so keyboard navigation works without causing a scroll jump.
    // The actual scroll already happened when the task was added (see
    // scrollToNewTask).
    if (focusTaskId) {
      this._runForTaskElement(
        focusTaskId,
        (newTaskElement) => {
          newTaskElement.focus({ preventScroll: true });
          this._previouslyFocusedTask = null;
        },
        () => this._focusPreviousTaskOrFallback(),
      );
      return;
    }

    window.setTimeout(() => {
      this._focusPreviousTaskOrFallback();
    }, LayoutService._TASK_ACTION_DELAY);
  }

  scrollToNewTask(taskId: string): void {
    this._runForTaskElement(taskId, (el) => {
      this._scrollTaskElementIntoView(el);
    });
  }

  focusTaskInViewIfPossible(taskId: string): HTMLElement | null {
    // A newer jump wins: an older one still retrying must not take the focus back.
    if (this._pendingTaskRevealTimeout) {
      window.clearTimeout(this._pendingTaskRevealTimeout);
      this._pendingTaskRevealTimeout = undefined;
    }

    const el = findTaskFocusTarget(taskId);
    if (!el || !this._isTaskElementReady(el)) {
      return null;
    }

    this._scrollTaskElementIntoView(el);
    el.focus({ preventScroll: true });
    return el;
  }

  focusTaskInViewWhenReady(
    taskId: string,
    onSuccess?: (el: HTMLElement) => void,
    retriesLeft: number = LayoutService._TASK_FOCUS_MAX_RETRIES,
  ): void {
    const el = this.focusTaskInViewIfPossible(taskId);
    if (el) {
      onSuccess?.(el);
      return;
    }

    if (retriesLeft <= 0) {
      return;
    }

    const focusedBefore = document.activeElement;
    this._pendingTaskRevealTimeout = window.setTimeout(() => {
      this._pendingTaskRevealTimeout = undefined;
      // Someone who moved on to a text field since, e.g. by opening the search
      // again, keeps it. The field the jump started in may still be closing.
      const focused = document.activeElement;
      if (
        focused !== focusedBefore &&
        focused instanceof HTMLElement &&
        isInputElement(focused)
      ) {
        return;
      }
      this.focusTaskInViewWhenReady(taskId, onSuccess, retriesLeft - 1);
    }, LayoutService._TASK_FOCUS_RETRY_DELAY);
  }

  /**
   * Draws a temporary attention highlight on a task revealed by a SEARCH jump,
   * so it stays findable even after the focus outline is gone. Deliberately not
   * called from the reveal itself: `focusItem` is set by every navigation caller
   * (reminder snacks, tracked-task pill, issue creation, calendar banner), and
   * only search implies the user asked where the task is — so the callers opt in
   * via `isFromSearch`.
   *
   * Mirrors the note reveal in NotesComponent, but deliberately uses its own
   * class name: the note reveal strips `.highlight-searched-item` from every
   * element in the document, and `focusItem` is a query param shared by tasks
   * and notes, so a note reveal would otherwise cut a live task highlight short.
   * Only one task is highlighted at a time. (#5476)
   */
  highlightTaskBriefly(el: HTMLElement): void {
    if (this._pendingTaskHighlightTimeout) {
      window.clearTimeout(this._pendingTaskHighlightTimeout);
      this._pendingTaskHighlightTimeout = undefined;
    }
    this._highlightedTaskEl?.classList.remove(LayoutService._TASK_HIGHLIGHT_CLASS);
    el.classList.add(LayoutService._TASK_HIGHLIGHT_CLASS);
    this._highlightedTaskEl = el;
    this._pendingTaskHighlightTimeout = window.setTimeout(() => {
      this._pendingTaskHighlightTimeout = undefined;
      el.classList.remove(LayoutService._TASK_HIGHLIGHT_CLASS);
      if (this._highlightedTaskEl === el) {
        this._highlightedTaskEl = null;
      }
    }, LayoutService._TASK_HIGHLIGHT_DURATION);
  }

  private _runForTaskElement(
    taskId: string,
    cb: (el: HTMLElement) => void,
    onNotFound?: () => void,
  ): void {
    window.setTimeout(() => {
      const el = findTaskFocusTarget(taskId);
      if (el && this._isTaskElementReady(el)) {
        cb(el);
      } else {
        onNotFound?.();
      }
    }, LayoutService._TASK_ACTION_DELAY);
  }

  private _isTaskElementReady(el: HTMLElement): boolean {
    return (
      document.body.contains(el) &&
      el.getClientRects().length > 0 &&
      el.getBoundingClientRect().height > 0
    );
  }

  private _scrollTaskElementIntoView(el: HTMLElement): void {
    const scrollContainer = this._getNearestScrollableAncestor(el);
    if (!scrollContainer) {
      el.scrollIntoView({
        behavior: 'auto',
        block: 'center',
        inline: 'nearest',
      });
      return;
    }

    const elementRect = el.getBoundingClientRect();
    // Not `el.offsetTop`: a task row's offsetParent is its own task-list
    // (`position: relative`), so inside a section, group or sub-task list that
    // value is the offset within that list and the reveal scrolled to the top.
    const relativeTop =
      this._getOffsetTopToRoot(el) - this._getOffsetTopToRoot(scrollContainer);
    const containerCenterOffset = scrollContainer.clientHeight / 2;
    const elementCenterOffset = elementRect.height / 2;
    const centeredTop = relativeTop - containerCenterOffset + elementCenterOffset;
    scrollContainer.scrollTop = Math.max(centeredTop, 0);
  }

  /**
   * Layout offset summed over the whole offsetParent chain, so two elements can
   * be compared whatever positioned ancestors sit between them.
   */
  private _getOffsetTopToRoot(el: HTMLElement): number {
    let top = 0;
    let current: HTMLElement | null = el;
    while (current) {
      top += current.offsetTop;
      current = current.offsetParent as HTMLElement | null;
    }
    return top;
  }

  private _getNearestScrollableAncestor(el: HTMLElement): HTMLElement | null {
    let current: HTMLElement | null = el.parentElement;

    while (current) {
      const style = window.getComputedStyle(current);
      const overflowY = style.overflowY;
      if (
        (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
        current.scrollHeight > current.clientHeight
      ) {
        return current;
      }
      current = current.parentElement;
    }

    return null;
  }

  private _focusPreviousTaskOrFallback(): void {
    const previous = this._previouslyFocusedTask;
    this._previouslyFocusedTask = null;
    if (previous) {
      const connected = previous.element.isConnected ? previous.element : null;
      const current = findTaskFocusTarget(previous.id);
      // Keep an in-panel row in the user's current context.
      const target =
        current?.id.startsWith(REPLACEMENT_TASK_ID_PREFIX) &&
        !connected?.closest('task-detail-panel')
          ? current
          : (connected ?? current);
      if (target) {
        target.focus({ preventScroll: true });
        return;
      }
    }

    // Final fallback to keep keyboard navigation working.
    const tEl = document.getElementsByTagName('task');
    if (tEl && tEl[0]) {
      (tEl[0] as HTMLElement).focus({ preventScroll: true });
    }
  }

  toggleNotes(): void {
    this._store$.dispatch(toggleShowNotes());
  }

  hideNotes(): void {
    this._store$.dispatch(hideNonTaskSidePanelContent());
  }

  toggleAddTaskPanel(): void {
    this._store$.dispatch(toggleIssuePanel());
  }

  hideAddTaskPanel(): void {
    this._store$.dispatch(hideIssuePanel());
  }

  focusSideNav(): void {
    // Trigger the focus signal - components listening to this signal will handle the focus
    this._focusSideNavTrigger.update((value) => value + 1);
  }

  toggleSideNavMode(): void {
    this._toggleSideNavModeTrigger.update((value) => value + 1);
  }

  // Schedule Day Panel controls
  toggleScheduleDayPanel(): void {
    this._store$.dispatch(toggleScheduleDayPanel());
  }

  hideScheduleDayPanel(): void {
    this._store$.dispatch(hideScheduleDayPanel());
  }
}
