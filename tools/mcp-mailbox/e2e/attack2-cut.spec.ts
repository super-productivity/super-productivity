import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device } from '../../mcp-on-log/e2e/device';
import { BOX_URL, ProgramAssistant } from './assistant';

/** Attempts to break the trial. They print what happened and assert nothing. */
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const say = (name: string, x: unknown): void =>
  console.log(`\n@@ ${name}: ${JSON.stringify(x)}`);
const tell = (p: Promise<any>): Promise<any> => p.catch((e: Error) => e.message);
const user = (): ReturnType<typeof createTestUser> =>
  createTestUser(`atk2-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
const names = (d: Device): Promise<any> =>
  d.page.evaluate(() => {
    const k = (window as any).sp.get('AgentMailboxService')._key();
    return [k?.key.slice(0, 5), k?.assistants?.map((a: any) => a.name)];
  });
const cut = (d: Device, name: string): Promise<void> =>
  d.page.evaluate((n) => {
    const s = (window as any).sp.get('AgentMailboxService');
    return s.cutOff(s._key().assistants.find((a: any) => a.name === n).id);
  }, name);

test('cut off on the phone, then the computer that did not know adds another one', async ({
  browser,
}) => {
  const u = await user();
  const phone = await Device.create(browser, 'phone', u);
  const computer = await Device.create(browser, 'computer', u);
  await phone.do('create_tasks', { tasks: [{ title: 'secret' }] });
  const one = await ProgramAssistant.add(phone, 'one');
  await computer.sync();
  say('computer knows', await names(computer));
  await computer.offline(true);
  await cut(phone, 'one');
  say('one after the cut', await tell(one.do('find_tasks', {})));
  await phone.do('create_tasks', { tasks: [{ title: 'written after the cut' }] });
  await phone.sync();
  await computer.offline(false);
  const two = await tell(ProgramAssistant.add(computer, 'two'));
  say('two', typeof two === 'string' ? two : 'added');
  for (const d of [computer, phone, computer]) await d.sync();
  await later(1500);
  say('phone', await names(phone));
  say('computer', await names(computer));
  say(
    'one, which was cut off',
    ((r) => r.tasks?.map((t: any) => t.title) ?? r)(await tell(one.do('find_tasks', {}))),
  );
  say(
    'one asks',
    await tell(one.do('create_tasks', { tasks: [{ title: 'by the one cut off' }] })),
  );
  await phone.close();
  await computer.close();
});

test('cut off on the phone, the computer had changed a sync setting offline', async ({
  browser,
}) => {
  const u = await user();
  const phone = await Device.create(browser, 'phone', u);
  const computer = await Device.create(browser, 'computer', u);
  await phone.do('create_tasks', { tasks: [{ title: 'secret' }] });
  const one = await ProgramAssistant.add(phone, 'one');
  const two = await ProgramAssistant.add(phone, 'two');
  await computer.sync();
  await computer.offline(true);
  await cut(phone, 'one');
  await phone.sync();
  await computer.page.evaluate(() =>
    (window as any).sp
      .get('GlobalConfigService')
      .updateSection('sync', { isCompressionEnabled: true }, true),
  );
  await later(1000);
  await computer.offline(false);
  for (const d of [computer, phone, computer, phone]) await d.sync();
  await later(1500);
  say('phone', await names(phone));
  say('computer', await names(computer));
  await phone.do('create_tasks', { tasks: [{ title: 'new' }] });
  await phone.sync();
  await later(3000);
  const see = async (a: ProgramAssistant): Promise<any> =>
    ((r) => (r.tasks ? [r.tasks.map((t: any) => t.title), r.hasNewerChanges] : r))(
      await tell(a.do('find_tasks', {})),
    );
  say('one (cut off)', await see(one));
  say('two (kept)', await see(two));
  say('two asks', await tell(two.do('create_tasks', { tasks: [{ title: 'by two' }] })));
  await phone.close();
  await computer.close();
});

test('cutting off one while the other has asked', async ({ browser }) => {
  const u = await user();
  const phone = await Device.create(browser, 'phone', u);
  await phone.do('create_tasks', { tasks: [{ title: 'secret' }] });
  await ProgramAssistant.add(phone, 'one');
  const two = await ProgramAssistant.add(phone, 'two');
  await phone.offline(true);
  await later(4500);
  say(
    'two asks',
    (
      await two.do('create_tasks', {
        tasks: [{ title: 'by two', projectId: 'INBOX_PROJECT' }],
      })
    ).status,
  );
  const id = (await two.waiting())[0].request;
  // Another device took it and is gone: its lease still runs.
  const [accessToken, keyId] = await phone.page.evaluate(async () => {
    const s = (window as any).sp.get('AgentMailboxService');
    const k = s._key().key;
    const h = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`key id ${k}`),
    );
    return [
      (await s._provider().privateCfg.load()).accessToken,
      [...new Uint8Array(h)]
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 16),
    ];
  });
  if (process.env.LEASE)
    await fetch(`${BOX_URL}/app/claim`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ device: 'gone', keyId }),
    });
  await phone.offline(false);
  await cut(phone, 'one');
  await later(6000);
  const s = await phone.state();
  say('request', id);
  say(
    'on the phone',
    Object.values<any>(s.task.entities).map((t) => t.title),
  );
  const after = await two.do('find_tasks', {});
  say('two hears', { ...after, tasks: after.tasks.map((t: any) => t.title) });
  say('two waiting', await two.waiting());
  await phone.close();
});
