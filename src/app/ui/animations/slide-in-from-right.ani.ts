import { animate, style, transition, trigger } from '@angular/animations';
import { ANI_ENTER_TIMING } from './animation.const';

export const slideInFromRightAni = [
  trigger('slideInFromRight', [
    transition('void => ltr', [
      style({ transform: 'translateX(100%)' }),
      animate(ANI_ENTER_TIMING, style({ transform: 'translateX(0)' })),
    ]),
    transition('void => rtl', [
      style({ transform: 'translateX(-100%)' }),
      animate(ANI_ENTER_TIMING, style({ transform: 'translateX(0)' })),
    ]),

    // Fallback for callers that bind the trigger without a direction state.
    transition(':enter', [
      style({ transform: 'translateX(100%)' }),
      animate(ANI_ENTER_TIMING, style({ transform: 'translateX(0)' })),
    ]),
  ]),
];
