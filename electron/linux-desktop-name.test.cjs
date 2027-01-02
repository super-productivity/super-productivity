const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('ts-node/register/transpile-only');

const { resolveLinuxDesktopName } = require(
  path.resolve(__dirname, 'linux-desktop-name.ts'),
);

const DEFAULT_DESKTOP_NAME = 'superproductivity.desktop';
const OWN_FLATPAK_ID = 'com.super_productivity.SuperProductivity';

test('uses the pinned desktop name outside Flatpak', () => {
  assert.equal(resolveLinuxDesktopName(DEFAULT_DESKTOP_NAME, {}), DEFAULT_DESKTOP_NAME);
});

test('uses FLATPAK_ID.desktop inside the Super Productivity Flatpak', () => {
  assert.equal(
    resolveLinuxDesktopName(DEFAULT_DESKTOP_NAME, { FLATPAK_ID: OWN_FLATPAK_ID }),
    `${OWN_FLATPAK_ID}.desktop`,
  );
  assert.equal(
    resolveLinuxDesktopName(DEFAULT_DESKTOP_NAME, {
      FLATPAK_ID: `${OWN_FLATPAK_ID}.Devel`,
    }),
    `${OWN_FLATPAK_ID}.Devel.desktop`,
  );
});

test('falls back to the pinned desktop name when FLATPAK_ID is blank', () => {
  assert.equal(
    resolveLinuxDesktopName(DEFAULT_DESKTOP_NAME, { FLATPAK_ID: '   ' }),
    DEFAULT_DESKTOP_NAME,
  );
});

test('ignores a foreign FLATPAK_ID inherited from another Flatpak sandbox', () => {
  assert.equal(
    resolveLinuxDesktopName(DEFAULT_DESKTOP_NAME, {
      FLATPAK_ID: 'com.visualstudio.code',
    }),
    DEFAULT_DESKTOP_NAME,
  );
  assert.equal(
    resolveLinuxDesktopName(DEFAULT_DESKTOP_NAME, {
      FLATPAK_ID: `${OWN_FLATPAK_ID}Other`,
    }),
    DEFAULT_DESKTOP_NAME,
  );
});

test('keeps the pinned desktop name when APPIMAGE or SNAP is also set', () => {
  assert.equal(
    resolveLinuxDesktopName(DEFAULT_DESKTOP_NAME, {
      APPIMAGE: '/tmp/SuperProductivity.AppImage',
      FLATPAK_ID: OWN_FLATPAK_ID,
    }),
    DEFAULT_DESKTOP_NAME,
  );
  assert.equal(
    resolveLinuxDesktopName(DEFAULT_DESKTOP_NAME, {
      SNAP: '/snap/superproductivity/current',
      FLATPAK_ID: OWN_FLATPAK_ID,
    }),
    DEFAULT_DESKTOP_NAME,
  );
});

test('start-app.ts resolves the Linux desktop name before calling app.setDesktopName', () => {
  const src = fs.readFileSync(path.join(__dirname, 'start-app.ts'), 'utf8');
  assert.match(
    src,
    /app\.setDesktopName\(\s*resolveLinuxDesktopName\(LINUX_DESKTOP_NAME\)\s*\)/,
  );
});
