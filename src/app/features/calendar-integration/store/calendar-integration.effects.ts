import { Injectable, inject } from '@angular/core';
import { createEffect, ofType } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import {
  catchError,
  distinctUntilChanged,
  filter,
  first,
  map,
  skip,
  switchMap,
  tap,
} from 'rxjs/operators';
import { BehaviorSubject, EMPTY, forkJoin, merge, Observable, of, timer } from 'rxjs';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { BannerService } from '../../../core/banner/banner.service';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { CalendarIntegrationEvent } from '../calendar-integration.model';
import { isCalenderEventDue } from '../is-calender-event-due';
import { CalendarIntegrationService } from '../calendar-integration.service';
import { BannerId } from '../../../core/banner/banner.model';
import {
  selectTaskByIssueId,
  selectTaskFeatureState,
} from '../../tasks/store/task.selectors';
import { NavigateToTaskService } from '../../../core-ui/navigate-to-task/navigate-to-task.service';
import { T } from '../../../t.const';
import { isValidUrl } from '../../../util/is-valid-url';
import { getPluralKey } from '../../../util/get-plural-key';
import { distinctUntilChangedObject } from '../../../util/distinct-until-changed-object';
import { selectCalendarProviders } from '../../issue/store/issue-provider.selectors';
import { IssueProviderCalendar, IssueProviderKey } from '../../issue/issue.model';
import { IssueService } from '../../issue/issue.service';
import { DateService } from '../../../core/date/date.service';
import { TaskArchiveOrchestratorService } from '../../tasks/task-archive-orchestrator.service';
import { Task } from '../../tasks/task.model';
import { TranslateService, TranslateStore } from '@ngx-translate/core';
import { Log } from '../../../core/log';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import {
  getCalendarEventIdCandidates,
  matchesAnyCalendarEventId,
  shareCalendarEventId,
} from '../get-calendar-event-id-candidates';
import { getEffectiveCheckInterval } from '../../issue/providers/calendar/calendar.const';
import { passesCalendarEventRegexFilter } from '../calendar-event-regex-filter';
import { IS_ONLINE$ } from '../../../util/is-online.token';
import { pollWhileOnline } from '../../../util/poll-while-online';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import {
  getCalendarAutoImportDismissals,
  TaskSharedActions,
} from '../../../root-store/meta/task-shared.actions';

const CHECK_TO_SHOW_INTERVAL = 60 * 1000;

@Injectable()
export class CalendarIntegrationEffects {
  private _actions$ = inject(LOCAL_ACTIONS);
  private _store = inject(Store);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private _bannerService = inject(BannerService);
  private _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private _datePipe = inject(LocaleDatePipe);
  private _calendarIntegrationService = inject(CalendarIntegrationService);
  private _navigateToTaskService = inject(NavigateToTaskService);
  private _issueService = inject(IssueService);
  private _dateService = inject(DateService);
  private _translateService = inject(TranslateService);
  private _translateStore = inject(TranslateStore);
  private _syncTriggerService = inject(SyncTriggerService);
  private _hydrationStateService = inject(HydrationStateService);
  private _isOnline$ = inject(IS_ONLINE$);
  private _taskState = this._store.selectSignal(selectTaskFeatureState);

  /**
   * Poll external calendar providers for events and auto-import them as tasks.
   *
   * The auto-import branch is gated on `isInitialSyncDoneSync() &&
   * !isInSyncWindow()` — the same predicate as `skipDuringSyncWindow()`
   * (see `src/app/util/skip-during-sync-window.operator.ts`). We hand-roll
   * it here rather than using the operator because:
   *   1. The operator filters emissions on a stream; this effect runs its
   *      side effects inside `tap(async () => …)`, not on an emission.
   *   2. The banner-display branch (further down in the same tap) must
   *      keep firing during sync, so the gate cannot be lifted to the
   *      outer pipe.
   * Refactoring the tap into `exhaustMap(...) → skipDuringSyncWindow() →
   * tap(import)` would let the operator be reused; left as a follow-up.
   *
   * Why the gate matters: calendar task IDs are deterministic across devices
   * (see `generateCalendarTaskId`), so a pre-first-sync import on a second
   * client emits a CRT op on the same entity id as the remote one →
   * conflict. Discussion #7677.
   */
  pollChanges$ = createEffect(
    () =>
      this._globalTrackingIntervalService.todayDateStr$.pipe(
        switchMap(() => this._store.select(selectCalendarProviders)),
        map((calProviders) => {
          return calProviders.filter(
            (calProvider) =>
              calProvider.isEnabled &&
              calProvider.icalUrl &&
              isValidUrl(calProvider.icalUrl),
          );
        }),
        distinctUntilChanged(distinctUntilChangedObject),
        switchMap((activatedProviders) => {
          if (!activatedProviders.length) {
            return EMPTY;
          }

          return forkJoin(
            activatedProviders.map((calProvider) =>
              this._getTodayEvents$(calProvider).pipe(
                switchMap(({ events: allEventsToday, isFromCache }) =>
                  timer(0, CHECK_TO_SHOW_INTERVAL).pipe(
                    tap(async () => {
                      // Read on every check: banners come due as the day goes on.
                      const now = Date.now();
                      const isAutoImportAllowed =
                        // Cached events may be stale (deleted or moved remotely);
                        // only show banners for them, never create tasks.
                        !isFromCache &&
                        calProvider.isAutoImportForCurrentDay &&
                        this._syncTriggerService.isInitialSyncDoneSync() &&
                        !this._hydrationStateService.isInSyncWindow();
                      let allIssueIdsForProvider: string[] | undefined;
                      const getAllIssueIdsForProvider = async (): Promise<string[]> => {
                        if (!allIssueIdsForProvider) {
                          allIssueIdsForProvider =
                            await this._taskArchiveOrchestrator.getAllIssueIdsForProviderEverywhere(
                              calProvider.id,
                            );
                        }
                        return allIssueIdsForProvider;
                      };

                      if (isAutoImportAllowed) {
                        const allIssueIds = await getAllIssueIdsForProvider();
                        // Re-check after the IDB read: a sync window can open
                        // during the await (e.g. tab resume → openSyncWindow()),
                        // and importing now would still emit a duplicate CRT op.
                        if (!this._hydrationStateService.isInSyncWindow()) {
                          const dismissedIdsByProvider =
                            this._taskState()
                              .dismissedCalendarAutoImportEventIdsByProvider;
                          const dismissedEventIds = new Set(
                            dismissedIdsByProvider?.[calProvider.id] ?? [],
                          );
                          allEventsToday.forEach((calEv) => {
                            if (
                              passesCalendarEventRegexFilter(
                                calEv,
                                calProvider.filterIncludeRegex,
                                calProvider.filterExcludeRegex,
                              ) &&
                              this._dateService.isToday(calEv.start) &&
                              !matchesAnyCalendarEventId(calEv, allIssueIds) &&
                              !getCalendarEventIdCandidates(calEv).some((id) =>
                                dismissedEventIds.has(id),
                              )
                            ) {
                              this._issueService.addTaskFromIssue({
                                issueProviderKey:
                                  (calEv.issueProviderKey as IssueProviderKey) || 'ICAL',
                                issueProviderId: calProvider.id,
                                issueDataReduced: calEv,
                                // from this context we should always add to the default project rather than current context
                                isForceDefaultProject: true,
                                // Automatic auto-import fires regardless of what
                                // the user is viewing; don't stamp the incidentally
                                // active tag onto the event task (#8673).
                                isAutoImport: true,
                              });
                            }
                          });
                        }
                      }

                      const dueEventsToShowBannerFor = allEventsToday.filter(
                        (calEv) =>
                          passesCalendarEventRegexFilter(
                            calEv,
                            calProvider.filterIncludeRegex,
                            calProvider.filterExcludeRegex,
                          ) &&
                          isCalenderEventDue(
                            calEv,
                            calProvider,
                            this._calendarIntegrationService.skippedEventIds$.getValue(),
                            now,
                          ) &&
                          !calEv.isReferenceCalendar,
                      );
                      const eventsToShowBannerFor: CalendarIntegrationEvent[] = [];
                      const archivedLinkedEvents: CalendarIntegrationEvent[] = [];
                      if (dueEventsToShowBannerFor.length) {
                        const isLinkedToArchivedTask =
                          await this._getIsLinkedToArchivedTask(
                            calProvider,
                            dueEventsToShowBannerFor,
                          );
                        for (const calEv of dueEventsToShowBannerFor) {
                          if (isLinkedToArchivedTask(calEv)) {
                            archivedLinkedEvents.push(calEv);
                          } else {
                            eventsToShowBannerFor.push(calEv);
                          }
                        }
                      }
                      this._removeArchivedLinkedBanners(archivedLinkedEvents);
                      eventsToShowBannerFor.forEach((calEv) => {
                        this._addEvToShow(calEv, calProvider);
                      });
                      // this._showBanner(calEv, calProvider),
                    }),
                  ),
                ),
              ),
            ),
          );
        }),
      ),
    { dispatch: false },
  );

  /**
   * Today's events of one provider, re-fetched every check interval while online.
   * Offline ticks keep the last result; when the feed can't be reached at all
   * (offline at start or a failed request) the cached events stand in so due
   * event banners still show.
   */
  private _getTodayEvents$(
    calProvider: IssueProviderCalendar,
  ): Observable<{ events: CalendarIntegrationEvent[]; isFromCache: boolean }> {
    const fromCache = (): {
      events: CalendarIntegrationEvent[];
      isFromCache: boolean;
    } => ({
      events: this._calendarIntegrationService.getCachedEvents(calProvider.id),
      isFromCache: true,
    });
    return merge(
      this._isOnline$.pipe(
        first(),
        filter((isOnline) => !isOnline),
        map(fromCache),
      ),
      pollWhileOnline(this._isOnline$, [
        timer(0, getEffectiveCheckInterval(calProvider)),
      ]).pipe(
        switchMap(() =>
          this._calendarIntegrationService
            .requestEvents$(calProvider, undefined, undefined, true)
            .pipe(
              map((events) => ({ events, isFromCache: false })),
              catchError(() => of(fromCache())),
            ),
        ),
      ),
    );
  }

  /**
   * Adding an event as a task skips it for the day. Once that task is deleted the
   * skip is all that still hides the event, so lift it.
   */
  unskipEventsOfDeletedTasks$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(TaskSharedActions.deleteTask, TaskSharedActions.deleteTasks),
        tap((action) => {
          const tasks =
            action.type === TaskSharedActions.deleteTask.type
              ? [action.task, ...(action.task.subTasks ?? [])]
              : (action.tasks ?? []);
          this._calendarIntegrationService.unskipCalendarEvents(
            getCalendarAutoImportDismissals(tasks).map(({ issueId }) => issueId),
          );
        }),
      ),
    { dispatch: false },
  );

  /**
   * A restore (undo, Recently Deleted, History, REST API, issue search) puts the
   * task back, so skip its event again. The due-event banner only checks the
   * skip list, and a restored task would otherwise show it.
   */
  skipEventsOfRestoredTasks$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(TaskSharedActions.restoreDeletedTask, TaskSharedActions.restoreTask),
        tap((action) => {
          const tasks =
            action.type === TaskSharedActions.restoreTask.type
              ? [action.task, ...action.subTasks]
              : [action.task, ...(action.task.subTasks ?? [])];
          this._calendarIntegrationService.skipCalendarEvents(
            getCalendarAutoImportDismissals(tasks).map(({ issueId }) => issueId),
          );
        }),
      ),
    { dispatch: false },
  );

  private _currentlyShownBanners$ = new BehaviorSubject<
    { id: string; calEv: CalendarIntegrationEvent; calProvider: IssueProviderCalendar }[]
  >([]);
  showBanner = createEffect(
    () => this._currentlyShownBanners$.pipe(tap((v) => this._showOrHideBanner(v))),
    {
      dispatch: false,
    },
  );

  reconcileBannersOnProviderChange = createEffect(
    () =>
      this._store.select(selectCalendarProviders).pipe(
        skip(1),
        tap((providers) => {
          const providerMap = new Map(providers.map((p) => [p.id, p]));
          const current = this._currentlyShownBanners$.getValue();
          const filtered = current.filter(({ calEv, calProvider }) => {
            const cfg = providerMap.get(calProvider.id);
            if (!cfg) return false;
            return passesCalendarEventRegexFilter(
              calEv,
              cfg.filterIncludeRegex,
              cfg.filterExcludeRegex,
            );
          });
          if (filtered.length !== current.length) {
            this._currentlyShownBanners$.next(filtered);
          }
        }),
      ),
    { dispatch: false },
  );

  private _addEvToShow(
    calEv: CalendarIntegrationEvent,
    calProvider: IssueProviderCalendar,
  ): void {
    const curVal = this._currentlyShownBanners$.getValue();
    Log.log('addEvToShow', { shownCount: curVal.length, calEvId: calEv.id });
    if (curVal.some((val) => shareCalendarEventId(val.calEv, calEv))) {
      return;
    }

    const newBanners = [...curVal, { id: calEv.id, calEv, calProvider }];
    newBanners.sort((a, b) => a.calEv.start - b.calEv.start);
    Log.log('UDATE _currentlyShownBanners$');

    this._currentlyShownBanners$.next(newBanners);
  }

  private _skipEv(calEv: CalendarIntegrationEvent): void {
    this._calendarIntegrationService.skipCalendarEvent(calEv);
    this._currentlyShownBanners$.next(
      this._currentlyShownBanners$
        .getValue()
        .filter((v) => !shareCalendarEventId(v.calEv, calEv)),
    );
  }

  private async _showOrHideBanner(
    allEvsToShow: {
      id: string;
      calEv: CalendarIntegrationEvent;
      calProvider: IssueProviderCalendar;
    }[],
  ): Promise<void> {
    const firstEntry = allEvsToShow[0];
    if (!firstEntry) {
      this._bannerService.dismiss(BannerId.CalendarEvent);
      return;
    }
    const { calEv, calProvider } = firstEntry;
    const taskForEvent = await this._store
      .select(selectTaskByIssueId, {
        issueId: calEv.id,
        issueIdCandidates: getCalendarEventIdCandidates(calEv),
      })
      .pipe(first())
      .toPromise();

    const start = this._datePipe.transform(calEv.start, 'shortTime') as string;
    const isInPast = calEv.start < Date.now();

    const nrOfAllBanners = allEvsToShow.length;
    Log.log({ taskForEventId: taskForEvent?.id, bannerCount: nrOfAllBanners });

    this._bannerService.open({
      id: BannerId.CalendarEvent,
      ico: calProvider.icon || 'event',
      msg:
        nrOfAllBanners === 1
          ? isInPast
            ? T.F.CALENDARS.BANNER.TXT_PAST
            : T.F.CALENDARS.BANNER.TXT
          : getPluralKey(
              this._translateService,
              this._translateStore,
              nrOfAllBanners - 1,
              isInPast
                ? 'F.CALENDARS.BANNER.TXT_PAST_MULTIPLE'
                : 'F.CALENDARS.BANNER.TXT_MULTIPLE',
            ),
      translateParams: {
        title: calEv.title,
        start,
        nrOfOtherBanners: nrOfAllBanners - 1,
      },
      action: {
        label: T.G.DISMISS,
        fn: () => {
          this._skipEv(calEv);
        },
      },
      action2: taskForEvent
        ? {
            label: T.F.CALENDARS.BANNER.SHOW_TASK,
            fn: () => {
              this._skipEv(calEv);
              this._navigateToTaskService.navigate(taskForEvent.id);
            },
          }
        : {
            label: T.F.CALENDARS.BANNER.ADD_AS_TASK,
            fn: () => {
              this._skipEv(calEv);
              this._issueService.addTaskFromIssue({
                issueProviderKey: (calEv.issueProviderKey as IssueProviderKey) || 'ICAL',
                issueProviderId: calProvider.id,
                issueDataReduced: calEv,
                // from the banner we should always add to the default project rather than current context
                isForceDefaultProject: true,
              });
            },
          },
    });
  }

  /**
   * Whether an event's task was archived, as in checkForTaskWithIssueEverywhere
   * per event id: the first id with a task decides, and an active task wins.
   * Reads the archive at most once for all due events of a check, and only
   * when the first id of one of them has no active task.
   */
  private async _getIsLinkedToArchivedTask(
    calProvider: IssueProviderCalendar,
    dueEvents: CalendarIntegrationEvent[],
  ): Promise<(calEv: CalendarIntegrationEvent) => boolean> {
    const { ids, entities } = this._taskState();
    const activeTasks = (ids as string[]).map((id) => entities[id]);
    // issue type → issue ids of this provider's tasks
    const indexIssueIds = (
      tasks: (Task | undefined)[],
    ): Map<IssueProviderKey | undefined, Set<string | undefined>> => {
      const byType = new Map<IssueProviderKey | undefined, Set<string | undefined>>();
      for (const task of tasks) {
        if (task?.issueProviderId !== calProvider.id) {
          continue;
        }
        const issueIds = byType.get(task.issueType) ?? new Set<string | undefined>();
        issueIds.add(task.issueId);
        byType.set(task.issueType, issueIds);
      }
      return byType;
    };
    const getIssueType = (calEv: CalendarIntegrationEvent): IssueProviderKey =>
      (calEv.issueProviderKey as IssueProviderKey) || 'ICAL';
    const activeIssueIds = indexIssueIds(activeTasks);
    const isArchiveNeeded = dueEvents.some(
      (calEv) => !activeIssueIds.get(getIssueType(calEv))?.has(calEv.id),
    );
    const archivedIssueIds = isArchiveNeeded
      ? indexIssueIds(await this._taskArchiveOrchestrator.getArchivedTasks())
      : new Map<IssueProviderKey | undefined, Set<string | undefined>>();

    return (calEv) => {
      const issueProviderKey = getIssueType(calEv);
      for (const issueId of new Set([calEv.id, ...getCalendarEventIdCandidates(calEv)])) {
        if (activeIssueIds.get(issueProviderKey)?.has(issueId)) {
          return false;
        }
        if (archivedIssueIds.get(issueProviderKey)?.has(issueId)) {
          return true;
        }
      }
      return false;
    };
  }

  private _removeArchivedLinkedBanners(
    archivedLinkedEvents: CalendarIntegrationEvent[],
  ): void {
    if (!archivedLinkedEvents.length) {
      return;
    }

    const nextBanners = this._currentlyShownBanners$
      .getValue()
      .filter(
        ({ calEv }) =>
          !archivedLinkedEvents.some((archivedLinkedEvent) =>
            shareCalendarEventId(calEv, archivedLinkedEvent),
          ),
      );
    this._currentlyShownBanners$.next(nextBanners);
  }
}
