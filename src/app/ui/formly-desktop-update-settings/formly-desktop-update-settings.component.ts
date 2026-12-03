import {
  ChangeDetectionStrategy,
  Component,
  inject,
  OnInit,
  signal,
} from '@angular/core';
import { FieldType } from '@ngx-formly/material';
import { FormlyFieldConfig } from '@ngx-formly/core';
import { MatCheckbox } from '@angular/material/checkbox';
import { TranslatePipe } from '@ngx-translate/core';
import { UpdateCheckService } from '../../core/update-check/update-check.service';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';

/** Keyless: consent belongs to main's local store, not Formly's synced model. */
@Component({
  selector: 'formly-desktop-update-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatCheckbox, TranslatePipe],
  template: `
    @if (updates.canCheck()) {
      <mat-checkbox
        [checked]="updates.state().isAutomaticCheckEnabled"
        [disabled]="isSaving()"
        (change)="toggle($event.checked, $event.source)"
        >{{
          (updates.state().capability === 'self-install'
            ? T.GCF.MISC.AUTO_DOWNLOAD_UPDATES
            : T.GCF.MISC.IS_CHECK_FOR_UPDATES
          ) | translate
        }}</mat-checkbox
      >
      <p class="hint">
        {{
          (updates.state().capability === 'self-install'
            ? T.GCF.MISC.AUTO_DOWNLOAD_UPDATES_HINT
            : T.GCF.MISC.IS_CHECK_FOR_UPDATES_HINT
          ) | translate
        }}
      </p>
    }
  `,
})
export class FormlyDesktopUpdateSettingsComponent
  extends FieldType<FormlyFieldConfig>
  implements OnInit
{
  readonly T = T;
  readonly updates = inject(UpdateCheckService);
  readonly isSaving = signal(false);
  private readonly _snack = inject(SnackService);

  ngOnInit(): void {
    this.updates.init();
  }

  async toggle(isEnabled: boolean, source: MatCheckbox): Promise<void> {
    if (this.isSaving()) return;
    this.isSaving.set(true);
    try {
      await this.updates.setAutomaticChecks(isEnabled);
    } catch {
      this._snack.open({ type: 'ERROR', msg: T.APP.UPDATE_CHECK.SETTING_ERROR });
    } finally {
      this.isSaving.set(false);
      // Failed writes must not leave Material's internal checked state stale.
      source.checked = this.updates.state().isAutomaticCheckEnabled;
    }
  }
}
