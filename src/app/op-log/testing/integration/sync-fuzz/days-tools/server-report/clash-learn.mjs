// Learns from played days how often a day with clashes ends wrong. See real-clashes.md.
// usage: node clash-learn.mjs clash-days.csv <first seed> <last seed> [rates.json]
// Prints the test on kinds of days that it hasn't seen, and writes the weights for clash-answer.mjs.
import { readFileSync, writeFileSync } from 'node:fs';

export const ENGINES = ['both fixes', 'simpler', 'new'];

/** Chance that something goes wrong. */
export const chance = (weights, signs) =>
  1 - Math.exp(-weights.reduce((sum, w, k) => sum + w * signs[k], 0));

/** Highest likelihood for three weights that can't be negative, by expectation and maximization. */
export const learn = (days) => {
  let w = [0.1, 0.1, 0.1];
  const total = [0, 1, 2].map((k) => 1 + days.reduce((sum, d) => sum + d.signs[k], 0));
  for (let i = 0; i < 300; i++) {
    const got = [0.05, 0.05, 0.05];
    for (const { signs, wrong } of days) {
      if (!wrong[0]) continue;
      const p = chance(w, signs);
      if (p > 0) signs.forEach((n, k) => (got[k] += (w[k] * n) / p));
    }
    w = got.map((g, k) => g / total[k]);
  }
  return w;
};

export const createRandom = (seed) => {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
/** A random number of rare events around `mean`. */
const poisson = (random, mean) => {
  let n = 0;
  for (let p = random(); p > Math.exp(-mean); p *= random()) n++;
  return n;
};
/** A random mean that fits `n` events seen (gamma with n + 0.5). */
const meanFor = (random, n) => {
  let sum = 0;
  for (let i = 0; i < n; i++) sum -= Math.log(random());
  const u = random() * 2 * Math.PI;
  return sum - Math.log(random()) * Math.cos(u) ** 2;
};

/** Weights that fit the days, once as they are and then `n` times with days drawn at random. */
export const learnOften = (days, n, seed = 1) => {
  const random = createRandom(seed);
  const out = [];
  for (let i = 0; i <= n; i++) {
    const pick = i ? days.map(() => days[Math.floor(random() * days.length)]) : days;
    const today = learn(pick);
    const load = pick.reduce(
      (sum, d) => sum + today.reduce((s, w, k) => s + w * d.signs[k], 0),
      0,
    );
    // The other two: a share of today's weights, from the few wrong days they have.
    const shares = [1, 2].map((e) => {
      const bad = pick.filter((d) => d.wrong[e]).length;
      return (i ? meanFor(random, bad) : bad) / load;
    });
    out.push({ today, shares });
  }
  return out;
};
export const weightsOf = ({ today, shares }, e) =>
  e ? today.map((w) => w * shares[e - 1]) : today;
export const middle = (sorted, q) =>
  sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

/** clash-days.csv. `wrong`: today's sync (with both fixes, or as released), the simpler one, the new one. */
export const load = (file, from, to, isReleased = false) =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .slice(1)
    .map((l) => l.split(','))
    .filter(([, seed]) => Number(seed) >= from && Number(seed) <= to)
    .map(([p, , tasks, repeats, missing, released, fixed, simpler, field]) => ({
      p,
      signs: [Number(tasks), Number(repeats), Number(missing) / 10],
      wrong: [isReleased ? released : fixed, simpler, field].map((x) => x === '1'),
    }));

if (process.argv[1]?.endsWith('clash-learn.mjs')) {
  const [file, from, to, out] = process.argv.slice(2);
  const days = load(file, Number(from), Number(to));
  const count = (list, e) => list.filter((d) => d.wrong[e]).length;
  const test = (name, known, unseen) => {
    if (!known.length || !unseen.length) return;
    const often = learnOften(known, 200);
    const cells = ENGINES.map((_, e) => {
      const sums = often.map((o) =>
        unseen.reduce((s, d) => s + chance(weightsOf(o, e), d.signs), 0),
      );
      const random = createRandom(7);
      // The true number is one throw of the dice, so the range has to contain that, too.
      const thrown = sums
        .slice(1)
        .map((s) => poisson(random, s))
        .sort((a, b) => a - b);
      return `${sums[0].toFixed(1)} (${middle(thrown, 0.025)}-${middle(thrown, 0.975)}) true ${count(unseen, e)}`;
    });
    console.log(`${name.padEnd(34)}${unseen.length} days | ${cells.join(' | ')}`);
  };
  const is =
    (...kinds) =>
    (d) =>
      kinds.includes(d.p);
  const not = (f) => (d) => !f(d);
  console.log(`estimate (range) and truth, for: ${ENGINES.join(' | ')}`);
  for (const [name, kinds] of [
    ['travel', ['travel']],
    ['weeks', ['week', 'usual']],
    ['single days without travel', ['light', 'work', 'heavy']],
  ]) {
    test(
      `learned without, predicts: ${name}`.slice(0, 60).padEnd(54),
      days.filter(not(is(...kinds))),
      days.filter(is(...kinds)),
    );
  }
  test(
    'learned from travel only, predicts the others',
    days.filter(is('travel')),
    days.filter(not(is('travel'))),
  );
  const often = learnOften(days, 400);
  console.log(
    'weights: task, repeating task, ten missing:',
    often[0].today.map((w) => w.toFixed(3)).join(' '),
    '| shares of the other two:',
    often[0].shares.map((s) => s.toFixed(3)).join(' '),
  );
  if (out)
    writeFileSync(
      out,
      JSON.stringify({
        days: days.length,
        wrong: ENGINES.map((_, e) => count(days, e)),
        often,
        released: learnOften(load(file, Number(from), Number(to), true), 400),
      }),
    );
}
