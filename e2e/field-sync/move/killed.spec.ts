import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  archiveDoneTasks,
  createTestUser,
  deleteTask,
  getSuperSyncConfig,
  markTaskDone,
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
  serveVersions,
  tapSync,
} from './devices';
import { letOldDevicesFade, userOf } from './server';
import { goOffline, rename } from './situation';
import {
  copyOf,
  deviceIn,
  dropKept,
  keepAccount,
  killAppIn,
  killAt,
  putAccountBack,
} from './trials';

/**
 * The app is killed at each step of the move: on the first device, which brings the account,
 * and on the second, which takes it and does again what it had never sent. Each time, both
 * have to show in the end what they show without any trouble.
 */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';
const FOLDERS = path.resolve('.tmp/move-profiles');
const PORT = 4310;
const steps = (...names: string[]): string[] => names;
const FIRST = steps(
  'old:ask-after',
  'old:post-1-before',
  'old:post-1-after',
  'old:post-2-after',
  'old:post-3-before',
  'old:post-3-after',
  'old:post-4-after',
  'old:db-1-before',
  'old:db-1-after',
  'old:flag-after',
  'new:db-1-before',
  'new:post-1-after',
);
const SECOND = steps(
  'old:ask-after',
  'old:post-1-after',
  'old:post-3-after',
  'old:db-1-before',
  'old:db-1-after',
  'old:flag-after',
  'new:db-1-before',
  'new:db-1-after',
  'new:db-2-before',
  'new:db-2-after',
  'new:db-3-before',
  'new:db-3-after',
  'new:post-1-before',
  'new:post-1-after',
  'new:post-2-after',
);
const only = process.env.MOVE_ONLY;
const all = [
  ...FIRST.map((step) => ['A', step] as const),
  ...SECOND.map((step) => ['B', step] as const),
].filter(([who, step]) => !only || `${who} ${step}`.includes(only));
const GROUPS = Number(process.env.MOVE_GROUPS ?? 3);

for (let group = 0; group < GROUPS; group++)
  test(`killed at each step, part ${group + 1}`, async () => {
    test.setTimeout(1_800_000);
    mkdirSync(OUT, { recursive: true });
    const run = `K${group}-${Date.now()}`;
    const app = await serveVersions(PORT + group);
    const folder = (name: string): string => path.join(FOLDERS, run, name);
    const open: Device[] = [];
    const start = async (
      dir: string,
      name: string,
      version: string,
      ...more: [ReturnType<typeof killAt>?]
    ): Promise<Device> => {
      const device = await deviceIn(dir, app.url, name, version, run, ...more);
      open.push(device);
      return device;
    };
    const close = async (): Promise<void> => {
      for (const { context } of open.splice(0)) await context.close().catch(() => 0);
    };
    const config = getSuperSyncConfig(await createTestUser(run));
    const user = userOf(config);
    try {
      const [a, b] = await Promise.all(
        ['A', 'B'].map((name) => start(folder(name), name, 'v20.4.0')),
      );
      await importInto(a, makeAccount(100, 900), folder('account.json'));
      for (let i = 1; i <= 4; i++) await a.workView.addTask(`Shared ${i}`);
      await a.sync.setupSuperSync(config);
      await a.sync.syncAndWait();
      await b.sync.setupSuperSync(config);
      await b.sync.syncAndWait();
      await goOffline(b);
      await b.workView.addTask('Never sent by B');
      await rename(b, 'Shared 1', 'Shared 1, renamed by B');
      await startTimeTracking(b, 'Shared 2');
      await b.page.waitForTimeout(2500);
      await stopTimeTracking(b, 'Shared 2');
      await deleteTask(b, 'Shared 3');
      await markTaskDone(b, 'Shared 4');
      await archiveDoneTasks(b);
      await b.page.waitForTimeout(1500);
      await close();
      letOldDevicesFade(user);
      keepAccount(user);
      at(`part ${group + 1}: two devices are ready`);

      const play = async (who?: string, step?: string): Promise<[string, State[]]> => {
        putAccountBack(user);
        const name = `${who ?? 'none'}-${(step ?? '').replace(':', '-')}`;
        const dirs = { A: folder(`${name}-A`), B: folder(`${name}-B`) };
        copyOf(folder('A'), dirs.A);
        copyOf(folder('B'), dirs.B);
        let hit = !who;
        const ends: State[] = [];
        const devices: Device[] = [];
        for (const which of ['A', 'B'] as const) {
          if (which === who) {
            const isDead = new Promise<void>((done) => {
              void start(
                dirs[which],
                which,
                NEW,
                killAt(step!, dirs[which], () => {
                  hit = true;
                  done();
                }),
              )
                .then(async (d) => {
                  for (let i = 0; i < 4 && !hit; i++) await tapSync(d, 15_000);
                })
                .catch(() => undefined)
                .finally(done);
            });
            await isDead;
            killAppIn(dirs[which]);
          }
          const d = await start(dirs[which], which, NEW);
          for (let i = 0; i < 4 && !(await isMoved(d).catch(() => false)); i++)
            await tapSync(d);
          await d.page.locator('.sync-btn').first().waitFor();
          await tapSync(d);
          devices.push(d);
        }
        await tapSync(devices[0]);
        const moved = await Promise.all(devices.map(isMoved));
        for (const d of devices) ends.push(await exportOf(d));
        const rows = await Promise.all(
          devices.map(({ page }) =>
            page.evaluate(() =>
              (
                window as unknown as { fieldSync: { check(): Promise<string[]> } }
              ).fieldSync.check(),
            ),
          ),
        );
        await close();
        const state = !hit
          ? 'never got there'
          : moved.includes(false)
            ? 'not moved'
            : rows.flat().length
              ? `rows differ: ${rows.flat().slice(0, 3)}`
              : 'ok';
        return [state, ends];
      };
      const [plain, expected] = await play();
      appendFileSync(
        `${OUT}/killed.jsonl`,
        `${JSON.stringify({
          who: 'nobody',
          step: '',
          state: plain,
          titles: Object.values(
            expected[1]['task'].entities as Record<string, { title: string }>,
          )
            .filter((t) => /Shared|Never/.test(t.title))
            .map((t) => t.title),
          differ: differences(expected[0], expected[1]),
        })}\n`,
      );
      for (const [who, step] of all.filter((_, i) => i % GROUPS === group)) {
        const line: Record<string, unknown> = { who, step };
        try {
          const [state, ends] = await play(who, step);
          Object.assign(line, {
            state,
            A: differences(expected[0], ends[0]),
            B: differences(expected[1], ends[1]),
          });
        } catch (e) {
          line.state = String(e).slice(0, 600);
          for (const { page, clientName } of open)
            await page
              .screenshot({
                path: `${OUT}/K-${who}-${step.replace(':', '-')}-${clientName}.png`,
              })
              .catch(() => 0);
          await close();
        }
        at(`${who} ${step}: ${line.state}`);
        appendFileSync(`${OUT}/killed.jsonl`, `${JSON.stringify(line)}\n`);
        expect.soft(line).toMatchObject({ state: 'ok', A: [], B: [] });
      }
    } finally {
      await close();
      dropKept(user);
      app.close();
    }
  });
