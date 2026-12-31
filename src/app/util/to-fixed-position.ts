/**
 * The `left`/`top` that put a `position: fixed` element at a viewport point.
 *
 * A transformed ancestor (a page animating in, a row being swiped) holds its
 * fixed descendants, so their `left`/`top` count from that ancestor instead of
 * the viewport. Compares where `el` is with the `left`/`top` it is rendered at.
 * Only handles ancestors that are moved, not scaled or rotated.
 */
export const toFixedPosition = (
  el: HTMLElement,
  viewportPoint: { x: number; y: number },
): { x: number; y: number } => {
  const rect = el.getBoundingClientRect();
  const originX = rect.left - (parseFloat(el.style.left) || 0);
  const originY = rect.top - (parseFloat(el.style.top) || 0);
  return { x: viewportPoint.x - originX, y: viewportPoint.y - originY };
};
