import { EnvironmentProviders, Provider } from '@angular/core';
import { BENCH_PROVIDERS } from './bench/bench.providers';
import {
  FIELD_SYNC_META_REDUCERS,
  FIELD_SYNC_PROVIDERS as TRIAL_PROVIDERS,
} from './field-sync.providers.trial';

/** The trial build, measured. */
export const FIELD_SYNC_PROVIDERS: (Provider | EnvironmentProviders)[] = [
  ...TRIAL_PROVIDERS,
  ...BENCH_PROVIDERS,
];
export { FIELD_SYNC_META_REDUCERS };
