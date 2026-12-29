import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { closeClient } from '../../utils/supersync-helpers';
import { differences } from './compare';
import { Device, exportOf, NEW, openWith, serveVersions, tapSync } from './devices';
import { goOnline, threeDevices } from './situation';

/**
 * Part A: the new sync as one more provider. Each device picks it, the first one brings its
 * data, and the others take what is there. What is lost, and what does a person answer?
 */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';
const pickNewSync = async (device: Device): Promise<string[]> => {
  await openWith(device, NEW);
  await Promise.all([
    device.page.waitForEvent('load'),
    device.page.evaluate(
      () =>
        void (
          window as unknown as {
            fieldSyncMove: () => { pickAsProvider(): Promise<void> };
          }
        )
          .fieldSyncMove()
          .pickAsProvider(),
    ),
  ]);
  await device.page.locator('.sync-btn').first().waitFor();
  return tapSync(device);
};

for (const first of ['the one that is up to date', 'one that was away for weeks'])
  test(`simplest way, first ${first}`, async ({ browser }, info) => {
    test.setTimeout(240_000);
    mkdirSync(OUT, { recursive: true });
    const run = `A-${info.testId.slice(-6)}-${Date.now()}`;
    const out: Record<string, unknown> = { way: 'simplest', first };
    const app = await serveVersions();
    const devices: Device[] = [];
    try {
      const situation = await threeDevices(
        browser,
        app.url,
        'v20.4.0',
        run,
        info.outputPath('account.json'),
      );
      const { a, b, c, has } = situation;
      devices.push(a, b, c);
      await Promise.all([b, c].map(goOnline));

      const order = first.includes('weeks') ? [c, a, b] : [a, b, c];
      for (const d of order) {
        const said = await pickNewSync(d);
        await d.page.screenshot({
          path: `${OUT}/A-${first.slice(0, 7)}-${d.clientName}.png`,
        });
        out[`${d.clientName} says`] = said;
        const dialog = d.page.locator('mat-dialog-container');
        if (await dialog.count()) {
          out[`${d.clientName} buttons`] = await dialog.locator('button').allInnerTexts();
          await d.sync.resolveConflictDialog('remote');
          await d.page.waitForTimeout(3000);
          out[`${d.clientName} then says`] = await tapSync(d);
        }
      }
      for (const d of [...order, order[0]]) await tapSync(d);
      for (const d of devices)
        out[`${d.clientName} differs from before`] = differences(
          has[d.clientName],
          await exportOf(d),
        );
    } catch (e) {
      out.error = String(e).slice(0, 1500);
      for (const d of devices)
        await d.page
          .screenshot({ path: `${OUT}/A-ERR-${d.clientName}.png` })
          .catch(() => 0);
    } finally {
      appendFileSync(`${OUT}/part-a.jsonl`, `${JSON.stringify(out)}\n`);
      for (const d of devices) await closeClient(d).catch(() => undefined);
      app.close();
    }
    expect(out.error).toBeUndefined();
  });
