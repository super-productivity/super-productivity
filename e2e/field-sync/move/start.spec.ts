import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import {
  closeClient,
  createTestUser,
  getSuperSyncConfig,
} from '../../utils/supersync-helpers';
import { makeAccount } from './account';
import {
  Device,
  importInto,
  isMoved,
  NEW,
  newDevice,
  openWith,
  serveVersions,
  tapSync,
  TODAY,
} from './devices';

/**
 * How long until the first task is there: the app as it is, the app with both engines, and
 * the same after the move. Production builds, taking turns, on a computer that does nothing
 * else (MOVE_BUILD=.tmp/move-prod/browser, one worker).
 */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';
const [OPEN, ARCHIVED] = (process.env.MOVE_SIZE ?? '1000,5000').split(',').map(Number);
/** After a change, the new engine saves its state for a fast start only 4 s later. */
const WAIT = Number(process.env.MOVE_WAIT ?? 6000);
const TIMES = Number(process.env.MOVE_TIMES ?? 15);

const startTime = async (device: Device, version: string): Promise<number> => {
  await openWith(device, version);
  const ms = await device.page.evaluate(
    () => (window as unknown as { firstTaskAt: number }).firstTaskAt,
  );
  if (process.env.MOVE_MARKS)
    console.log(
      version,
      Math.round(ms),
      await device.page.evaluate(() =>
        performance
          .getEntriesByType('mark')
          .map((m) => `${m.name} ${Math.round(m.startTime)}`)
          .join(', '),
      ),
    );
  // Whatever the app still does after its start is over.
  await device.page.waitForTimeout(WAIT);
  return ms;
};
const watch = (page: Page): Promise<unknown> =>
  page.context().addInitScript(() => {
    const look = (): void => {
      if (!document.querySelector('task')) return void requestAnimationFrame(look);
      (window as unknown as { firstTaskAt: number }).firstTaskAt = performance.now();
    };
    requestAnimationFrame(look);
  });
const median = (list: number[]): number =>
  Math.round([...list].sort((x, y) => x - y)[Math.floor(list.length / 2)]);

test(`start with ${OPEN} open and ${ARCHIVED} archived tasks`, async ({
  browser,
}, info) => {
  test.setTimeout(900_000);
  mkdirSync(OUT, { recursive: true });
  const app = await serveVersions();
  const device = await newDevice(browser, app.url, 'A', TODAY, `T-${Date.now()}`);
  const out: Record<string, unknown> = { OPEN, ARCHIVED };
  try {
    await importInto(
      device,
      makeAccount(OPEN, ARCHIVED),
      info.outputPath('account.json'),
    );
    await device.workView.addTask('Here for the clock');
    await watch(device.page);
    const times: Record<string, number[]> = { today: [], both: [], moved: [] };
    await startTime(device, TODAY);
    await startTime(device, NEW);
    for (let i = 0; i < TIMES; i++) {
      times.today.push(await startTime(device, TODAY));
      times.both.push(await startTime(device, NEW));
    }
    await device.sync.setupSuperSync(
      getSuperSyncConfig(await createTestUser(`T${Date.now()}`)),
    );
    const from = Date.now();
    for (let i = 0; i < 8 && !(await isMoved(device).catch(() => false)); i++)
      await tapSync(device);
    out['until it has moved, ms'] = Date.now() - from;
    expect(await isMoved(device)).toBe(true);
    await tapSync(device);
    await startTime(device, NEW);
    for (let i = 0; i < TIMES; i++) times.moved.push(await startTime(device, NEW));
    for (const [name, list] of Object.entries(times)) {
      out[`${name}, median ms`] = median(list);
      out[name] = list.map(Math.round);
    }
  } catch (e) {
    out.error = String(e).slice(0, 800);
    await device.page.screenshot({ path: `${OUT}/T.png` }).catch(() => 0);
  } finally {
    appendFileSync(`${OUT}/start.jsonl`, `${JSON.stringify(out)}\n`);
    await closeClient(device).catch(() => undefined);
    app.close();
  }
  expect(out.error).toBeUndefined();
});
