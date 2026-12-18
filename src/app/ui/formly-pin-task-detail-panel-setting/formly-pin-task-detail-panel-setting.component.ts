import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FieldType, FormlyFieldConfig } from '@ngx-formly/core';
import { MatCheckbox } from '@angular/material/checkbox';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../t.const';
import { LayoutService } from '../../core-ui/layout/layout.service';

/**
 * Device-local setting to keep the task detail panel pinned open on desktop
 * work views. Keyless on purpose so it lives in localStorage via LayoutService
 * and is never synced across devices with different screen sizes.
 */
@Component({
  selector: 'formly-pin-task-detail-panel-setting',
  template: `
    <mat-checkbox
      [checked]="layoutService.isPinTaskDetailPanel()"
      (change)="layoutService.setIsPinTaskDetailPanel($event.checked)"
      >{{ T.GCF.MISC.IS_PIN_TASK_DETAIL_PANEL | translate }}</mat-checkbox
    >
    <p class="hint">
      {{ T.GCF.MISC.IS_PIN_TASK_DETAIL_PANEL_HINT | translate }}
    </p>
  `,
  styles: [
    `
      :host {
        display: block;
        margin-bottom: var(--s2);
      }

      .hint {
        margin: 0 0 0 var(--s4);
        font-size: var(--font-size-sm);
        color: var(--text-color-muted);
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatCheckbox, TranslatePipe],
})
export class FormlyPinTaskDetailPanelSettingComponent extends FieldType<FormlyFieldConfig> {
  readonly T = T;
  readonly layoutService = inject(LayoutService);
}
