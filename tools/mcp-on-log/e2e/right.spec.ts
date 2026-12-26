/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { appendFileSync } from 'node:fs';
import { Browser, expect, test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Actor, Assistant, Device, State } from './device';
import { differences, factsOf } from './facts';
import { Scenario, SCENARIOS } from './scenarios';

/**
 * Plays every scenario three times: with the assistant, with a second real device in its place,
 * and by one person on one device. Writes a line for each to $OUT.
 *   same      all devices, the assistant and one that signs in afterwards show the same
 *   expected  what is different from the one person's account, by titles
 */
const OUT = process.env.OUT ?? '.tmp/mcp-right.jsonl';
const WHO = (process.env.WHO ?? 'assistant,device').split(',');

const dayOf = (plus: number): string =>
  new Date(Date.now() + plus * 86_400_000).toLocaleDateString('sv', {
    timeZone: 'Europe/Berlin',
  });

/** Titles are looked up when a name is first used, so a later new title changes nothing. */
const resolver = (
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

const settle = async (devices: Device[]): Promise<void> => {
  for (let i = 0; i < 6; i++) {
    for (const d of devices) await d.sync();
    if (
      (await Promise.all(devices.map((d) => d.pending()))).every((n) => n === 0) &&
      i > 0
    )
      return;
  }
};

const play = async (
  browser: Browser,
  { name, setup, steps }: Scenario,
  who: string,
): Promise<{ states: [string, State][]; errors: string[] }> => {
  const isAlone = who === 'alone';
  const user = isAlone
    ? undefined
    : await createTestUser(`mcp-${who}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  const known = new Map<string, string>();
  const { learn, fill } = resolver(known);
  const phone = await Device.create(browser, 'phone', user);
  const errors: string[] = [];
  const open: Actor[] = [phone];
  try {
    for (const [tool, args] of setup) {
      await phone.do(tool, fill(args));
      learn(await phone.state());
    }
    await phone.sync();
    let helper: Actor = phone;
    if (who === 'assistant') helper = await Assistant.create(user!);
    if (who === 'device') helper = await Device.create(browser, 'device', user);
    if (helper !== phone) open.push(helper);
    for (const [actor, what, args] of steps as [string, any, any][]) {
      if (actor === 'wait') await phone.page.waitForTimeout(what);
      else if (what === 'offline' || what === 'online')
        await phone.offline(what === 'offline' && !isAlone);
      else if (what === 'sync') await phone.sync();
      else {
        const a = actor === 'phone' ? phone : helper;
        learn(await a.state());
        // As a person at an open device: it has what the others sent.
        if (a instanceof Device && a !== phone) await a.sync();
        await a
          .do(what, fill(args))
          .catch((e: Error) =>
            errors.push(`${actor} ${what}: ${e.message.split('\n')[0]}`),
          );
        learn(await a.state());
        if (a instanceof Device && a !== phone) await a.sync();
      }
    }
    if (isAlone) return { states: [['alone', await phone.state()]], errors };
    const devices = open.filter((a): a is Device => a instanceof Device);
    await settle(devices);
    const fresh = await Device.create(browser, 'fresh', user);
    open.push(fresh);
    await settle([...devices, fresh]);
    const states: [string, State][] = [];
    for (const a of open) states.push([a.name, await a.state()]);
    // Only to show that the comparison notices a difference.
    if (process.env.PLANT)
      Object.values<any>(states.at(-1)![1].task.entities)[0].notes = 'planted';
    return { states, errors };
  } finally {
    for (const a of open.reverse())
      await a
        .close()
        .catch((e) =>
          errors.push(`close: ${String(e.message).split('\n')[0].slice(0, 200)}`),
        );
    void name;
  }
};

for (const scenario of SCENARIOS)
  test(scenario.name, async ({ browser }) => {
    const alone = await play(browser, scenario, 'alone');
    const reference = factsOf(alone.states[0][1], true);
    const results: string[] = [];
    for (const who of WHO) {
      const { states, errors } = await play(browser, scenario, who);
      const facts = states.map(([, s]) => factsOf(s));
      const same = states
        .slice(1)
        .flatMap(([n], i) =>
          differences(facts[0], facts[i + 1]).map((d) => `${n}: ${d}`),
        );
      const expected = differences(reference, factsOf(states[0][1], true));
      appendFileSync(
        OUT,
        JSON.stringify({
          scenario: scenario.name,
          who,
          same,
          expected,
          errors,
          aloneErrors: alone.errors,
        }) + '\n',
      );
      results.push(expected.join('\n'));
      expect.soft(same, `${who}: devices differ`).toEqual([]);
    }
    // Whatever differs from one person's account has to differ without the assistant, too.
    if (results.length === 2) expect.soft(results[0]).toBe(results[1]);
  });
