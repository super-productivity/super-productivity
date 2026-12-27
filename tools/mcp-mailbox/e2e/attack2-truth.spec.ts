/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device } from '../../mcp-on-log/e2e/device';
import { ProgramAssistant, untilDone } from './assistant';

/** Attempts to break the trial. They print what happened and assert nothing. */
const DAY = 86_400_000;
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const say = (name: string, x: unknown): void =>
  console.log(`\n@@ ${name}: ${JSON.stringify(x)}`);
const day = (plus = 0): string =>
  new Date(Date.now() + plus * DAY).toLocaleDateString('sv', {
    timeZone: 'Europe/Berlin',
  });
const user = (): ReturnType<typeof createTestUser> =>
  createTestUser(`atk2-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
const make = async (d: Device, ...tasks: any[]): Promise<string[]> =>
  (await d.do('create_tasks', { tasks })).results.map((t: any) => t.id);
const fresh = (d: Device): Promise<void> =>
  d.page.evaluate(() => (window as any).sp.get('AgentMailboxService').leaveCopy());

test('changed by the person since, and deleted all the same', async ({ browser }) => {
  const phone = await Device.create(browser, 'phone', await user());
  const [r, t] = await make(phone, { title: 'water plants' }, { title: 'tagged' });
  await phone.do('repeating_tasks', { settings: { taskId: r, quickSetting: 'DAILY' } });
  const tag = (await phone.do('change_tag', { title: 'T' })).id;
  const p = (await phone.do('change_project', { title: 'P' })).id;
  const n = (await phone.do('notes', { content: 'loose', isPinnedToToday: true })).id;
  const assistant = await ProgramAssistant.add(phone);
  await phone.sync();
  await fresh(phone);
  const cfg = Object.values<any>((await phone.state()).taskRepeatCfg.entities)[0];
  await phone.offline(true);
  await later(4500);
  await assistant.do('repeating_tasks', { id: cfg.id, isDelete: true });
  await assistant.do('edit_tasks', { tasks: [{ id: t, tagIds: [tag] }] });
  await assistant.do('notes', { id: n, isDelete: true });
  // The person, meanwhile.
  await phone.page.evaluate(
    (id) =>
      (window as any).sp.get('TaskRepeatCfgService').updateTaskRepeatCfg(id, {
        notes: 'a long new instruction of the person',
        repeatEvery: 3,
      }),
    cfg.id,
  );
  await phone.do('change_tag', { id: tag, isDelete: true });
  await phone.do('notes', { id: n, projectId: p });
  await phone.offline(false);
  await untilDone(assistant, [phone]);
  const s = await phone.state();
  say('repeating', s.taskRepeatCfg.entities[cfg.id] ?? 'DELETED');
  say('note the person has moved', s.note.entities[n] ?? 'DELETED');
  say('tags of the task', s.task.entities[t].tagIds);
  await assistant.do('find_tasks', {});
  say(
    'told',
    assistant.heard
      .filter((h) => h.answer.earlierRequests)
      .map((h) => h.answer.earlierRequests),
  );
  await phone.close();
});

test('a repeating task that the assistant saw coming, with work in it', async ({
  browser,
}) => {
  const u = await user();
  const phone = await Device.create(browser, 'phone', u);
  const shift = (by: number): Promise<void> =>
    phone.page.evaluate((ms) => {
      const w = window as any;
      const Real = (w.RealDate ??= Date);
      w.Date = class extends Real {
        constructor(...args: any[]) {
          super(...(args.length ? args : [Real.now() + ms]));
        }
        static now(): number {
          return Real.now() + ms;
        }
      };
    }, by);
  await shift(-DAY);
  await later(2500);
  const [daily] = await make(phone, { title: 'daily' });
  await phone.do('repeating_tasks', {
    settings: { taskId: daily, quickSetting: 'DAILY', startDate: day(-1) },
  });
  await phone.sync();
  const assistant = await ProgramAssistant.add(phone);
  await phone.offline(true);
  await later(4500);
  const seen = (await assistant.do('find_tasks', { tagId: 'TODAY' })).tasks;
  say('sees', seen);
  await assistant.do('delete_tasks', { ids: [seen[0].id] });
  // The person's day starts on the train, without a network, and they work on it.
  await shift(0);
  await phone.do('start_day', {});
  await phone.do('edit_tasks', {
    tasks: [{ id: seen[0].id, notes: 'two hours of notes by the person' }],
  });
  await phone.do('track_time', { id: seen[0].id, duration: 7_200_000 });
  const mine = (await phone.state()).task.entities[seen[0].id];
  say('before', [mine?.title, mine?.notes, mine?.timeSpent]);
  await phone.offline(false);
  await untilDone(assistant, [phone]);
  say('after', (await phone.state()).task.entities[seen[0].id]?.title ?? 'DELETED');
  say(
    'told',
    assistant.heard
      .filter((h) => h.answer.earlierRequests)
      .map((h) => h.answer.earlierRequests),
  );
  await phone.close();
});
