import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { FormlyFieldConfig, FormlyFormOptions, FormlyModule } from '@ngx-formly/core';
import { FormsModule, ReactiveFormsModule, UntypedFormGroup } from '@angular/forms';
import { MAT_SELECT_CONFIG } from '@angular/material/select';
import { GlobalConfigFormSectionKey } from '../global-config.model';
import { ProjectCfgFormKey } from '../../project/project.model';
import { T } from '../../../t.const';
import { exists } from '../../../util/exists';
import { adjustToLiveFormlyForm } from '../../../util/adjust-to-live-formly-form';
import { Log } from '../../../core/log';
import { isShallowEqual } from '../../../util/is-shallow-equal';

@Component({
  selector: 'config-form',
  templateUrl: './config-form.component.html',
  styleUrls: ['./config-form.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: MAT_SELECT_CONFIG,
      useValue: { canSelectNullableOptions: true },
    },
  ],
  imports: [FormsModule, ReactiveFormsModule, FormlyModule],
})
export class ConfigFormComponent {
  T: typeof T = T;
  cfg = input.required<Record<string, unknown>>();
  formCfg = input.required<FormlyFieldConfig[]>();
  sectionKey = input<GlobalConfigFormSectionKey | ProjectCfgFormKey>();
  fields = computed(() => adjustToLiveFormlyForm(this.formCfg()));
  // formly (`immutable: true`) re-creates every field, dropping focus, unless
  // [model] is the object it last emitted. The store hands a saved section back
  // as a fresh but equal object, so keep the current model then (#8447). The
  // same goes for a save that comes back after a newer, invalid and so unsaved
  // edit ("183" typed on the way to "1830"): it is no change from elsewhere.
  model = linkedSignal<Record<string, unknown>, Record<string, unknown>>({
    source: this.cfg,
    computation: (cfg, previous) => {
      const isEcho = !!this._lastSaved && !!cfg && isShallowEqual(cfg, this._lastSaved);
      if (cfg && previous?.value && (isShallowEqual(cfg, previous.value) || isEcho)) {
        return previous.value;
      }
      // a change from elsewhere: a later return to the old save is one too
      this._lastSaved = undefined;
      return cfg;
    },
  });
  private _lastSaved?: Record<string, unknown>;

  save = output<{
    sectionKey: GlobalConfigFormSectionKey | ProjectCfgFormKey;
    config: unknown;
  }>();
  form: UntypedFormGroup = new UntypedFormGroup({});
  options: FormlyFormOptions = {};

  updateCfg(cfg: Record<string, unknown>): void {
    if (!cfg) {
      throw new Error('No config for ' + this.sectionKey());
    }
    this.model.set(cfg);

    // Mark all fields as touched to show validation errors
    this.form.markAllAsTouched();
    this.form.updateValueAndValidity();

    if (this.form.valid) {
      this._lastSaved = cfg;
      this.save.emit({
        sectionKey: exists(this.sectionKey()),
        config: cfg,
      });
    } else {
      // Update validity to ensure error messages are shown
      this.form.updateValueAndValidity();
      Log.err('Form is invalid, not saving config:', this.form.errors);
    }
  }
}
