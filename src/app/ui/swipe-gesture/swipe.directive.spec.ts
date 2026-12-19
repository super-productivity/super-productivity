import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { claimTouchStartForEdgeSwipe } from './edge-swipe-claim';
import { SwipeDirective } from './swipe.directive';

@Component({
  imports: [SwipeDirective],
  template: `
    <div
      swipeGesture
      [swipeYieldsToContent]="isYielding()"
      (swipeleft)="count = count + 1"
    >
      <p class="plain">text</p>
      <input />
      <div
        class="scroller"
        style="width: 100px; overflow-x: auto; white-space: nowrap"
      >
        <span style="display: inline-block; width: 300px">wide</span>
      </div>
    </div>
  `,
})
class HostComponent {
  readonly isYielding = signal(true);
  count = 0;
}

describe('SwipeDirective', () => {
  let fixture: ComponentFixture<HostComponent>;

  const swipeLeftFrom = (selector: string, isClaimed = false): number => {
    const target = fixture.nativeElement.querySelector(selector) as HTMLElement;
    const dispatch = (type: string, clientX: number): void => {
      const touch = new Touch({ identifier: 1, target, clientX, clientY: 0 });
      const event = new TouchEvent(type, { changedTouches: [touch], bubbles: true });
      if (isClaimed && type === 'touchstart') {
        claimTouchStartForEdgeSwipe(event);
      }
      target.dispatchEvent(event);
    };
    dispatch('touchstart', 200);
    dispatch('touchend', 50);
    return fixture.componentInstance.count;
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
  });

  it('emits for a swipe over plain content', () => {
    expect(swipeLeftFrom('.plain')).toBe(1);
  });

  it('leaves form controls and sideways scrollers their own touch', () => {
    expect(swipeLeftFrom('input')).toBe(0);
    expect(swipeLeftFrom('.scroller span')).toBe(0);
  });

  it('ignores a touch the nav drawer edge swipe has taken', () => {
    expect(swipeLeftFrom('.plain', true)).toBe(0);
  });

  it('takes every touch unless asked to yield', () => {
    fixture.componentInstance.isYielding.set(false);
    fixture.detectChanges();

    expect(swipeLeftFrom('input', true)).toBe(1);
  });
});
