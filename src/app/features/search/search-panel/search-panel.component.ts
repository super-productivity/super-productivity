import {
  afterNextRender,
  AfterRenderRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  linkedSignal,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { NgTemplateOutlet } from '@angular/common';
import { MatDialog, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import { MatIconButton } from '@angular/material/button';
import { Router } from '@angular/router';
import { Store } from '@ngrx/store';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { combineLatest, from, Observable, of } from 'rxjs';
import { catchError, distinctUntilChanged, map, startWith } from 'rxjs/operators';
import { T } from '../../../t.const';
import { Log } from '../../../core/log';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { selectTodayStr } from '../../../root-store/app-state/app-state.selectors';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { NavigateToTaskService } from '../../../core-ui/navigate-to-task/navigate-to-task.service';
import { isTouchActive } from '../../../util/input-intent';
import { checkKeyCombo } from '../../../util/check-key-combo';
import { LongPressDirective } from '../../../ui/longpress/longpress.directive';
import { GlobalConfigService } from '../../config/global-config.service';
import { TaskContextMenuComponent } from '../../tasks/task-context-menu/task-context-menu.component';
import { ShortPlannedAtPipe } from '../../../ui/pipes/short-planned-at.pipe';
import { LocalDateStrPipe } from '../../../ui/pipes/local-date-str.pipe';
import { ShortDate2Pipe } from '../../../ui/pipes/short-date2.pipe';
import { IssueIconPipe } from '../../issue/issue-icon/issue-icon.pipe';
import { TaskService } from '../../tasks/task.service';
import { TaskArchiveOrchestratorService } from '../../tasks/task-archive-orchestrator.service';
import { Task, TaskWithSubTasks } from '../../tasks/task.model';
import { DialogViewArchivedTaskComponent } from '../../tasks/dialog-view-archived-task/dialog-view-archived-task.component';
import { RecentlyDeletedService } from '../../tasks/recently-deleted/recently-deleted.service';
import { selectRepeatCfgIdsWithUndoneInstance } from '../../tasks/store/task.selectors';
import { getTaskRepeatInfoText } from '../../tasks/task-detail-panel/get-task-repeat-info-text.util';
import { TaskRepeatCfg } from '../../task-repeat-cfg/task-repeat-cfg.model';
import { selectActiveTaskRepeatCfgs } from '../../task-repeat-cfg/store/task-repeat-cfg.selectors';
import { DialogEditTaskRepeatCfgComponent } from '../../task-repeat-cfg/dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component';
import { NoteService } from '../../note/note.service';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { TODAY_TAG } from '../../tag/tag.const';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import { SearchItem, SearchScope } from '../search.model';
import {
  getMatchSnippet,
  HighlightSegment,
  highlightMatches,
  parseSearchQuery,
  SEARCH_TIER_ELSEWHERE,
} from '../search-match.util';
import { buildSearchResults, SearchHit } from '../search-results.util';
import {
  getContextColor,
  mapDeletedEntriesToSearchItems,
  mapNotesToSearchItems,
  mapProjectsToSearchItems,
  mapRepeatCfgsToSearchItems,
  mapTagsToSearchItems,
  mapTasksToSearchItems,
} from '../search-items.util';
import type { SearchPanelResult } from '../search-panel.service';
import { withProjectDisplayTitle } from '../../../util/get-project-display-title.util';
import { fastArrayCompare } from '../../../util/fast-array-compare';
import { isImeKeyEvent } from '../../../util/is-ime-key-event';

type SearchSection = 'goTo' | 'open' | 'done';

export interface SearchItemRow {
  type: 'item';
  key: string;
  section: SearchSection;
  item: SearchItem;
  isLiveTask: boolean;
  icon: string;
  title: HighlightSegment[];
  /** The notes around the first match, when the title alone does not match. */
  snippet: HighlightSegment[] | null;
  /** `Folder › Project › Parent task` */
  breadcrumb: string;
}

/** The divider before done work; selecting it shows or hides that work. */
export interface SearchDoneToggleRow {
  type: 'doneToggle';
  key: string;
  count: number;
  isExpanded: boolean;
}

export type SearchRow = SearchItemRow | SearchDoneToggleRow;

const DONE_TOGGLE_KEY = 'done-toggle';

/** A project or tag page, minus Today, offers to search only there. */
const getContextRoute = (
  url: string,
): { type: SearchScope['type']; id: string } | null => {
  const match = /^\/(project|tag)\/([^/?#]+)/.exec(url);
  if (!match || (match[1] === 'tag' && match[2] === TODAY_TAG.id)) {
    return null;
  }
  return { type: match[1] === 'project' ? 'PROJECT' : 'TAG', id: match[2] };
};

const toScope = (type: SearchScope['type'], ctx: Project | Tag): SearchScope => ({
  type,
  id: ctx.id,
  title: ctx.title,
  color: getContextColor(ctx),
});

const getItemIcon = (item: SearchItem): string => {
  if (item.isProject) return 'list';
  if (item.isTag) return 'label';
  if (item.isNote) return 'comment';
  if (item.deletedEntry) return 'delete_outline';
  if (item.repeatCfg) return 'repeat';
  if (item.isArchiveTask) return 'archive';
  return item.isDone ? 'check_circle' : 'radio_button_unchecked';
};

const toItemRow = (
  { item, tier }: SearchHit,
  section: SearchSection,
  terms: readonly string[],
): SearchItemRow => ({
  type: 'item',
  // A task can be live and archived at once after a bad sync; keep keys unique.
  key: `${section}:${item.isArchiveTask ? 'a:' : ''}${item.deletedEntry ? 'd:' : ''}${item.id}`,
  section,
  item,
  isLiveTask: !(
    item.isArchiveTask ||
    item.deletedEntry ||
    item.repeatCfg ||
    item.isNote ||
    item.isProject ||
    item.isTag
  ),
  icon: getItemIcon(item),
  title: highlightMatches(item.title, terms),
  snippet: tier === SEARCH_TIER_ELSEWHERE ? getMatchSnippet(item.body, terms) : null,
  breadcrumb: [item.contextPath, item.parentTitle].filter(Boolean).join(' › '),
});

/**
 * Global search as a panel over the current view
 * (docs/plans/2026-12-08-search-concept.md § 5). A WAI-ARIA combobox: the
 * input keeps focus and `aria-activedescendant` points at the active row.
 * Opened through `SearchPanelService`; panel-level styles live in
 * `src/styles/components/_overwrite-material.scss` (`fullscreen-xs-dialog`).
 */
@Component({
  selector: 'search-panel',
  templateUrl: './search-panel.component.html',
  styleUrls: ['./search-panel.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatIcon,
    MatIconButton,
    TranslatePipe,
    IssueIconPipe,
    ShortPlannedAtPipe,
    LocalDateStrPipe,
    ShortDate2Pipe,
    NgTemplateOutlet,
    LongPressDirective,
    TaskContextMenuComponent,
  ],
})
export class SearchPanelComponent {
  private _dialogRef =
    inject<MatDialogRef<SearchPanelComponent, SearchPanelResult>>(MatDialogRef);
  private _matDialog = inject(MatDialog);
  private _router = inject(Router);
  private _injector = inject(Injector);
  private _layoutService = inject(LayoutService);
  private _navigateToTaskService = inject(NavigateToTaskService);
  private _taskService = inject(TaskService);
  private _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private _recentlyDeletedService = inject(RecentlyDeletedService);
  private _noteService = inject(NoteService);
  private _projectService = inject(ProjectService);
  private _tagService = inject(TagService);
  private _menuTreeService = inject(MenuTreeService);
  private _globalConfigService = inject(GlobalConfigService);
  private readonly _translateService = inject(TranslateService);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);
  private readonly _store = inject(Store);

  readonly T = T;
  readonly isXs = this._layoutService.isXs;
  readonly isTouch = isTouchActive;

  readonly queryText = signal('');
  private readonly _query = computed(() => parseSearchQuery(this.queryText()));

  /** With the default Inbox title translated, so it is shown and found that way. */
  private readonly _projects$ = this._projectService.list$.pipe(
    map((projects) =>
      projects.map((p) => withProjectDisplayTitle(p, this._translateService)),
    ),
  );
  private _projects = toSignal(this._projects$, { initialValue: [] });
  /** Work in an archived project is found, too, and names it. */
  private readonly _projectsAndArchived$ = combineLatest([
    this._projects$,
    this._projectService.archived$,
  ]).pipe(map(([projects, archived]) => [...projects, ...archived]));
  private _tags = toSignal(this._tagService.tags$, { initialValue: [] });
  private readonly _contextRoute = getContextRoute(this._router.url);

  /** The project or tag open behind the panel, which the chip can narrow to. */
  readonly contextScope = computed<SearchScope | null>(() => {
    const route = this._contextRoute;
    if (!route) {
      return null;
    }
    const ctx =
      route.type === 'PROJECT'
        ? this._projects().find((p) => p.id === route.id)
        : this._tags().find((t) => t.id === route.id);
    return ctx ? toScope(route.type, ctx) : null;
  });

  /** `null`: everywhere, the default. */
  readonly scope = signal<SearchScope | null>(null);

  private readonly _inputEl = viewChild<ElementRef<HTMLInputElement>>('inputEl');
  private readonly _rowEls = viewChildren<ElementRef<HTMLElement>>('rowEl');
  private readonly _taskContextMenu = viewChild(TaskContextMenuComponent);
  private _contextMenuOpenRequest?: AfterRenderRef;
  readonly contextMenuTask = signal<TaskWithSubTasks | null>(null);
  private _isOpeningDetails = false;

  private _projectFolderMap$ = toObservable(this._menuTreeService.projectFolderMap);
  private _tagFolderMap$ = toObservable(this._menuTreeService.tagFolderMap);

  private _liveItems = toSignal(
    combineLatest([
      this._taskService.allTasks$,
      this._noteService.notes$,
      this._projectsAndArchived$,
      this._tagService.tags$,
      this._projectFolderMap$,
      this._tagFolderMap$,
    ]).pipe(
      map(([tasks, notes, projects, tags, projectFolderMap, tagFolderMap]) => [
        ...mapProjectsToSearchItems(
          projects.filter((project) => !project.isArchived),
          projectFolderMap,
        ),
        ...mapTagsToSearchItems(tags, tagFolderMap),
        ...mapTasksToSearchItems(
          false,
          tasks,
          projects,
          tags,
          projectFolderMap,
          tagFolderMap,
        ),
        ...mapNotesToSearchItems(notes, projects, projectFolderMap),
      ]),
    ),
    { initialValue: [] },
  );

  // Its own stream: live results neither wait for the archive read nor map the
  // archive again on every task change.
  private _archiveItems = toSignal(
    combineLatest([
      this._loadArchivedTasks(),
      this._projectsAndArchived$,
      this._tagService.tags$,
      this._projectFolderMap$,
      this._tagFolderMap$,
    ]).pipe(map((args) => mapTasksToSearchItems(true, ...args))),
    { initialValue: [] },
  );

  private _deletedItems = toSignal(
    combineLatest([
      from(this._recentlyDeletedService.getEntries()),
      this._taskService.allTasks$,
      this._projects$,
      this._tagService.tags$,
      this._projectFolderMap$,
      this._tagFolderMap$,
    ]).pipe(
      map(([entries, tasks, ...rest]) =>
        mapDeletedEntriesToSearchItems(
          entries,
          new Set(tasks.map((task) => task.id)),
          ...rest,
        ),
      ),
    ),
    { initialValue: [] },
  );

  // Its own stream too: while a task is tracked, tasks change every second.
  private _repeatCfgItems = toSignal(
    combineLatest([
      this._store.select(selectActiveTaskRepeatCfgs),
      this._store
        .select(selectRepeatCfgIdsWithUndoneInstance)
        .pipe(distinctUntilChanged(fastArrayCompare)),
      this._store.select(selectTodayStr),
      this._projects$,
      this._tagService.tags$,
      this._projectFolderMap$,
      this._tagFolderMap$,
    ]).pipe(
      map(([repeatCfgs, openIds, todayStr, ...rest]) =>
        mapRepeatCfgsToSearchItems(
          repeatCfgs,
          openIds,
          todayStr,
          (cfg) => this._getRepeatRule(cfg),
          ...rest,
        ),
      ),
    ),
    { initialValue: [] },
  );

  private readonly _items = computed(() => [
    ...this._liveItems(),
    ...this._repeatCfgItems(),
    ...this._archiveItems(),
    ...this._deletedItems(),
  ]);

  readonly results = computed(() =>
    buildSearchResults(this._items(), this._query(), this.scope()),
  );

  /** `null` until toggled: then done work shows only when nothing else matches. */
  private readonly _isDoneExpanded = linkedSignal<string, boolean | null>({
    source: () => this._query().text,
    computation: () => null,
  });

  readonly rows = computed<SearchRow[]>(() => {
    const { goTo, open, done, doneCount } = this.results();
    const { terms } = this._query();
    const isDoneShown = this._isDoneExpanded() ?? goTo.length + open.length === 0;
    const rows: SearchRow[] = [
      ...goTo.map((hit) => toItemRow(hit, 'goTo', terms)),
      ...open.map((hit) => toItemRow(hit, 'open', terms)),
    ];
    if (doneCount) {
      rows.push({
        type: 'doneToggle',
        key: DONE_TOGGLE_KEY,
        count: doneCount,
        isExpanded: isDoneShown,
      });
      if (isDoneShown) {
        rows.push(...done.map((hit) => toItemRow(hit, 'done', terms)));
      }
    }
    return rows;
  });

  /**
   * The first result is active as you type. When only the data changes (the
   * archive arrives, a sync lands), the active row stays the same row.
   */
  readonly activeIndex = linkedSignal<{ rows: SearchRow[]; text: string }, number>({
    source: () => ({
      rows: this.rows(),
      text: `${this.scope()?.id ?? ''}:${this._query().text}`,
    }),
    computation: ({ rows, text }, previous) => {
      if (previous && previous.source.text === text) {
        const activeKey = previous.source.rows[previous.value]?.key;
        const index = rows.findIndex((row) => row.key === activeKey);
        if (index >= 0) {
          return index;
        }
      }
      return Math.max(
        rows.findIndex((row) => row.type === 'item'),
        0,
      );
    },
  });

  readonly activeRowId = computed(() => {
    const row = this.rows()[this.activeIndex()];
    return row ? this.getRowId(row) : null;
  });

  readonly isQueryEmpty = computed(() => !this._query().terms.length);

  /** By key, not position: a new top result gets a new id, so it is announced. */
  getRowId(row: SearchRow): string {
    return `search-panel-row-${row.key}`;
  }

  onInput(ev: Event): void {
    this.queryText.set((ev.target as HTMLInputElement).value);
  }

  onKeydown(ev: KeyboardEvent): void {
    if (isImeKeyEvent(ev)) {
      return;
    }
    if (this._isContextMenuShortcut(ev)) {
      const row = this.rows()[this.activeIndex()];
      if (row?.type === 'item') {
        this._openTaskContextMenu(row, ev);
      }
      return;
    }
    const input = ev.target as HTMLInputElement;
    if (
      ev.key === 'Backspace' &&
      this.scope() &&
      input.selectionStart === 0 &&
      input.selectionEnd === 0
    ) {
      // Backspace at the start removes the scope, as it would a typed token.
      ev.preventDefault();
      this.scope.set(null);
    } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      this._moveActive(ev.key === 'ArrowDown' ? 1 : -1);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      const row = this.rows()[this.activeIndex()];
      if (ev.shiftKey && row?.type === 'item' && row.item.isArchiveTask) {
        // The keyboard way to the details button on the row.
        void this.viewArchivedTaskDetails(row.item);
      } else if (row) {
        void this.selectRow(row);
      }
    }
  }

  onResultContextMenu(row: SearchItemRow, ev: MouseEvent): void {
    if (!row.isLiveTask) return;
    // Touch opens the menu through the long-press directive.
    ev.preventDefault();
    if (!this.isTouch()) {
      this._openTaskContextMenu(row, ev);
    }
  }

  onResultLongPress(row: SearchItemRow, ev: MouseEvent | TouchEvent): void {
    if ('touches' in ev) {
      this._openTaskContextMenu(row, ev);
    }
  }

  onResultTouchEnd(row: SearchItemRow, ev: TouchEvent): void {
    // Releasing a long press can synthesize a click on the row or menu backdrop.
    if (
      this.contextMenuTask()?.id === row.item.id &&
      (this._contextMenuOpenRequest || this._taskContextMenu()?.isOpen())
    ) {
      ev.preventDefault();
    }
  }

  private _isContextMenuShortcut(ev: KeyboardEvent): boolean {
    const isNativeShortcut =
      !ev.altKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      (ev.shiftKey
        ? ev.key === 'F10'
        : ev.key === 'ContextMenu' || ev.key === 'Menu' || ev.code === 'ContextMenu');
    // Keep ordinary typing (including a plain Q) in the search input.
    const isPlainTyping = ev.key.length === 1 && !ev.altKey && !ev.ctrlKey && !ev.metaKey;
    return (
      isNativeShortcut ||
      (!isPlainTyping &&
        !ev.getModifierState('AltGraph') &&
        checkKeyCombo(ev, this._globalConfigService.cfg()?.keyboard?.taskOpenContextMenu))
    );
  }

  private _openTaskContextMenu(
    row: SearchItemRow,
    ev: KeyboardEvent | MouseEvent | TouchEvent,
  ): void {
    if (!row.isLiveTask) return;
    ev.preventDefault();
    ev.stopPropagation();
    this._taskService.getByIdWithSubTaskData$(row.item.id).subscribe((task) => {
      if (!task || this._dialogRef.getState() !== MatDialogState.OPEN) return;

      this.contextMenuTask.set(task);
      this._contextMenuOpenRequest?.destroy();
      this._contextMenuOpenRequest = afterNextRender(
        () => {
          this._contextMenuOpenRequest = undefined;
          this._taskContextMenu()?.open(
            ev,
            ev instanceof KeyboardEvent,
            this._inputEl()?.nativeElement,
          );
        },
        { injector: this._injector },
      );
    });
  }

  toggleScope(): void {
    this.scope.set(this.scope() ? null : this.contextScope());
    this._focusInput();
  }

  clearQuery(): void {
    this.queryText.set('');
    this._focusInput();
  }

  close(): void {
    this._dialogRef.close(false);
  }

  async selectRow(row: SearchRow): Promise<void> {
    if (row.type === 'doneToggle') {
      this._isDoneExpanded.set(!row.isExpanded);
      return;
    }
    const { item } = row;
    if (item.isProject || item.isTag) {
      const path = `/${item.isProject ? 'project' : 'tag'}/${item.id}/tasks`;
      // Already there: nothing to reveal, so focus goes back where it was.
      const isHere = this._router.url.split('?')[0] === path;
      this._dialogRef.close(!isHere);
      if (!isHere) {
        await this._router.navigate([path]);
      }
      return;
    }
    // Closed first: after a pick, focus belongs to whatever the jump reveals.
    this._dialogRef.close(true);
    if (item.deletedEntry) {
      await this._restoreDeletedItem(item);
    } else if (item.repeatCfg) {
      this._matDialog.open(DialogEditTaskRepeatCfgComponent, {
        restoreFocus: false,
        // With the date of the row, so the dialog can finish or skip it.
        data: { repeatCfg: item.repeatCfg, targetDate: item.dueDay ?? undefined },
      });
    } else if (item.isNote) {
      const path = item.projectId
        ? `/project/${item.projectId}/tasks`
        : `/tag/${TODAY_TAG.id}/tasks`;
      await this._router.navigate([path], { queryParams: { focusItem: item.id } });
      if (!this._layoutService.isShowNotes()) {
        this._layoutService.toggleNotes();
      }
    } else {
      await this._navigateToTaskService.navigate(item.id, item.isArchiveTask, {
        isFromSearch: true,
      });
    }
  }

  async viewArchivedTaskDetails(item: SearchItem): Promise<void> {
    if (this._isOpeningDetails) {
      return;
    }
    this._isOpeningDetails = true;
    let task: Task;
    try {
      task = await this._taskArchiveOrchestrator.getByIdFromEverywhere(item.id, true);
    } catch (e) {
      Log.warn('Could not load archived task', e);
      this._isOpeningDetails = false;
      return;
    }
    // Closed while the task loaded: the details would open over the view.
    if (this._dialogRef.getState() !== MatDialogState.OPEN) {
      this._isOpeningDetails = false;
      return;
    }
    this._matDialog
      .open(DialogViewArchivedTaskComponent, { restoreFocus: false, data: { task } })
      .afterClosed()
      .subscribe((isRestored) => {
        this._isOpeningDetails = false;
        if (isRestored) {
          // Restoring goes to the task, so the results below are done with.
          this._dialogRef.close(true);
        } else {
          this._focusInput();
        }
      });
  }

  private async _restoreDeletedItem(item: SearchItem): Promise<void> {
    // Live again meanwhile (e.g. restored by sync): only go there.
    const isStillDeleted = this._deletedItems().some((deleted) => deleted.id === item.id);
    if (item.deletedEntry && isStillDeleted) {
      await this._recentlyDeletedService.restore(item.deletedEntry);
    }
    await this._navigateToTaskService.navigate(item.id, false, { isFromSearch: true });
  }

  private _getRepeatRule(cfg: TaskRepeatCfg): string {
    const [key, params] = getTaskRepeatInfoText(
      cfg,
      this._dateTimeFormatService.currentLocale(),
      this._dateTimeFormatService,
      this._translateService,
    );
    return this._translateService.instant(key, params);
  }

  private _focusInput(): void {
    this._inputEl()?.nativeElement.focus();
  }

  private _moveActive(delta: 1 | -1): void {
    const count = this.rows().length;
    if (!count) {
      return;
    }
    this.activeIndex.set((this.activeIndex() + delta + count) % count);
    afterNextRender(
      () => {
        this._rowEls()[this.activeIndex()]?.nativeElement.scrollIntoView({
          block: 'nearest',
        });
      },
      { injector: this._injector },
    );
  }

  private _loadArchivedTasks(): Observable<Task[]> {
    return from(this._taskArchiveOrchestrator.getArchivedTasks()).pipe(
      catchError((e) => {
        Log.err('Could not load archived tasks for search', e);
        return of([] as Task[]);
      }),
      startWith([] as Task[]),
    );
  }
}
