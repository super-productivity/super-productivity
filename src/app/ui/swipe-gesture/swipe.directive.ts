import {
  Directive,
  ElementRef,
  HostListener,
  inject,
  input,
  output,
} from '@angular/core';
import { isTouchStartClaimedByEdgeSwipe } from './edge-swipe-claim';

/** Parts of a page that use a sideways touch for themselves. */
const OWN_GESTURE_SELECTOR = 'input, textarea, mat-slider, .mat-mdc-tab-header';

/**
 * Simple swipe directive for touch gestures
 * Detects swipe left and swipe right gestures
 */
@Directive({
  selector: '[swipeGesture]',
  standalone: true,
})
export class SwipeDirective {
  readonly swiperight = output<void>();
  readonly swipeleft = output<void>();

  // Configuration options
  readonly swipeThreshold = input(50); // Minimum distance in pixels
  readonly swipeVelocityThreshold = input(0.3); // Minimum velocity in pixels/ms
  readonly swipeMaxTime = input(1000); // Maximum time in ms for a swipe
  readonly swipeEnabled = input(true); // Enable/disable swipe detection
  /**
   * For a swipe area wrapping a whole page: skip touches taken by the nav
   * drawer's edge swipe, a form control or a sideways scroller.
   */
  readonly swipeYieldsToContent = input(false);

  private readonly _el: HTMLElement = inject(ElementRef).nativeElement;

  private swipeStartX = 0;
  private swipeStartY = 0;
  private swipeStartTime = 0;
  private touchIdentifier: number | null = null;

  @HostListener('touchstart', ['$event'])
  onTouchStart(event: TouchEvent): void {
    if (!this.swipeEnabled() || this.touchIdentifier !== null) {
      return;
    }

    if (this.swipeYieldsToContent() && this._isTakenByContent(event)) {
      return;
    }

    const touch = event.changedTouches[0];
    this.touchIdentifier = touch.identifier;
    this.swipeStartX = touch.clientX;
    this.swipeStartY = touch.clientY;
    this.swipeStartTime = Date.now();
  }

  @HostListener('touchend', ['$event'])
  onTouchEnd(event: TouchEvent): void {
    if (!this.swipeEnabled() || this.touchIdentifier === null) {
      return;
    }

    // Find the touch that matches our identifier
    let touch: Touch | null = null;
    for (let i = 0; i < event.changedTouches.length; i++) {
      if (event.changedTouches[i].identifier === this.touchIdentifier) {
        touch = event.changedTouches[i];
        break;
      }
    }

    if (!touch) {
      return;
    }

    const deltaX = touch.clientX - this.swipeStartX;
    const deltaY = touch.clientY - this.swipeStartY;
    const deltaTime = Date.now() - this.swipeStartTime;

    // Reset state
    this.touchIdentifier = null;

    // Check if this qualifies as a swipe
    if (deltaTime > this.swipeMaxTime()) {
      return; // Too slow
    }

    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);

    // Check if horizontal movement is dominant
    if (absX < this.swipeThreshold() || absX < absY * 1.5) {
      return; // Not enough horizontal movement or too much vertical movement
    }

    // Calculate velocity
    const velocity = absX / deltaTime;
    if (velocity < this.swipeVelocityThreshold()) {
      return; // Too slow
    }

    // Emit swipe event
    if (deltaX > 0) {
      this.swiperight.emit();
    } else {
      this.swipeleft.emit();
    }
  }

  @HostListener('touchcancel', ['$event'])
  onTouchCancel(event: TouchEvent): void {
    // Reset state on cancel
    this.touchIdentifier = null;
  }

  private _isTakenByContent(event: TouchEvent): boolean {
    if (isTouchStartClaimedByEdgeSwipe(event)) {
      return true;
    }
    const target = event.target as Element;
    if (target.closest(OWN_GESTURE_SELECTOR)) {
      return true;
    }
    for (let el: Element | null = target; el && el !== this._el; el = el.parentElement) {
      if (
        el.scrollWidth > el.clientWidth &&
        /auto|scroll/.test(getComputedStyle(el).overflowX)
      ) {
        return true;
      }
    }
    return false;
  }
}
