import { inject, Injectable } from '@angular/core';
import { select, Store } from '@ngrx/store';
import { toSignal } from '@angular/core/rxjs-interop';
import { combineLatest, from, interval, Observable, of, timer } from 'rxjs';
import {
  WorkContext,
  WorkContextAdvancedCfg,
  WorkContextAdvancedCfgKey,
  WorkContextState,
  WorkContextThemeCfg,
  WorkContextType,
} from './work-context.model';
import { setActiveWorkContext } from './store/work-context.actions';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';
import {
  concatMap,
  delayWhen,
  distinctUntilChanged,
  filter,
  catchError,
  first,
  map,
  mapTo,
  shareReplay,
  startWith,
  switchMap,
  take,
  withLatestFrom,
} from 'rxjs/operators';
import { TODAY_TAG } from '../tag/tag.const';
import { Tag } from '../tag/tag.model';
import { DEFAULT_TAG_COLOR } from './work-context.const';
import { getDefaultWorkContextTheme } from './work-context-default-theme.util';
import { TagService } from '../tag/tag.service';
import { ArchiveTask, Task, TaskWithSubTasks } from '../tasks/task.model';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered feature-boundary debt (#8299)
import { isCompletedTask } from '../tasks/util/is-wont-do-task';
import {
  addDoneSubTasksListedOnToday,
  hasTasksToWorkOn,
  mapEstimateRemainingFromTasks,
  isDoneTaskForToday,
  sortDoneTasksByDoneDate,
} from './work-context.util';
import {
  flattenTasks,
  selectAllTasks,
  selectAllTasksWithSubTasks,
  selectCurrentTaskId,
  selectCurrentTaskNestTargetId,
  selectTasksWithSubTasksByIdsFactory,
  TaskWithSubTasksCache,
} from '../tasks/store/task.selectors';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered feature-boundary debt (#8299)
import {
  getEndOfTodayTime,
  isInLaterTodayWindow,
} from '../tasks/util/later-today-window';
import { ofType } from '@ngrx/effects';
import { WorklogExportSettings } from '../worklog/worklog.model';
import { updateProjectAdvancedCfg } from '../project/store/project.actions';
import { updateAdvancedConfigForTag } from '../tag/store/tag.actions';
import { allDataWasLoaded } from '../../root-store/meta/all-data-was-loaded.actions';
import {
  selectActiveContextId,
  selectActiveContextTypeAndId,
  selectActiveWorkContext,
  selectUndoneBacklogTaskIdsForActiveContext,
  selectUndoneTaskIdsForActiveContext,
  selectStartableTasksForActiveContext,
  selectTrackableTasksForActiveContext,
} from './store/work-context.selectors';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { Note } from '../note/note.model';
import { selectNotesById } from '../note/store/note.reducer';
import { TranslateService } from '@ngx-translate/core';
import { T } from '../../t.const';
import { fastArrayCompare } from '../../util/fast-array-compare';
import { isSameActiveWorkContext } from './is-same-active-work-context.util';
import { isShallowEqual } from '../../util/is-shallow-equal';
import { distinctUntilChangedObject } from '../../util/distinct-until-changed-object';
import { DateService } from 'src/app/core/date/date.service';
import { getTimeSpentForDay } from './get-time-spent-for-day.util';
import { TimeTrackingService } from '../time-tracking/time-tracking.service';
import { updateWorkContextData } from '../time-tracking/store/time-tracking.actions';
import { TaskArchiveService } from '../archive/task-archive.service';
import { INBOX_PROJECT } from '../project/project.const';
import { selectProjectById } from '../project/store/project.selectors';
import { Project } from '../project/project.model';
import { Log } from '../../core/log';
import { LOCAL_ACTIONS } from '../../util/local-actions.token';

/**
 * Resolve the theme to apply for a work context.
 *
 * `WorkContextCommon.theme` is declared required, but persisted data can lack
 * it: validation at hydration is non-fatal, so a snapshot holding a theme-less
 * tag loads anyway and every consumer then dereferences `undefined` (#9139 —
 * this crashed both `resolveBackground` and `_setColorTheme` on every launch).
 *
 * Scope: this covers every consumer of `currentTheme$`, i.e. the *active*
 * work context. It is NOT an app-wide guarantee — code that iterates over all
 * projects/tags reads the raw entity and must still guard `theme?.` itself.
 *
 * The FALLBACK comes from `getDefaultWorkContextTheme`, shared with the on-disk
 * heal, so the theme rendered for a theme-less context and the one a later
 * repair persists cannot differ. The tag-color override below sits on top and
 * is read-side only — it is re-applied after any repair, so it does not flip.
 */
export const resolveContextTheme = (awc: WorkContext): WorkContextThemeCfg => {
  const isTag = awc.type === WorkContextType.TAG;
  // COPY the fallback, never hand out the module constant itself: a consumer
  // that mutated what this returns would write straight through into
  // DEFAULT_TAG / TODAY_TAG for the whole app, and those are plain object
  // literals with nothing freezing them. The on-disk heal already spreads for
  // the same reason; keeping only one side aliased is the asymmetry that turns
  // into a bug the first time someone writes to a theme they were handed.
  // Cheap: `distinctUntilChanged(isShallowEqual)` on currentTheme$ compares
  // key-by-key, so a fresh object per emission causes no extra emissions.
  const theme = awc.theme ?? { ...getDefaultWorkContextTheme(awc.type, awc.id) };
  // For tags: theme.primary is the explicit override. If it's still at
  // the auto-default (or unset) and tag.color is set, fall back to
  // tag.color so newly created tags drive Material theming with their
  // randomized color while still letting users override explicitly.
  if (isTag) {
    const tagColor = (awc as unknown as Tag).color;
    const primary = theme.primary;
    if (tagColor && (!primary || primary === DEFAULT_TAG_COLOR)) {
      return { ...theme, primary: tagColor };
    }
  }
  return theme;
};

@Injectable({
  providedIn: 'root',
})
export class WorkContextService {
  private _store$ = inject<Store<WorkContextState>>(Store);
  private _actions$ = inject(LOCAL_ACTIONS);
  private _tagService = inject(TagService);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private _dateService = inject(DateService);
  private _router = inject(Router);
  private _translateService = inject(TranslateService);
  private _timeTrackingService = inject(TimeTrackingService);
  private _taskArchiveService = inject(TaskArchiveService);
  private _pendingNavigationUrl: string | null = null;
  private readonly _navigationMeasureName = 'work-view-route';
  private readonly _navigationStartMark = 'work-view-route:start';
  private readonly _navigationEndMark = 'work-view-route:end';
  // One wrapper cache per list stream. It outlives the selector that
  // `_getTasksByIds$` mints per id-set, so adding, removing or reordering a
  // task keeps the other rows' objects and their rows don't re-render.
  private readonly _mainListTaskCache: TaskWithSubTasksCache = new Map();
  private readonly _backlogTaskCache: TaskWithSubTasksCache = new Map();

  // here because to avoid circular dependencies
  // should be treated as private
  _isAllDataLoaded$: Observable<boolean> = this._actions$.pipe(
    ofType(allDataWasLoaded),
    mapTo(true),
    startWith(false),
    shareReplay(1),
  );

  // should be treated as private
  _afterDataLoaded$: Observable<unknown> = this._isAllDataLoaded$.pipe(
    filter((v) => v),
    shareReplay(1),
  );

  _afterDataLoadedOnce$: Observable<unknown> = this._afterDataLoaded$.pipe(first());

  // CONTEXT LEVEL
  // -------------
  activeWorkContextId$: Observable<string | null> = this._isAllDataLoaded$.pipe(
    switchMap(() => this._store$),
    select(selectActiveContextId),
    distinctUntilChanged(),
    shareReplay(1),
  );
  // activeWorkContextType$: Observable<WorkContextType> = this._store$.pipe(select(selectActiveContextType));

  activeWorkContextTypeAndId$: Observable<{
    activeId: string;
    activeType: WorkContextType;
  }> = this._isAllDataLoaded$.pipe(
    switchMap(() => this._store$.select(selectActiveContextTypeAndId)),
    // NOTE: checking for id should be enough
    distinctUntilChanged((a, b): boolean => a.activeId === b.activeId),
    shareReplay(1),
  );
  isActiveWorkContextProject$: Observable<boolean> =
    this.activeWorkContextTypeAndId$.pipe(
      map(({ activeType }) => activeType === WorkContextType.PROJECT),
      shareReplay(1),
    );

  activeWorkContextIdIfProject$: Observable<string> =
    this.activeWorkContextTypeAndId$.pipe(
      map(({ activeType, activeId }) => {
        if (activeType !== WorkContextType.PROJECT) {
          throw Error('Not in project context');
        }
        return activeId;
      }),
    );

  // for convenience...
  activeWorkContextId?: string;
  activeWorkContextType?: WorkContextType;

  activeWorkContext$: Observable<WorkContext> = this._afterDataLoadedOnce$.pipe(
    switchMap(() => this._store$.select(selectActiveWorkContext)),
    distinctUntilChanged(isSameActiveWorkContext),
    shareReplay(1),
  );

  activeWorkContextTTData$ = this.activeWorkContext$.pipe(
    switchMap((ac) => this._timeTrackingService.getWorkStartEndForWorkContext$(ac)),
    shareReplay(1),
  );

  activeWorkContextTitle$: Observable<string> = this.activeWorkContext$.pipe(
    switchMap((activeContext) => {
      if (activeContext.id === TODAY_TAG.id && activeContext.title === TODAY_TAG.title) {
        return this._translateService.stream(T.G.TODAY_TAG_TITLE);
      }
      if (
        activeContext.id === INBOX_PROJECT.id &&
        activeContext.title === INBOX_PROJECT.title
      ) {
        return this._translateService.stream(T.G.INBOX_PROJECT_TITLE);
      }

      return of(activeContext.title);
    }),
  );

  mainWorkContext$: Observable<WorkContext> = this._isAllDataLoaded$.pipe(
    concatMap(() => this._tagService.getTagById$(TODAY_TAG.id)),
    map(
      (mainWorkContext) =>
        ({
          ...mainWorkContext,
          type: WorkContextType.TAG,
          routerLink: `tag/${mainWorkContext.id}`,
          // TODO get pinned noteIds
          noteIds: [],
        }) as WorkContext,
    ),
    switchMap((mainWorkContext) =>
      mainWorkContext.id === TODAY_TAG.id && mainWorkContext.title === TODAY_TAG.title
        ? this._translateService.stream(T.G.TODAY_TAG_TITLE).pipe(
            distinctUntilChanged(),
            map((translation) => ({
              ...mainWorkContext,
              title: translation,
            })),
          )
        : of(mainWorkContext),
    ),
  );

  inboxWorkContext$: Observable<WorkContext> = this._isAllDataLoaded$.pipe(
    concatMap(() => this._store$.select(selectProjectById, { id: INBOX_PROJECT.id })),
    filter((p): p is Project => !!p),
    map(
      (inboxWorkContext) =>
        ({
          ...inboxWorkContext,
          type: WorkContextType.TAG,
          routerLink: `tag/${inboxWorkContext.id}`,
          // TODO get pinned noteIds
          noteIds: [],
        }) as WorkContext,
    ),
    switchMap((inboxWorkContext) =>
      inboxWorkContext.id === INBOX_PROJECT.id &&
      inboxWorkContext.title === INBOX_PROJECT.title
        ? this._translateService.stream(T.G.INBOX_PROJECT_TITLE).pipe(
            distinctUntilChanged(),
            map((translation) => ({
              ...inboxWorkContext,
              title: translation,
            })),
          )
        : of(inboxWorkContext),
    ),
  );

  currentTheme$: Observable<WorkContextThemeCfg> = this.activeWorkContext$.pipe(
    map(resolveContextTheme),
    distinctUntilChanged<WorkContextThemeCfg>(isShallowEqual),
  );

  advancedCfg$: Observable<WorkContextAdvancedCfg> = this.activeWorkContext$.pipe(
    map((awc) => awc.advancedCfg),
    distinctUntilChanged(distinctUntilChangedObject),
  );

  onWorkContextChange$: Observable<any> = this._actions$.pipe(
    ofType(setActiveWorkContext),
  );
  isContextChanging$: Observable<boolean> = this.onWorkContextChange$.pipe(
    switchMap(() => timer(50).pipe(mapTo(false), startWith(true))),
    startWith(false),
  );
  // The work view unmounts its content while this is true. 50 + 25 = 75ms: the
  // old context's content fades out over that (PAGE_LEAVE_TIMING), and the new
  // one mounts as it ends, so the two neither overlap nor leave a blank page.
  isContextChangingWithDelay$: Observable<boolean> = this.isContextChanging$.pipe(
    delayWhen((val) => (val ? of(undefined) : interval(25))),
  );

  // NOTES LEVEL
  // -----------
  notes$: Observable<Note[]> = this.activeWorkContext$.pipe(
    map((ac) => ac.noteIds),
    distinctUntilChanged(fastArrayCompare),
    switchMap((taskIds) => this._getNotesByIds$(taskIds)),
    shareReplay(1),
  );

  // TASK LEVEL
  // ----------
  mainListTaskIds$: Observable<string[]> = this.activeWorkContext$.pipe(
    map((ac) => ac.taskIds),
    distinctUntilChanged(fastArrayCompare),
    shareReplay(1),
  );

  backlogTaskIds$: Observable<string[]> = this.activeWorkContext$.pipe(
    map((ac) => ac.backlogTaskIds || []),
    distinctUntilChanged(fastArrayCompare),
    shareReplay(1),
  );

  mainListTasks$: Observable<TaskWithSubTasks[]> = this.mainListTaskIds$.pipe(
    // tap((taskIds: string[]) => Log.log('[WorkContext] Today task IDs:', taskIds)),
    switchMap((taskIds: string[]) =>
      this._getTasksByIds$(taskIds, this._mainListTaskCache),
    ),
    // SPAP-19: with per-task referential stability upstream, an unchanged list
    // is length + per-element === equal, so this stops needless re-emissions
    // (and the OnPush row re-renders they trigger) every time a task ticks.
    distinctUntilChanged(fastArrayCompare),
    // TODO find out why this is triggered so often
    // tap((tasks: TaskWithSubTasks[]) =>
    //   Log.log('[WorkContext] Today tasks loaded:', tasks.length, 'tasks'),
    // ),
    // map(to => to.filter(t => !!t)),
    shareReplay(1),
  );

  // Filter project tasks to show only those scheduled for today
  // TODAY_TAG is a virtual tag - membership is determined by task.dueDay, not task.tagIds
  // See: ARCHITECTURE-DECISIONS.md Decision #2
  mainListTasksInProject$: Observable<TaskWithSubTasks[]> = this.mainListTasks$.pipe(
    map((tasks) => {
      const todayStr = this._dateService.todayStr();
      return tasks
        .filter(
          (task) =>
            !!task &&
            (task.dueDay === todayStr ||
              task.subTasks?.some((subTask) => subTask.dueDay === todayStr)),
        )
        .map((task) => ({
          ...task,
          subTasks: task.subTasks.filter((subTask) => subTask.dueDay === todayStr),
        }));
    }),
  );

  undoneBacklogTaskIds$: Observable<string[] | undefined> = this._store$.select(
    selectUndoneBacklogTaskIdsForActiveContext,
  );

  backlogTasks$: Observable<TaskWithSubTasks[]> = this.backlogTaskIds$.pipe(
    switchMap((ids) => this._getTasksByIds$(ids, this._backlogTaskCache)),
    // SPAP-19: see mainListTasks$ — suppress no-op re-emissions of an
    // unchanged (element-wise identical) backlog array.
    distinctUntilChanged(fastArrayCompare),
  );

  allTasksForCurrentContext$: Observable<TaskWithSubTasks[]> = combineLatest([
    this.mainListTasks$,
    this.backlogTasks$,
  ]).pipe(map(([today, backlog]) => [...today, ...backlog]));

  // Subscribed on demand only (task pickers, start-first shortcut): the selector
  // recomputes on every time tracking tick, so it must not stay hot app-wide.
  startableTasksForActiveContext$: Observable<Task[]> = this._store$.pipe(
    select(selectStartableTasksForActiveContext),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  trackableTasksForActiveContext$: Observable<Task[]> = this._store$.pipe(
    select(selectTrackableTasksForActiveContext),
  );

  workingToday$: Observable<any> = this._globalTrackingIntervalService.todayDateStr$.pipe(
    switchMap((worklogStrDate) => this.getTimeWorkedForDay$(worklogStrDate)),
  );

  breakTimeToday$: Observable<number> =
    this._globalTrackingIntervalService.todayDateStr$.pipe(
      switchMap((day) => this.getBreakTime$(day)),
      map((breakTime) => breakTime ?? 0),
      distinctUntilChanged(),
    );

  workingTodayArchived$: Observable<number> =
    this._globalTrackingIntervalService.todayDateStr$.pipe(
      switchMap((worklogStrDate) =>
        this.getTimeWorkedForDayForTasksInArchiveYoung(worklogStrDate),
      ),
    );

  doneTodayArchived$: Observable<number> =
    this._globalTrackingIntervalService.todayDateStr$.pipe(
      switchMap(() =>
        from(this.getDoneTodayInArchive()).pipe(
          // The work view waits for this count before rendering its empty
          // state, so a failed archive read must not leave it pending forever.
          catchError((err) => {
            Log.err('[WorkContext] Failed to count archived tasks done today', err);
            return of(0);
          }),
        ),
      ),
    );

  isTodayList: boolean = false;
  isTodayList$: Observable<boolean> = this.activeWorkContextId$.pipe(
    map((id) => id === TODAY_TAG.id),
    shareReplay(1),
  );
  // Signal mirror of `isTodayList$`. The `isTodayList` boolean above is a plain
  // mutable field kept in sync via subscribe, so reading it inside a `computed()`
  // never invalidates the computed (a non-signal is not a producer, #8843). Reactive
  // consumers should read this signal instead; the boolean stays for synchronous reads.
  readonly isTodayListSignal = toSignal(this.isTodayList$, { initialValue: false });

  estimateRemainingToday$: Observable<number> = this.mainListTasks$.pipe(
    map(mapEstimateRemainingFromTasks),
    distinctUntilChanged(),
  );

  todayRemainingInProject$: Observable<number> = this.mainListTasksInProject$.pipe(
    map(mapEstimateRemainingFromTasks),
    distinctUntilChanged(),
  );

  // allNonArchiveTasks$: Observable<TaskWithSubTasks[]> = combineLatest([
  //   this.todaysTasks$,
  //   this.backlogTasks$
  // ]).pipe(
  //   map(([today, backlog]) => ([
  //     ...today,
  //     ...backlog
  //   ]))
  // );

  // Counts tasks completed today (feeds the done-sound pitch). On the Today list a
  // completion records only `doneOn` and no `dueDay`, so unscheduled done tasks are
  // not in `mainListTasks$`; count them via `doneOn` is-today across all tasks
  // instead. Other contexts keep counting the context's own done main-list tasks.
  flatDoneTodayNr$: Observable<number> = this.isTodayList$.pipe(
    switchMap((isToday) =>
      isToday
        ? // `selectAllTasks` is already flat (parents + subtasks) — no flattenTasks needed
          this._store$
            .select(selectAllTasks)
            .pipe(
              map(
                (tasks) =>
                  tasks.filter(
                    (t) =>
                      isCompletedTask(t) &&
                      t.doneOn &&
                      this._dateService.isToday(t.doneOn),
                  ).length,
              ),
            )
        : this.mainListTasks$.pipe(
            map((tasks) => flattenTasks(tasks).filter(isCompletedTask).length),
          ),
    ),
    distinctUntilChanged(), // Only emit when count actually changes
  );

  // "Later Today" membership changes when the clock passes a start time or when
  // tracking starts/stops, and neither shows up as a change of the task list —
  // so re-run the filter on the shared minute tick and on the tracked task as
  // well, or an appointment that already began stays hidden from the main list.
  undoneTasks$: Observable<TaskWithSubTasks[]> = combineLatest([
    this.mainListTasks$,
    this.isTodayList$,
    this._globalTrackingIntervalService.minuteTick$,
    this._store$.select(selectCurrentTaskId),
    this._store$.select(selectCurrentTaskNestTargetId),
  ]).pipe(
    map(([tasks, isTodayList, , currentTaskId, currentMiddleId]) =>
      (isTodayList
        ? this._filterFutureScheduledTasksForToday(tasks, currentTaskId, currentMiddleId)
        : tasks
      ).filter((task) => task && !task.isDone),
    ),
    // the tick above re-emits every minute; only pass on real changes
    distinctUntilChanged(fastArrayCompare),
  );

  // What a keyboard move can pass. An appointment in the "Later Today" panel has
  // no row in the main list, so passing it would look like nothing happened.
  undoneTaskIds$: Observable<string[]> = combineLatest([
    this._store$.select(selectUndoneTaskIdsForActiveContext),
    this.undoneTasks$,
  ]).pipe(
    map(([ids, shownTasks]) => {
      const shownIds = new Set(shownTasks.map((task) => task.id));
      return ids.filter((id) => shownIds.has(id));
    }),
  );

  isHasTasksToWorkOn$: Observable<boolean> = this.undoneTasks$.pipe(
    map(hasTasksToWorkOn),
    distinctUntilChanged(),
  );

  // Every unarchived done task, workspace-wide on Today. Finish Day and "move
  // done to archive" sweep this, so done tasks from earlier days that no longer
  // show in Today's Done list still get archived instead of piling up unseen.
  doneTasksToArchive$: Observable<TaskWithSubTasks[]> = this.isTodayList$.pipe(
    switchMap((isToday) =>
      isToday ? this._store$.select(selectAllTasksWithSubTasks) : this.mainListTasks$,
    ),
    map((tasks) => tasks.filter((task) => task && task.isDone)),
    // A time tracking tick re-emits the source with only the tracked (undone)
    // task changed; skip the sort and Today filter when no done task changed.
    distinctUntilChanged(fastArrayCompare),
    // Show completed tasks newest-first (by completion time) so the task you
    // just finished is at the top of the Done list.
    map(sortDoneTasksByDoneDate),
  );

  // On Today only done tasks due or completed today are listed: rendering every
  // unarchived done task made cold start grow ~linearly with their number.
  // Re-evaluated on day change so yesterday's tasks drop out after rollover.
  // Subtasks Today shows on their own stay listed once done (#12003).
  // Perf note: the source still maps every task in the workspace on each store
  // emission (O(all tasks)); tracking done IDs per context would avoid the scan.
  doneTasks$: Observable<TaskWithSubTasks[]> = this.isTodayList$.pipe(
    switchMap((isToday) =>
      isToday
        ? combineLatest([
            this.doneTasksToArchive$,
            this.mainListTasks$,
            this._globalTrackingIntervalService.todayDateStr$,
          ]).pipe(
            map(([tasks, todayListTasks, todayStr]) => {
              const startOfNextDayDiffMs = this._dateService.getStartOfNextDayDiffMs();
              return addDoneSubTasksListedOnToday(
                tasks.filter((task) =>
                  isDoneTaskForToday(task, todayStr, startOfNextDayDiffMs),
                ),
                todayListTasks,
              );
            }),
            distinctUntilChanged(fastArrayCompare),
          )
        : this.doneTasksToArchive$,
    ),
  );

  constructor() {
    this.isTodayList$.subscribe((v) => (this.isTodayList = v));

    this.activeWorkContextTypeAndId$.subscribe((v) => {
      this.activeWorkContextId = v.activeId;
      this.activeWorkContextType = v.activeType;
    });

    this._router.events
      .pipe(filter((event): event is NavigationStart => event instanceof NavigationStart))
      .subscribe((event) => this._markNavigationStart(event.url));

    // we need all data to be loaded before we dispatch a setActiveContext action
    this._router.events
      .pipe(
        // NOTE: when we use any other router event than NavigationEnd, the changes triggered
        // by the active context may occur before the current page component is unloaded
        filter((event) => event instanceof NavigationEnd),
        withLatestFrom(this._isAllDataLoaded$),
        concatMap(([next, isAllDataLoaded]) =>
          isAllDataLoaded
            ? of(next as NavigationEnd)
            : this._isAllDataLoaded$.pipe(
                filter((isLoaded) => isLoaded),
                take(1),
                mapTo(next as NavigationEnd),
              ),
        ),
      )
      .subscribe(({ urlAfterRedirects }: NavigationEnd) => {
        this._markNavigationEnd(urlAfterRedirects);

        const split = urlAfterRedirects.split('/');
        const id = split[2];

        // prevent issue when setActiveContext is called directly
        if (this.activeWorkContextId === id) {
          return;
        }

        if (urlAfterRedirects.match(/^\/tag\/.+/)) {
          this._setActiveContext(id, WorkContextType.TAG);
        } else if (urlAfterRedirects.match(/^\/project\/.+/)) {
          this._setActiveContext(id, WorkContextType.PROJECT);
        } else if (urlAfterRedirects.match(/timeline/)) {
          this._setActiveContext(TODAY_TAG.id, WorkContextType.TAG);
        }
      });
  }

  // TODO could be done better
  getTimeWorkedForDay$(day: string = this._dateService.todayStr()): Observable<number> {
    return this.isTodayList$.pipe(
      switchMap((isToday) =>
        isToday
          ? this.getTimeWorkedForDayForAllNonArchiveTasks$(day)
          : this.getTimeWorkedForDayTodaysTasks$(day),
      ),
    );
  }

  async getDoneTodayInArchive(): Promise<number> {
    const isToday = await this.isTodayList$.pipe(first()).toPromise();
    const { activeId, activeType } = await this.activeWorkContextTypeAndId$
      .pipe(first())
      .toPromise();
    // young should be enough for this
    const taskArchiveState = await this._taskArchiveService.loadYoung();

    const { ids, entities } = taskArchiveState;
    const tasksDoneToday: ArchiveTask[] = ids
      .map((id) => entities[id])
      .filter(
        (t) => !!t && !t.parentId && t.doneOn && this._dateService.isToday(t.doneOn),
      ) as ArchiveTask[];

    let tasksToConsider: ArchiveTask[] = [];
    if (isToday) {
      tasksToConsider = tasksDoneToday;
    } else {
      if (activeType === WorkContextType.PROJECT) {
        tasksToConsider = tasksDoneToday.filter((t) => t.projectId === activeId);
      } else {
        tasksToConsider = tasksDoneToday.filter((t) => t.tagIds.includes(activeId));
      }
    }

    return tasksToConsider.length;
  }

  async getTimeWorkedForDayForTasksInArchiveYoung(
    day: string = this._dateService.todayStr(),
  ): Promise<number> {
    const isToday = await this.isTodayList$.pipe(first()).toPromise();
    const { activeId, activeType } = await this.activeWorkContextTypeAndId$
      .pipe(first())
      .toPromise();
    // young should be enough for this
    const taskArchiveState = await this._taskArchiveService.loadYoung();

    const { ids, entities } = taskArchiveState;
    const tasksWorkedOnToday: ArchiveTask[] = ids
      .map((id) => entities[id])
      .filter((t) => t?.timeSpentOnDay?.[day]) as ArchiveTask[];

    let tasksToConsider: ArchiveTask[] = [];
    if (isToday) {
      tasksToConsider = tasksWorkedOnToday;
    } else {
      if (activeType === WorkContextType.PROJECT) {
        tasksToConsider = tasksWorkedOnToday.filter((t) => t.projectId === activeId);
      } else {
        tasksToConsider = tasksWorkedOnToday.filter((t) => t.tagIds.includes(activeId));
      }
    }

    return getTimeSpentForDay(
      // avoid double counting parent and sub tasks
      tasksToConsider.filter((task) => !task.parentId),
      day,
    );
  }

  getTimeWorkedForDayForAllNonArchiveTasks$(day: string): Observable<number> {
    return this._store$.pipe(select(selectAllTasks)).pipe(
      map((tasks) =>
        getTimeSpentForDay(
          // Guard against undefined tasks during sync, avoid double counting parent/sub tasks
          tasks.filter((task) => task && !task.parentId),
          day,
        ),
      ),
      distinctUntilChanged(),
    );
  }

  getTimeWorkedForDayTodaysTasks$(day: string): Observable<number> {
    return this.mainListTasks$.pipe(
      map((tasks) => getTimeSpentForDay(tasks, day)),
      distinctUntilChanged(),
    );
  }

  // TODO merge this stuff
  getWorkStart$(
    day: string = this._dateService.todayStr(),
  ): Observable<number | undefined> {
    return this.activeWorkContextTTData$.pipe(map((byDateMap) => byDateMap[day]?.s));
  }

  getWorkEnd$(
    day: string = this._dateService.todayStr(),
  ): Observable<number | undefined> {
    return this.activeWorkContextTTData$.pipe(map((byDateMap) => byDateMap[day]?.e));
  }

  getBreakTime$(
    day: string = this._dateService.todayStr(),
  ): Observable<number | undefined> {
    return this.activeWorkContextTTData$.pipe(map((byDateMap) => byDateMap[day]?.bt));
  }

  getBreakNr$(
    day: string = this._dateService.todayStr(),
  ): Observable<number | undefined> {
    return this.activeWorkContextTTData$.pipe(map((byDateMap) => byDateMap[day]?.b));
  }

  async load(): Promise<void> {
    // NOTE: currently route has prevalence over everything else and as there is not state apart from
    // activeContextId, and activeContextType, we don't need to load it
    // const state = await this._pfapiService.context.loadState() || initialContextState;
    // this._store$.dispatch(loadWorkContextState({state}));
  }

  updateWorklogExportSettingsForCurrentContext(data: WorklogExportSettings): void {
    this._updateAdvancedCfgForCurrentContext('worklogExportSettings', {
      ...data,
    });
  }

  updateWorkStartForActiveContext(date: string, newVal: number): void {
    if (!this.activeWorkContextId || !this.activeWorkContextType) {
      throw new Error('Invalid active work context');
    }
    this._store$.dispatch(
      updateWorkContextData({
        ctx: { id: this.activeWorkContextId, type: this.activeWorkContextType },
        date,
        updates: { s: newVal },
      }),
    );
  }

  updateWorkEndForActiveContext(date: string, newVal: number): void {
    if (!this.activeWorkContextId || !this.activeWorkContextType) {
      throw new Error('Invalid active work context');
    }
    this._store$.dispatch(
      updateWorkContextData({
        ctx: { id: this.activeWorkContextId, type: this.activeWorkContextType },
        date,
        updates: { e: newVal },
      }),
    );
  }

  async addToBreakTimeForActiveContext(
    date: string = this._dateService.todayStr(),
    valToAdd: number,
  ): Promise<void> {
    if (!this.activeWorkContextId || !this.activeWorkContextType) {
      throw new Error('Invalid active work context');
    }
    const ctx = { id: this.activeWorkContextId, type: this.activeWorkContextType };
    // Not from activeWorkContextTTData$: it repeats old totals while an archive is
    // read again, and these totals are saved and synced.
    const { b = 0, bt = 0 } =
      (await this._timeTrackingService.getWorkStartEndForWorkContext(ctx))[date] ?? {};

    this._store$.dispatch(
      updateWorkContextData({
        ctx,
        date,
        updates: { b: b + 1, bt: bt + valToAdd },
      }),
    );
  }

  async updateBreakNrForActiveContext(
    date: string = this._dateService.todayStr(),
    nrBreaks: number,
  ): Promise<void> {
    if (!this.activeWorkContextId || !this.activeWorkContextType) {
      throw new Error('Invalid active work context');
    }

    this._store$.dispatch(
      updateWorkContextData({
        ctx: { id: this.activeWorkContextId, type: this.activeWorkContextType },
        date,
        updates: { b: nrBreaks },
      }),
    );
  }

  async updateBreakTimeForActiveContext(
    date: string = this._dateService.todayStr(),
    breakTime: number,
  ): Promise<void> {
    if (!this.activeWorkContextId || !this.activeWorkContextType) {
      throw new Error('Invalid active work context');
    }

    this._store$.dispatch(
      updateWorkContextData({
        ctx: { id: this.activeWorkContextId, type: this.activeWorkContextType },
        date,
        updates: { bt: breakTime },
      }),
    );
  }

  private _updateAdvancedCfgForCurrentContext(
    sectionKey: WorkContextAdvancedCfgKey,
    data: unknown,
  ): void {
    if (this.activeWorkContextType === WorkContextType.PROJECT) {
      this._store$.dispatch(
        updateProjectAdvancedCfg({
          projectId: this.activeWorkContextId as string,
          sectionKey,
          data,
        }),
      );
    } else if (this.activeWorkContextType === WorkContextType.TAG) {
      this._store$.dispatch(
        updateAdvancedConfigForTag({
          tagId: this.activeWorkContextId as string,
          sectionKey,
          data,
        }),
      );
    }
  }

  // we don't want a circular dependency that's why we do it here...
  private _getTasksByIds$(
    ids: string[],
    cache: TaskWithSubTasksCache,
  ): Observable<TaskWithSubTasks[]> {
    if (!Array.isArray(ids)) {
      Log.log({ ids });
      throw new Error('Invalid param provided for getByIds$ :(');
    }
    // SPAP-19: mint a fresh per-id-set factory selector (called inside the
    // switchMap at each call site) so each subscription owns its own memo. The
    // per-task referential-stability cache belongs to the calling list stream.
    return this._store$.select(selectTasksWithSubTasksByIdsFactory(ids, cache));
  }

  /**
   * Hides what the "Later Today" panel shows, so an upcoming appointment is not
   * listed twice. The tracked task is never hidden: working on it makes it
   * current, so it belongs in the main list even if it starts later. The same
   * goes for the parent of a tracked subtask and the middle task of a tracked
   * sub-subtask, as the panel drops them as well.
   */
  private _filterFutureScheduledTasksForToday(
    tasks: TaskWithSubTasks[],
    currentTaskId: string | null,
    currentMiddleId: string | null,
  ): TaskWithSubTasks[] {
    if (!tasks) {
      return [];
    }

    const now = Date.now();
    const endOfTodayTime = getEndOfTodayTime(
      this._dateService.todayStr(),
      this._dateService.getStartOfNextDayDiffMs(),
    );

    const isTracked = (task: TaskWithSubTasks): boolean =>
      !!currentTaskId &&
      (task.id === currentTaskId ||
        task.id === currentMiddleId ||
        task.subTaskIds.includes(currentTaskId));

    return tasks.filter(
      (task) =>
        !!task &&
        (isTracked(task) || !isInLaterTodayWindow(task.dueWithTime, now, endOfTodayTime)),
    );
  }

  // we don't want a circular dependency that's why we do it here...
  private _getNotesByIds$(ids: string[]): Observable<Note[]> {
    if (!Array.isArray(ids)) {
      Log.log({ ids });
      throw new Error('Invalid param provided for getByIds$ :(');
    }
    return this._store$.select(selectNotesById, { ids });
  }

  // NOTE: NEVER call this from some place other than the route change stuff
  private _setActiveContext(activeId: string, activeType: WorkContextType): void {
    this._store$.dispatch(setActiveWorkContext({ activeId, activeType }));
  }

  private _markNavigationStart(url: string): void {
    if (!this._isPerformanceApiAvailable() || !this._shouldTrackNavigation(url)) {
      return;
    }

    this._pendingNavigationUrl = url;
    performance.mark(this._navigationStartMark);
  }

  private _markNavigationEnd(url: string): void {
    if (
      !this._isPerformanceApiAvailable() ||
      !this._pendingNavigationUrl ||
      !this._shouldTrackNavigation(url)
    ) {
      return;
    }

    performance.mark(this._navigationEndMark);
    try {
      performance.measure(
        this._navigationMeasureName,
        this._navigationStartMark,
        this._navigationEndMark,
      );
    } catch {
      // ignore measure errors (e.g. start mark missing)
    } finally {
      this._clearNavigationMarks();
      this._pendingNavigationUrl = null;
    }
  }

  private _clearNavigationMarks(): void {
    if (!this._isPerformanceApiAvailable()) {
      return;
    }
    try {
      performance.clearMarks(this._navigationStartMark);
      performance.clearMarks(this._navigationEndMark);
      performance.clearMeasures(this._navigationMeasureName);
    } catch {
      // ignore cleanup errors
    }
  }

  private _shouldTrackNavigation(url: string): boolean {
    return /(tag|project)\/.+\/tasks/.test(url);
  }

  private _isPerformanceApiAvailable(): boolean {
    return (
      typeof performance !== 'undefined' &&
      typeof performance.mark === 'function' &&
      typeof performance.measure === 'function' &&
      typeof performance.clearMarks === 'function' &&
      typeof performance.clearMeasures === 'function'
    );
  }
}
