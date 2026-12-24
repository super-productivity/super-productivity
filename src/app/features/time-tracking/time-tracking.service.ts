import { inject, Injectable } from '@angular/core';
import { combineLatest, defer, firstValueFrom, Observable, timer } from 'rxjs';
import {
  ArchiveModel,
  TimeTrackingState,
  TTDateMap,
  TTWorkContextData,
} from './time-tracking.model';
import { filter, map, shareReplay, startWith, switchMap } from 'rxjs/operators';
import { mergeTimeTrackingStates } from './merge-time-tracking-states';
import { Store } from '@ngrx/store';
import { selectTimeTrackingState } from './store/time-tracking.selectors';
import { ArchiveDbAdapter } from '../../core/persistence/archive-db-adapter.service';
import { WorkContextType, WorkStartEnd } from '../work-context/work-context.model';
import { ImpossibleError } from '../../op-log/sync-exports';
import { toLegacyWorkStartEndMaps } from './to-legacy-work-start-end-maps';
import { TimeTrackingActions } from './store/time-tracking.actions';
import { initialTimeTrackingState } from './store/time-tracking.reducer';
import { LockService } from '../../op-log/sync/lock.service';
import { LOCK_NAMES } from '../../op-log/core/operation-log.const';
import {
  ArchiveWriteNotifierService,
  ArchiveStoreName,
} from '../../op-log/persistence/archive-write-notifier.service';
import { STORE_NAMES } from '../../op-log/persistence/db-keys.const';

/**
 * A read loads the whole archive, and finishing a day or a sync writes it several
 * times in a row. Waiting this long after the last write turns them into one read.
 */
const ARCHIVE_REREAD_DELAY = 200;

@Injectable({
  providedIn: 'root',
})
export class TimeTrackingService {
  private _store = inject(Store);
  private _archiveDbAdapter = inject(ArchiveDbAdapter);
  private _lockService = inject(LockService);

  private _archiveWritten$ = inject(ArchiveWriteNotifierService).written$;

  current$: Observable<TimeTrackingState> = this._store.select(selectTimeTrackingState);
  private _archiveYoung$ = this._archiveTimeTracking$(STORE_NAMES.ARCHIVE_YOUNG, () =>
    this._archiveDbAdapter.loadArchiveYoung(),
  );
  private _archiveOld$ = this._archiveTimeTracking$(STORE_NAMES.ARCHIVE_OLD, () =>
    this._archiveDbAdapter.loadArchiveOld(),
  );

  /**
   * Emits nothing between an archive write and the re-read after it: a day that just
   * moved to the archive would be in neither part.
   */
  state$: Observable<TimeTrackingState> = combineLatest([
    this.current$,
    this._archiveYoung$,
    this._archiveOld$,
  ]).pipe(
    map(
      ([current, archiveYoung, archiveOld]) =>
        archiveYoung &&
        archiveOld &&
        mergeTimeTrackingStates({ current, archiveYoung, archiveOld }),
    ),
    shareReplay(1),
    filter((state): state is TimeTrackingState => !!state),
  );

  getWorkStartEndForWorkContext$(ctx: {
    id: string;
    type: WorkContextType;
  }): Observable<TTDateMap<TTWorkContextData>> {
    const { id, type } = ctx;
    return this.state$.pipe(
      map((state) => {
        if (type === 'PROJECT') {
          return state.project[id] || ({} as TTDateMap<TTWorkContextData>);
        }
        if (type === 'TAG') {
          return state.tag[id] || ({} as TTDateMap<TTWorkContextData>);
        }
        throw new ImpossibleError('Invalid work context type ' + type);
      }),
    );
  }

  async cleanupDataEverywhereForProject(projectId: string): Promise<void> {
    await this._lockService.request(LOCK_NAMES.TASK_ARCHIVE, async () => {
      const current = await firstValueFrom(this.current$);
      const archiveYoung = await this._archiveDbAdapter.loadArchiveYoung();
      const archiveOld = await this._archiveDbAdapter.loadArchiveOld();

      if (projectId in current.project) {
        const newProject = { ...current.project };
        delete newProject[projectId];
        this._store.dispatch(
          TimeTrackingActions.updateWholeState({
            newState: {
              ...current,
              project: { ...newProject },
            },
          }),
        );
      }
      if (archiveYoung && projectId in archiveYoung.timeTracking.project) {
        delete archiveYoung.timeTracking.project[projectId];
        await this._archiveDbAdapter.saveArchiveYoung(archiveYoung);
      }

      if (archiveOld && projectId in archiveOld.timeTracking.project) {
        delete archiveOld.timeTracking.project[projectId];
        await this._archiveDbAdapter.saveArchiveOld(archiveOld);
      }
    });
  }

  /**
   * @deprecated Use cleanupArchiveDataForTag instead.
   * Current state cleanup is now handled atomically in tag-shared.reducer.ts.
   */
  async cleanupDataEverywhereForTag(tagId: string): Promise<void> {
    await this._lockService.request(LOCK_NAMES.TASK_ARCHIVE, async () => {
      const current = await firstValueFrom(this.current$);
      const archiveYoung = await this._archiveDbAdapter.loadArchiveYoung();
      const archiveOld = await this._archiveDbAdapter.loadArchiveOld();

      if (tagId in current.tag) {
        const newTag = { ...current.tag };
        delete newTag[tagId];
        this._store.dispatch(
          TimeTrackingActions.updateWholeState({
            newState: {
              ...current,
              tag: { ...newTag },
            },
          }),
        );
      }

      if (archiveYoung && tagId in archiveYoung.timeTracking.tag) {
        delete archiveYoung.timeTracking.tag[tagId];
        await this._archiveDbAdapter.saveArchiveYoung(archiveYoung);
      }

      if (archiveOld && tagId in archiveOld.timeTracking.tag) {
        delete archiveOld.timeTracking.tag[tagId];
        await this._archiveDbAdapter.saveArchiveOld(archiveOld);
      }
    });
  }

  /**
   * Cleans up time tracking data for a deleted tag from archives only.
   * Current state cleanup is handled atomically in tag-shared.reducer.ts.
   */
  async cleanupArchiveDataForTag(tagId: string): Promise<void> {
    await this._lockService.request(LOCK_NAMES.TASK_ARCHIVE, async () => {
      const archiveYoung = await this._archiveDbAdapter.loadArchiveYoung();
      const archiveOld = await this._archiveDbAdapter.loadArchiveOld();

      if (archiveYoung && tagId in archiveYoung.timeTracking.tag) {
        delete archiveYoung.timeTracking.tag[tagId];
        await this._archiveDbAdapter.saveArchiveYoung(archiveYoung);
      }

      if (archiveOld && tagId in archiveOld.timeTracking.tag) {
        delete archiveOld.timeTracking.tag[tagId];
        await this._archiveDbAdapter.saveArchiveOld(archiveOld);
      }
    });
  }

  async getWorkStartEndForWorkContext(ctx: {
    id: string;
    type: WorkContextType;
  }): Promise<TTDateMap<TTWorkContextData>> {
    return firstValueFrom(this.getWorkStartEndForWorkContext$(ctx));
  }

  async getLegacyWorkStartEndForWorkContext(ctx: {
    id: string;
    type: WorkContextType;
  }): Promise<{
    workStart: WorkStartEnd;
    workEnd: WorkStartEnd;
  }> {
    const d = await this.getWorkStartEndForWorkContext(ctx);
    return toLegacyWorkStartEndMaps(d);
  }

  /** `null` while the archive has to be read again. */
  private _archiveTimeTracking$(
    storeName: ArchiveStoreName,
    load: () => Promise<ArchiveModel | undefined>,
  ): Observable<TimeTrackingState | null> {
    const read$ = defer(load).pipe(
      map((archive) => archive?.timeTracking || initialTimeTrackingState),
    );
    return this._archiveWritten$.pipe(
      filter((written) => written === storeName),
      map(() => ARCHIVE_REREAD_DELAY),
      startWith(0),
      switchMap((delay) =>
        timer(delay).pipe(
          switchMap(() => read$),
          startWith(null),
        ),
      ),
      shareReplay(1),
    );
  }
}
