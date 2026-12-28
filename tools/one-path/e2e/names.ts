/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { State } from './device';

/** How far a test has moved the clocks of its server and its apps. */
export const clock = { offset: 0 };
const dayOf = (plus: number): string =>
  new Date(Date.now() + clock.offset + plus * 86_400_000).toLocaleDateString('sv', {
    timeZone: 'Europe/Berlin',
  });

/** Titles are looked up when a name is first used, so a later new title changes nothing. */
export const resolver = (
  known: Map<string, string>,
): { learn: (state: State) => void; fill: (v: any) => any } => {
  const learn = (state: State): void => {
    for (const list of ['task', 'project', 'tag', 'note', 'taskRepeatCfg'])
      for (const e of Object.values<any>(state[list].entities))
        if (!known.has(e.title ?? e.content)) known.set(e.title ?? e.content, e.id);
    for (const { id } of Object.values<any>(state.taskRepeatCfg.entities)) {
      known.set('repeat', id);
      known.set('its task today', `rpt_${id}_${dayOf(0)}`);
    }
  };
  const fill = (v: any): any =>
    typeof v === 'string'
      ? v === '@today'
        ? dayOf(0)
        : v === '@yesterday'
          ? dayOf(-1)
          : v === '@tomorrow'
            ? dayOf(1)
            : v.startsWith('#')
              ? (known.get(v.slice(1)) ?? `unknown-${v.slice(1)}`)
              : v
      : Array.isArray(v)
        ? v.map(fill)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
          : v;
  return { learn, fill };
};
