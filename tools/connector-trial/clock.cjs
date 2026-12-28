// node -r ./tools/connector-trial/clock.cjs ...: shifts the clock of a test server by the milliseconds
// in the file CLOCK_FILE, so that apps can be closed for three days in a minute.
const { readFileSync } = require('node:fs');
const Real = Date;
let read = 0;
let offset = 0;
const now = () => {
  const real = Real.now();
  if (real > read + 100 || real < read) {
    read = real;
    try {
      offset = Number(readFileSync(process.env.CLOCK_FILE, 'utf8')) || 0;
    } catch {
      offset = 0;
    }
  }
  return real + offset;
};
globalThis.Date = class extends Real {
  constructor(...args) {
    super(...(args.length ? args : [now()]));
  }
  static now() {
    return now();
  }
};
