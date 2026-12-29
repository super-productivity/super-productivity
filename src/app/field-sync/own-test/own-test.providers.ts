import { inject, Injector, provideAppInitializer, Provider } from '@angular/core';
import { MetaReducer } from '@ngrx/store';
import {
  FIELD_SYNC_META_REDUCERS as TRIAL_META_REDUCERS,
  FIELD_SYNC_PROVIDERS as TRIAL_PROVIDERS,
} from '../field-sync.providers.trial';
import { NOTEBOOK } from './keeps-notebook';
import { guardNetwork } from './network-guard';
import { isQuiet } from './own-test.const.on';
import { showOwnTestPanel } from './own-test-panel';

// Before the app can ask anybody anything.
guardNetwork(isQuiet);
NOTEBOOK.isKept = true;

/** Replaces `field-sync.providers.ts` in the app of the self-test. */
export const FIELD_SYNC_PROVIDERS = [
  ...TRIAL_PROVIDERS,
  provideAppInitializer(() => {
    const injector = inject(Injector);
    showOwnTestPanel(injector);
  }),
] as Provider[];
export const FIELD_SYNC_META_REDUCERS: MetaReducer[] = TRIAL_META_REDUCERS;
