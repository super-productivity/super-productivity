import {
  AfterRenderRef,
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  OnInit,
  afterNextRender,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FieldType } from '@ngx-formly/material';
import { MaterialIconsLoaderService } from '../../../ui/material-icons-loader.service';
import { FormlyFieldConfig, FormlyModule } from '@ngx-formly/core';
import { MatIcon } from '@angular/material/icon';
import { MatInput, MatSuffix } from '@angular/material/input';
import { FormsModule } from '@angular/forms';
import { MatAutocomplete, MatAutocompleteTrigger } from '@angular/material/autocomplete';
import { MatOption } from '@angular/material/core';
import { IS_ELECTRON } from '../../../app.constants';
import { MatTooltip } from '@angular/material/tooltip';
import { containsEmoji, extractFirstEmoji } from '../../../util/extract-first-emoji';
import { isSingleEmoji } from '../../../util/extract-first-emoji';
import { startWith } from 'rxjs/operators';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Log } from '../../../core/log';

@Component({
  selector: 'icon-input',
  templateUrl: './icon-input.component.html',
  styleUrls: ['./icon-input.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatIcon,
    MatInput,
    FormsModule,
    MatAutocompleteTrigger,
    FormlyModule,
    MatAutocomplete,
    MatOption,
    MatSuffix,
    MatTooltip,
  ],
})
export class IconInputComponent extends FieldType<FormlyFieldConfig> implements OnInit {
  filteredIcons = signal<string[]>([]);
  isEmoji = signal(false);
  isInputFocused = false;
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _injector = inject(Injector);
  private _iconLoader = inject(MaterialIconsLoaderService);
  private readonly _autocompleteTrigger = viewChild(MatAutocompleteTrigger);
  private _openPanelRef?: AfterRenderRef;
  // Invalidates in-flight icon loads when the panel closes, Escape is pressed, or the field is destroyed
  private _loadToken = 0;
  // Guards against duplicate processing when Windows emoji picker triggers multiple events
  private _lastSetValue: string | null = null;

  protected readonly IS_ELECTRON = IS_ELECTRON;
  isLinux = IS_ELECTRON && window.ea.isLinux();

  get type(): string {
    return this.to.type || 'text';
  }

  ngOnInit(): void {
    this._destroyRef.onDestroy(() => {
      this._invalidatePendingLoads();
    });
    this.formControl.valueChanges
      .pipe(startWith(this.formControl.value), takeUntilDestroyed(this._destroyRef))
      .subscribe((val: string | null) => {
        this.isEmoji.set(containsEmoji(val || ''));
      });
  }

  trackByIndex(i: number, p: any): number {
    return i;
  }

  async onInputClick(): Promise<void> {
    const loadToken = this._loadToken;
    // Show initial icons when the field is clicked and no filter applied yet
    if (this.filteredIcons().length === 0) {
      const currentValue = this.formControl.value || '';

      try {
        if (currentValue) {
          // If there's a current value, filter by it
          // A click is a new user action, so ignore the last programmatic value guard
          this._lastSetValue = null;
          await this.onInputValueChange(currentValue);
        } else {
          // Show first 50 icons when empty
          const icons = await this._iconLoader.loadIcons();
          if (loadToken !== this._loadToken) {
            return;
          }
          this.filteredIcons.set(icons.slice(0, 50));
        }
      } catch (error) {
        if (loadToken !== this._loadToken) {
          return;
        }
        Log.err('Failed to load material icons:', error);
        this.filteredIcons.set([]);
        return;
      }
      if (loadToken !== this._loadToken) {
        return;
      }
    }
    // Open after the new options are rendered, also when suggestions were loaded before
    this._openPanelAfterRender();
  }

  onInputKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this._invalidatePendingLoads();
      return;
    }
    if (
      event.key === 'ArrowDown' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !this._autocompleteTrigger()?.panelOpen
    ) {
      void this.onInputClick();
    }
  }

  onInputFocus(): void {
    // Only track focus here; plain focus must not open the suggestions
    this.isInputFocused = true;
  }

  onInputBlur(): void {
    this.isInputFocused = false;
  }

  private _openPanelAfterRender(): void {
    this._openPanelRef?.destroy();
    this._openPanelRef = afterNextRender(
      () => {
        this._openPanelRef = undefined;
        this._autocompleteTrigger()?.openPanel();
      },
      { injector: this._injector },
    );
  }

  onPanelClosed(): void {
    // Drop pending opens and results so closing the panel is not undone by a late load
    this._invalidatePendingLoads();
    // Clear the options so a later plain focus cannot reopen the panel on its own
    this.filteredIcons.set([]);
  }

  private _invalidatePendingLoads(): void {
    this._loadToken++;
    this._openPanelRef?.destroy();
    this._openPanelRef = undefined;
  }

  async onInputValueChange(val: string): Promise<void> {
    const loadToken = this._loadToken;
    // Skip if this is the value we just set programmatically (prevents double processing)
    if (val === this._lastSetValue) {
      this._lastSetValue = null;
      return;
    }

    try {
      const icons = await this._iconLoader.loadIcons();
      if (loadToken !== this._loadToken) {
        return;
      }
      // The option selection can arrive before the icon list finishes loading
      if (val === this._lastSetValue) {
        this._lastSetValue = null;
        return;
      }
      const arr = icons.filter(
        (icoStr) => icoStr && icoStr.toLowerCase().includes(val.toLowerCase()),
      );
      arr.length = Math.min(150, arr.length);
      this.filteredIcons.set(arr);
      if (this.isInputFocused) {
        this._openPanelAfterRender();
      }

      const hasEmoji = containsEmoji(val);

      if (hasEmoji) {
        const firstEmoji = extractFirstEmoji(val);

        if (firstEmoji) {
          this._lastSetValue = firstEmoji;
          this.formControl.setValue(firstEmoji);
          this.isEmoji.set(true);
        } else {
          this._lastSetValue = '';
          this.formControl.setValue('');
          this.isEmoji.set(false);
        }
      } else if (!val) {
        this._lastSetValue = '';
        this.formControl.setValue('');
        this.isEmoji.set(false);
      } else {
        this.isEmoji.set(false);
      }
    } catch (error) {
      if (loadToken !== this._loadToken) {
        return;
      }
      Log.err('Failed to filter icons:', error);
      this.filteredIcons.set([]);
    }
  }

  onIconSelect(icon: string): void {
    this._lastSetValue = icon;
    this.formControl.setValue(icon);
    const emojiCheck = isSingleEmoji(icon);
    this.isEmoji.set(emojiCheck && !this.filteredIcons().includes(icon));
  }

  openEmojiPicker(): void {
    if (IS_ELECTRON) {
      window.ea.showEmojiPanel();
    }
  }

  onPaste(event: ClipboardEvent): void {
    event.preventDefault();

    const pastedText = event.clipboardData?.getData('text') || '';

    if (pastedText) {
      const firstEmoji = extractFirstEmoji(pastedText);

      if (firstEmoji && isSingleEmoji(firstEmoji)) {
        this._lastSetValue = firstEmoji;
        this.formControl.setValue(firstEmoji);
        this.isEmoji.set(true);
      }
    }
  }

  // onKeyDown(ev: KeyboardEvent): void {
  //   if (ev.key === 'Enter') {
  //     const ico = (ev as any)?.target?.value;
  //     if (this.filteredIcons.includes(ico)) {
  //       this.onIconSelect(ico);
  //     }
  //   }
  // }
}
