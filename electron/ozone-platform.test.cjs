const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Electron picks the platform before the app's code runs. A switch that the app
// appends only reaches the child processes, and on Wayland the window then never
// appears. The app has done this four times, see "Why nothing in start-app.ts
// sets the platform" in docs/research/snap-wayland-gpu-fix-research.md.
test('the app never appends the ozone-platform switch', () => {
  const offenders = fs
    .readdirSync(__dirname, { recursive: true })
    .filter((file) => file.endsWith('.ts'))
    .filter((file) =>
      /appendSwitch\(\s*['"`]ozone-platform/.test(
        fs.readFileSync(path.join(__dirname, file), 'utf8'),
      ),
    );

  assert.deepEqual(offenders, []);
});
