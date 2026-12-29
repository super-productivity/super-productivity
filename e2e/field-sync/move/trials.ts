import { spawnSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { type Browser, chromium, type Page } from '@playwright/test';
import { Device, newDevice } from './devices';
import { sql } from './server';

/**
 * The same account again and again: the devices are copies of their browser profiles, and
 * the server's part is put back. So every trial starts from exactly the same situation.
 */
const TABLES = ['operations', 'user_sync_state', 'sync_devices'];

export const keepAccount = (user: number): string =>
  sql(
    TABLES.map(
      (t) => `DROP TABLE IF EXISTS keep_${user}_${t};
              CREATE TABLE keep_${user}_${t} AS SELECT * FROM ${t} WHERE user_id = ${user};`,
    ).join('\n'),
  );

export const putAccountBack = (user: number): string =>
  sql(
    [
      'BEGIN;',
      ...[
        'field_accounts',
        'field_rows',
        'field_marks',
        'field_next_rows',
        ...TABLES,
      ].map((t) => `DELETE FROM ${t} WHERE user_id = ${user};`),
      ...TABLES.map((t) => `INSERT INTO ${t} SELECT * FROM keep_${user}_${t};`),
      'COMMIT;',
    ].join('\n'),
  );

export const dropKept = (user: number): string =>
  sql(TABLES.map((t) => `DROP TABLE IF EXISTS keep_${user}_${t};`).join('\n'));

/** A device whose data is in a folder of its own, so that it can be killed and copied. */
export const deviceIn = (
  folder: string,
  url: string,
  name: string,
  version: string,
  run: string,
  beforeBoot?: (page: Page) => Promise<unknown>,
): Promise<Device> => {
  const installed = '/opt/pw-browsers/chromium';
  const browser = {
    newContext: (options: object) =>
      chromium.launchPersistentContext(folder, {
        ...options,
        headless: true,
        locale: 'en-GB',
        acceptDownloads: true,
        executablePath: installed,
      }),
  } as unknown as Browser;
  return newDevice(browser, url, name, version, run, beforeBoot);
};

export const copyOf = (folder: string, to: string): string => {
  cpSync(folder, to, { recursive: true });
  return to;
};

/** The whole app of this one device is gone, as when the system kills it. */
export const killAppIn = (folder: string): void => {
  spawnSync('pkill', ['-9', '-f', '--', `--user-data-dir=${folder}`]);
};

/**
 * Kills the app at one step of the move. A step is a request, or a write to the new
 * database or to the note which engine runs: `old:` before the restart, `new:` after it.
 *   ask-after, post-<n>-before, post-<n>-after, db-<n>-before, db-<n>-after, flag-after
 */
export const killAt =
  (point: string, folder: string, killed: () => void) =>
  async (page: Page): Promise<void> => {
    const kill = (): void => {
      killAppIn(folder);
      killed();
    };
    const [phase, step] = point.split(':');
    const isNow = (): Promise<boolean> =>
      page
        .evaluate(() => localStorage.getItem('SUP_IS_FIELD_SYNC') === 'true')
        .then((isNew) => isNew === (phase === 'new'))
        .catch(() => false);
    let posts = 0;
    await page.route(/\/api\/field-sync/, async (route) => {
      const isPost = route.request().method() === 'POST';
      if (!(await isNow())) return route.continue();
      const name = isPost ? `post-${++posts}` : 'ask';
      if (step === `${name}-before`) return kill();
      if (step !== `${name}-after`) return route.continue();
      await route.fetch();
      kill();
    });
    await page.exposeBinding('killNow', kill);
    await page.addInitScript(
      ({ inPhase, at }) => {
        const flag = 'SUP_IS_FIELD_SYNC';
        const isNewNow = localStorage.getItem(flag) === 'true';
        if (isNewNow !== (inPhase === 'new')) return;
        const die = (name: string): void => {
          if (name !== at) return;
          (window as unknown as { killNow(): void }).killNow();
          for (const end = Date.now() + 5000; Date.now() < end; );
        };
        let writes = 0;
        const { transaction } = IDBDatabase.prototype;
        IDBDatabase.prototype.transaction = function (...args) {
          if (this.name !== 'SUP_FIELD_2' || args[1] !== 'readwrite')
            return transaction.apply(this, args);
          const n = ++writes;
          die(`db-${n}-before`);
          const tx = transaction.apply(this, args);
          tx.addEventListener('complete', () => die(`db-${n}-after`));
          return tx;
        };
        const { setItem } = Storage.prototype;
        Storage.prototype.setItem = function (key: string, value: string) {
          setItem.call(this, key, value);
          if (key === flag) die('flag-after');
        };
      },
      { inPhase: phase, at: step },
    );
  };
