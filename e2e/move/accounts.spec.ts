import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { serveReleasedClientAssets } from '../utils/released-client-assets';
import { createTestUser, getSuperSyncConfig } from '../utils/supersync-helpers';
import {
  compare,
  makeAccount,
  open,
  putIn,
  signIn,
  signInToFieldSync,
  takeOut,
  unexplained,
  type Device,
} from './devices';

const { OLD_DIR = '', ACCOUNTS = '', OUT = '', FIELD_URL = '' } = process.env;
const only = (process.env.ONLY ?? '').split(';').filter(Boolean);

/** The oldest one takes the data that the oldest frozen state has. */
const VERSIONS = [
  ['v18.14.0', 'old'],
  ['v19.1.0', 'everything'],
  ['v20.4.0', 'everything'],
  ['v20.4.0', 'large'],
] as const;

for (const [version, data] of VERSIONS)
  for (const provider of ['SuperSync', 'WebDAV'])
    for (const hasPassword of [true, false]) {
      if (data === 'large' && !hasPassword) continue;
      const name = `${version}${data === 'large' ? ' large' : ''} ${provider}${hasPassword ? '' : ', no password'}`;
      if (only.length && !only.some((o) => name.includes(o))) continue;
      test(name, async ({ browser, request }) => {
        const dir = path.join(OUT, name.replace(/[ ,]+/g, '-'));
        mkdirSync(dir, { recursive: true });
        const file = (x: string): string => path.join(dir, `${x}.json`);
        const row: Record<string, unknown> = { name, data };
        const from = Date.now();
        const old = await serveReleasedClientAssets(
          { old: path.join(OLD_DIR, version), new: path.join(OLD_DIR, version) },
          0,
        );
        let at = 'the old version opens';
        const devices: Device[] = [];
        const start = async (url: string): Promise<Device> => {
          const d = await open(browser, url);
          devices.push(d);
          return d;
        };
        try {
          const account = await makeAccount(
            `move-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
            provider,
            hasPassword,
            request,
          );
          // ---- the account, as somebody has it who never updated
          const a = await start(old.url);
          row.version = await a.page.evaluate(
            () => navigator.userAgent && document.title,
          );
          at = 'the data goes in';
          await putIn(a, path.join(ACCOUNTS, `${data}.json`));
          at = 'the first device signs in';
          const first = await signIn(a, provider, account);
          await a.workView.addTask('Written in the old version');
          await first.sync();
          at = 'the second device signs in';
          const b = await start(old.url);
          const second = await signIn(b, provider, account, true);
          await second.sync();
          await expect(
            b.page.locator('task', { hasText: 'Written in the old version' }),
          ).toBeVisible();
          at = 'the second device works without a network';
          await second.cutOff();
          await b.workView.addTask('Never sent');
          await b.tasks.markTaskAsDone(
            b.page.locator('task', { hasText: 'Written in the old version' }).first(),
          );
          await b.page.waitForTimeout(1500);
          at = 'both write their backups';
          await takeOut(a, file('A-before'));
          await takeOut(b, file('B-before'));

          // ---- into field sync: each device's backup, over the server to a new device
          for (const [n, before] of [
            ['A', 'A-before'],
            ['B', 'B-before'],
          ]) {
            at = `${n}'s backup goes into field sync`;
            const user = await createTestUser(`moved-${n}-${Date.now()}`);
            const config = getSuperSyncConfig(user);
            const c = await start(FIELD_URL);
            await putIn(c, file(before));
            await signInToFieldSync(c, config, true);
            const d = await start(FIELD_URL);
            await signInToFieldSync(d, config, false);
            await takeOut(d, file(`${n}-after`));
            row[`${n} into field sync`] = unexplained(
              compare(file(before), file(`${n}-after`)),
            );
          }

          at = 'the way back into v20.4.0';
          const last = await serveReleasedClientAssets(
            { old: path.join(OLD_DIR, 'v20.4.0'), new: path.join(OLD_DIR, 'v20.4.0') },
            0,
          );
          const e = await start(last.url);
          await putIn(e, file('B-after'));
          await takeOut(e, file('back'));
          row['and back'] = unexplained(compare(file('B-before'), file('back')));
          await last.close();
          row.neverSentIsThere = readFileSync(file('back'), 'utf8').includes(
            'Never sent',
          );
          row.said = [...new Set(devices.flatMap((x) => x.said))];
        } catch (e) {
          row.error = `${at}: ${String((e as Error).message).slice(0, 500)}`;
          await devices
            .at(-1)
            ?.page.screenshot({ path: path.join(dir, 'error.png') })
            .catch(() => undefined);
        } finally {
          row.seconds = Math.round((Date.now() - from) / 1000);
          appendFileSync(path.join(OUT, 'accounts.jsonl'), `${JSON.stringify(row)}\n`);
          for (const d of devices) await d.context.close().catch(() => undefined);
          await old.close();
        }
        expect(row.error).toBeUndefined();
        expect(row.neverSentIsThere).toBe(true);
        for (const step of ['A into field sync', 'B into field sync', 'and back'])
          expect(row[step], step).toEqual([]);
      });
    }
