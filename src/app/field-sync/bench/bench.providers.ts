import { inject, Injector, provideAppInitializer } from '@angular/core';
import { Bench } from './bench';

export const BENCH_PROVIDERS = [
  provideAppInitializer(() => {
    (globalThis as { bench?: Bench }).bench = new Bench(inject(Injector));
  }),
];
