import { Injectable, inject } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { createEffect, ofType } from '@ngrx/effects';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { combineLatest, EMPTY, from, merge, Observable, of, timer } from 'rxjs';
import { catchError, concatMap, filter, first, map, switchMap } from 'rxjs/operators';
import { IssueService } from '../issue.service';
import { Task, TaskWithSubTasks } from '../../tasks/task.model';
import { WorkContextService } from '../../work-context/work-context.service';
import { setActiveWorkContext } from '../../work-context/store/work-context.actions';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { Store } from '@ngrx/store';
import { IssueProvider, IssueProviderPluginType } from '../issue.model';
import { IssueProviderActions } from './issue-provider.actions';
import { selectEnabledIssueProviders } from './issue-provider.selectors';
import { DELAY_BEFORE_ISSUE_POLLING, ICAL_TYPE } from '../issue.const';
import { isPluginIssueProvider } from '../issue.model';
import {
  selectAllCalendarIssueTasks,
  selectAllTasks,
} from '../../tasks/store/task.selectors';
import { IssueLog } from '../../../core/log';
import { getRefreshOnLook$ } from './refresh-on-look';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { IS_ONLINE$ } from '../../../util/is-online.token';
import { isLocalProvider } from './is-local-provider';
import { pollWhileOnline } from '../../../util/poll-while-online';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { getSyncDirectionMapping } from '../../../plugins/issue-provider/plugin-sync-direction.util';

// A calendar refresh covers its tasks in every project and downloads and
// parses the whole feed, so restarting it on each context switch only
// repeats that work.
const isPolledAlways = (provider: IssueProvider): boolean =>
  provider.pollingMode === 'always' || provider.issueProviderKey === ICAL_TYPE;

@Injectable()
export class PollIssueUpdatesEffects {
  private _store = inject(Store);
  private _actions$ = inject(LOCAL_ACTIONS);
  private readonly _issueService = inject(IssueService);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _syncTriggerService = inject(SyncTriggerService);
  private readonly _isOnline$ = inject(IS_ONLINE$);
  private readonly _pluginRegistry = inject(PluginIssueProviderRegistryService);

  pollIssueTaskUpdatesActions$: Observable<unknown> = this._actions$.pipe(
    ofType(setActiveWorkContext, loadAllData),
  );

  /**
   * Polls issue updates for providers scoped to the current work context.
   * Restarts on context, data load or provider configuration changes.
   * Calendars are polled by pollIssueChangesAlways$.
   */
  pollIssueChangesForCurrentContext$: Observable<unknown> = createEffect(
    () =>
      this.pollIssueTaskUpdatesActions$.pipe(
        switchMap(() =>
          // Plugin providers report a poll interval of 0 until they register,
          // so re-evaluate on registration changes too (#10112).
          combineLatest([
            this._store.select(selectEnabledIssueProviders),
            this._pluginRegistry.registrationChanges$,
          ]),
        ),
        switchMap(([enabledProviders]) => {
          const providers = enabledProviders.filter(
            (provider) =>
              provider.isAutoPoll &&
              !isPolledAlways(provider) &&
              this._issueService.getPollInterval(provider.issueProviderKey, provider) > 0,
          );

          if (providers.length === 0) {
            return EMPTY;
          }

          return merge(
            ...providers.map((provider) => this._createUpdatePollTimer(provider)),
          );
        }),
      ),
    { dispatch: false },
  );

  /**
   * Polls issue updates for providers with pollingMode 'always', and for
   * calendars.
   * Starts once, after the initial sync and the initial data load, and runs
   * continuously, reacting only to provider configuration and registration
   * changes -- not to context switches. A session may never switch context or
   * load data locally (a boot that replays the op log while staying on Today),
   * so it must not wait for those actions.
   */
  pollIssueChangesAlways$: Observable<unknown> = createEffect(
    () =>
      this._syncTriggerService.afterInitialSyncDoneStrict$.pipe(
        switchMap(() =>
          combineLatest([
            this._store.select(selectEnabledIssueProviders),
            this._pluginRegistry.registrationChanges$,
          ]).pipe(
            switchMap(([enabledProviders]) => {
              const alwaysProviders = enabledProviders.filter(
                (provider) =>
                  provider.isAutoPoll &&
                  isPolledAlways(provider) &&
                  this._issueService.getPollInterval(
                    provider.issueProviderKey,
                    provider,
                  ) > 0,
              );

              if (alwaysProviders.length === 0) {
                return EMPTY;
              }

              return merge(
                ...alwaysProviders.map((provider) =>
                  this._createUpdatePollTimer(provider),
                ),
              );
            }),
          ),
        ),
      ),
    { dispatch: false },
  );

  /**
   * When a plugin issue provider's settings are saved with a pulling `tagIds`
   * direction, immediately refresh linked tasks that have no baseline for that
   * tag field yet so tags backfill even if `isAutoPoll` is off or the tasks are
   * outside the active work context (#12205).
   */
  backfillTagsOnPullEnabled$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(IssueProviderActions.updateIssueProvider),
        filter((action) => 'pluginConfig' in (action.issueProvider.changes ?? {})),
        concatMap((action) => {
          const providerId = String(action.issueProvider.id);
          return this._store.select(selectEnabledIssueProviders).pipe(
            first(),
            map((providers) => providers.find((p) => p.id === providerId)),
            concatMap((provider) => {
              if (!provider) {
                return EMPTY;
              }
              const registered = this._pluginRegistry.getProvider(
                provider.issueProviderKey,
              );
              const fieldMappings = registered?.definition.fieldMappings;
              if (!fieldMappings?.length) {
                return EMPTY;
              }
              const pluginCfg = provider as IssueProviderPluginType;
              const twoWaySync =
                (pluginCfg.pluginConfig?.['twoWaySync'] as Record<string, string>) ?? {};
              const pullTagIssueFields = fieldMappings
                .filter((mapping) => {
                  if (mapping.taskField !== 'tagIds') {
                    return false;
                  }
                  const directionMapping = getSyncDirectionMapping(
                    mapping,
                    fieldMappings,
                  );
                  const dir =
                    twoWaySync[directionMapping.taskField] ??
                    directionMapping.defaultDirection;
                  return dir === 'pullOnly' || dir === 'both';
                })
                .map((mapping) => mapping.issueField);

              if (pullTagIssueFields.length === 0) {
                return EMPTY;
              }

              return (isLocalProvider(provider) ? of(true) : this._isOnline$).pipe(
                first(),
                filter((isOnline) => isOnline),
                concatMap(() =>
                  this._store.select(selectAllTasks).pipe(
                    first(),
                    map((tasks: Task[]) =>
                      tasks.filter((task) => {
                        if (task.issueProviderId !== provider.id || !task.issueId) {
                          return false;
                        }
                        const lastSyncedValues = task.issueLastSyncedValues ?? {};
                        return pullTagIssueFields.some(
                          (issueField) =>
                            !Object.prototype.hasOwnProperty.call(
                              lastSyncedValues,
                              issueField,
                            ),
                        );
                      }),
                    ),
                    concatMap((tasksToBackfill) => {
                      if (tasksToBackfill.length === 0) {
                        return EMPTY;
                      }
                      return from(
                        this._issueService.refreshIssueTasks(tasksToBackfill, provider),
                      ).pipe(
                        catchError((err) => {
                          IssueLog.error(
                            'Error backfilling issue tags for ' + provider.id,
                            err instanceof HttpErrorResponse
                              ? { status: err.status }
                              : err,
                          );
                          return EMPTY;
                        }),
                      );
                    }),
                  ),
                ),
              );
            }),
          );
        }),
      ),
    { dispatch: false },
  );

  private _createUpdatePollTimer(provider: IssueProvider): Observable<unknown> {
    return pollWhileOnline(
      isLocalProvider(provider) ? of(true) : this._isOnline$,
      [
        timer(
          DELAY_BEFORE_ISSUE_POLLING,
          this._issueService.getPollInterval(provider.issueProviderKey, provider),
        ),
        getRefreshOnLook$(provider),
      ],
      // Same head start as at boot: the sync that reconnecting starts lands first.
      DELAY_BEFORE_ISSUE_POLLING,
    ).pipe(
      switchMap(() => this._getTasksForProvider(provider)),
      switchMap((issueTasks: Task[]) => {
        if (issueTasks.length === 0) {
          return EMPTY;
        }
        return from(this._issueService.refreshIssueTasks(issueTasks, provider)).pipe(
          catchError((err) => {
            // The error response carries the provider's URL: log its status only.
            IssueLog.error(
              'Error polling issue updates for ' + provider.id,
              err instanceof HttpErrorResponse ? { status: err.status } : err,
            );
            return EMPTY;
          }),
        );
      }),
    );
  }

  /**
   * Gets tasks to refresh for a provider.
   * For calendar (ICAL) providers or providers with pollingMode 'always',
   * returns ALL matching tasks across all projects.
   * For other providers, returns only tasks in the current work context.
   */
  private _getTasksForProvider(provider: IssueProvider): Observable<Task[]> {
    if (
      provider.issueProviderKey === ICAL_TYPE ||
      isPluginIssueProvider(provider.issueProviderKey)
    ) {
      // For calendar/plugin providers, poll ALL calendar tasks across all projects
      return this._store.select(selectAllCalendarIssueTasks).pipe(
        first(),
        map((tasks) =>
          tasks.filter((task) => task.issueProviderId === provider.id && !!task.issueId),
        ),
      );
    }

    if (provider.pollingMode === 'always') {
      // Poll ALL tasks for this provider across all projects
      return this._store.select(selectAllTasks).pipe(
        first(),
        map((tasks: Task[]) =>
          tasks.filter((task) => task.issueProviderId === provider.id && !!task.issueId),
        ),
      );
    }

    // For other providers, only poll tasks in the current context
    return this._workContextService.allTasksForCurrentContext$.pipe(
      first(),
      map((tasks: TaskWithSubTasks[]) =>
        tasks.filter((task) => task.issueProviderId === provider.id && !!task.issueId),
      ),
    );
  }
}
