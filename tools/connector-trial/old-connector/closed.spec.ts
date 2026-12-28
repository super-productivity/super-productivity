import { appendFileSync } from 'node:fs';
import { Browser, expect, test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Actor, APP, Device, State } from '../../mcp-on-log/e2e/device';
import { differences, factsOf } from '../../mcp-on-log/e2e/facts';
import { Scenario, SCENARIOS } from '../../mcp-on-log/e2e/scenarios';
import { newAssistant, untilDone } from './assistant';
import { asks, drift, Drift, isAskedFor, missing, problemIds } from './beliefs';
import { resolver } from './names';

/**
 * The 24 scenarios with every app closed while the assistant works. What the person does in between
 * was done offline before the app was closed, so it only arrives when that app opens again.
 *   ORDER=phone      the phone, which has those changes, opens first; ORDER=computer: the other one
 *   WHO=closed,device   device is the control: an ordinary second device in the assistant's place
 */
const OUT = process.env.OUT ?? '.tmp/connector/closed.jsonl';
const WHO = (process.env.WHO ?? 'closed,device').split(',');
const ORDER = process.env.ORDER ?? 'phone';

const shut = async (d: Device): Promise<void> => void (await d.page.goto('about:blank'));
const open = async (d: Device): Promise<void> => {
  await d.page.goto(`${APP}/`);
  await d.page.waitForFunction(() => !!(window as any).__e2eTestHelpers);
  await d.install();
  await d.page.waitForFunction(
    () => !!(window as any).sp.get('SyncProviderManager').getActiveProvider(),
  );
};
const leaveCopy = (d: Device): Promise<void> =>
  d.page.evaluate(() => (window as any).sp.get('AgentMailboxService').leaveCopy());

interface Played {
  states: [string, State][];
  errors: string[];
  heard: { tool: string; answer: any }[];
  /** What an answer lacked although the assistant had changed it before. */
  forgotten: string[];
  /** Where the devices ended up elsewhere than the assistant was told. */
  drifted: Drift[];
}

const play = async (
  browser: Browser,
  { setup, steps }: Scenario,
  who: string,
): Promise<Played> => {
  const user = await createTestUser(
    `closed-${who}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
  );
  const { learn, fill } = resolver(new Map());
  const phone = await Device.create(browser, 'phone', user);
  const computer = await Device.create(browser, 'computer', user);
  const errors: string[] = [];
  const forgotten: string[] = [];
  const all: Actor[] = [phone, computer];
  try {
    for (const [tool, args] of setup) {
      await phone.do(tool, fill(args));
      learn(await phone.state());
    }
    await phone.sync();
    await computer.sync();
    const isAssistant = who === 'closed';
    const first = isAssistant ? await newAssistant(phone) : undefined;
    const second = isAssistant ? await newAssistant(phone) : undefined;
    await computer.sync();
    if (first) await leaveCopy(phone);
    const attempt = (what: string, work: Promise<unknown>): Promise<unknown> =>
      work.catch((e: Error) => errors.push(`${what}: ${e.message.split('\n')[0]}`));

    // First what the person did offline, then the assistant, with nothing open.
    const isApart = steps.some((s) => s[1] === 'offline');
    const isMine = (s: Scenario['steps'][number]): boolean =>
      s[0] === 'phone' && !/^(offline|online)$/.test(s[1] as string);
    const ordered = isApart
      ? [...steps.filter(isMine), ...steps.filter((s) => s[0] === 'helper')]
      : steps;
    await shut(computer);
    let isOpen = true;
    if (isApart) await phone.offline(true);
    const before = await phone.state();
    let touched: State | undefined;
    const closeAll = async (): Promise<void> => {
      if (!isOpen) return;
      if (isApart) touched = await phone.state();
      else {
        await phone.sync();
        if (first) await leaveCopy(phone);
      }
      await shut(phone);
      await phone.offline(false);
      isOpen = false;
      if (!isAssistant) await open(computer);
    };
    const openPhone = async (): Promise<void> => {
      if (isOpen) return;
      if (!isAssistant) await shut(computer);
      await open(phone);
      if (first) await untilDone(first, [phone]);
      else await phone.sync();
      isOpen = true;
    };
    let belief: State | undefined;
    const asked = new Map<string, Set<string>>();
    for (const [actor, what, args] of ordered as [string, any, any][]) {
      if (actor === 'wait') await new Promise((r) => setTimeout(r, what));
      else if (actor === 'phone') {
        await openPhone();
        learn(await phone.state());
        if (what === 'sync') await phone.sync();
        else await attempt(`phone ${what}`, phone.do(what, fill(args)));
        learn(await phone.state());
      } else {
        await closeAll();
        if (first && second) {
          learn(await first.state());
          const filled = fill(args);
          const failed = errors.length;
          await attempt(`helper ${what}`, first.do(what, filled));
          belief = await first.state();
          learn(belief);
          if (errors.length > failed) continue;
          asks(asked, what, filled);
          forgotten.push(...missing(what, filled, belief).map((x) => `same: ${x}`));
          const other = await second.state();
          forgotten.push(
            ...drift(belief, other).map((d) => `second: ${JSON.stringify(d)}`),
          );
        } else {
          await computer.sync();
          learn(await computer.state());
          await attempt(`helper ${what}`, computer.do(what, fill(args)));
          learn(await computer.state());
          await computer.sync();
        }
      }
    }
    if (process.env.PLANT === 'forget' && belief)
      Object.values<any>(belief.task.entities)[0].notes = 'planted';
    const isLastOpen = isOpen;
    if (!isAssistant && !isLastOpen) await shut(computer);
    // One after the other.
    const [one, two] =
      ORDER === 'phone' || isLastOpen ? [phone, computer] : [computer, phone];
    const settle = async (list: Device[]): Promise<void> => {
      if (first) return untilDone(first, list);
      for (let i = 0; i < 4; i++) for (const d of list) await d.sync();
    };
    if (!isLastOpen) await open(one);
    await settle([one]);
    await open(two);
    await settle([one, two]);
    const fresh = await Device.create(browser, 'fresh', user);
    all.push(fresh);
    await settle([one, two, fresh]);
    const states: [string, State][] = [];
    for (const a of all) states.push([a.name, await a.state()]);
    if (process.env.PLANT === 'state')
      Object.values<any>(states.at(-1)![1].task.entities)[0].notes = 'planted';

    const drifted: Drift[] = [];
    if (first && belief && !isLastOpen) {
      const mine = new Set(touched ? drift(before, touched).map((d) => d.id) : []);
      const told = problemIds(first.heard);
      for (const d of drift(belief, states[0][1]))
        if (!mine.has(d.id) || (isAskedFor(asked, d) && !told.has(d.id))) drifted.push(d);
    }
    return { states, errors, heard: first?.heard ?? [], forgotten, drifted };
  } finally {
    for (const a of all.reverse())
      await a
        .close()
        .catch((e) => errors.push(`close: ${String(e.message).split('\n')[0]}`));
  }
};

for (const scenario of SCENARIOS)
  test(scenario.name, async ({ browser }) => {
    const played = await Promise.all(WHO.map((who) => play(browser, scenario, who)));
    const reference = factsOf(played.at(-1)!.states[0][1], true);
    for (const [i, p] of played.entries()) {
      const facts = p.states.map(([, s]) => factsOf(s));
      const same = p.states
        .slice(1)
        .flatMap(([n], k) =>
          differences(facts[0], facts[k + 1]).map((d) => `${n}: ${d}`),
        );
      const unlike = differences(reference, factsOf(p.states[0][1], true));
      appendFileSync(
        OUT,
        `${JSON.stringify({ scenario: scenario.name, order: ORDER, who: WHO[i], same, unlike, ...p, states: undefined })}\n`,
      );
      expect.soft(same, `${WHO[i]}: devices differ`).toEqual([]);
      expect.soft(p.forgotten, `${WHO[i]}: an answer lacks a change`).toEqual([]);
      expect.soft(p.drifted, `${WHO[i]}: it was told something else`).toEqual([]);
    }
  });
