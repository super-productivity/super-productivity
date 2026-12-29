import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  closeClient,
  createTestUser,
  deleteTask,
  getSuperSyncConfig,
  startTimeTracking,
  stopTimeTracking,
} from '../../utils/supersync-helpers';
import { makeAccount, State } from './account';
import { differences } from './compare';
import {
  at,
  Device,
  exportOf,
  importInto,
  isMoved,
  NEW,
  newDevice,
  openWith,
  serveVersions,
  tapSync,
} from './devices';
import { letOldDevicesFade, sql, userOf } from './server';
import { goOffline, goOnline, rename } from './situation';

/**
 * There and back: three devices move, work on, and the account goes back. One of them was
 * offline then and has changes that nobody knows. A released version joins at the end.
 */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';

const track = async (d: Device, title: string): Promise<void> => {
  await startTimeTracking(d, title);
  await d.page.waitForTimeout(2500);
  await stopTimeTracking(d, title);
};
const timeOf = (state: State, title: string): number =>
  (Object.values(state['task'].entities) as { title: string; timeSpent: number }[]).find(
    (t) => t.title.includes(title),
  )?.timeSpent ?? -1;

test('the account goes back', async ({ browser }, info) => {
  mkdirSync(OUT, { recursive: true });
  const run = `W-${Date.now()}`;
  const out: Record<string, unknown> = {};
  const app = await serveVersions();
  const devices: Device[] = [];
  const all = (fn: (d: Device) => Promise<unknown>): Promise<unknown[]> =>
    Promise.all(devices.map(fn));
  try {
    const config = getSuperSyncConfig(await createTestUser(run));
    const user = userOf(config);
    for (const name of ['A', 'B', 'C'])
      devices.push(await newDevice(browser, app.url, name, 'v20.4.0', run));
    const [a, b, c] = devices;
    await importInto(a, makeAccount(), info.outputPath('account.json'));
    for (let i = 1; i <= 4; i++) await a.workView.addTask(`Shared ${i}`);
    await a.sync.setupSuperSync(config);
    await a.sync.syncAndWait();
    for (const d of [b, c]) await d.sync.setupSuperSync(config);
    letOldDevicesFade(user);
    for (const d of devices) {
      await openWith(d, NEW);
      for (let i = 0; i < 3 && !(await isMoved(d).catch(() => false)); i++)
        await tapSync(d);
      await tapSync(d);
    }
    out.moved = await all(isMoved);
    at('moved');
    // Some time later, with the new sync.
    await a.workView.addTask('New from A');
    await b.workView.addTask('New from B');
    await track(c, 'Shared 2');
    for (const d of [a, b, c, a, b, c]) await tapSync(d);
    await goOffline(c);
    await track(c, 'Shared 2');
    await rename(c, 'Shared 1', 'Shared 1, renamed by C offline');
    await c.workView.addTask('Never sent by C');
    await deleteTask(c, 'Shared 3');
    const has = await exportOf(c);
    await a.workView.addTask('Not seen by C');
    for (const d of [a, b]) await tapSync(d);
    const before = await exportOf(a);
    at('worked on');

    sql(`UPDATE user_sync_state SET is_going_back = true WHERE user_id = ${user}`);
    const goBack = async (d: Device): Promise<void> => {
      await openWith(d, NEW);
      const said: string[] = [];
      for (let i = 0; i < 4 && (await isMoved(d).catch(() => true)); i++)
        said.push(...(await tapSync(d)));
      out[`${d.clientName} says`] = [...said, ...(await tapSync(d))];
      out[`${d.clientName} is back`] = !(await isMoved(d));
    };
    await goBack(a);
    out['A lost'] = differences(before, await exportOf(a));
    await a.workView.addTask('After the way back');
    await tapSync(a);
    await goBack(b);
    await goOnline(c);
    await goBack(c);
    at('back');
    for (const d of [c, a, b, a, b, c]) await tapSync(d);
    // A version that never knew the new sync.
    const old = await newDevice(browser, app.url, 'Old', 'v20.4.0', run);
    devices.push(old);
    await old.sync.setupSuperSync(config);
    await old.sync.syncAndWait();
    const ends = (await Promise.all(devices.map(exportOf))) as State[];
    for (const [i, name] of ['B', 'C', 'Old'].entries())
      out[`A and ${name} differ`] = differences(ends[0], ends[i + 1]);
    out['changed since'] = differences(before, ends[0]);
    const titles = Object.values(
      (ends[0]['task'] as { entities: Record<string, { title: string }> }).entities,
    ).map(({ title }) => title);
    const isThere = (text: string): boolean => titles.some((x) => x.includes(text));
    out.missing = [
      ...[
        'New from A',
        'New from B',
        'renamed by C offline',
        'Never sent by C',
        'Not seen by C',
        'After the way back',
      ].filter((x) => !isThere(x)),
      ...(isThere('Shared 3') ? ['C deleted Shared 3'] : []),
    ];
    out['time on Shared 2: C, end'] = [
      timeOf(has, 'Shared 2'),
      timeOf(ends[0], 'Shared 2'),
    ];
  } catch (e) {
    out.error = String(e).slice(0, 1500);
  } finally {
    for (const d of devices)
      await d.page.screenshot({ path: `${OUT}/W-${d.clientName}.png` }).catch(() => 0);
    appendFileSync(`${OUT}/way-back.jsonl`, `${JSON.stringify(out)}\n`);
    for (const d of devices) await closeClient(d).catch(() => undefined);
    app.close();
  }
  expect(out.error).toBeUndefined();
  for (const x of ['A lost', 'A and B differ', 'A and C differ', 'A and Old differ'])
    expect(out[x]).toEqual([]);
  expect(out.missing).toEqual([]);
  const [had, end] = out['time on Shared 2: C, end'] as number[];
  expect(had).toBeGreaterThan(0);
  expect(end).toBe(had);
});
