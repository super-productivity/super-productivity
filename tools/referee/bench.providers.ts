import { inject, Injector, provideAppInitializer } from '@angular/core';
import { Bench } from './bench';
import { Referee } from './referee';

export const BENCH_PROVIDERS = [
  provideAppInitializer(() => {
    const injector = inject(Injector);
    Object.assign(globalThis, {
      bench: new Bench(injector),
      referee: new Referee(injector),
    });
  }),
];
