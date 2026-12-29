// Compares what the devices show with what was written down before the day was played.
import { differ } from './view.mjs';

const matches = (rule, [key, field]) => {
  const [k, f] = rule;
  return (
    (k instanceof RegExp ? k.test(key) : k === key) &&
    (!f || f === '*' || f.split(',').includes(field))
  );
};

/**
 * @param d.right   words: what a person expects
 * @param d.checks  the same for the machine: `(see) => [[what it is, true or false], …]`, for each
 *                  device. `see(key)` is what the device shows of a thing, `{}` if nothing.
 * @param d.fine    `[key, fields]`, where the day on one device isn't the measure, because two
 *                  results are fine or because one device can't do both. `checks` says what is.
 */
export const judge = (d, alone, seen, made = []) => {
  const wrong = [];
  const names = Object.keys(seen);
  for (const name of names) {
    const see = (key) => seen[name][key] ?? {};
    see.has = (key) => !!seen[name][key];
    see.keys = () => Object.keys(seen[name]);
    see.all = seen[name];
    for (const [what, isRight] of d.checks?.(see, made) ?? [])
      if (!isRight) wrong.push([name, 'expected', what]);
    for (const diff of differ(seen[name], alone))
      if (
        !(d.fine ?? []).some((rule) => matches(rule, diff)) ||
        diff[0].startsWith('broken')
      )
        wrong.push([name, ...diff]);
  }
  const split = [];
  for (const name of names.slice(1))
    for (const diff of differ(seen[name], seen[names[0]]))
      split.push([`${name}/${names[0]}`, ...diff]);
  return { wrong, split };
};
