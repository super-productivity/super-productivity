// HERE YOU CAN PUT HELPFUL UTIL FUNCTIONS RELATED TO DOM ELEMENTS

/**
 * Checks if an event target is a link, or sits inside one. Click handlers that
 * preventDefault must bail on these, or the link never opens.
 *
 * Takes `Element`, not `HTMLElement`: an icon inside a link is an `SVGElement`,
 * and answering "no" for it would swallow the click on exactly the pixels a
 * user aims at.
 */
export const isLinkTarget = (target: EventTarget | null): boolean =>
  // closest() matches the element itself too, so an <a> target needs no
  // separate check.
  target instanceof Element && !!target.closest('a');

/** Checks if the element is an input (input, textarea, or contenteditable) */
export const isInputElement = (el: HTMLElement): boolean => {
  return !!(
    el.tagName.toUpperCase() === 'INPUT' ||
    el.tagName.toUpperCase() === 'TEXTAREA' ||
    el.isContentEditable
  );
};

/**
 * Checks if an event comes from an input, also when that input sits in an open
 * shadow root (e.g. a plugin's UI): outside of it `ev.target` is only the host
 * element. Must be called while the event is being dispatched; afterwards the
 * path is empty and only `ev.target` is left. Closed shadow roots stay hidden.
 */
export const isEventFromInputElement = (ev: Event): boolean => {
  const origin = ev.composedPath()[0] ?? ev.target;
  return origin instanceof HTMLElement && isInputElement(origin);
};
