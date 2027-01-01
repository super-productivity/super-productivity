import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  inject,
  Input,
  input,
  output,
  Renderer2,
} from '@angular/core';
import { animationFrameScheduler, fromEvent, merge } from 'rxjs';
import { filter, observeOn, takeUntil, tap } from 'rxjs/operators';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';

const ANIMATABLE_CLASS = 'isAnimatable';
/** A press that moves less than this is a click or a tap. */
const DRAG_THRESHOLD_PX = 5;

@Component({
  selector: 'split',
  templateUrl: './split.component.html',
  styleUrls: ['./split.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, TranslatePipe],
})
export class SplitComponent implements AfterViewInit {
  private _renderer = inject(Renderer2);
  private _elRef = inject<ElementRef<HTMLElement>>(ElementRef);

  readonly T = T;
  readonly splitTopEl = input<ElementRef>();
  readonly splitBottomEl = input<ElementRef>();
  readonly containerEl = input<HTMLElement>();
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() counter?: number;
  readonly isAnimateBtn = input<boolean>();
  readonly posChanged = output<number>();

  pos: number = 100;
  private _isDrag: boolean = false;
  private _isViewInitialized: boolean = false;

  // TODO: Skipped for migration because:
  //  Accessor inputs cannot be migrated as they are too complex.
  @Input() set splitPos(pos: number) {
    if (pos !== this.pos) {
      this._updatePos(pos, true);

      if (this._isViewInitialized) {
        this._renderer.addClass(this.splitTopEl(), ANIMATABLE_CLASS);
        this._renderer.addClass(this.splitBottomEl(), ANIMATABLE_CLASS);
      }
    }
  }

  ngAfterViewInit(): void {
    this._isViewInitialized = true;
    this._updatePos(this.pos, false);
    this._renderer.addClass(this.splitTopEl(), ANIMATABLE_CLASS);
    this._renderer.addClass(this.splitBottomEl(), ANIMATABLE_CLASS);
  }

  toggle(): void {
    this._renderer.addClass(this.splitTopEl(), ANIMATABLE_CLASS);
    this._renderer.addClass(this.splitBottomEl(), ANIMATABLE_CLASS);
    let newPos = 50;
    if (this.pos > 45 && this.pos < 55) {
      newPos = 100;
    }
    this._updatePos(newPos);
  }

  onPointerDown(down: PointerEvent): void {
    this._isDrag = false;
    // The tab hangs beside the line: keep the distance, so the line doesn't jump.
    const lineOffset =
      down.clientY - this._elRef.nativeElement.getBoundingClientRect().top;
    const release$ = merge(
      fromEvent(document, 'pointerup'),
      fromEvent(document, 'pointercancel'),
    );
    fromEvent<PointerEvent>(document, 'pointermove')
      .pipe(
        takeUntil(release$),
        filter(
          (move) =>
            this._isDrag || Math.abs(move.clientY - down.clientY) > DRAG_THRESHOLD_PX,
        ),
        tap(() => (this._isDrag = true)),
        // Move with the frames to avoid layout thrash.
        observeOn(animationFrameScheduler),
      )
      .subscribe((move) => this._moveLineTo(move.clientY - lineOffset));
  }

  /** Click, tap, or Enter and Space, which have no `detail`. */
  onClick(ev: MouseEvent): void {
    // Releasing a drag on the tab clicks it, too.
    if (ev.detail === 0 || !this._isDrag) {
      this.toggle();
    }
  }

  private _moveLineTo(clientY: number): void {
    const containerEl = this.containerEl();
    if (!containerEl) {
      throw new Error('No container el');
    }

    this._renderer.removeClass(this.splitTopEl(), ANIMATABLE_CLASS);
    this._renderer.removeClass(this.splitBottomEl(), ANIMATABLE_CLASS);
    const percentage =
      ((clientY - containerEl.getBoundingClientRect().top) / containerEl.offsetHeight) *
      100;
    this._updatePos(Math.min(100, Math.max(0, percentage)));
  }

  private _updatePos(pos: number | undefined, isWasOutsideChange: boolean = false): void {
    if (typeof pos !== 'number') {
      throw new Error('Invalid pos');
    }

    this.pos = pos;
    const splitTopEl = this.splitTopEl();
    const splitBottomEl = this.splitBottomEl();
    if (splitTopEl && splitBottomEl) {
      this._renderer.setStyle(splitTopEl, 'height', `${pos}%`);
      this._renderer.setStyle(splitBottomEl, 'height', `${100 - pos}%`);
      // this._renderer.setStyle(
      //   this._el.nativeElement,
      //   'top',
      //   `${pos}%`,
      // );

      if (!isWasOutsideChange) {
        this.posChanged.emit(pos);
      }
    }
  }
}
