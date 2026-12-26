import { BodyClass } from '../../app.constants';
import {
  findStatusTapScrollTarget,
  scrollToTopOnStatusTap,
  STATUS_TAP_EVENT,
} from './scroll-to-top-on-status-tap';

describe('scroll to top on status bar tap', () => {
  let host: HTMLElement;

  /** A fixed, full-viewport scroller, so it sits under the screen's middle. */
  const createScroller = (parent: HTMLElement, contentHeight = 5000): HTMLElement => {
    const scroller = document.createElement('div');
    scroller.style.cssText =
      'position: fixed; inset: 0; overflow-y: auto; background: white; z-index: 10000;';
    const content = document.createElement('div');
    content.style.height = `${contentHeight}px`;
    scroller.appendChild(content);
    parent.appendChild(scroller);
    return scroller;
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    host.remove();
    document.body.classList.remove(BodyClass.isDisableAnimations);
  });

  describe('findStatusTapScrollTarget', () => {
    it('returns the scrolled-down container under the middle of the screen', () => {
      const scroller = createScroller(host);
      scroller.scrollTop = 800;

      expect(findStatusTapScrollTarget(document)).toBe(scroller);
    });

    it('returns null when the container is already at the top', () => {
      createScroller(host);

      expect(findStatusTapScrollTarget(document)).toBeNull();
    });

    it('skips a nested list at the top for the scrolled page around it', () => {
      const page = createScroller(host);
      // Taller than the viewport, so it still covers the middle when the page
      // is scrolled a little.
      const nested = document.createElement('div');
      nested.style.cssText = 'height: 200vh; overflow-y: auto;';
      const nestedContent = document.createElement('div');
      nestedContent.style.height = '400vh';
      nested.appendChild(nestedContent);
      page.prepend(nested);
      page.scrollTop = 1;

      expect(nested.scrollTop).toBe(0);
      expect(findStatusTapScrollTarget(document)).toBe(page);
    });

    it('prefers the topmost layer, such as an open dialog', () => {
      const page = createScroller(host);
      page.scrollTop = 600;
      const dialog = createScroller(host);
      dialog.style.zIndex = '10001';
      dialog.scrollTop = 300;

      expect(findStatusTapScrollTarget(document)).toBe(dialog);
    });

    it('ignores a scrolled element whose overflow is not scrollable', () => {
      const clipped = createScroller(host);
      clipped.scrollTop = 500;
      clipped.style.overflowY = 'hidden';

      expect(findStatusTapScrollTarget(document)).toBeNull();
    });
  });

  describe('scrollToTopOnStatusTap', () => {
    // A fresh EventTarget per spec stands in for `window`, so no listener
    // outlives its spec.
    const createFakeWindow = (reducedMotion: boolean): Window => {
      const target = new EventTarget();
      return Object.assign(target, {
        document,
        matchMedia: () => ({ matches: reducedMotion }) as MediaQueryList,
      }) as unknown as Window;
    };

    it('scrolls the target smoothly to the top on a status bar tap', () => {
      const scroller = createScroller(host);
      scroller.scrollTop = 800;
      const scrollSpy = spyOn(scroller, 'scrollTo');
      const fakeWin = createFakeWindow(false);

      scrollToTopOnStatusTap(fakeWin);
      fakeWin.dispatchEvent(new Event(STATUS_TAP_EVENT));

      expect(scrollSpy.calls.mostRecent().args[0] as ScrollToOptions).toEqual({
        top: 0,
        behavior: 'smooth',
      });
    });

    it('jumps without animation under reduced motion', () => {
      const scroller = createScroller(host);
      scroller.scrollTop = 800;
      const scrollSpy = spyOn(scroller, 'scrollTo');
      const fakeWin = createFakeWindow(true);

      scrollToTopOnStatusTap(fakeWin);
      fakeWin.dispatchEvent(new Event(STATUS_TAP_EVENT));

      expect(scrollSpy.calls.mostRecent().args[0] as ScrollToOptions).toEqual({
        top: 0,
        behavior: 'auto',
      });
    });

    it('jumps without animation when animations are disabled in settings', () => {
      document.body.classList.add(BodyClass.isDisableAnimations);
      const scroller = createScroller(host);
      scroller.scrollTop = 800;
      const scrollSpy = spyOn(scroller, 'scrollTo');
      const fakeWin = createFakeWindow(false);

      scrollToTopOnStatusTap(fakeWin);
      fakeWin.dispatchEvent(new Event(STATUS_TAP_EVENT));

      expect(scrollSpy.calls.mostRecent().args[0] as ScrollToOptions).toEqual({
        top: 0,
        behavior: 'auto',
      });
    });

    it('does nothing when nothing is scrolled', () => {
      const scroller = createScroller(host);
      const scrollSpy = spyOn(scroller, 'scrollTo');
      const fakeWin = createFakeWindow(false);

      scrollToTopOnStatusTap(fakeWin);
      fakeWin.dispatchEvent(new Event(STATUS_TAP_EVENT));

      expect(scrollSpy).not.toHaveBeenCalled();
    });
  });
});
