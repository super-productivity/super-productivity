/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { appendFileSync } from 'node:fs';
import { Browser, test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Assistant, IS_COPY, open, SERVER, shut, untilDone } from './assistant';
import { setClock } from './clock';
import { Device, State } from './device';
import { clock } from './names';

/**
 * A new day with a repeating task. The assistant works before any app was open, then the phone
 * opens, with or without a network, and the person uses the day's copy.
 *   WHO=assistant,device; SHAPE=copy plays the connector with the copy (its own app and servers)
 *   Needs LANE_SERVERS=1.
 */
const OUT = process.env.OUT ?? '.tmp/one-path/mornings.jsonl';
const WHO = (process.env.WHO ?? 'assistant,device').split(',');
const MIN = 60_000;
const dayStr = (plus = 0): string =>
  new Date(Date.now() + clock.offset + plus * 86_400_000).toLocaleDateString('sv', {
    timeZone: 'Europe/Berlin',
  });

type Act = 'reads' | 'done' | 'tracks' | 'notes' | 'plans';
const ACTS: Act[] = ['done', 'tracks', 'notes', 'plans'];
const call = (what: Act, id: string, who: string): [string, Record<string, unknown>] => {
  const edit = (more: object): [string, Record<string, unknown>] => [
    'edit_tasks',
    { tasks: [{ id, ...more }] },
  ];
  return what === 'done'
    ? edit({ isDone: true })
    : what === 'notes'
      ? edit({ notes: `by the ${who}` })
      : what === 'plans'
        ? edit({ dueDay: dayStr(1) })
        : what === 'tracks'
          ? ['track_time', { id, duration: (who === 'person' ? 20 : 10) * MIN }]
          : ['find_tasks', {}];
};
/** Is what somebody did still there? Two different notes or times: his own, or both. */
const isKept = (what: Act, who: string, task: any): boolean =>
  what === 'reads' ||
  (!!task &&
    (what === 'done'
      ? task.isDone
      : what === 'notes'
        ? !!task.notes?.includes(`by the ${who}`)
        : what === 'plans'
          ? task.dueDay === dayStr(1)
          : (task.timeSpentOnDay?.[dayStr()] ?? 0) >=
            (who === 'person' ? 20 : 10) * MIN));

const play = async (
  browser: Browser,
  who: string,
  helper: Act,
  person: Act,
  hasNetwork: boolean,
): Promise<object> => {
  await setClock([], 0);
  const user = await createTestUser(
    `morning-${who}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
  );
  const phone = await Device.create(browser, 'phone', user);
  const computer = await Device.create(browser, 'computer', user);
  const all = [phone, computer];
  try {
    const { results } = await phone.do('create_tasks', { tasks: [{ title: 'daily' }] });
    await phone.do('repeating_tasks', {
      settings: { taskId: results[0].id, quickSetting: 'DAILY', startDate: dayStr() },
    });
    await phone.do('edit_tasks', { tasks: [{ id: results[0].id, isDone: true }] });
    await phone.sync();
    const assistant = who === 'assistant' ? await Assistant.add(phone) : undefined;
    await untilDone([phone, computer]);
    await phone.page.waitForTimeout(1000);
    const [cfg] = Object.keys((await phone.state()).taskRepeatCfg.entities);
    await shut(phone);
    await shut(computer);
    await setClock(all, 1);
    const id = `rpt_${cfg}_${dayStr()}`;

    const [tool, args] = call(helper, id, 'assistant');
    if (assistant) {
      await assistant.do('find_tasks', {});
      await assistant.do(tool, args);
    } else {
      await open(computer);
      await computer.sync();
      await computer.do('start_day', {});
      if (helper !== 'reads') await computer.do(tool, args);
      await computer.sync();
      await shut(computer);
    }

    // Without a network means here: the app runs, and can't reach a server.
    const { context } = phone.client;
    const servers = new RegExp(
      `:(${[SERVER, process.env.SYNC_URL].map((u) => /\d+$/.exec(u!)![0]).join('|')})/`,
    );
    if (!hasNetwork) await context.route(servers, (route) => route.abort());
    await open(phone);
    if (hasNetwork) await untilDone([phone], assistant);
    await phone.do('start_day', {});
    await phone.do(...call(person, id, 'person'));
    if (!hasNetwork) await context.unroute(servers);
    await untilDone([phone], assistant);
    await open(computer);
    await untilDone([phone, computer], assistant);
    const fresh = await Device.create(browser, 'fresh', user);
    all.push(fresh);
    await setClock([fresh], 1);
    await untilDone([phone, computer, fresh]);
    const seen: [string, State][] = [];
    for (const d of all) seen.push([d.name, await d.state()]);
    const tasks = seen.map(([, s]) => s.task.entities[id]);
    const lost = [
      ...(tasks.every((t) => isKept(helper, 'assistant', t))
        ? []
        : [`${who}: ${helper}`]),
      ...(tasks.every((t) => isKept(person, 'person', t)) ? [] : [`person: ${person}`]),
    ];
    const short = tasks.map((t) =>
      JSON.stringify([t?.isDone, t?.notes, t?.dueDay, t?.timeSpentOnDay]),
    );
    // Both wrote the same field: one of them has to go.
    const isSameField = helper === person && /notes/.test(helper);
    const heard = assistant
      ? !!JSON.stringify(await assistant.do('find_tasks', {})).match(/earlierChanges/) ||
        assistant.heard.some((h) => h.answer.earlierChanges || h.answer.problems?.length)
      : undefined;
    return {
      shape: IS_COPY && assistant ? 'copy' : who === 'assistant' ? 'one path' : 'device',
      hasNetwork,
      helper,
      person,
      isSameField,
      lost,
      isDifferent: new Set(short).size > 1,
      isHeard: heard,
      tasks: short,
    };
  } finally {
    for (const d of all) await d.close().catch(() => undefined);
  }
};

for (const who of WHO)
  for (const hasNetwork of [true, false])
    for (const helper of ['reads', ...ACTS] as Act[])
      for (const person of ACTS)
        test(`${who} ${helper}, the person ${person}, ${hasNetwork ? 'with' : 'without'} a network`, async ({
          browser,
        }) => {
          const row = await play(browser, who, helper, person, hasNetwork);
          appendFileSync(OUT, `${JSON.stringify(row)}\n`);
        });
