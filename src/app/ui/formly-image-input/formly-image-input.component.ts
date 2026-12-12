import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { FieldType } from '@ngx-formly/material';
import { FormlyFieldConfig, FormlyModule } from '@ngx-formly/core';
import { MatInput } from '@angular/material/input';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../t.const';
import { IS_ELECTRON } from '../../app.constants';
import { BackgroundImageSourceService } from '../../core/theme/background-image-source.service';

@Component({
  selector: 'formly-image-input',
  standalone: true,
  imports: [
    FormsModule,
    ReactiveFormsModule,
    FormlyModule,
    MatInput,
    MatButton,
    MatIcon,
    TranslatePipe,
  ],
  templateUrl: './formly-image-input.component.html',
  styleUrls: ['./formly-image-input.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FormlyImageInputComponent extends FieldType<FormlyFieldConfig> {
  private _imageSource = inject(BackgroundImageSourceService);
  readonly T = T;
  readonly IS_ELECTRON = IS_ELECTRON;
  readonly isPickerBusy = this._imageSource.isPickerBusy;

  get isUnsplashAvailable(): boolean {
    return this._imageSource.isUnsplashAvailable();
  }

  async openFileExplorer(): Promise<void> {
    if (!this.IS_ELECTRON || this.isPickerBusy()) {
      return;
    }
    const ref = await this._imageSource.pickFromComputer();
    if (ref) {
      this.formControl.setValue(ref);
    }
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) {
      return;
    }
    const ref = await this._imageSource.importFile(file);
    if (ref) {
      this.formControl.setValue(ref);
    }
  }

  async openUnsplashPicker(): Promise<void> {
    const url = await this._imageSource.pickFromUnsplash();
    if (url) {
      this.formControl.setValue(url);
    }
  }
}
