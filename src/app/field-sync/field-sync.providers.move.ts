import {
  EnvironmentProviders,
  inject,
  Injector,
  provideAppInitializer,
  Provider,
} from '@angular/core';
import { MetaReducer } from '@ngrx/store';
import { first } from 'rxjs/operators';
import { DataInitStateService } from '../core/data-init/data-init-state.service';
import { TaskService } from '../features/tasks/task.service';
import { lazyInject } from '../util/lazy-inject';
import { OperationLogHydratorService } from '../op-log/persistence/operation-log-hydrator.service';
import { FileBasedSyncAdapterService } from '../op-log/sync-providers/file-based/file-based-sync-adapter.service';
import { OperationLogSyncService } from '../op-log/sync/operation-log-sync.service';
import {
  FIELD_SYNC_META_REDUCERS as META_REDUCERS,
  FIELD_SYNC_PROVIDERS as PROVIDERS,
} from './field-sync.providers.trial';
import {
  MovedFileAdapterService,
  MovingFileAdapterService,
} from './move/moving-files.service';
import { MovingSyncService } from './move/moving-sync.service';
import { MovedSyncService, WayBackHydratorService } from './move/way-back.service';
import { checkEngine, trackedBefore, whichEngine } from './move/which-engine';

const isFieldSync = whichEngine() === 'fields';

/** Replaces `field-sync.providers.ts` in the build with both engines (`fieldSyncMove`). */
export const FIELD_SYNC_PROVIDERS: (Provider | EnvironmentProviders)[] = [
  ...(isFieldSync
    ? [
        ...PROVIDERS,
        { provide: OperationLogSyncService, useExisting: MovedSyncService },
        { provide: FileBasedSyncAdapterService, useExisting: MovedFileAdapterService },
      ]
    : [
        { provide: OperationLogSyncService, useExisting: MovingSyncService },
        { provide: OperationLogHydratorService, useExisting: WayBackHydratorService },
        { provide: FileBasedSyncAdapterService, useExisting: MovingFileAdapterService },
      ]),
  // The app waits: with the wrong engine, it would show and sync what was there before.
  provideAppInitializer(() => checkEngine()),
  provideAppInitializer(() => {
    const taskId = trackedBefore();
    const tasks = lazyInject(inject(Injector), TaskService);
    if (taskId)
      inject(DataInitStateService)
        .isAllDataLoadedInitially$.pipe(first())
        .subscribe(() => tasks().setCurrentId(taskId));
  }),
  provideAppInitializer(() => {
    const injector = inject(Injector);
    // For the console, until there is a button in the settings.
    Object.assign(globalThis, { fieldSyncMove: () => injector.get(MovedSyncService) });
  }),
];
export const FIELD_SYNC_META_REDUCERS: MetaReducer[] = isFieldSync ? META_REDUCERS : [];
