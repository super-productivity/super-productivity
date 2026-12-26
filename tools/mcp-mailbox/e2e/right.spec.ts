import { appendFileSync } from 'node:fs';
import { Browser, expect, test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Actor, Device, State } from '../../mcp-on-log/e2e/device';
import { differences, factsOf } from '../../mcp-on-log/e2e/facts';
import { Scenario, SCENARIOS } from '../../mcp-on-log/e2e/scenarios';
import { MailboxAssistant, newAssistant, untilDone, wrongBeliefs } from './assistant';
import { resolver } from './names';

/**
 * The 24 scenarios of the trial before, with the mailbox in its place. Writes a line for each.
 *   away    only the phone takes part, so what the assistant asks for waits for it
 *   open    a computer is open all the time and does it at once
 *   device  the control: a second real device does the same instead of the assistant
 */
const OUT = process.env.OUT ?? '.tmp/mailbox-right.jsonl';
const WHO = (process.env.WHO ?? 'away,open,device').split(',');

const play = async (
  browser: Browser,
  { setup, steps }: Scenario,
  who: string,
): Promise<{
  states: [string, State][];
  errors: string[];
  heard: unknown[];
  wrong: string[];
}> => {
  const isAlone = who === 'alone';
  const user = isAlone
    ? undefined
    : await createTestUser(`box-${who}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
  const { learn, fill } = resolver(new Map());
  const phone = await Device.create(browser, 'phone', user);
  const errors: string[] = [];
  const open: Actor[] = [phone];
  let assistant: MailboxAssistant | undefined;
  try {
    for (const [tool, args] of setup) {
      await phone.do(tool, fill(args));
      learn(await phone.state());
    }
    await phone.sync();
    let helper: Actor = phone;
    if (who === 'device' || who === 'open') {
      helper = await Device.create(browser, 'device', user);
      open.push(helper);
    }
    if (who === 'away' || who === 'open')
      helper = assistant = await newAssistant(helper as Device);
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
    if (isAlone)
      return { states: [['alone', await phone.state()]], errors, heard: [], wrong: [] };
    const devices = open.filter((a): a is Device => a instanceof Device);
    const settle = async (list: Device[]): Promise<void> => {
      if (assistant) return untilDone(assistant, list);
      for (let i = 0; i < 4; i++) for (const d of list) await d.sync();
    };
    await settle(devices);
    const fresh = await Device.create(browser, 'fresh', user);
    open.push(fresh);
    await settle([...devices, fresh]);
    const states: [string, State][] = [];
    for (const a of open) states.push([a.name, await a.state()]);
    if (process.env.PLANT === 'state')
      Object.values<any>(states.at(-1)![1].task.entities)[0].notes = 'planted';
    if (assistant)
      await phone.page.evaluate(() =>
        (window as any).sp.get('AgentMailboxService').leaveCopy(),
      );
    return {
      states,
      errors,
      heard: assistant?.heard ?? [],
      wrong: assistant ? wrongBeliefs(await assistant.state(), states[0][1]) : [],
    };
  } finally {
    for (const a of open.reverse())
      await a
        .close()
        .catch((e) =>
          errors.push(`close: ${String(e.message).split('\n')[0].slice(0, 200)}`),
        );
  }
};

for (const scenario of SCENARIOS)
  test(scenario.name, async ({ browser }) => {
    const plays = ['alone', ...WHO];
    // Accounts of their own, so all ways can be played at the same time.
    const [alone, ...others] = await Promise.all(
      plays.map((who) => play(browser, scenario, who)),
    );
    const reference = factsOf(alone.states[0][1], true);
    for (const [i, { states, errors, heard, wrong }] of others.entries()) {
      const facts = states.map(([, s]) => factsOf(s));
      const same = states
        .slice(1)
        .flatMap(([n], k) =>
          differences(facts[0], facts[k + 1]).map((d) => `${n}: ${d}`),
        );
      const expected = differences(reference, factsOf(states[0][1], true));
      appendFileSync(
        OUT,
        `${JSON.stringify({ scenario: scenario.name, who: WHO[i], same, expected, errors, wrong, heard })}\n`,
      );
      expect.soft(same, `${WHO[i]}: devices differ`).toEqual([]);
      expect.soft(wrong, `${WHO[i]}: the assistant believes something wrong`).toEqual([]);
    }
  });
