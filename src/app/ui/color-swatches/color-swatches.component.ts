import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../t.const';
import { PRESET_COLORS } from '../work-context-color';

/**
 * Grid of the preset colors plus a "custom color" swatch. The custom swatch
 * only emits `customClick`: the native color input has to live in the parent,
 * which may outlive this grid (e.g. a popup that closes on click).
 */
@Component({
  selector: 'color-swatches',
  templateUrl: './color-swatches.component.html',
  styleUrl: './color-swatches.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, TranslatePipe],
})
export class ColorSwatchesComponent {
  readonly value = input<string | undefined>();
  readonly columns = input(5);
  readonly colorSelect = output<string>();
  readonly customClick = output<void>();

  readonly T = T;
  readonly presetColors = PRESET_COLORS;
  readonly isPresetColor = computed(() => this.presetColors.includes(this.value() ?? ''));
  readonly gridColumns = computed(() => `repeat(${this.columns()}, 1fr)`);
}
