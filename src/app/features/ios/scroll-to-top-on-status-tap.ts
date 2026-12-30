import { BodyClass } from '../../app.constants';

/**
 * Tapping the status bar scrolls back to the top: a system gesture every
 * native iOS app gets for free from `UIScrollView.scrollsToTop`. In the app it
 * does nothing on its own, because WKWebView only scrolls the *document*, and
 * the document never scrolls here: pages, panels and dialogs scroll inside
 * their own `overflow: auto` containers.
 *
 * Capacitor's StatusBar plugin reports the tap as a `statusTap` event on
 * `window` (iOS only), so this scrolls the container the user is looking at.
 */
export const STATUS_TAP_EVENT = 'statusTap';

const isScrollableY = (el: Element, win: Window): boolean => {
  const { overflowY } = win.getComputedStyle(el);
  return (
    (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
    el.scrollHeight > el.clientHeight
  );
};

/**
 * The scrolled-down container under the middle of the screen, or its nearest
 * scrolled-down scrollable ancestor. The middle is where an open dialog or
 * panel sits, so the topmost layer wins, as it does natively. Containers
 * already at the top are skipped so a nested list does not swallow the tap
 * meant for the page around it. `null` when nothing needs scrolling.
 */
export const findStatusTapScrollTarget = (doc: Document): Element | null => {
  const win = doc.defaultView;
  if (!win) {
    return null;
  }
  let el: Element | null = doc.elementFromPoint(win.innerWidth / 2, win.innerHeight / 2);
  while (el && el !== doc.documentElement && el !== doc.body) {
    // Cheap check first: most ancestors are not scrolled at all.
    if (el.scrollTop > 0 && isScrollableY(el, win)) {
      return el;
    }
    el = el.parentElement;
  }
  // The document itself is left to WKWebView, which already scrolls it up.
  return null;
};

const isMotionReduced = (win: Window): boolean =>
  !!win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
  win.document.body.classList.contains(BodyClass.isDisableAnimations);

export const scrollToTopOnStatusTap = (win: Window): void => {
  win.addEventListener(STATUS_TAP_EVENT, () => {
    findStatusTapScrollTarget(win.document)?.scrollTo({
      top: 0,
      behavior: isMotionReduced(win) ? 'auto' : 'smooth',
    });
  });
};
