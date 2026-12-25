import { ChangeDetectionStrategy, Component, signal, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { SplitComponent } from './split.component';

const CONTAINER_HEIGHT = 400;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SplitComponent],
  template: `
    <div
      #containerEl
      style="position: relative; height: ${CONTAINER_HEIGHT}px"
    >
      <div #splitTopEl></div>
      <div
        #splitBottomEl
        style="position: relative"
      >
        <split
          [containerEl]="containerEl"
          [counter]="counter()"
          [splitBottomEl]="$any(splitBottomEl)"
          [splitPos]="100"
          [splitTopEl]="$any(splitTopEl)"
        ></split>
      </div>
    </div>
  `,
})
class HostComponent {
  readonly counter = signal(0);
  readonly split = viewChild.required(SplitComponent);
}

describe('SplitComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let button: HTMLButtonElement;

  const pos = (): number => fixture.componentInstance.split().pos;
  /** Where the pointer is when it holds the tab; the line is somewhere below. */
  const tabY = (): number => button.getBoundingClientRect().top + 10;

  const press = (clientY: number): void => {
    button.dispatchEvent(new PointerEvent('pointerdown', { clientY, bubbles: true }));
  };
  const moveTo = async (clientY: number): Promise<void> => {
    document.dispatchEvent(new PointerEvent('pointermove', { clientY }));
    // The line moves with the frames.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    fixture.detectChanges();
  };
  /** A pointer sends its click after the release; `detail` 0 is the keyboard. */
  const release = (type: 'pointerup' | 'pointercancel' = 'pointerup'): void => {
    document.dispatchEvent(new PointerEvent(type));
    if (type === 'pointerup') {
      click(1);
    }
  };
  const click = (detail: number): void => {
    button.dispatchEvent(new MouseEvent('click', { detail, bubbles: true }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [provideTranslateService()],
    });
    fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    button = fixture.nativeElement.querySelector('split button');
  });

  it('opens and closes on a click or tap', () => {
    press(tabY());
    release();
    expect(pos()).toBe(50);
    expect(button.getAttribute('aria-expanded')).toBe('true');

    press(tabY());
    release();
    expect(pos()).toBe(100);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('counts a press with a small slip as a click', async () => {
    const y = tabY();
    press(y);
    await moveTo(y - 4);
    release();
    expect(pos()).toBe(50);
  });

  it('follows a drag from where the line is and stays there', async () => {
    const y = tabY();
    press(y);
    await moveTo(y - 100);
    expect(pos()).toBeCloseTo(75, 1);

    release();
    expect(pos()).toBeCloseTo(75, 1);

    // Nothing follows the pointer anymore.
    await moveTo(y - 200);
    expect(pos()).toBeCloseTo(75, 1);
  });

  it('stops at the edges', async () => {
    const y = tabY();
    press(y);
    await moveTo(y - CONTAINER_HEIGHT - 100);
    expect(pos()).toBe(0);
    await moveTo(y + 100);
    expect(pos()).toBe(100);
    release();
  });

  it('ends the drag when the browser takes over the pointer', async () => {
    const y = tabY();
    press(y);
    await moveTo(y - 100);
    release('pointercancel');
    await moveTo(y - 200);
    expect(pos()).toBeCloseTo(75, 1);
  });

  it('opens with the keyboard, also after a drag', async () => {
    const y = tabY();
    press(y);
    await moveTo(y - 100);
    release();

    click(0);
    expect(pos()).toBe(50);
  });

  it('shows how many tasks the backlog has', () => {
    expect(button.querySelector('.tabular-nums')).toBeNull();

    fixture.componentInstance.counter.set(3);
    fixture.detectChanges();
    expect(button.querySelector('.tabular-nums')?.textContent).toContain('3');
  });
});
