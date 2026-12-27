import { readFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device } from '../../mcp-on-log/e2e/device';
import { MailboxAssistant, newAssistant } from './assistant';

/**
 * Speed with one or two open apps, and where the time goes. ACCOUNT is a token file made by
 * fill.cjs, or nothing for a small new one. The timers are attached from outside.
 */
const GAP = Number(process.env.GAP ?? 400);
const ROUNDS = Number(process.env.ROUNDS ?? 12);
const at = (list: number[], p: number): number =>
  Math.round(
    [...list].sort((a, b) => a - b)[
      Math.min(list.length - 1, Math.floor((list.length * p) / 100))
    ],
  );
const watch = (device: Device): Promise<void> =>
  device.page.evaluate((isBlocked) => {
    const w = window as any;
    const s = w.sp.get('AgentMailboxService');
    const h = w.sp.get('HydrationStateService');
    // The test helpers hold these back; a person's app doesn't.
    w.__SP_E2E_BLOCK_IMMEDIATE_UPLOAD = isBlocked;
    w.__SP_E2E_BLOCK_WS_DOWNLOAD = isBlocked;
    w.steps = [];
    const note = (what: string, ms: number): void =>
      void (
        ms > 40 &&
        w.steps.push([
          what,
          Math.round(ms),
          Math.round(performance.timeOrigin + performance.now()),
        ])
      );
    for (const name of [
      '_syncNow',
      '_report',
      '_carryOutOne',
      '_post',
      'carryOut',
      'leaveCopy',
    ]) {
      const real = s[name].bind(s);
      s[name] = async (...args: any[]) => {
        const from = performance.now();
        const phase = [
          h._isSyncWindowOpen(),
          h._isApplyingRemoteOps(),
          h._isInPostSyncCooldown(),
        ]
          .map(Number)
          .join('');
        try {
          return await real(...args);
        } catch (e) {
          note(`${name} FAILED ${(e as Error).message}`, 1000);
          throw e;
        } finally {
          if (args[0] !== '/app/wait')
            note(
              name === '_post'
                ? args[0]
                : name === '_carryOutOne'
                  ? `one, window ${phase}`
                  : name,
              performance.now() - from,
            );
        }
      };
    }
  }, !!process.env.BLOCKED);
const steps = (devices: Device[]): Promise<any[]> =>
  Promise.all(devices.map((d) => d.page.evaluate(() => (window as any).steps.splice(0))));

for (const apps of (process.env.APPS ?? '1,2').split(',').map(Number))
  test(`speed with ${apps} open`, async ({ browser }) => {
    const user: any = process.env.ACCOUNT
      ? { token: readFileSync(process.env.ACCOUNT, 'utf8').trim() }
      : await createTestUser(`two-${Date.now()}-${apps}`);
    const devices = [await Device.create(browser, 'phone', user)];
    if (apps > 1) devices.push(await Device.create(browser, 'computer', user));
    const mine = await devices[0].do('create_tasks', { tasks: [{ title: 'person' }] });
    const id = mine.results[0].id;
    const assistant: MailboxAssistant = await newAssistant(devices[0]);
    for (const d of devices) {
      await d.sync();
      await watch(d);
    }
    await devices[0].page.waitForTimeout(3000);
    await assistant.do('find_tasks', {});
    const timed = async (
      name: string,
      before: (i: number) => Promise<unknown>,
      run: (i: number) => Promise<any>,
    ): Promise<void> => {
      const ms: number[] = [];
      const said = new Set<string>();
      let slow: any;
      for (let i = 0; i < ROUNDS; i++) {
        await before(i);
        await steps(devices);
        const from = Date.now();
        said.add((await run(i)).status ?? 'read');
        ms.push(Date.now() - from);
        const [last] = ms.slice(-1);
        if (!slow || last > slow.last) slow = { last, steps: await steps(devices) };
        await devices[0].page.waitForTimeout(GAP);
      }
      console.log(
        `TWO ${JSON.stringify({ apps, account: process.env.ACCOUNT?.split('/').at(-1) ?? 'new', name, p50: at(ms, 50), p95: at(ms, 95), max: Math.max(...ms), all: ms, said: [...said], ...(process.env.STEPS ? { slow: slow.steps } : {}) })}`,
      );
    };
    const nothing = async (): Promise<void> => undefined;
    const person = async (i: number): Promise<void> => {
      const d = devices[i % devices.length];
      await d.do('edit_tasks', {
        tasks: [{ id, notes: `by the person ${i} ${Date.now()}` }],
      });
      await d.sync();
    };
    const only = (
      process.env.ONLY ?? 'change,changeAfterPerson,readAfterPerson,readAfterChange'
    ).split(',');
    const change = (i: number): Promise<any> =>
      assistant.do('create_tasks', { tasks: [{ title: `a${i}` }] });
    const read = (): Promise<any> => assistant.do('find_tasks', { limit: 1000 });
    if (only.includes('change')) await timed('change', nothing, change);
    if (only.includes('changeAfterPerson'))
      await timed('change right after the person', person, change);
    if (only.includes('readAfterPerson'))
      await timed('read right after the person', person, read);
    if (only.includes('readAfterChange'))
      await timed('read right after a change', change, read);
    const unsent = async (i: number): Promise<void> => {
      await devices[i % devices.length].do('edit_tasks', {
        tasks: [{ id, notes: `not sent yet ${i} ${Date.now()}` }],
      });
    };
    /** The person's change goes up by itself, as in real life. */
    const byItself = async (i: number): Promise<void> => {
      const d = devices[i % devices.length];
      await unsent(i);
      for (let n = 0; n < 300 && (await d.pending()); n++)
        await d.page.waitForTimeout(20);
    };
    const wasOffline = async (i: number): Promise<void> => {
      const d = devices[i % devices.length];
      await d.offline(true);
      await d.page.waitForTimeout(300);
      await unsent(i);
      await d.offline(false);
      await d.sync();
    };
    if (only.includes('readUnsent'))
      await timed('read, a change not sent yet', unsent, read);
    if (only.includes('readByItself'))
      await timed('read after a change that went up by itself', byItself, read);
    if (only.includes('readOffline'))
      await timed('read after a moment offline', wasOffline, read);
    /** Changes something and is gone at once. In the next round it is back. */
    const leaves = async (i: number): Promise<void> => {
      for (const d of devices) await d.offline(false);
      await devices[0].page.waitForTimeout(3000);
      await person(i);
      for (const d of devices) await d.offline(true);
    };
    if (only.includes('readGone'))
      await timed('read, the person changed something and left', leaves, read);
    const news = async (i: number): Promise<void> => {
      // The other app takes the news in just now, so it is in its two seconds.
      await person(i);
      await devices[(i + 1) % devices.length].sync();
    };
    if (only.includes('readNews'))
      await timed('read while the other app takes in news', news, read);
    if (only.includes('change20')) {
      const { tasks } = await read();
      const some = tasks.slice(0, 20).map((t: any) => t.id);
      await timed('change 20', nothing, (i) =>
        assistant.do('edit_tasks', {
          tasks: some.map((x: string) => ({ id: x, title: `c${i}` })),
        }),
      );
    }
    for (const d of devices) await d.close().catch(() => undefined);
  });
