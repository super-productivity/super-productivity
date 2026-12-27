import { Page, test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device } from '../../mcp-on-log/e2e/device';
import { ProgramAssistant, untilDone } from './assistant';

/** A changed sync server sends an old locked change again under a new number. Prints, asserts nothing. */
const HOUR = 3_600_000;
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const say = (name: string, x: unknown): void =>
  console.log(`\n@@ ${name}: ${JSON.stringify(x)}`);
const user = (): ReturnType<typeof createTestUser> =>
  createTestUser(`atk2-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
const headers = { ['access-control-allow-origin']: '*' };
const allOps = async (token: string): Promise<any> =>
  (
    await fetch('http://127.0.0.1:1901/api/sync/ops?sinceSeq=0', {
      headers: { authorization: `Bearer ${token}` },
    })
  ).json();
const again = async (page: Page, old: any, clock: any): Promise<void> => {
  let isSent = false;
  await page.route('**/api/sync/ops?*', async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    const res = await r.fetch();
    const body: any = await res.json();
    if (!isSent && !body.hasMore) {
      isSent = true;
      const seq = body.latestSeq + 1;
      body.ops.push({
        ...old,
        serverSeq: seq,
        receivedAt: Date.now(),
        op: {
          ...old.op,
          id:
            '019' +
            Date.now().toString(16).padStart(5, '0').slice(-5) +
            '-aaaa-7aaa-8aaa-' +
            Date.now().toString(16).padStart(12, '0'),
          clientId: 'B_evil',
          vectorClock: { ...clock, ['B_evil']: (clock['B_evil'] ?? 0) + 1 },
          timestamp: Date.now(),
        },
      });
      body.latestSeq = seq;
    }
    await r.fulfill({ json: body, headers });
  });
};
const newest = (ops: any[]): any =>
  ops.reduce((c, o) => {
    for (const [k, v] of Object.entries<number>(o.op.vectorClock))
      c[k] = Math.max(c[k] ?? 0, v);
    return c;
  }, {});

test('the cut-off is undone, and an old request is done twice', async ({ browser }) => {
  const u = await user();
  const phone = await Device.create(browser, 'phone', u);
  phone.page.on(
    'console',
    (m) =>
      /error|integrity|reject/i.test(m.text()) && console.log(m.text().slice(0, 300)),
  );
  const [a] = (await phone.do('create_tasks', { tasks: [{ title: 'a' }] })).results.map(
    (t: any) => t.id,
  );
  const one = await ProgramAssistant.add(phone, 'one');
  const seen: any[] = [];
  phone.page.on('response', async (r) => {
    if (/\/app\/claim$/.test(r.url()) && r.ok())
      seen.push(...(await r.json().catch(() => ({ requests: [] }))).requests);
  });
  const key = (): Promise<any> =>
    phone.page.evaluate(() => {
      const k = (window as any).sp.get('AgentMailboxService')._key();
      return [k.key.slice(0, 5), k.assistants.map((x: any) => x.name)];
    });
  say('first', (await one.do('edit_tasks', { tasks: [{ id: a, title: 'a1' }] })).status);
  say('time', (await one.do('track_time', { id: a, duration: HOUR })).status);
  await untilDone(one, [phone]);
  const ledgerOps = (await allOps(u.token)).ops.filter(
    (o: any) => o.op.entityType === 'PLUGIN_USER_DATA',
  );
  const cfgOps = (await allOps(u.token)).ops.filter(
    (o: any) => o.op.entityType === 'GLOBAL_CONFIG' && o.op.entityId === 'sync',
  );
  say('changes the server can pick', [
    ledgerOps.length,
    cfgOps.map((o: any) => o.op.actionType),
  ]);
  const hours = async (): Promise<number> =>
    (await phone.state()).task.entities[a].timeSpent / HOUR;
  const turn = async (): Promise<any> =>
    JSON.parse(
      (await phone.state()).pluginUserData.find((d: any) => d.id === 'assistant-mailbox')
        .data,
    );
  say('before', [await hours(), (await turn()).done.length]);
  await again(phone.page, ledgerOps[0], newest((await allOps(u.token)).ops));
  await phone.page.evaluate(() => (window as any).sp.get('SyncWrapperService').sync());
  await later(1500);
  await phone.page.unroute('**/api/sync/ops?*');
  say('ledger after the old one came again', (await turn()).done.length);
  await phone.page.route('**/app/claim', (r) =>
    r.fulfill({
      json: { requests: [{ ...seen[1], isAgain: false, isElsewhere: false }] },
      headers,
    }),
  );
  await phone.page.route('**/app/done', (r) => r.fulfill({ json: {}, headers }));
  await phone.page.evaluate(() =>
    (window as any).sp.get('AgentMailboxService').carryOut(),
  );
  say('hours, asked for 1', await hours());
  await phone.page.unroute('**/app/claim');
  await phone.page.unroute('**/app/done');

  say('key', await key());
  await phone.page.evaluate(() => {
    const s = (window as any).sp.get('AgentMailboxService');
    return s.cutOff(s._key().assistants[0].id);
  });
  say('key after the cut', await key());
  await again(phone.page, cfgOps.at(-1), newest((await allOps(u.token)).ops));
  await phone.page.evaluate(() => (window as any).sp.get('SyncWrapperService').sync());
  await later(1500);
  say('key after the old change came again', await key());
  await phone.close();
});

test('a key that the first trial gave to the server is used on', async ({ browser }) => {
  const phone = await Device.create(browser, 'phone', await user());
  // What connect() of the first trial leaves behind. It posts this key to the server.
  await phone.page.evaluate(
    (url) =>
      (window as any).sp
        .get('GlobalConfigService')
        .updateSection(
          'sync',
          { assistantKey: { v: 1, key: btoa('k'.repeat(32)), url } },
          true,
        ),
    process.env.BOX_URL,
  );
  await ProgramAssistant.add(phone, 'one');
  say(
    'key of the new kind',
    await phone.page.evaluate(() => {
      const k = (window as any).sp.get('AgentMailboxService')._key();
      return [k.v, atob(k.key)];
    }),
  );
  await phone.close();
});
