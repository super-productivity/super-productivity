// What the app's files expect of a browser when they load: node -r shim.cjs server.cjs
const { webcrypto } = require('node:crypto');
const nothing = () => undefined;
class Nothing {
  observe() {}
  unobserve() {}
  disconnect() {}
  postMessage() {}
  close() {}
  addEventListener() {}
}
const kept = new Map();
const storage = {
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => void kept.set(key, String(value)),
  removeItem: (key) => void kept.delete(key),
};
const element = () => ({
  style: {},
  classList: { add: nothing, remove: nothing, contains: () => false, toggle: nothing },
  setAttribute: nothing,
  removeAttribute: nothing,
  appendChild: nothing,
  addEventListener: nothing,
  removeEventListener: nothing,
  querySelector: () => null,
  querySelectorAll: () => [],
  getContext: () => null,
});
const document = {
  ...element(),
  documentElement: element(),
  body: element(),
  head: element(),
  createElement: element,
  createTextNode: element,
  getElementById: () => null,
  hidden: false,
  visibilityState: 'visible',
  hasFocus: () => true,
  location: undefined,
};
const put = (name, value) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
put('window', globalThis);
put('self', globalThis);
put('document', document);
put('navigator', {
  userAgent: 'node',
  language: 'en-US',
  languages: ['en-US'],
  onLine: true,
  platform: 'node',
});
put('localStorage', storage);
put('sessionStorage', storage);
put('location', {
  href: 'http://x/',
  origin: 'http://x',
  search: '',
  hash: '',
  pathname: '/',
});
put('matchMedia', () => ({
  matches: false,
  addEventListener: nothing,
  removeEventListener: nothing,
  addListener: nothing,
}));
put('addEventListener', nothing);
put('removeEventListener', nothing);
put('requestAnimationFrame', (f) => setTimeout(f, 0));
put('cancelAnimationFrame', clearTimeout);
if (!globalThis.crypto) put('crypto', webcrypto);
for (const name of [
  'HTMLElement',
  'HTMLInputElement',
  'Element',
  'Node',
  'Image',
  'Audio',
  'Worker',
  'ResizeObserver',
  'MutationObserver',
  'IntersectionObserver',
  'BroadcastChannel',
  'SVGElement',
  'HTMLTextAreaElement',
  'ShadowRoot',
  'KeyboardEvent',
  'MouseEvent',
  'TouchEvent',
  'DragEvent',
])
  if (!globalThis[name] || name === 'BroadcastChannel') put(name, Nothing);
// The app logs ids and states. A server that opens accounts for a moment must not.
if (!process.env.MCP_APP_LOG)
  for (const name of ['log', 'info', 'debug', 'warn', 'error']) console[name] = nothing;
