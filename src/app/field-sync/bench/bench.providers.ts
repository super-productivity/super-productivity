import { inject, Injector, provideAppInitializer } from '@angular/core';
import { Bench } from './bench';
import { NOTEBOOK } from '../own-test/keeps-notebook';

// To try out the diary of the self-test, or to measure what it costs.
NOTEBOOK.isKept = localStorage.getItem('BENCH_NOTEBOOK') === 'true';

export const BENCH_PROVIDERS = [
  provideAppInitializer(() => {
    (globalThis as { bench?: Bench }).bench = new Bench(inject(Injector));
  }),
];
