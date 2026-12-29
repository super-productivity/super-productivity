import {
  EnvironmentProviders,
  inject,
  Injector,
  provideAppInitializer,
  Provider,
} from '@angular/core';
import { MetaReducer } from '@ngrx/store';
import { OperationLogHydratorService } from '../op-log/persistence/operation-log-hydrator.service';
import { OperationLogSyncService } from '../op-log/sync/operation-log-sync.service';
import {
  FIELD_SYNC_META_REDUCERS as META_REDUCERS,
  FIELD_SYNC_PROVIDERS as PROVIDERS,
} from './field-sync.providers.trial';
import { MovingSyncService } from './move/moving-sync.service';
import { MovedSyncService, WayBackHydratorService } from './move/way-back.service';
import { checkEngine, isMovedDevice } from './move/which-engine';

/** Replaces `field-sync.providers.ts` in the build with both engines (`fieldSyncMove`). */
export const FIELD_SYNC_PROVIDERS: (Provider | EnvironmentProviders)[] = [
  ...(isMovedDevice()
    ? [...PROVIDERS, { provide: OperationLogSyncService, useExisting: MovedSyncService }]
    : [
        { provide: OperationLogSyncService, useExisting: MovingSyncService },
        { provide: OperationLogHydratorService, useExisting: WayBackHydratorService },
      ]),
  provideAppInitializer(() => void checkEngine()),
  provideAppInitializer(() => {
    const injector = inject(Injector);
    Object.assign(globalThis, { fieldSyncMove: () => injector.get(MovingSyncService) });
  }),
];
export const FIELD_SYNC_META_REDUCERS: MetaReducer[] = isMovedDevice()
  ? META_REDUCERS
  : [];
