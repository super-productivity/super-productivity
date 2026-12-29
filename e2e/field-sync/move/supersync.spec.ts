import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  closeClient,
  createTestUser,
  getSuperSyncConfig,
} from '../../utils/supersync-helpers';
import type { State } from './account';
import { differences, sharedComparison } from './compare';
import {
  at,
  Device,
  exportOf,
  isMoved,
  NEW,
  openWith,
  serveVersions,
  startsAgain,
  tapSync,
} from './devices';
import { letOldDevicesFade, movedAt, sql, userOf } from './server';
import {
  goOnline,
  isExplained,
  missingIn,
  rename,
  superSyncAccount,
  threeDevices,
} from './situation';

/** SuperSync: the account moves by itself, and one device was away for weeks. */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';
const VERSIONS = (process.env.MOVE_VERSIONS ?? 'v20.4.0').split(',');

const settle = async (d: Device): Promise<string[]> => {
  // A large account takes longer than one tap waits.
  const said = await tapSync(d, 120_000);
  // The move ends with a restart, and the sync after it sends what was done again.
  said.push(`started again after ${await startsAgain(d)} s`);
  return [...said, ...(await tapSync(d))];
};
const check = ({ page }: Device): Promise<string[]> =>
  page.evaluate(() =>
    (
      window as unknown as { fieldSync: { check(): Promise<string[]> } }
    ).fieldSync.check(),
  );

for (const version of VERSIONS)
  test(`SuperSync from ${version}`, async ({ browser }, info) => {
    test.setTimeout(600_000);
    mkdirSync(OUT, { recursive: true });
    const run = `S-${info.testId.slice(-6)}-${Date.now()}`;
    const out: Record<string, unknown> = { way: 'SuperSync', version };
    const app = await serveVersions();
    const devices: Device[] = [];
    try {
      const config = getSuperSyncConfig(await createTestUser(run));
      const { a, b, c, has } = await threeDevices(
        browser,
        app.url,
        version,
        run,
        info.outputPath('account.json'),
        superSyncAccount(config),
      );
      devices.push(a, b, c);
      const user = userOf(config);

      await openWith(a, NEW);
      out['A alone'] = await settle(a);
      out['moved while B is old'] = movedAt(user) || 'no';
      // What a newer version changes by itself has nothing to do with the move.
      const updated = await exportOf(a);
      out['the update alone changes'] = differences(has['A'], updated).length;
      has['A'] = updated;
      letOldDevicesFade(user);
      // The control: everybody updates, but one more old device keeps the account where it is.
      if (process.env.MOVE_CONTROL)
        sql(
          `INSERT INTO sync_devices (client_id, user_id, app_version, last_seen_at, created_at)
           VALUES ('B_old', ${user}, '20.4.0', ${Date.now()}, 0)`,
        );
      await goOnline(b);
      await openWith(b, NEW);
      out['B says'] = await settle(b);
      out['moved with B'] = movedAt(user) ? 'yes' : 'no';
      // The next start of the app: a device asks once an hour, and at every start.
      await openWith(a, NEW);
      out['A says'] = await settle(a);
      // Later than what C did and never sent: this has to stay.
      await rename(a, 'Shared 4', 'Shared 4, renamed by A later');
      await tapSync(a);
      at('A and B are done');
      await goOnline(c);
      await openWith(c, version);
      out['C says, still old'] = await tapSync(c);
      await openWith(c, NEW);
      out['C says'] = await settle(c);
      for (const d of [a, b, c]) await tapSync(d);
      out['on the new sync'] = await Promise.all(devices.map(isMoved));
      out['screen and rows differ'] = process.env.MOVE_CONTROL
        ? []
        : (await Promise.all(devices.map(check))).flat();
      const end: State[] = await Promise.all(devices.map(exportOf));
      out['A and B differ'] = differences(end[0], end[1]);
      out['A and C differ'] = differences(end[0], end[2]);
      out['shared comparison, A and B'] = sharedComparison(end[0], end[1]);
      out['shared comparison, A and C'] = sharedComparison(end[0], end[2]);
      out['shared comparison, before and after'] = sharedComparison(has['A'], end[0]);
      out.account = process.env.MOVE_ACCOUNT?.replace(/.*\/|\.json/g, '') ?? 'own';
      const changed = differences(has['A'], end[0]);
      const isFine = isExplained(has, end[0]);
      out['changed as it should'] = changed.filter(isFine);
      out['not explained'] = changed.filter((x) => !isFine(x));
      out.missing = devices.flatMap((d, i) =>
        missingIn(end[i]).map((x) => `${d.clientName} lacks ${x}`),
      );
    } catch (e) {
      out.error = String(e).slice(0, 1500);
    } finally {
      for (const d of devices)
        await d.page
          .screenshot({ path: `${OUT}/S-${version}-${d.clientName}.png` })
          .catch(() => 0);
      appendFileSync(`${OUT}/supersync.jsonl`, `${JSON.stringify(out)}\n`);
      for (const d of devices) await closeClient(d).catch(() => undefined);
      app.close();
    }
    expect(out.error).toBeUndefined();
    expect(out['not explained']).toEqual([]);
    expect(out.missing).toEqual([]);
    expect(out['A and B differ']).toEqual([]);
    expect(out['A and C differ']).toEqual([]);
    expect(out['shared comparison, A and B']).toEqual([]);
    expect(out['shared comparison, A and C']).toEqual([]);
  });
