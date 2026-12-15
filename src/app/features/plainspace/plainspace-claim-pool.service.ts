import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import {
  EMPTY,
  Observable,
  Subject,
  firstValueFrom,
  forkJoin,
  interval,
  merge,
  of,
} from 'rxjs';
import {
  catchError,
  distinctUntilChanged,
  filter,
  map,
  scan,
  startWith,
  switchMap,
  tap,
} from 'rxjs/operators';
import { selectEnabledIssueProviders } from '../issue/store/issue-provider.selectors';
import { IssueProvider, IssueProviderPlainspace } from '../issue/issue.model';
import {
  PlainspaceApiService,
  PlainspaceMember,
} from '../issue/providers/plainspace/plainspace-api.service';
import { PlainspaceHandoffService } from '../issue/providers/plainspace/plainspace-handoff.service';
import { PlainspaceIssue } from '../issue/providers/plainspace/plainspace-issue.model';
import { PlainspaceCfg } from '../issue/providers/plainspace/plainspace.model';
import { PLAINSPACE_POLL_INTERVAL } from '../issue/providers/plainspace/plainspace.const';
import { IssueService } from '../issue/issue.service';
import { IssueSyncStateService } from '../issue/two-way-sync/issue-sync-state.service';
import { selectAllTasks } from '../tasks/store/task.selectors';
import { Task } from '../tasks/task.model';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { IS_ONLINE$ } from '../../util/is-online.token';
import { pollWhileOnline } from '../../util/poll-while-online';
import {
  PlainspaceSharedTask,
  PlainspaceTeamTaskEdit,
  PlainspaceTeamOverview,
} from './plainspace-shared-task.model';

interface OverviewRefresh {
  provider: IssueProviderPlainspace;
  claimedTaskId?: string;
}

interface AssignmentChange {
  taskId: string;
  isMine: boolean;
}

type OverviewRead = PlainspaceTeamOverview & { retainOwnership?: boolean };

const isSameSpaceAccount = (a: PlainspaceCfg, b: PlainspaceCfg): boolean =>
  a.host === b.host && a.spaceId === b.spaceId && a.token === b.token;

/**
 * The current server's answer for a deleted Space or lost membership (#12202);
 * an older server's missing route is a 404 without this discriminator.
 */
const isSpaceNotFound = (err: unknown): boolean =>
  err instanceof HttpErrorResponse &&
  err.status === 404 &&
  (err.error as { error?: unknown } | null)?.error === 'Space not found';

const isTransientReadFailure = (err: unknown): boolean =>
  err instanceof HttpErrorResponse && (err.status === 0 || err.status >= 500);

/**
 * Remote Plainspace tasks for a shared project. A successful claim assigns
 * an unassigned task to the signed-in user and imports it as a local task.
 */
@Injectable({ providedIn: 'root' })
export class PlainspaceClaimPoolService {
  private _store = inject(Store);
  private _plainspaceApiService = inject(PlainspaceApiService);
  private _handoff = inject(PlainspaceHandoffService);
  private _issueService = inject(IssueService);
  private _snackService = inject(SnackService);
  private readonly _isOnline$ = inject(IS_ONLINE$);
  private readonly _issueSyncState = inject(IssueSyncStateService);
  private readonly _enabledProviders = this._store.selectSignal(
    selectEnabledIssueProviders,
  );
  private readonly _activeTasks = this._store.selectSignal(selectAllTasks);

  private readonly _overviewRefresh$ = new Subject<OverviewRefresh>();

  teamOverviewForProject$(projectId: string): Observable<PlainspaceTeamOverview | null> {
    // Editing any issue provider re-emits the list; collapse to this project's
    // bound provider and re-fetch after changes to its config or assignments.
    return this._store.select(selectEnabledIssueProviders).pipe(
      map((providers) => this._findProvider(providers, projectId)),
      distinctUntilChanged(
        (a, b) =>
          a?.id === b?.id &&
          a?.isAutoPoll === b?.isAutoPoll &&
          (!a || !b || isSameSpaceAccount(a, b)),
      ),
      switchMap((provider) => {
        if (!provider) {
          return of(null);
        }
        const loading: PlainspaceTeamOverview = {
          providerId: provider.id,
          tasks: [],
          status: 'loading',
        };
        const assignmentChanges$ = merge(
          this._overviewRefresh$.pipe(
            filter(
              (change) =>
                change.provider.id === provider.id &&
                isSameSpaceAccount(change.provider, provider),
            ),
            map(({ claimedTaskId }): AssignmentChange | undefined =>
              claimedTaskId ? { taskId: claimedTaskId, isMine: true } : undefined,
            ),
          ),
          this._plainspaceApiService.createdTasks$.pipe(
            filter(({ cfg }) => isSameSpaceAccount(cfg, provider)),
            map(({ taskId }): AssignmentChange => ({ taskId, isMine: true })),
          ),
          this._handoff.handedOffTasks$.pipe(
            filter(
              ({ cfg, providerId }) =>
                providerId === provider.id && isSameSpaceAccount(cfg, provider),
            ),
            map(({ taskId }): AssignmentChange => ({ taskId, isMine: false })),
          ),
        );
        const poll$ = provider.isAutoPoll
          ? pollWhileOnline(this._isOnline$, [interval(PLAINSPACE_POLL_INTERVAL)])
          : EMPTY;
        return merge(assignmentChanges$, poll$).pipe(
          startWith(undefined),
          switchMap((change) => {
            const overview$ = this._teamOverviewForProvider$(provider);
            return change ? overview$.pipe(startWith(change)) : overview$;
          }),
          scan(this._applyOverviewUpdate, loading),
          // Clear rows from the old project/provider while the new one loads.
          startWith(loading),
        );
      }),
    );
  }

  async saveTeamTask(
    projectId: string,
    provider: IssueProviderPlainspace,
    edit: PlainspaceTeamTaskEdit,
  ): Promise<void> {
    if (!this._isCurrentProvider(projectId, provider)) {
      return;
    }
    try {
      await firstValueFrom(
        'taskId' in edit
          ? this._plainspaceApiService.patchTeamTask$(provider, edit.taskId, edit.changes)
          : this._plainspaceApiService.createTeamTask$(provider, edit.title),
      );
    } catch {
      this._snackService.open({ type: 'ERROR', msg: T.PLAINSPACE.TEAM_SAVE_FAILED });
    } finally {
      this._overviewRefresh$.next({ provider });
    }
  }

  providerForProject(projectId: string): IssueProviderPlainspace | undefined {
    return this._findProvider(this._enabledProviders(), projectId);
  }

  async assignUnclaimedTask(
    projectId: string,
    provider: IssueProviderPlainspace,
    taskId: string,
    member: PlainspaceMember,
  ): Promise<void> {
    if (!this._isCurrentProvider(projectId, provider)) return;
    try {
      await firstValueFrom(
        this._plainspaceApiService.patchTeamTask$(provider, taskId, {
          assigneeId: member.id,
        }),
      );
      this._snackService.open({
        type: 'SUCCESS',
        msg: T.PLAINSPACE.HANDOFF.ASSIGNED,
        translateParams: { name: member.displayName },
      });
    } catch (err) {
      let msg = T.PLAINSPACE.HANDOFF.FAILED;
      if (err instanceof HttpErrorResponse) {
        if (err.status === 409) msg = T.PLAINSPACE.CLAIM_ALREADY_TAKEN;
        if (err.status === 404) {
          msg =
            err.error?.error === 'Member not found'
              ? T.PLAINSPACE.HANDOFF.MEMBER_LEFT
              : T.PLAINSPACE.CLAIM_UNAVAILABLE;
        }
      }
      this._snackService.open({ type: 'ERROR', msg });
    } finally {
      this._overviewRefresh$.next({ provider });
    }
  }

  private _isCurrentProvider(
    projectId: string,
    provider: IssueProviderPlainspace,
  ): boolean {
    const current = this.providerForProject(projectId);
    return current?.id === provider.id && isSameSpaceAccount(current, provider);
  }

  /**
   * Claims an unclaimed task in Plainspace and returns the linked SP task ID
   * when that task is in this project.
   */
  async claim(projectId: string, taskId: string): Promise<string | undefined> {
    const provider = this.providerForProject(projectId);
    if (!provider) {
      return;
    }
    let claimed: PlainspaceIssue;
    try {
      claimed = await firstValueFrom(
        this._plainspaceApiService.claimTask$(taskId, provider),
      );
    } catch (err) {
      const status = err instanceof HttpErrorResponse ? err.status : undefined;
      const unavailableMessage =
        status === 409
          ? T.PLAINSPACE.CLAIM_ALREADY_TAKEN
          : status === 404
            ? T.PLAINSPACE.CLAIM_UNAVAILABLE
            : undefined;
      this._snackService.open({
        type: 'ERROR',
        msg: unavailableMessage ?? T.PLAINSPACE.CLAIM_REQUEST_FAILED,
      });
      if (unavailableMessage) {
        this._overviewRefresh$.next({ provider });
      }
      return;
    }

    const findLinkedTask = (): Task | undefined =>
      this._activeTasks().find(
        (task) =>
          task.issueProviderId === provider.id &&
          task.issueType === 'PLAINSPACE' &&
          task.issueId === claimed.id,
      );

    try {
      let linkedTask = findLinkedTask();
      if (!linkedTask) {
        const importedId = await this._issueService.addTaskFromIssue({
          issueDataReduced: claimed,
          issueProviderId: provider.id,
          issueProviderKey: 'PLAINSPACE',
          isAddToBacklog: true,
        });
        // The import also handles restoring archived tasks, which returns no ID.
        linkedTask = findLinkedTask();
        if (importedId && linkedTask) {
          this._snackService.open({ type: 'SUCCESS', msg: T.PLAINSPACE.CLAIM_SUCCESS });
        }
      }
      if (linkedTask) {
        this._issueSyncState.setMissing([linkedTask.id], []);
      }
      return linkedTask?.projectId === projectId ? linkedTask.id : undefined;
    } catch {
      this._snackService.open({ type: 'ERROR', msg: T.PLAINSPACE.CLAIM_IMPORT_FAILED });
      return undefined;
    } finally {
      this._overviewRefresh$.next({ provider, claimedTaskId: claimed.id });
    }
  }

  private _findProvider(
    providers: IssueProvider[],
    projectId: string,
  ): IssueProviderPlainspace | undefined {
    return providers.find(
      (p): p is IssueProviderPlainspace =>
        p.issueProviderKey === 'PLAINSPACE' && p.defaultProjectId === projectId,
    );
  }

  private _applyOverviewUpdate(
    overview: PlainspaceTeamOverview,
    update: OverviewRead | AssignmentChange,
  ): PlainspaceTeamOverview {
    if ('status' in update) {
      const { retainOwnership, ...fresh } = update;
      // Preserve only the caller's previously known assignments on a transient
      // failure. The refreshed status and tasks always replace the old snapshot.
      return retainOwnership
        ? {
            ...fresh,
            ...(overview.assignedTaskIds && {
              assignedTaskIds: overview.assignedTaskIds,
            }),
            ...(overview.locallyAssignedTaskIds?.size && {
              locallyAssignedTaskIds: overview.locallyAssignedTaskIds,
            }),
          }
        : fresh;
    }

    const withAssignment = (ids?: ReadonlySet<string>): ReadonlySet<string> => {
      const updated = new Set(ids);
      if (update.isMine) {
        updated.add(update.taskId);
      } else {
        updated.delete(update.taskId);
      }
      return updated;
    };
    // A confirmed claim can be focused locally before the read refresh finishes.
    return {
      ...overview,
      tasks: overview.tasks.filter((task) => task.id !== update.taskId),
      ...(overview.assignedTaskIds && {
        assignedTaskIds: withAssignment(overview.assignedTaskIds),
      }),
      locallyAssignedTaskIds: withAssignment(overview.locallyAssignedTaskIds),
    };
  }

  private _teamOverviewForProvider$(
    provider: IssueProviderPlainspace,
  ): Observable<OverviewRead> {
    const linkedTasks = this._activeTasks().filter(
      (task) =>
        task.issueType === 'PLAINSPACE' &&
        task.issueProviderId === provider.id &&
        !!task.issueId,
    );
    const unavailable: PlainspaceTeamOverview = {
      providerId: provider.id,
      tasks: [],
      status: 'unavailable',
    };
    const legacyPool$ = (): Observable<OverviewRead> =>
      forkJoin({
        issues: this._plainspaceApiService.getUnclaimedTasks$(provider),
        ownership: this._plainspaceApiService.getMyTasks$(provider).pipe(
          map((issues) => ({
            assignedTaskIds: new Set(issues.map((issue) => issue.id)),
          })),
          catchError((err: unknown) =>
            of({ retainOwnership: isTransientReadFailure(err) }),
          ),
        ),
      }).pipe(
        map(({ issues, ownership }) => ({
          ...unavailable,
          ...ownership,
          tasks: issues.map(
            (issue): PlainspaceSharedTask => ({
              id: issue.id,
              title: issue.title,
              isDone: issue.isDone,
              url: issue.url,
              ...(issue.scheduledAt && { scheduledAt: issue.scheduledAt }),
              isRecurring: issue.isRecurring,
            }),
          ),
        })),
      );
    const overview$ = provider.spaceId
      ? this._plainspaceApiService.getTeamTasks$(provider).pipe(
          map(
            ({
              tasks,
              assignedTaskIds,
              canEditTeamTasks,
              canAssignUnclaimedTasks,
              canScheduleTeamTasks,
            }): OverviewRead => ({
              providerId: provider.id,
              tasks: tasks.map((task) => ({ ...task, isDone: false })),
              status: 'ready',
              ...(canEditTeamTasks === true && { canEditTeamTasks }),
              ...(canAssignUnclaimedTasks === true && { canAssignUnclaimedTasks }),
              ...(canScheduleTeamTasks === true && { canScheduleTeamTasks }),
              assignedTaskIds: new Set(assignedTaskIds),
            }),
          ),
          catchError((err: unknown) => {
            if (isSpaceNotFound(err)) {
              return of<OverviewRead>({ ...unavailable, status: 'spaceGone' });
            }
            // A missing route on older production servers returns the SPA HTML.
            const missingEndpoint =
              err instanceof HttpErrorResponse &&
              (err.status === 404 ||
                (err.status === 200 &&
                  err.headers
                    .get('Content-Type')
                    ?.split(';', 1)[0]
                    .trim()
                    .toLowerCase() === 'text/html'));
            return missingEndpoint
              ? legacyPool$()
              : of({ ...unavailable, retainOwnership: isTransientReadFailure(err) });
          }),
        )
      : legacyPool$();

    return overview$.pipe(
      tap(({ assignedTaskIds }) => {
        if (assignedTaskIds && linkedTasks.length) {
          this._issueSyncState.setMissing(
            linkedTasks.map((task) => task.id),
            linkedTasks
              .filter((task) => !assignedTaskIds.has(task.issueId!))
              .map((task) => task.id),
          );
        }
      }),
    );
  }
}
