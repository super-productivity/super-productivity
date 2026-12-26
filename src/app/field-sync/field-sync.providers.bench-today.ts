import { MetaReducer } from '@ngrx/store';
import { BENCH_PROVIDERS } from './bench/bench.providers';

/** Today's engine, measured in the same way. */
export const FIELD_SYNC_PROVIDERS = BENCH_PROVIDERS;
export const FIELD_SYNC_META_REDUCERS: MetaReducer[] = [];
