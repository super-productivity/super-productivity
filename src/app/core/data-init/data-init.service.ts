import { inject, Injectable } from '@angular/core';
import { from, Observable } from 'rxjs';
import { mapTo, take } from 'rxjs/operators';
import { Store } from '@ngrx/store';
import { allDataWasLoaded } from '../../root-store/meta/all-data-was-loaded.actions';
import { DataInitStateService } from './data-init-state.service';
import { FieldSyncEngineService } from '../../field-sync/field-sync-engine.service';
import { IndexedDBOpenError } from '../../op-log/core/errors/indexed-db-open.error';
import { showIdbOpenError } from '../../op-log/persistence/show-idb-open-error';
import { OpLog } from '../log';
import { markBoot } from '../startup/boot-timing';

@Injectable({ providedIn: 'root' })
export class DataInitService {
  private _store$ = inject<Store<any>>(Store);
  private _dataInitStateService = inject(DataInitStateService);
  private _engine = inject(FieldSyncEngineService);

  private _isAllDataLoadedInitially$: Observable<boolean> = from(this.reInit()).pipe(
    mapTo(true),
  );

  constructor() {
    // TODO better construction than this
    this._isAllDataLoadedInitially$.pipe(take(1)).subscribe({
      next: (v) => {
        markBoot('data-loaded');
        // here because to avoid circular dependencies
        this._store$.dispatch(allDataWasLoaded());
        this._dataInitStateService._neverUpdateOutsideDataInitService$.next(v);
      },
      error: (err) => {
        // Snack notification is already shown by OperationLogHydratorService
        OpLog.err('DataInitService: Failed to initialize app data', err);
      },
    });
  }

  // NOTE: it's important to remember that this doesn't mean that no changes are occurring any more
  // because the data load is triggered, but not necessarily already reflected inside the store
  async reInit(): Promise<void> {
    markBoot('hydrate-start');
    // Hydrate from Operation Log (which handles migration from legacy if needed)
    try {
      await this._engine.start();
    } catch (e) {
      if (e instanceof IndexedDBOpenError) showIdbOpenError(e);
      throw e;
    }
  }
}
