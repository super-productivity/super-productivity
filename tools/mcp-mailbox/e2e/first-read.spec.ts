import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { APP, Device } from '../../mcp-on-log/e2e/device';
import { newAssistant } from './assistant';

/** The first read after a change, in the order in which the referee found it slow. */
const reopen = async (d: Device): Promise<void> => {
  await d.page.goto('about:blank');
  await d.page.goto(`${APP}/`);
  await d.page.waitForFunction(() => !!(window as any).__e2eTestHelpers);
  await d.install();
};
const trace = (d: Device): Promise<void> =>
  d.page.evaluate(() => {
    const w = window as any;
    const s = w.sp.get('AgentMailboxService');
    const sync = w.sp.get('SyncWrapperService');
    w.trace = [];
    const note = (...x: any[]): void =>
      void w.trace.push([Math.round(performance.timeOrigin + performance.now()), ...x]);
    for (const [on, name] of [
      [s, '_syncNow'],
      [s, '_report'],
      [s, '_post'],
      [s, 'leaveCopy'],
      [s, 'carryOut'],
      [sync, 'sync'],
    ] as [any, string][]) {
      const real = on[name].bind(on);
      on[name] = async (...args: any[]) => {
        const what = name === '_post' ? args[0] : name;
        note('>', what);
        try {
          const r = await real(...args);
          note(
            '<',
            what,
            name === 'sync' ? r : what === '/app/wait' ? r : '',
            name === 'sync' ? await w.sp.pending() : '',
          );
          return r;
        } catch (e) {
          note('FAILED', what, (e as Error).message);
          throw e;
        }
      };
    }
  });

for (const count of [2, 3])
  test(`the first read after a change, ${count} apps just reopened`, async ({
    browser,
  }) => {
    const user = await createTestUser(`first-${Date.now()}-${count}`);
    const devices: Device[] = [await Device.create(browser, 'a', user)];
    await devices[0].do('create_tasks', { tasks: [{ title: 'one' }, { title: 'two' }] });
    const assistant = await newAssistant(devices[0]);
    for (let i = 1; i < count; i++)
      devices.push(await Device.create(browser, `d${i}`, user));
    await Promise.all(devices.map(reopen));
    for (let i = 0; i < 2; i++) for (const d of devices) await d.sync();
    while ((await assistant.waiting()).length) await devices[0].page.waitForTimeout(200);
    for (const d of devices) await d.sync();
    for (const d of devices) {
      await trace(d);
      await d.page.evaluate(() => {
        const w = window as any;
        const Real = Date;
        w.Date = class extends Real {
          constructor(...args: any[]) {
            super(...((args.length ? args : [Real.now() + 60_000]) as []));
          }
          static now(): number {
            return Real.now() + 60_000;
          }
        };
      });
    }
    for (let round = 0; round < 3; round++) {
      await devices[0].do('create_tasks', { tasks: [{ title: `new ${round}` }] });
      await devices[0].sync();
      for (const d of devices) await d.sync();
      const from = Date.now();
      await assistant.do('find_tasks', { includeDone: true, limit: 1000 });
      const ms = Date.now() - from;
      console.log(`FIRST ${count} apps, round ${round}: ${ms} ms`);
      for (const d of devices) {
        const lines = await d.page.evaluate(() => (window as any).trace.splice(0));
        if (ms > 500)
          for (const [t, ...x] of lines)
            if (t > from - 700)
              console.log(`FIRST    ${d.name} ${t - from}`, JSON.stringify(x));
      }
    }
    for (const d of devices) await d.close().catch(() => undefined);
  });
