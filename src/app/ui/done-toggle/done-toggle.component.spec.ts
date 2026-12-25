import { TestBed } from '@angular/core/testing';
import { Component, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { DoneToggleComponent } from './done-toggle.component';

@Component({
  standalone: true,
  imports: [DoneToggleComponent],
  template: `
    <done-toggle
      [isDone]="isDone()"
      [isWontDo]="isWontDo()"
      [isMultiSelectAware]="isMultiSelectAware()"
      [isCurrent]="isCurrent()"
      [isPauseToggle]="isPauseToggle()"
      (toggled)="toggledCount = toggledCount + 1"
    ></done-toggle>
  `,
})
class HostComponent {
  readonly isMultiSelectAware = signal(false);
  readonly isDone = signal(false);
  readonly isWontDo = signal(false);
  readonly isCurrent = signal(false);
  readonly isPauseToggle = signal(false);
  toggledCount = 0;
}

describe('DoneToggleComponent', () => {
  const clickWith = (
    init: MouseEventInit,
  ): { host: HostComponent; ev: MouseEvent; el: HTMLElement } => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    const el = fixture.nativeElement.querySelector('done-toggle') as HTMLElement;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
    return { host: fixture.componentInstance, ev, el };
  };

  it('toggles and stops propagation on a plain click', () => {
    const { host, ev, el } = clickWith({});
    const stopped = spyOn(ev, 'stopPropagation');
    el.dispatchEvent(ev);
    expect(host.toggledCount).toBe(1);
    expect(stopped).toHaveBeenCalled();
  });

  // The Planner uses this same component and has no multi-select, so a
  // modifier click there must keep marking the task done. Bailing
  // unconditionally swallowed the toggle AND let the click bubble to the
  // planner row, which opened the detail panel instead.
  it('toggles on a modifier click when the host is not multi-select aware', () => {
    const { host, ev, el } = clickWith({ ctrlKey: true });
    const stopped = spyOn(ev, 'stopPropagation');
    el.dispatchEvent(ev);
    expect(host.toggledCount).toBe(1);
    // The other half of the reported symptom: the swallowed toggle ALSO let the
    // click reach the planner row, which opened the detail panel. Emitting
    // without stopping here would still leave that behaviour broken.
    expect(stopped).toHaveBeenCalled();
  });

  // A task finished as "won't do" is done, so it keeps the shared `done-check`
  // styling and swaps only the glyph.
  describe('wont do', () => {
    const glyphFor = (isWontDo: boolean): SVGElement | null => {
      const fixture = TestBed.createComponent(HostComponent);
      fixture.componentInstance.isDone.set(true);
      fixture.componentInstance.isWontDo.set(isWontDo);
      fixture.detectChanges();
      return fixture.nativeElement.querySelector('.done-check');
    };

    it('draws a checkmark for a normally completed task', () => {
      const glyph = glyphFor(false);
      expect(glyph?.tagName).toBe('polyline');
      expect(glyph?.classList).not.toContain('done-check--cross');
    });

    it('draws a cross instead of the checkmark', () => {
      const glyph = glyphFor(true);
      expect(glyph?.tagName).toBe('path');
      expect(glyph?.classList).toContain('done-check--cross');
    });
  });

  it('lets a modifier click bubble untouched when the host is multi-select aware', () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.isMultiSelectAware.set(true);
    fixture.detectChanges();
    const el = fixture.nativeElement.querySelector('done-toggle') as HTMLElement;
    const ev = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
    });
    const stopped = spyOn(ev, 'stopPropagation');
    el.dispatchEvent(ev);
    expect(fixture.componentInstance.toggledCount).toBe(0);
    expect(stopped).not.toHaveBeenCalled();
  });

  // #10122: on touch the task row makes the toggle of the task being tracked its
  // pause button. The row's routing is covered by
  // e2e/tests/mobile/done-toggle-play-touch-10122.spec.ts.
  describe('pause toggle', () => {
    const setup = (opts: {
      isPauseToggle: boolean;
      isCurrent: boolean;
    }): { host: HostComponent; el: HTMLElement } => {
      const fixture = TestBed.createComponent(HostComponent);
      fixture.componentInstance.isPauseToggle.set(opts.isPauseToggle);
      fixture.componentInstance.isCurrent.set(opts.isCurrent);
      fixture.detectChanges();
      return {
        host: fixture.componentInstance,
        el: fixture.nativeElement.querySelector('done-toggle') as HTMLElement,
      };
    };

    it('is a button with the play triangle, not a checkbox', () => {
      const { el } = setup({ isPauseToggle: true, isCurrent: true });
      expect(el.getAttribute('role')).toBe('button');
      expect(el.hasAttribute('aria-checked')).toBe(false);
      expect(el.querySelector('.play-indicator')).not.toBeNull();
    });

    it('stays a checkbox without a triangle on a task that is not tracking', () => {
      const { host, el } = setup({ isPauseToggle: false, isCurrent: false });
      expect(el.getAttribute('role')).toBe('checkbox');
      expect(el.getAttribute('aria-checked')).toBe('false');
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(host.toggledCount).toBe(1);
      expect(el.querySelector('.play-indicator')).toBeNull();
    });
  });

  describe('haptic feedback', () => {
    const win = window as { SUPAndroid?: unknown };
    let original: unknown;
    let haptic: jasmine.Spy;

    beforeEach(() => {
      original = win.SUPAndroid;
      haptic = jasmine.createSpy('performHapticFeedback');
      win.SUPAndroid = { performHapticFeedback: haptic };
    });

    afterEach(() => {
      win.SUPAndroid = original;
    });

    const setup = (
      opts: {
        isTouch: boolean;
        isDone?: boolean;
        isMultiSelectAware?: boolean;
        isPauseToggle?: boolean;
      } = {
        isTouch: true,
      },
    ): { host: HostComponent; el: HTMLElement } => {
      const fixture = TestBed.createComponent(HostComponent);
      fixture.componentInstance.isDone.set(!!opts.isDone);
      fixture.componentInstance.isMultiSelectAware.set(!!opts.isMultiSelectAware);
      fixture.componentInstance.isPauseToggle.set(!!opts.isPauseToggle);
      fixture.detectChanges();
      const de = fixture.debugElement.query(By.directive(DoneToggleComponent));
      spyOn(de.componentInstance as DoneToggleComponent, 'isTouchActive').and.returnValue(
        opts.isTouch,
      );
      return { host: fixture.componentInstance, el: de.nativeElement as HTMLElement };
    };

    const click = (el: HTMLElement, init: MouseEventInit = {}): void => {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }));
    };

    it('confirms completing a task by tap', () => {
      const { host, el } = setup({ isTouch: true });
      click(el);
      expect(haptic).toHaveBeenCalledOnceWith('confirm');
      expect(host.toggledCount).toBe(1);
    });

    it('stays silent when undoing a done task', () => {
      const { host, el } = setup({ isTouch: true, isDone: true });
      click(el);
      expect(haptic).not.toHaveBeenCalled();
      expect(host.toggledCount).toBe(1);
    });

    it('stays silent for a tap that pauses tracking', () => {
      const { host, el } = setup({ isTouch: true, isPauseToggle: true });
      click(el);
      expect(host.toggledCount).toBe(1);
      expect(haptic).not.toHaveBeenCalled();
    });

    it('stays silent for a mouse click', () => {
      const { el } = setup({ isTouch: false });
      click(el);
      expect(haptic).not.toHaveBeenCalled();
    });

    it('stays silent for a keyboard toggle', () => {
      const { host, el } = setup({ isTouch: true });
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(host.toggledCount).toBe(1);
      expect(haptic).not.toHaveBeenCalled();
    });

    it('stays silent for a multi-select modifier click', () => {
      const { host, el } = setup({ isTouch: true, isMultiSelectAware: true });
      click(el, { ctrlKey: true });
      expect(host.toggledCount).toBe(0);
      expect(haptic).not.toHaveBeenCalled();
    });
  });
});
