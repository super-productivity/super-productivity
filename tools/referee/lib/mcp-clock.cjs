// Loaded before the MCP trial: a clock that the player can set, as in the browsers.
const Real = Date;
let offset = 0;
const now = () => Math.round(Real.now() + offset);
globalThis.Date = class Date extends Real {
  constructor(...args) {
    if (args.length) super(...args);
    else super(now());
  }
  static now() {
    return now();
  }
};
process.on('message', (time) => {
  offset = time - Real.now();
  process.send('set');
});
