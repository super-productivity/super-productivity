import { appendFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { Browser, expect, test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Assistant, open, shut, untilDone } from './assistant';
import {
  asks,
  drift,
  Drift,
  isAskedFor,
  isCleanedUp,
  isTold,
  missing,
  ownChanges,
  problemIds,
} from './beliefs';
import { dayOf } from './days';
import { Device, PHONE_APP, State } from './device';
import { differences, factsOf, isOnlyOrder, isOnlyTheClock } from './facts';
import { clock, resolver } from './names';

/**
 * Random days with every app closed, some of them for up to three days or more. SEEDS=1-40.
 * WHO=device plays the same day with an ordinary second device in the assistant's place.
 * Needs `server.sh lanes 3` and LANE_SERVERS=1.
 */
const OUT = process.env.OUT ?? '.tmp/one-path/days.jsonl';
const WHO = process.env.WHO ?? 'closed';
const [from, to] = (process.env.SEEDS ?? '1-40').split('-').map(Number);
const DAY = 86_400_000;
const CLOCK = `${homedir()}/.super-productivity-one-path/clock${process.env.TEST_PARALLEL_INDEX ?? 0}`;

const setClock = async (devices: Device[], days: number): Promise<void> => {
  clock.offset = days * DAY;
  writeFileSync(CLOCK, String(clock.offset));
  await new Promise((r) => setTimeout(r, 150));
  // Whatever is opened from now on is in the new time.
  for (const d of devices)
    await d.client.context.addInitScript((ms) => {
      const w = window as any;
      w.realDate ??= Date;
      const Real = w.realDate;
      w.Date = class extends Real {
        constructor(...args: any[]) {
          super(...((args.length ? args : [Real.now() + ms]) as []));
        }
        static now(): number {
          return Real.now() + ms;
        }
      };
    }, clock.offset);
};

const play = async (browser: Browser, seed: number): Promise<object> => {
  const day = dayOf(seed);
  await setClock([], 0);
  const user = await createTestUser(`day-${seed}-${WHO}-${Date.now()}`);
  const { learn, fill } = resolver(new Map());
  const phone = await Device.create(browser, 'phone', user, PHONE_APP);
  const computer = await Device.create(browser, 'computer', user);
  const all = [phone, computer];
  const errors: string[] = [];
  const forgotten: string[] = [];
  const drifted: Drift[] = [];
  try {
    for (const [tool, args] of day.setup) {
      await phone.do(tool, fill(args));
      learn(await phone.state());
    }
    await phone.sync();
    await computer.sync();
    // Only an up-to-date app can connect an assistant.
    const connecting =
      PHONE_APP === phone.app && PHONE_APP !== computer.app ? computer : phone;
    const isAssistant = WHO === 'closed';
    const one = isAssistant ? await Assistant.add(connecting) : undefined;
    const two = isAssistant ? await Assistant.add(connecting) : undefined;
    await computer.sync();
    if (isAssistant) {
      await phone.sync();
      await shut(computer);
    }
    await phone.offline(true);
    const before = await phone.state();
    for (const [tool, args] of day.person) {
      await phone
        .do(tool, fill(args))
        .catch((e) => errors.push(`phone ${tool}: ${e.message}`));
      learn(await phone.state());
    }
    const touched = await phone.state();
    await shut(phone);
    await phone.offline(false);

    let days = 0;
    let belief: State | undefined;
    let chat = one;
    const heard: { tool: string; answer: any }[] = [];
    const asked = new Map<string, Set<string>>();
    for (const { act, days: more } of day.helper) {
      if (more) {
        days += more;
        await setClock(all, days);
        if (one) chat = one.newChat();
        else {
          await shut(computer);
          await open(computer);
          await computer.do('start_day', {});
        }
      }
      const [tool] = act;
      const args = fill(act[1]);
      if (chat && two) {
        const done = await chat.do(tool, args).then(
          () => true,
          (e: Error) => !errors.push(`helper ${tool}: ${e.message}`),
        );
        heard.push(...chat.heard.splice(0));
        belief = await chat.state();
        learn(belief);
        if (!done) continue;
        asks(asked, tool, args);
        forgotten.push(...missing(tool, args, belief).map((x) => `same: ${x}`));
        const other = await two.state();
        forgotten.push(
          ...drift(belief, other).map((d) => `second: ${JSON.stringify(d)}`),
        );
      } else {
        await computer
          .do(tool, args)
          .catch((e) => errors.push(`helper ${tool}: ${e.message.split('\n')[0]}`));
        learn(await computer.state());
        await computer.sync();
      }
    }
    days += day.daysAfter;
    await setClock(all, days);
    if (chat) belief = await one!.newChat().state();
    if (!isAssistant) await shut(computer);
    const order = day.isPhoneFirst ? [phone, computer] : [computer, phone];
    const settle = async (list: Device[]): Promise<void> => {
      if (one) return untilDone(list);
      for (let i = 0; i < 4; i++) for (const d of list) await d.sync();
    };
    for (const [i, d] of order.entries()) {
      await open(d);
      await settle(order.slice(0, i + 1));
    }
    const fresh = await Device.create(browser, 'fresh', user);
    all.push(fresh);
    await setClock([fresh], days);
    await shut(fresh);
    await open(fresh);
    await settle([...order, fresh]);
    const states: [string, State][] = [];
    for (const d of all) states.push([d.name, await d.state()]);
    if (process.env.PLANT)
      Object.values<any>(states[0][1].task.entities)[0].notes = 'planted';

    if (one && belief) {
      heard.push(...one.heard);
      const mine = new Set(drift(before, touched).map((d) => d.id));
      const told = problemIds(heard);
      for (const d of drift(belief, states[0][1])) {
        if (isTold(told, d)) continue;
        if (isCleanedUp(d, belief, states[0][1])) continue;
        if (!mine.has(d.id) || isAskedFor(asked, d)) drifted.push(d);
      }
    }
    const facts = states.map(([, s]) => factsOf(s));
    const differing = states
      .slice(1)
      .flatMap(([n], k) => differences(facts[0], facts[k + 1]).map((d) => `${n}: ${d}`))
      .filter((d) => !isOnlyTheClock(d));
    const same = differing.filter((d) => !isOnlyOrder(d));
    const listOrder = differing.filter(isOnlyOrder);
    const problems = heard.flatMap((h) => h.answer.earlierChanges ?? []);
    return {
      seed,
      who: WHO,
      day,
      days,
      errors,
      forgotten,
      drifted,
      same,
      listOrder,
      problems,
      mine: ownChanges(before, touched, states[0][1]),
      behind: heard.filter((h) => h.answer?.hasNewerChanges).length,
      facts: Object.fromEntries(factsOf(states[0][1], true)),
    };
  } finally {
    for (const d of all) await d.close().catch(() => undefined);
  }
};

for (let seed = from; seed <= to; seed++)
  test(`day ${seed}`, async ({ browser }) => {
    test.setTimeout(600_000);
    const result: any = await play(browser, seed);
    appendFileSync(OUT, `${JSON.stringify(result)}\n`);
    expect.soft(result.same, 'devices differ').toEqual([]);
    expect.soft(result.forgotten, 'an answer lacks a change').toEqual([]);
    expect.soft(result.drifted, 'it was told something else').toEqual([]);
  });
