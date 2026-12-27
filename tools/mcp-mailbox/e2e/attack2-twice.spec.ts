import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device } from '../../mcp-on-log/e2e/device';
import { ProgramAssistant, untilDone } from './assistant';

/** Attempts to break the trial. They print what happened and assert nothing. */
const HOUR = 3_600_000;
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const say = (name: string, x: unknown): void =>
  console.log(`\n@@ ${name}: ${JSON.stringify(x)}`);
const user = (): ReturnType<typeof createTestUser> =>
  createTestUser(`atk2-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
const make = async (d: Device, ...tasks: any[]): Promise<string[]> =>
  (await d.do('create_tasks', { tasks })).results.map((t: any) => t.id);
const headers = { ['access-control-allow-origin']: '*' };
const hours = async (d: Device, id: string): Promise<number> =>
  (await d.state()).task.entities[id].timeSpent / HOUR;

test('a changed server hands one request to both devices at once', async ({
  browser,
}) => {
  const u = await user();
  const phone = await Device.create(browser, 'phone', u);
  const computer = await Device.create(browser, 'computer', u);
  const [a] = await make(phone, { title: 'a' });
  const assistant = await ProgramAssistant.add(phone);
  await computer.sync();
  // The changed server lets both take the mailbox. Sync itself is left alone.
  let here = 0;
  let go: () => void = () => undefined;
  const both = new Promise<void>((r) => (go = r));
  let requests: any[] | undefined;
  for (const d of [phone, computer]) {
    let isFirst = true;
    await d.page.route('**/app/claim', async (r) => {
      if (!isFirst) return r.fulfill({ json: { requests: [] }, headers });
      isFirst = false;
      if (!requests) {
        requests = [];
        const got: any = await (await r.fetch()).json();
        requests = got.requests.map((x: any) => ({
          ...x,
          isAgain: false,
          isElsewhere: false,
        }));
      }
      if (++here === 2) go();
      await both;
      await r.fulfill({ json: { requests }, headers });
    });
    await d.page.route('**/app/done', (r) => r.fulfill({ json: {}, headers }));
  }
  const told = assistant.do('track_time', { id: a, duration: HOUR });
  await later(1500);
  await computer.page.evaluate(() =>
    (window as any).sp.get('AgentMailboxService').carryOut(),
  );
  say('told', (await told).status);
  await later(3000);
  for (const d of [phone, computer, phone, computer]) await d.sync();
  say('hours, asked for 1', [await hours(phone, a), await hours(computer, a)]);
  await phone.close();
  await computer.close();
});

test('closed between two requests, then replayed', async ({ browser }) => {
  const phone = await Device.create(browser, 'phone', await user());
  const [a, b] = await make(phone, { title: 'a' }, { title: 'b' });
  const assistant = await ProgramAssistant.add(phone);
  await phone.offline(true);
  await later(4500);
  await assistant.do('track_time', { id: a, duration: HOUR });
  await assistant.do('edit_tasks', { tasks: [{ id: b, title: 'b2' }] });
  const seen: any[] = [];
  phone.page.on('response', async (r) => {
    if (/\/app\/claim$/.test(r.url()) && r.ok())
      seen.push(...(await r.json().catch(() => ({ requests: [] }))).requests);
  });
  // The person closes the tab while the second one is under way.
  await phone.page.evaluate(() => {
    const t = (window as any).sp.get('MailboxToolsService');
    const run = t.run.bind(t);
    let n = 0;
    t.run = (...x: any[]) => (n++ ? new Promise(() => undefined) : run(...x));
  });
  await phone.offline(false);
  await later(6000);
  say(
    'receipts',
    await phone.page.evaluate(() => localStorage.getItem('sp-agent-mailbox-receipts')),
  );
  await phone.page.reload();
  await phone.page.waitForFunction(() => !!(window as any).__e2eTestHelpers);
  await later(1500);
  await phone.install();
  await untilDone(assistant, [phone]);
  const ledger = (await phone.state()).pluginUserData.find(
    (d: any) => d.id === 'assistant-mailbox',
  ).data;
  say('hours', await hours(phone, a));
  say(
    'requests',
    seen.map((r) => r.id),
  );
  say('ledger', JSON.parse(ledger));
  await phone.page.route('**/app/claim', (r) =>
    r.fulfill({
      json: { requests: [{ ...seen[0], isAgain: false, isElsewhere: false }] },
      headers,
    }),
  );
  await phone.page.route('**/app/done', (r) => r.fulfill({ json: {}, headers }));
  await phone.page.evaluate(() =>
    (window as any).sp.get('AgentMailboxService').carryOut(),
  );
  say('hours after the replay', await hours(phone, a));
  await phone.close();
});

test('what the server can tell from the prints', async ({ browser }) => {
  const u = await user();
  const phone = await Device.create(browser, 'phone', u);
  const token = await ProgramAssistant.add(phone).then((x) => x.token);
  const account = /^sp_box_(\d+)_/.exec(token)![1];
  const from = Date.now();
  const [a] = await make(phone, { title: 'Call the divorce lawyer' });
  await phone.do('edit_tasks', { tasks: [{ id: a, isDone: true }] });
  await phone.do('archive_tasks', { ids: [a] });
  await phone.sync();
  await phone.page.evaluate(() =>
    (window as any).sp.get('AgentMailboxService').leaveCopy(),
  );
  // From here on only what the server has: its own file, and what sync shows in the open.
  const meta = JSON.parse(
    readFileSync(`${process.env.BOX_DIR ?? '.tmp/attack/box'}/${account}/meta`, 'utf8'),
  );
  const got: any = await (
    await fetch('http://127.0.0.1:1901/api/sync/ops?sinceSeq=0', {
      headers: { authorization: `Bearer ${u.token}` },
    })
  ).json();
  const ops = got.ops.map((o: any) => o.op).filter((o: any) => o.entityType === 'TASK');
  say(
    'in the open',
    ops.map((o: any) => [
      o.opType,
      o.actionType,
      o.entityId,
      o.entityIds,
      o.timestamp - from,
      typeof o.payload,
    ]),
  );
  const id = ops[0].entityId;
  const words = [
    'Buy milk',
    'Pay rent',
    'Call mum',
    'Call the bank',
    'Call the divorce lawyer',
    'Dentist',
  ];
  say('prints', meta.prints);
  const h = (x: unknown): string =>
    createHash('sha256').update(JSON.stringify(x)).digest('base64');
  say('an empty archive is known', h([]) === meta.prints.archiveOld);
  const real = Object.values<any>((await phone.state()).archiveYoung.task.entities)[0];
  say('real', { created: real.created - ops[0].timestamp, real });
  let tries = 0;
  for (const title of words)
    for (let ms = -200; ms <= 200; ms++) {
      tries++;
      const task = {
        id,
        title,
        isDone: true,
        doneOn: 0,
        projectId: 'INBOX_PROJECT',
        created: ops[0].timestamp + ms,
      };
      if (h([task]) === meta.prints.archiveYoung)
        say('FOUND from the print alone', [title, tries]);
    }
  await phone.close();
});
