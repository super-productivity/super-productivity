import { EnvironmentProviders, Provider } from '@angular/core';
import { MetaReducer } from '@ngrx/store';

/** Empty in the normal app; the trial build puts `field-sync.providers.trial.ts` here. */
export const FIELD_SYNC_PROVIDERS: (Provider | EnvironmentProviders)[] = [];
export const FIELD_SYNC_META_REDUCERS: MetaReducer[] = [];
