import { animate, style, transition, trigger } from '@angular/animations';
import { ANI_ENTER_TIMING } from '../../../ui/animations/animation.const';
import { PANEL_CONTENT_SWAP_ANI } from '../../tasks/task-detail-panel/task-detail-panel.ani';

/**
 * The Schedule page's task list slides in with the panel like any panel content
 * ('open'). Replacing a task's details in the open panel, as on the way back
 * from them, it enters like a change of task ('swap').
 */
export const scheduleTaskPanelEnterAnimation = trigger('scheduleTaskPanelEnter', [
  transition('void => swap', PANEL_CONTENT_SWAP_ANI),
  transition(':enter', [
    style({ transform: 'translateX(100%)' }),
    animate(ANI_ENTER_TIMING, style({ transform: 'translateX(0)' })),
  ]),
]);
