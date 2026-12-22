import {
  Component,
  Input,
  Output,
  EventEmitter,
  ChangeDetectionStrategy,
  forwardRef,
  signal,
  computed,
  effect,
  input,
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';

@Component({
  standalone: true,
  selector: 'rating-control',
  imports: [MatIconModule, TranslatePipe],
  templateUrl: './rating-control.component.html',
  styleUrls: ['./rating-control.component.scss'],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => RatingControlComponent),
      multi: true,
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RatingControlComponent implements ControlValueAccessor {
  /** 0..maxRating (inclusive). Default 5. */
  readonly maxRating = input(5);
  /** Disable user interaction. */
  @Input() disabled = false;
  /** Make read-only (focusable for a11y, but not clickable). */
  @Input() readonly = false;

  @Input() ariaLabel = '';
  @Input() ratingLabelKeys: readonly string[] = [];
  @Input() activeIcon = 'star';
  @Input() inactiveIcon = 'star_border';
  @Input() allowClear = true;

  /** Emits on change (0..maxRating). */
  @Output() valueChange = new EventEmitter<number>();

  // Internal state
  private _value = signal(0); // committed
  private _hover = signal<number | null>(null); // preview index or null

  value = computed(() => this._hover() ?? this._value());

  ratings = computed(() => Array.from({ length: this.maxRating() }, (_, i) => i + 1));

  constructor() {
    // Ensure value never exceeds maxRating if input changes dynamically
    effect(() => {
      if (this._value() > this.maxRating()) this._value.set(this.maxRating());
    });
  }

  // ControlValueAccessor
  onChange: (v: number) => void = () => {};
  onTouched: () => void = () => {};

  writeValue(v: number): void {
    const next = this.sanitize(v);
    this._value.set(next);
  }
  registerOnChange(fn: (v: number) => void): void {
    this.onChange = fn;
  }
  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }
  setDisabledState(isDisabled: boolean): void {
    this.disabled = isDisabled;
  }

  // UI handlers
  setValue(v: number): void {
    if (this.disabled || this.readonly) return;
    const next = this.sanitize(v);
    if (next === this._value()) {
      this._hover.set(null);
      this.onTouched();
      return;
    }
    this._value.set(next);
    this._hover.set(null);
    this.onChange(next);
    this.valueChange.emit(next);
    this.onTouched();
  }
  preview(v: number | null): void {
    if (this.disabled || this.readonly) return;
    this._hover.set(v);
  }
  handleClick(idx: number): void {
    if (this.disabled || this.readonly) return;
    const committed = this._value();
    if (committed === idx && !this.allowClear) return;
    const next = committed === idx ? 0 : idx;
    this.setValue(next);
  }
  isActive(idx: number): boolean {
    return this.value() >= idx;
  }
  track = (_: number, v: number): number => v;

  // Keyboard a11y: Left/Down -> -1, Right/Up -> +1, Home -> first/empty, End -> max
  onKeydown(ev: KeyboardEvent): void {
    if (this.disabled || this.readonly) return;
    const key = ev.key;
    if (key === 'ArrowRight' || key === 'ArrowUp') {
      ev.preventDefault();
      this.setValue(Math.min(this._value() + 1, this.maxRating()));
    } else if (key === 'ArrowLeft' || key === 'ArrowDown') {
      ev.preventDefault();
      const current = this._value();
      const next = current === 0 ? 0 : Math.max(this.allowClear ? 0 : 1, current - 1);
      this.setValue(next);
    } else if (key === 'Home') {
      ev.preventDefault();
      this.setValue(this.allowClear ? 0 : 1);
    } else if (key === 'End') {
      ev.preventDefault();
      this.setValue(this.maxRating());
    } else if (key === ' ' || key === 'Enter') {
      ev.preventDefault();
      this.setValue(this.value()); // commit preview or current
    }
  }

  private sanitize(v: number): number {
    if (!Number.isFinite(v)) return 0;
    return Math.max(0, Math.min(this.maxRating(), Math.round(v)));
  }
}
