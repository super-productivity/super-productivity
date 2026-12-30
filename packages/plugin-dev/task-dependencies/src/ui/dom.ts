/** Tiny DOM builder. Text goes through text nodes, so task titles are never parsed as HTML. */

type Child = Node | string | null | undefined | false;
type Props = Record<string, string | number | boolean | EventListener | undefined>;

const SVG_NS = 'http://www.w3.org/2000/svg';

const applyProps = (el: Element, props: Props): void => {
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') {
      el.addEventListener(key.replace(/^on/, '').toLowerCase(), value);
    } else {
      el.setAttribute(key, value === true ? '' : String(value));
    }
  }
};

const append = (el: Element, children: Child[]): void => {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
};

export const h = (tag: string, props: Props = {}, ...children: Child[]): HTMLElement => {
  const el = document.createElement(tag);
  applyProps(el, props);
  append(el, children);
  return el;
};

export const s = (tag: string, props: Props = {}, ...children: Child[]): SVGElement => {
  const el = document.createElementNS(SVG_NS, tag);
  applyProps(el, props);
  append(el, children);
  return el;
};

/** Texts are loaded once: the iframe's translate() is async. */
export type Texts = Readonly<Record<string, string>>;

export const fill = (text: string, params: Record<string, string | number>): string =>
  text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, key: string) => String(params[key] ?? ''));

const lastSignature = new WeakMap<Element, string>();

/**
 * Replace `root`'s content only when `signature` differs from the last render.
 * DATA_CHANGED fires on every time-tracking tick; rebuilding each second would
 * reset open selects, focus and scroll position. Returns whether it rendered.
 */
export const renderIfChanged = (
  root: Element,
  signature: string,
  build: () => Child[],
): boolean => {
  if (lastSignature.get(root) === signature) return false;
  lastSignature.set(root, signature);
  root.replaceChildren(...(build().filter(Boolean) as (Node | string)[]));
  return true;
};
