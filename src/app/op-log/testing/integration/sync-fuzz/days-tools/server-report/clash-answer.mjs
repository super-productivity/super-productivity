// Turns the output of clashes.sql into: how many of 1,000 shared days go wrong, for three versions?
// It MISSED ITS TEST (a third off allowed, half off measured), so it decides nothing. See real-clashes.md.
// usage: node clash-answer.mjs output.txt rates.json
import { readFileSync } from 'node:fs';
import { chance, createRandom, middle, weightsOf } from './clash-learn.mjs';

/** How far the estimate was off on kinds of days it hadn't seen, in the worst case. */
const MODEL_ERROR = 1 / 2;
const NAMES = ["today's sync with both fixes", 'the simpler sync', 'the new sync'];

export const readReport = (text) =>
  text
    .split('\n')
    .filter((l) => /^\s*\d+\s*\|/.test(l))
    .map((l) => l.split('|').map((c) => c.trim()))
    .map(([, what, accounts, n, tasks, repeats, missing]) => ({
      what,
      isHidden: accounts === 'under 10',
      n: Number(n || 0),
      tasks: Number(tasks || 0),
      repeats: Number(repeats || 0),
      missing: Number(missing || 0),
    }));

export const answer = (rows, { often, released }) => {
  const get = (what) => rows.find((r) => r.what === what) ?? { n: 0, isHidden: true };
  const cells = rows.filter(
    (r) =>
      r.what.startsWith('days ') &&
      (/^days t\d m/.test(r.what) || r.what === 'days the rest') &&
      r.n,
  );
  const shared = cells.reduce((s, c) => s + c.n, 0);
  /** Wrong days of 1,000, and how much of it each sign causes. */
  const rate = (weights) =>
    (1000 / shared) *
    cells.reduce(
      (s, c) =>
        s + c.n * chance(weights, [c.tasks / c.n, c.repeats / c.n, c.missing / c.n / 10]),
      0,
    );
  const random = createRandom(3);
  // The accounts were picked at random: draw the clash days again, too.
  const clashDays = cells
    .filter((c) => c.tasks + c.repeats + c.missing)
    .reduce((s, c) => s + c.n, 0);
  const noise = () => {
    const normal = () =>
      Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    return (
      Math.max(0, 1 + (normal() * 2) / Math.sqrt(Math.max(1, clashDays))) *
      Math.exp((normal() * Math.log(1 + MODEL_ERROR)) / 1.96)
    );
  };
  const range = (name, draws, e) => {
    const all = draws
      .slice(1)
      .map((o) => rate(weightsOf(o, e)) * noise())
      .sort((x, y) => x - y);
    return {
      name,
      wrong: rate(weightsOf(draws[0], e)),
      low: middle(all, 0.025),
      high: middle(all, 0.975),
    };
  };
  const results = NAMES.map((name, e) => range(name, often, e));
  const ratio = often
    .slice(1)
    .map((o) => o.shares[0])
    .sort((a, b) => a - b);
  const w = often[0].today;
  const parts = [
    [
      'ordinary tasks changed on two devices',
      w[0] * cells.reduce((s, c) => s + c.tasks, 0),
    ],
    ['copies of repeating tasks', w[1] * cells.reduce((s, c) => s + c.repeats, 0)],
    [
      'many changes given up at once',
      (w[2] * cells.reduce((s, c) => s + c.missing, 0)) / 10,
    ],
  ];
  const sum = parts.reduce((s, [, x]) => s + x, 0) || 1;
  const clashes = get('clashes');
  const hidden = get('clashes not covered');
  return {
    shared,
    results,
    released: range("today's sync as released", released, 0),
    shareOfSimpler: [middle(ratio, 0.025), often[0].shares[0], middle(ratio, 0.975)],
    parts: parts.map(([name, x]) => [name, (100 * x) / sum]),
    notCovered:
      hidden.isHidden || clashes.isHidden ? undefined : (100 * hidden.n) / clashes.n,
  };
};

if (process.argv[1]?.endsWith('clash-answer.mjs')) {
  const rates = JSON.parse(readFileSync(process.argv[3], 'utf8'));
  const a = answer(readReport(readFileSync(process.argv[2], 'utf8')), rates);
  console.log('This estimate missed its test, see real-clashes.md. Not for a decision.');
  console.log(`Of 1,000 shared days (counted on ${a.shared}), this many go wrong:`);
  for (const r of [a.released, ...a.results])
    console.log(
      `  ${r.name.padEnd(30)} ${r.wrong.toFixed(1)}  (${r.low.toFixed(1)} to ${r.high.toFixed(1)})`,
    );
  const report = readReport(readFileSync(process.argv[2], 'utf8'));
  const all = report.find((r) => r.what === 'shared days, all')?.n;
  for (const r of report.filter((x) => x.what.startsWith('left out')))
    console.log(
      `  ${r.what}: ${r.isHidden ? 'under 10 accounts' : `${Math.round((100 * r.n) / all)}% of the shared days`}`,
    );
  const today = a.results[0];
  console.log(
    `Line 1, more than 10 of 1,000 with today's sync: ${today.wrong > 10 ? 'yes, not good enough' : 'no'}${today.low < 10 && today.high > 10 ? ', but the range contains the line' : ''}`,
  );
  console.log(
    `Line 2, the simpler sync at least halves that: ${a.shareOfSimpler[1] <= 0.5 ? 'yes' : 'no'} (it gets ${a.shareOfSimpler.map((s) => Math.round(100 * s)).join(', ')} wrong for 100 of today's: low, middle, high)`,
  );
  console.log("Signs behind the wrong days of today's sync:");
  for (const [name, share] of a.parts) console.log(`  ${Math.round(share)}% ${name}`);
  console.log(
    `Not covered: ${a.notCovered === undefined ? 'fewer than 10 accounts' : a.notCovered.toFixed(1) + '% of all clashes'}`,
  );
}
