import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { concatMap, filter, map, take } from 'rxjs/operators';
import { firstValueFrom } from 'rxjs';
import { IS_ELECTRON } from '../../app.constants';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { Log } from '../../core/log';
import { LS } from '../../core/persistence/storage-keys.const';
import { CapacitorPlatformService } from '../../core/platform/capacitor-platform.service';
import { SnackService } from '../../core/snack/snack.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { OnboardingHintService } from '../../features/onboarding/onboarding-hint.service';
import { selectTaskFeatureState } from '../../features/tasks/store/task.selectors';
import { T } from '../../t.const';
import { openSyncSettingsDialog } from '../sync/open-sync-settings-dialog';

/**
 * Asks for persistent storage, so the browser does not evict the app's data.
 *
 * Browsers decide by how much a site was used (or show a permission question),
 * so in the browser version someone without tasks is asked only once there is
 * something to keep: right after their first own task.
 */
@Injectable({ providedIn: 'root' })
export class StoragePersistenceService {
  private readonly _dataInitStateService = inject(DataInitStateService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _platformService = inject(CapacitorPlatformService);
  private readonly _snackService = inject(SnackService);
  private readonly _store = inject(Store);

  init(): void {
    if (!this._isBrowserVersion()) {
      void this._requestPersistence();
      return;
    }
    void this._requestPersistenceOnceThereAreTasks();
  }

  /** Whether the browser may clear the app's data. Never true in the native apps. */
  async isBrowserStorageAtRisk(): Promise<boolean> {
    if (!this._isBrowserVersion() || !navigator.storage) {
      return false;
    }
    try {
      return !(await navigator.storage.persisted());
    } catch {
      return false;
    }
  }

  /** Persistence is OS-managed on Electron and native (no browser eviction). */
  private _isBrowserVersion(): boolean {
    return !IS_ELECTRON && !this._platformService.isNative;
  }

  private async _requestPersistenceOnceThereAreTasks(): Promise<void> {
    const hasOwnTasks$ = this._dataInitStateService.isAllDataLoadedInitially$.pipe(
      take(1),
      concatMap(() => this._store.select(selectTaskFeatureState)),
      map(({ ids }) => {
        const exampleTaskId = localStorage.getItem(LS.EXAMPLE_TASKS_CREATED);
        return (ids as string[]).some((id) => id !== exampleTaskId);
      }),
    );
    const hadTasksAtStart = await firstValueFrom(hasOwnTasks$);
    if (!hadTasksAtStart) {
      await firstValueFrom(hasOwnTasks$.pipe(filter((hasOwnTasks) => hasOwnTasks)));
    }
    const isPersisted = await this._requestPersistence();
    // Not right after the first task: the next start is early enough.
    if (isPersisted === false && hadTasksAtStart) {
      this._warnOnce();
    }
  }

  /** Resolves to undefined when the browser gave no answer. */
  private async _requestPersistence(): Promise<boolean | undefined> {
    // A1 (#7925): always log the outcome so a #7892-style report carries the
    // durability state of the WebView store.
    const isNative = this._platformService.isNative;
    if (!navigator.storage) {
      Log.log('Persistence: navigator.storage unavailable', { isNative, IS_ELECTRON });
      return undefined;
    }
    try {
      if (await navigator.storage.persisted()) {
        Log.log('Persistence: already granted', { isNative, IS_ELECTRON });
        return true;
      }
      const isGranted = await navigator.storage.persist();
      Log.log('Persistence: persist() resolved', { isGranted, isNative, IS_ELECTRON });
      return isGranted;
    } catch (e) {
      Log.log('Persistence: error', { isNative, IS_ELECTRON, error: e });
      this._snackService.open({
        type: 'ERROR',
        msg: T.GLOBAL_SNACK.PERSISTENCE_ERROR,
        translateParams: { err: e ? String(e) : 'UNKNOWN' },
      });
      return undefined;
    }
  }

  private _warnOnce(): void {
    if (
      localStorage.getItem(LS.STORAGE_WARNING_SHOWN) ||
      OnboardingHintService.isOnboardingInProgress()
    ) {
      return;
    }
    localStorage.setItem(LS.STORAGE_WARNING_SHOWN, 'true');
    Log.warn('Persistence not allowed');
    // WARNING keeps it up long enough to read and reach the action.
    this._snackService.open({
      type: 'WARNING',
      msg: T.GLOBAL_SNACK.PERSISTENCE_DISALLOWED,
      actionStr: T.GLOBAL_SNACK.PERSISTENCE_DISALLOWED_SET_UP_SYNC,
      actionFn: () =>
        openSyncSettingsDialog(this._matDialog, this._globalConfigService.sync()),
    });
  }
}
