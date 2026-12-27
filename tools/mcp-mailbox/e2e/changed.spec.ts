import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { expect, Page, test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device } from '../../mcp-on-log/e2e/device';
import { BOX_URL, ProgramAssistant, untilDone } from './assistant';

/** What a server could do that somebody has changed. It has every byte, but no key. */

const HOUR = 3_600_000;
const account = (): ReturnType<typeof createTestUser> =>
  createTestUser(`changed-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const timeOf = (page: Page, id: string): Promise<number> =>
  page.evaluate(
    (x) =>
      (window as any).sp.get('StateSnapshotService').getStateSnapshot().task.entities[x]
        ?.timeSpent ?? -1,
    id,
  );
/** Hands a device these requests as if they were new, and collects what it reports. */
const hand = async (page: Page, requests: object[]): Promise<any[]> => {
  const reports: any[] = [];
  let left = 1;
  const json = (x: unknown): object => ({
    json: x,
    headers: { ['access-control-allow-origin']: '*' },
  });
  await page.route('**/app/claim', (r) =>
    r.fulfill(json({ requests: left-- > 0 ? requests : [] })),
  );
  await page.route('**/app/done', (r) => {
    reports.push(r.request().postDataJSON());
    return r.fulfill(json({}));
  });
  await page.evaluate(() => (window as any).sp.get('AgentMailboxService').carryOut());
  await page.unroute('**/app/claim');
  await page.unroute('**/app/done');
  return reports;
};

test('it invents requests and sends real ones a second time', async ({ browser }) => {
  const user = await account();
  const phone = await Device.create(browser, 'phone', user);
  const computer = await Device.create(browser, 'computer', user);
  const made = await phone.do('create_tasks', {
    tasks: [{ title: 'a' }, { title: 'b' }],
  });
  const [a, b] = made.results.map((t: any) => t.id);
  const assistant = await ProgramAssistant.add(phone);
  await computer.sync();
  const seen: { id: string; locked: string }[] = [];
  for (const d of [phone, computer])
    d.page.on('response', async (r) => {
      if (/\/app\/claim$/.test(r.url()) && r.ok())
        seen.push(...(await r.json().catch(() => ({ requests: [] }))).requests);
    });
  expect((await assistant.do('track_time', { id: a, duration: HOUR })).status).toBe(
    'done',
  );
  expect(
    (await assistant.do('edit_tasks', { tasks: [{ id: b, title: 'b2' }] })).status,
  ).toBe('done');
  await untilDone(assistant, [phone, computer]);
  const fresh = { isAgain: false, isElsewhere: false };
  const [time, edit] = seen.map((r) => ({ ...r, ...fresh }));
  await phone.do('edit_tasks', { tasks: [{ id: b, title: 'b' }] });
  await phone.sync();
  await computer.sync();

  if (process.env.PLANT)
    // A planted fault: the app forgets what was done. Then the checks below have to fail.
    for (const d of [phone, computer])
      await d.page.evaluate(() => {
        const s = (window as any).sp.get('AgentMailboxService');
        localStorage.removeItem('sp-agent-mailbox-ledger');
        s._ledger = () => ({ turn: 1, floor: 0, done: [] });
      });
  for (const d of [phone, computer]) await hand(d.page, [time, edit]);
  await phone.page.reload();
  await phone.page.waitForFunction(() => !!(window as any).__e2eTestHelpers);
  await later(1500);
  await phone.install();
  await hand(phone.page, [time, edit]);
  await untilDone(assistant, [phone, computer]);
  const state = await computer.state();
  expect.soft(await timeOf(phone.page, a), 'time counted once').toBe(HOUR);
  expect.soft(state.task.entities[b].title, 'the old edit is not done again').toBe('b');

  // Made up, changed by one bit, or a real one under another name.
  const bits = Buffer.from(time.locked, 'base64');
  bits[40] ^= 1;
  const reports = await hand(phone.page, [
    { id: 'made-up', locked: Buffer.alloc(200, 7).toString('base64'), ...fresh },
    { id: time.id.replace(/^./, '!'), locked: time.locked, ...fresh },
    { id: 'changed-bit', locked: bits.toString('base64'), ...fresh },
  ]);
  expect(reports[0].done.length).toBe(3);
  expect(await timeOf(phone.page, a)).toBe(HOUR);
  await phone.close().catch(() => undefined);
  await computer.close().catch(() => undefined);
});

test('it hands out an old copy, or mixes old and new', async ({ browser }) => {
  const phone = await Device.create(browser, 'phone', await account());
  const made = await phone.do('create_tasks', {
    tasks: [{ title: 'a' }, { title: 'b' }],
  });
  const ids = made.results.map((t: any) => t.id);
  const assistant = await ProgramAssistant.add(phone);
  let mode = 'record';
  let old: any;
  const proxy = createServer(async (req, res) => {
    const parts: Buffer[] = [];
    for await (const p of req) parts.push(p as Buffer);
    const answer = await fetch(BOX_URL + req.url, {
      method: 'POST',
      headers: { authorization: req.headers.authorization! },
      body: Buffer.concat(parts),
    });
    let body: any = await answer.json();
    if (req.url === '/box/look') {
      if (mode === 'record') old = body;
      if (mode === 'old') body = old;
      if (mode === 'mixed') body.parts.live = old.parts.live;
    }
    res.end(JSON.stringify(body));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => proxy.once('listening', r));
  const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  writeFileSync(
    assistant.file,
    readFileSync(assistant.file, 'utf8').replace(BOX_URL, url),
  );
  const all = { source: 'all', includeDone: true };
  const first = await assistant.do('find_tasks', all);
  await later(1500);
  await phone.do('archive_tasks', { ids: [ids[0]] });
  await phone.sync();
  mode = 'pass';
  const now = await assistant.do('find_tasks', all);
  expect(now.tasks.filter((t: any) => t.isArchived).length).toBe(1);
  mode = 'old';
  const again = await assistant.do('find_tasks', all);
  // It can't be noticed as such, but the time in it is the copy's own.
  expect(again.asOf).toBe(first.asOf);
  expect(again.asOf < now.asOf).toBe(true);
  mode = 'mixed';
  await expect(assistant.do('find_tasks', all)).rejects.toThrow(/does not belong/);
  proxy.close();
  await phone.close();
});

test('one assistant is cut off, the other goes on', async ({ browser }) => {
  const phone = await Device.create(browser, 'phone', await account());
  await phone.do('create_tasks', { tasks: [{ title: 'a' }] });
  const one = await ProgramAssistant.add(phone, 'one');
  const two = await ProgramAssistant.add(phone, 'two');
  expect((await one.do('find_tasks', {})).total).toBe(1);
  const old = await phone.page.evaluate(
    () => (window as any).sp.get('GlobalConfigService').sync().assistantKey,
  );
  await phone.page.evaluate(() => {
    const s = (window as any).sp.get('AgentMailboxService');
    return s.cutOff(s._key().assistants[0].id);
  });
  await expect(one.do('find_tasks', {})).rejects.toThrow(/cut off/);
  // A changed server brings the old list of assistants back through sync.
  const said = await phone.page.evaluate(async (before) => {
    const get = (window as any).sp.get;
    const config = get('GlobalConfigService');
    const now = config.sync().assistantKey;
    config.updateSection('sync', { assistantKey: before }, true);
    const e = await get('AgentMailboxService')
      .leaveCopy()
      .then(
        () => 'a new copy was left',
        (x: Error) => x.message,
      );
    config.updateSection('sync', { assistantKey: now }, true);
    return e;
  }, old);
  expect(said).toMatch(/is back/);
  expect((await two.do('find_tasks', {})).total).toBe(1);
  expect((await two.do('create_tasks', { tasks: [{ title: 'b' }] })).status).toBe('done');

  await phone.close();
});
