const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');

require('ts-node/register/transpile-only');

const { onceReadyToShow, PAINT_FALLBACK_MS } = require(
  path.resolve(__dirname, 'once-ready-to-show.ts'),
);

const setup = (t, { isWayland }) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const win = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    visible: false,
    destroyed: false,
    isVisible: () => {
      // As in Electron, where only isDestroyed() works on a closed window
      if (win.destroyed) throw new TypeError('Object has been destroyed');
      return win.visible;
    },
    isDestroyed: () => win.destroyed,
  });
  let readyCount = 0;
  onceReadyToShow(win, () => readyCount++, isWayland);
  return { win, readyCount: () => readyCount };
};

test('runs once when the window has painted', (t) => {
  const { win, readyCount } = setup(t, { isWayland: true });

  win.webContents.emit('did-finish-load');
  win.emit('ready-to-show');
  assert.equal(readyCount(), 1);

  t.mock.timers.tick(PAINT_FALLBACK_MS);
  assert.equal(readyCount(), 1);
});

test('runs after loading on Wayland when the window never paints', (t) => {
  const { win, readyCount } = setup(t, { isWayland: true });

  win.webContents.emit('did-finish-load');
  t.mock.timers.tick(PAINT_FALLBACK_MS - 1);
  assert.equal(readyCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(readyCount(), 1);

  // Showing the window lets it paint, so the event follows
  win.emit('ready-to-show');
  assert.equal(readyCount(), 1);
});

test('keeps waiting for the paint everywhere else', (t) => {
  const { win, readyCount } = setup(t, { isWayland: false });

  win.webContents.emit('did-finish-load');
  t.mock.timers.tick(PAINT_FALLBACK_MS * 10);
  assert.equal(readyCount(), 0);
});

test('leaves a window alone that was opened or closed in the meantime', (t) => {
  const opened = setup(t, { isWayland: true });
  opened.win.webContents.emit('did-finish-load');
  opened.win.visible = true;
  t.mock.timers.tick(PAINT_FALLBACK_MS);
  assert.equal(opened.readyCount(), 0);

  t.mock.timers.reset();
  const closed = setup(t, { isWayland: true });
  closed.win.webContents.emit('did-finish-load');
  closed.win.destroyed = true;
  t.mock.timers.tick(PAINT_FALLBACK_MS);
  assert.equal(closed.readyCount(), 0);
});
