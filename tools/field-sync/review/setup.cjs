const { createRequire } = require('node:module');
const T = require('node:path').resolve(__dirname, '../../..');
const r = createRequire(T + '/packages/plugin-dev/package.json');
const { JSDOM } = r('jsdom');
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
});
const w = dom.window;
const set = (k, v) =>
  Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
set('window', globalThis);
for (const k of [
  'document',
  'navigator',
  'localStorage',
  'sessionStorage',
  'location',
  'history',
  'HTMLElement',
  'Element',
  'Node',
  'Document',
  'DOMParser',
  'KeyboardEvent',
  'MouseEvent',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'MutationObserver',
  'ShadowRoot',
  'SVGElement',
  'HTMLAnchorElement',
  'CSSStyleSheet',
  'NodeFilter',
  'screen',
])
  if (k in w) set(k, w[k]);
set('matchMedia', () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
}));
const listeners = {};
set('addEventListener', (t, f) => (listeners[t] ??= []).push(f));
set('removeEventListener', () => {});
set('dispatchEvent', () => true);
set('__listeners', listeners);
set('CSS', { supports: () => false });
