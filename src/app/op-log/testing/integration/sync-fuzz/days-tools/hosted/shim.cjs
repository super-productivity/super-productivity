// What the app's files expect of a browser when they load. Used with: node -r shim.cjs
const kept = new Map();
const storage = {
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => void kept.set(key, String(value)),
  removeItem: (key) => void kept.delete(key),
};
const put = (name, value) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
put('window', globalThis);
put('localStorage', storage);
put('sessionStorage', storage);
put('location', { href: 'http://x/', origin: 'http://x', search: '', hash: '' });
put('matchMedia', () => ({ matches: false, addEventListener: () => undefined }));
// The app logs every action. Only this tool's own lines, which are JSON, get through.
const log = console.log.bind(console);
console.log = (...args) => {
  if (typeof args[0] === 'string' && args[0].startsWith('{"')) log(...args);
};
for (const name of ['info', 'debug', 'warn', 'error']) console[name] = () => undefined;
