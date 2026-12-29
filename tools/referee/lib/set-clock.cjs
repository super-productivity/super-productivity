// Loaded before the assistant's program: the time of the day that is played.
const Real = Date;
const offset = Number(process.env.REFEREE_NOW) - Real.now();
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
