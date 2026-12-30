import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  inject,
} from '@angular/core';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { ReactiveFormsModule, UntypedFormGroup } from '@angular/forms';
import { FormlyFieldConfig, FormlyModule } from '@ngx-formly/core';
import { T } from '../../../t.const';
import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import { WorkContextThemeCfg, WorkContextType } from '../work-context.model';
import { getStoredThemeOrDefault } from '../work-context-default-theme.util';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { buildWorkContextSettingsFormCfg } from './work-context-settings-form-cfg.const';
import { adjustToLiveFormlyForm } from '../../../util/adjust-to-live-formly-form';
import { MatButton } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { SnackService } from 'src/app/core/snack/snack.service';
import { firstValueFrom } from 'rxjs';
import { first } from 'rxjs/operators';
import { WorkContextAppearanceService } from '../work-context-appearance/work-context-appearance.service';

export interface WorkContextSettingsDialogData {
  isProject: boolean;
  entity: Project | Tag;
}

@Component({
  selector: 'dialog-work-context-settings',
  templateUrl: './dialog-work-context-settings.component.html',
  styleUrls: ['./dialog-work-context-settings.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    MatDialogTitle,
    ReactiveFormsModule,
    MatDialogContent,
    FormlyModule,
    MatDialogActions,
    MatButton,
    TranslatePipe,
  ],
})
export class DialogWorkContextSettingsComponent {
  private _data = inject<WorkContextSettingsDialogData>(MAT_DIALOG_DATA);
  private _projectService = inject(ProjectService);
  private _tagService = inject(TagService);
  private _snackService = inject(SnackService);
  private _appearanceService = inject(WorkContextAppearanceService);
  private _cd = inject(ChangeDetectorRef);
  private _matDialogRef =
    inject<MatDialogRef<DialogWorkContextSettingsComponent>>(MatDialogRef);

  T: typeof T = T;
  isProject: boolean = this._data.isProject;
  private readonly _type = this._data.isProject
    ? WorkContextType.PROJECT
    : WorkContextType.TAG;
  entityData: Project | Tag;
  form: UntypedFormGroup = new UntypedFormGroup({});
  fields: FormlyFieldConfig[];

  private _originalEntityData: Project | Tag;

  constructor() {
    const entity = this._data.entity;
    const theme = getStoredThemeOrDefault(entity, this._type);
    this.entityData = { ...entity, theme: { ...theme } } as Project | Tag;
    this._originalEntityData = { ...entity, theme: { ...theme } } as Project | Tag;
    this.fields = adjustToLiveFormlyForm(
      buildWorkContextSettingsFormCfg(this._data.isProject, () => this.openAppearance()),
    );
  }

  onModelChange(model: Project | Tag): void {
    this.entityData = model;
    if (this.form.valid && model.title?.trim()) {
      this._applyChanges(model);
    }
  }

  async openAppearance(): Promise<void> {
    const id = this._data.entity.id;
    await this._appearanceService.open({ contextId: id, isProject: this.isProject });
    const latest: Project | Tag | undefined = this.isProject
      ? await firstValueFrom(this._projectService.getByIdOnce$(id))
      : await firstValueFrom(this._tagService.getTagById$(id).pipe(first()));
    if (!latest) {
      return;
    }
    // The picker saved on its own and has no undo here, so its result becomes
    // the new baseline: later form edits must not write the old theme back,
    // and Cancel must not revert it. Each side gets its own theme copy: formly
    // edits model.theme in place, and the stored one is frozen store state.
    const theme = getStoredThemeOrDefault(latest, this._type);
    const color = this.isProject ? {} : { color: (latest as Tag).color };
    this.entityData = { ...this.entityData, ...color, theme: { ...theme } } as
      | Project
      | Tag;
    this._originalEntityData = {
      ...this._originalEntityData,
      ...color,
      theme: { ...theme },
    } as Project | Tag;
    this._cd.markForCheck();
  }

  done(): void {
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      return;
    }
    this._matDialogRef.close();
  }

  cancelEdit(): void {
    this._applyChanges(this._originalEntityData);
    this._snackService.open({
      type: 'CUSTOM',
      msg: T.F.PROJECT.S.DISCARDED,
      ico: 'history',
    });
    this._matDialogRef.close();
  }

  // Edits save live, so no "updated" snack: on mobile it would cover the
  // dialog's controls on every change. Cancel shows its own snack.
  private _applyChanges(data: Project | Tag): void {
    const theme: WorkContextThemeCfg = { ...data.theme };
    if (this.isProject) {
      const p = data as Project;
      this._projectService.update(
        p.id,
        {
          title: p.title,
          icon: p.icon,
          isEnableBacklog: p.isEnableBacklog,
          theme,
        },
        true,
      );
    } else {
      const t = data as Tag;
      this._tagService.updateTag(t.id, { title: t.title, icon: t.icon, theme }, true);
    }
  }
}
