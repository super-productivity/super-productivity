import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FieldType, FieldTypeConfig } from '@ngx-formly/core';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';

/**
 * Settings row that opens the Appearance picker (`props.onClick`), so color and
 * background are edited in one place.
 */
@Component({
  selector: 'formly-appearance-row',
  template: `
    <button
      type="button"
      class="row"
      (click)="props['onClick']?.()"
    >
      <mat-icon>palette</mat-icon>
      <span class="text">
        {{ T.MH.APPEARANCE | translate }}
        <small>{{ T.F.PROJECT.FORM_THEME.D_APPEARANCE | translate }}</small>
      </span>
      <mat-icon>chevron_right</mat-icon>
    </button>
  `,
  styles: `
    .row {
      display: flex;
      align-items: center;
      gap: var(--s2);
      width: 100%;
      margin-bottom: var(--s2);
      padding: var(--s) 0;
      border: 0;
      background: none;
      color: inherit;
      font: inherit;
      text-align: left;
      cursor: pointer;

      &:focus-visible {
        outline: var(--focus-ring-width) solid var(--focus-ring-color);
        outline-offset: var(--focus-ring-offset);
      }
    }

    .text {
      flex: 1;
    }

    small {
      display: block;
      font-size: var(--font-size-sm);
      color: var(--text-color-less-intense);
    }

    mat-icon {
      color: var(--text-color-less-intense);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, TranslatePipe],
})
export class FormlyAppearanceRowComponent extends FieldType<FieldTypeConfig> {
  readonly T = T;
}
