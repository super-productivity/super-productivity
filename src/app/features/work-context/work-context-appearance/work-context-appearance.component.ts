import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MAT_BOTTOM_SHEET_DATA, MatBottomSheetRef } from '@angular/material/bottom-sheet';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatButtonToggle, MatButtonToggleGroup } from '@angular/material/button-toggle';
import { MatIcon } from '@angular/material/icon';
import { MatSlider, MatSliderThumb } from '@angular/material/slider';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom, Observable } from 'rxjs';
import { T } from '../../../t.const';
import { IS_ELECTRON } from '../../../app.constants';
import { ColorSwatchesComponent } from '../../../ui/color-swatches/color-swatches.component';
import { DialogPromptComponent } from '../../../ui/dialog-prompt/dialog-prompt.component';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import { WorkContextThemeCfg, WorkContextType } from '../work-context.model';
import {
  DEFAULT_BACKGROUND_OVERLAY_OPACITY,
  DEFAULT_TAG_COLOR,
  isBackgroundImageSet,
  MAX_BACKGROUND_IMAGE_BLUR,
  normalizeBackgroundImageBlur,
} from '../work-context.const';
import { getStoredThemeOrDefault } from '../work-context-default-theme.util';
import { GlobalThemeService } from '../../../core/theme/global-theme.service';
import { BackgroundImageSourceService } from '../../../core/theme/background-image-source.service';
import { resolveBgImageToDataUrl } from '../../../core/theme/resolve-bg-image-to-data-url.util';

export interface WorkContextAppearanceData {
  contextId: string;
  isProject: boolean;
}

/** Which background field a picked photo goes to. */
type ImageTarget = 'both' | 'light' | 'dark';

/**
 * Quick color and background editor for one project or tag. Every change is
 * written right away as a single update, so the page behind it previews the
 * result; Reset writes back what the item had when the picker opened.
 * Opened as a dialog on desktop and as a bottom sheet on phones.
 */
@Component({
  selector: 'work-context-appearance',
  templateUrl: './work-context-appearance.component.html',
  styleUrl: './work-context-appearance.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ColorSwatchesComponent,
    MatButton,
    MatButtonToggle,
    MatButtonToggleGroup,
    MatIconButton,
    MatIcon,
    MatSlider,
    MatSliderThumb,
    MatTooltip,
    TranslatePipe,
  ],
})
export class WorkContextAppearanceComponent {
  private _dialogRef = inject(MatDialogRef, { optional: true });
  private _sheetRef = inject(MatBottomSheetRef, { optional: true });
  private _data: WorkContextAppearanceData =
    inject<WorkContextAppearanceData | null>(MAT_DIALOG_DATA, { optional: true }) ??
    inject<WorkContextAppearanceData>(MAT_BOTTOM_SHEET_DATA);
  private _projectService = inject(ProjectService);
  private _tagService = inject(TagService);
  private _matDialog = inject(MatDialog);
  private _imageSource = inject(BackgroundImageSourceService);
  private _globalThemeService = inject(GlobalThemeService);

  readonly T = T;
  readonly MAX_BLUR = MAX_BACKGROUND_IMAGE_BLUR;
  readonly isPickerBusy = this._imageSource.isPickerBusy;
  readonly isUnsplashAvailable = this._imageSource.isUnsplashAvailable();

  private readonly _entity = toSignal<Project | Tag | undefined>(
    this._data.isProject
      ? this._projectService.getByIdLive$(this._data.contextId)
      : (this._tagService.getTagById$(this._data.contextId) as Observable<
          Tag | undefined
        >),
  );

  readonly theme = computed<WorkContextThemeCfg>(() => {
    const entity = this._entity();
    return entity
      ? getStoredThemeOrDefault(entity, this._type)
      : getStoredThemeOrDefault({ id: this._data.contextId }, this._type);
  });

  /** The color the item renders with (a tag's own color wins over the default primary). */
  readonly color = computed<string | undefined>(() => {
    const primary = this.theme().primary;
    const tagColor = this._data.isProject
      ? undefined
      : (this._entity() as Tag | undefined)?.color;
    return tagColor && (!primary || primary === DEFAULT_TAG_COLOR) ? tagColor : primary;
  });

  readonly imageTarget = signal<ImageTarget>('both');
  readonly image = computed<string | null>(() => {
    const t = this.theme();
    const target = this.imageTarget();
    const img =
      target === 'both'
        ? t.backgroundImageLight || t.backgroundImageDark
        : target === 'dark'
          ? t.backgroundImageDark
          : t.backgroundImageLight;
    return isBackgroundImageSet(img) ? img : null;
  });
  readonly hasAnyImage = computed(
    () =>
      isBackgroundImageSet(this.theme().backgroundImageDark) ||
      isBackgroundImageSet(this.theme().backgroundImageLight),
  );
  readonly dim = computed(
    () => this.theme().backgroundOverlayOpacity ?? DEFAULT_BACKGROUND_OVERLAY_OPACITY,
  );
  readonly blur = computed(() =>
    normalizeBackgroundImageBlur(this.theme().backgroundImageBlur),
  );

  readonly previewUrl = signal<string | null>(null);
  /** An `image:` reference this device has no file for (uploaded elsewhere). */
  readonly isImageMissing = signal(false);
  readonly hasEdited = signal(false);

  private readonly _type = this._data.isProject
    ? WorkContextType.PROJECT
    : WorkContextType.TAG;
  private readonly _snapshot = untracked(() => ({
    theme: this.theme(),
    tagColor: this._data.isProject
      ? undefined
      : (this._entity() as Tag | undefined)?.color,
  }));

  constructor() {
    this.imageTarget.set(this._openingTarget());

    effect((onCleanup) => {
      const img = this.image();
      let isStale = false;
      onCleanup(() => (isStale = true));
      resolveBgImageToDataUrl(img).then((url) => {
        if (isStale) {
          return;
        }
        this.previewUrl.set(url);
        // Only device uploads can be absent on this device; other unreadable
        // values just show no preview.
        this.isImageMissing.set(!!img && img.startsWith('image:') && !url);
      });
    });
  }

  selectColor(color: string): void {
    if (color === this.color()) {
      return;
    }
    this._save({ primary: color }, color);
  }

  onCustomColor(event: Event): void {
    this.selectColor((event.target as HTMLInputElement).value);
  }

  async upload(fileInput: HTMLInputElement): Promise<void> {
    if (!IS_ELECTRON) {
      fileInput.click();
      return;
    }
    this._setImage(await this._imageSource.pickFromComputer());
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) {
      this._setImage(await this._imageSource.importFile(file));
    }
  }

  async pickFromUnsplash(): Promise<void> {
    this._setImage(await this._imageSource.pickFromUnsplash());
  }

  async pickFromLink(): Promise<void> {
    const current = this.image();
    const url: string | undefined = await firstValueFrom(
      this._matDialog
        .open(DialogPromptComponent, {
          data: {
            placeholder: T.F.PROJECT.FORM_THEME.L_IMAGE_LINK,
            txtValue: current && /^https?:/.test(current) ? current : '',
          },
        })
        .afterClosed(),
    );
    this._setImage(url?.trim() || null);
  }

  removeImage(): void {
    this._writeImage(null);
  }

  editImageFor(target: ImageTarget): void {
    this.imageTarget.set(target);
  }

  /** Back to one photo: the one shown now goes to both modes. */
  useSameImage(): void {
    const t = this.theme();
    const img = this.image() || t.backgroundImageLight || t.backgroundImageDark || null;
    this.imageTarget.set('both');
    // Without any photo there is nothing to merge; skip the no-op write.
    if (this.hasAnyImage()) {
      this._writeImage(img);
    }
  }

  // Bound to the native change event (release or key press), not valueChange,
  // which also fires on press: one gesture = one update. Unchanged values skip.
  setDim(value: number): void {
    if (value !== this.dim()) {
      this._save({ backgroundOverlayOpacity: value });
    }
  }

  setBlur(value: number): void {
    if (value !== this.blur()) {
      this._save({ backgroundImageBlur: value });
    }
  }

  reset(): void {
    this._write(this._snapshot.theme, this._snapshot.tagColor ?? null);
    this.imageTarget.set(this._openingTarget());
    this.hasEdited.set(false);
  }

  close(): void {
    this._dialogRef?.close();
    this._sheetRef?.dismiss();
  }

  /** Split per mode only when the stored photos differ, showing the current mode. */
  private _openingTarget(): ImageTarget {
    const { backgroundImageDark, backgroundImageLight } = this._snapshot.theme;
    if ((backgroundImageDark || null) === (backgroundImageLight || null)) {
      return 'both';
    }
    return this._globalThemeService.isDarkTheme() ? 'dark' : 'light';
  }

  /** Ignores a cancelled or failed pick (null). */
  private _setImage(value: string | null): void {
    if (value) {
      this._writeImage(value);
    }
  }

  private _writeImage(value: string | null): void {
    const target = this.imageTarget();
    this._save({
      ...(target !== 'light' ? { backgroundImageDark: value } : {}),
      ...(target !== 'dark' ? { backgroundImageLight: value } : {}),
    });
  }

  private _save(changes: Partial<WorkContextThemeCfg>, tagColor?: string): void {
    this._write({ ...this.theme(), ...changes }, tagColor);
    this.hasEdited.set(true);
  }

  // One update per user intent = one synced op. The full theme is written, as
  // the settings dialog does, so a theme-less item gets a complete one. No
  // snack: the page previews each pick, and on mobile the snack would cover
  // the picker's controls.
  private _write(theme: WorkContextThemeCfg, tagColor?: string | null): void {
    const id = this._data.contextId;
    if (this._data.isProject) {
      this._projectService.update(id, { theme }, true);
    } else {
      this._tagService.updateTag(
        id,
        { theme, ...(tagColor !== undefined ? { color: tagColor } : {}) },
        true,
      );
    }
  }
}
