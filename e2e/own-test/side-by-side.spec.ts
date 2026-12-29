import {
  _electron,
  ElectronApplication,
  expect,
  Locator,
  Page,
  test,
} from '@playwright/test';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import path from 'path';
import { ImportPage } from '../pages/import.page';
import { SuperSyncPage } from '../pages/supersync.page';
import { createTestUser, getSuperSyncConfig } from '../utils/supersync-helpers';

/**
 * The released app and the one of the self-test on one computer, in one home folder, at the
 * same time. RELEASED_APP and OWN_APP are the two programs (Linux; CI: under xvfb-run).
 */
const { RELEASED_APP = '', OWN_APP = '' } = process.env;
test.skip(!RELEASED_APP || !OWN_APP, 'Needs RELEASED_APP and OWN_APP');

/** Writes down who asks for what. */
const listen = async (
  answer: (url: string) => [number, string],
): Promise<{ url: string; asked: string[]; server: Server }> => {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const login = req.headers.authorization ? ' WITH A LOGIN' : '';
    asked.push(`${req.method} ${req.url}${login} by ${req.headers['user-agent']}`);
    const [status, body] = answer(req.url ?? '');
    res.writeHead(status, {
      ['Access-Control-Allow-Origin']: '*',
      ['Access-Control-Allow-Headers']: '*',
    });
    res.end(body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    asked,
    server,
  };
};
const start = async (
  program: string,
  home: string,
): Promise<{ app: ElectronApplication; page: Page }> => {
  const env = { ...process.env, HOME: home } as Record<string, string>;
  delete env['XDG_CONFIG_HOME'];
  const app = await _electron.launch({
    executablePath: program,
    args: ['--no-sandbox', '--disable-gpu'],
    env,
  });
  const page = await app.firstWindow();
  page.on('dialog', (d) => d.accept().catch(() => undefined));
  // The page objects go to an address, and this app has files.
  page.goto = async (url: string) => {
    await page.evaluate((hash) => (location.hash = hash), url.slice(url.indexOf('#')));
    return null;
  };
  await page.addInitScript(() => {
    for (const key of [
      'SUP_ONBOARDING_PRESET_DONE',
      'SUP_ONBOARDING_HINTS_DONE',
      'SUP_IS_SHOW_TOUR',
      'SUP_EXAMPLE_TASKS_CREATED',
    ])
      localStorage.setItem(key, 'true');
  });
  await page.reload();
  await page.locator('task-list, magic-side-nav').first().waitFor({ timeout: 60_000 });
  return { app, page };
};
const put = async (page: Page, file: string): Promise<void> => {
  const importPage = new ImportPage(page);
  await importPage.navigateToImportPage();
  await importPage.importBackupFile(file);
};
/** The backup that the app itself would save, without its button and a save dialog. */
const take = async (
  { app, page }: Awaited<ReturnType<typeof start>>,
  file: string,
): Promise<void> => {
  await app.evaluate(({ session }, to) => {
    session.defaultSession.once('will-download', (_e, item) => item.setSavePath(to));
  }, file);
  // A due reminder comes back, but not within five minutes.
  await page.keyboard.press('Escape');
  await new ImportPage(page).navigateToImportPage();
  await page.locator('file-imex button:has(mat-icon:text("file_upload"))').click();
  await expect
    .poll(() => {
      try {
        return JSON.parse(readFileSync(file, 'utf8')).data ? 'saved' : '';
      } catch {
        return '';
      }
    })
    .toBe('saved');
};
const remindersOn = (page: Page): Locator =>
  page.getByRole('dialog', { name: 'Task Reminders' });
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => path.join(f.parentPath, f.name));

test('the normal app goes on beside the test app, and neither notices the other', async () => {
  test.setTimeout(240_000);
  const dir = test.info().outputDir;
  const home = path.join(dir, 'home');
  mkdirSync(path.join(home, '.config'), { recursive: true });
  const calendar = await listen(() => [
    200,
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR',
  ]);
  const real = await listen((url) =>
    url.startsWith('/api/server-info') ? [200, '{"plainspaceUrl":null}'] : [200, '{}'],
  );

  // Somebody's account: a reminder that is due, a calendar, a shortcut for the whole computer.
  const account = JSON.parse(
    readFileSync(path.join(process.env.ACCOUNTS ?? '', 'everything.json'), 'utf8'),
  );
  const { issueProvider, task, globalConfig } = account.data;
  Object.assign(issueProvider.entities['ip-ICAL'], {
    isEnabled: true,
    icalUrl: `${calendar.url}/cal.ics`,
  });
  const due = task.entities['Call the mill________'];
  Object.assign(due, { dueWithTime: Date.now() - 60_000, remindAt: Date.now() - 60_000 });
  Object.assign(globalConfig.reminder ?? {}, { disableReminders: false });
  const file = path.join(dir, 'account.json');
  writeFileSync(file, JSON.stringify(account));

  const normal = await start(RELEASED_APP, home);
  await put(normal.page, file);
  // It makes today's copies of repeating tasks at a start, so that comes first.
  await normal.page.reload();
  await normal.page.locator('task-list, magic-side-nav').first().waitFor();
  await expect(remindersOn(normal.page)).toBeVisible({ timeout: 60_000 });
  await take(normal, path.join(dir, 'normal-before.json'));
  const askedByNormal = await expect
    .poll(() => calendar.asked.length, { timeout: 30_000 })
    .toBeGreaterThan(0)
    .then(() => calendar.asked.length);
  // From here on, whatever changes in the home folder outside of the normal app's is new.
  const before = new Set(filesIn(home));
  const normalDir = path.join(home, '.config/superProductivity');
  expect(statSync(normalDir).isDirectory()).toBe(true);
  await normal.app.evaluate(({ net }) => net.isOnline());

  const own = await start(OWN_APP, home);
  expect(await own.page.evaluate(() => navigator.userAgent)).toMatch(/Field/);
  await expect.poll(() => own.page.title()).toContain('SP Field Test');
  expect(
    await own.app.evaluate(({ app }) => [app.getName(), app.getPath('userData')]),
  ).toEqual(['SP Field Test', path.join(home, '.config/SP Field Test')]);
  const asked = calendar.asked.length;
  // With the settings of the real sync in it, as they are in a real backup.
  Object.assign(globalConfig.sync, {
    isEnabled: true,
    isEncryptionEnabled: true,
    syncProvider: 'SuperSync',
    syncInterval: 60_000,
    superSync: {
      baseUrl: real.url,
      accessToken: 'the-real-one',
      isEncryptionEnabled: true,
    },
  });
  const withSync = path.join(dir, 'account-with-sync.json');
  writeFileSync(withSync, JSON.stringify(account));
  await put(own.page, withSync);
  await own.page.waitForTimeout(5_000);
  await own.page.reload();
  await own.page.locator('task-list, magic-side-nav').first().waitFor();
  await own.page.waitForTimeout(5_000);
  console.log('Asked of the real server:', real.asked);
  expect(real.asked.filter((x) => !x.startsWith('GET /api/server-info'))).toEqual([]);

  // ---- a server that doesn't do field sync gets nothing but the question who it is
  const refused = await own.page.evaluate(async (url) => {
    const results: string[] = [];
    for (const [method, p] of [
      ['GET', '/api/sync/status'],
      ['DELETE', '/api/sync/data'],
      ['POST', '/api/field-sync'],
    ])
      results.push(
        await fetch(url + p, {
          method,
          headers: { Authorization: 'Bearer secret' },
        }).then(
          () => 'ANSWERED',
          (e: Error) => e.name,
        ),
      );
    results.push(
      await fetch('https://sync.super-productivity.com/api/sync/status').then(
        () => 'ANSWERED',
        (e: Error) => e.name,
      ),
    );
    return results;
  }, real.url);
  expect(refused).toEqual(Array(4).fill('NotAllowedHereError'));
  expect(real.asked.filter((x) => !/^GET \/api\/server-info by/.test(x))).toEqual([]);

  // ---- and one that does is used as always
  const sync = new SuperSyncPage(own.page);
  await sync.setupSuperSync(
    getSuperSyncConfig(await createTestUser(`side-${Date.now()}`)),
  );
  await own.page.evaluate(() => (location.hash = '#/tag/TODAY/tasks'));
  await own.page.waitForTimeout(25_000);
  await expect(remindersOn(own.page)).toBeHidden();
  expect(calendar.asked.slice(asked).filter((x) => /Field|sp-field/i.test(x))).toEqual(
    [],
  );

  const diary = path.join(dir, 'diary.json');
  await own.app.evaluate(({ session }, to) => {
    session.defaultSession.once('will-download', (_e, item) => item.setSavePath(to));
  }, diary);
  await own.page.locator('[data-own-test=open]').click();
  await own.page.locator('[data-own-test=save]').click();
  await expect(own.page.locator('[data-own-test=save]')).toContainText('Saved', {
    timeout: 60_000,
  });
  expect(JSON.parse(readFileSync(diary, 'utf8')).lost).toEqual([]);

  // ---- what the normal one has is as before, and nobody wrote anywhere else
  const strangers = filesIn(home)
    .filter((f) => !before.has(f))
    .map((f) => path.relative(home, f))
    .filter((f) => !/^\.config\/(superProductivity|SP Field Test)\//.test(f))
    .filter(
      (f) =>
        !/^(\.cache|\.pki|\.local\/share\/(applications\/mimeinfo\.cache|gvfs-metadata))/.test(
          f,
        ),
    );
  console.log('Written outside of both folders:', strangers);
  expect(strangers).toEqual([]);
  await own.app.close();
  await normal.page.reload();
  await normal.page.locator('task-list, magic-side-nav').first().waitFor();
  await expect(remindersOn(normal.page)).toBeVisible({ timeout: 60_000 });
  await take(normal, path.join(dir, 'normal-after.json'));
  await normal.app.close();
  const [a, b] = ['before', 'after'].map(
    (x) => JSON.parse(readFileSync(path.join(dir, `normal-${x}.json`), 'utf8')).data,
  );
  // Which task and which panel is open is no data.
  for (const { task: t } of [a, b])
    for (const key of ['selectedTaskId', 'taskDetailTargetPanel']) delete t[key];
  const changed = Object.keys(a).filter(
    (k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]),
  );
  console.log('Parts of the normal app that changed meanwhile:', changed);
  console.log('Who asked the calendar:', calendar.asked);
  console.log(
    `Calendar asked ${askedByNormal} time(s) before, ${calendar.asked.length} in all`,
  );
  expect(changed).toEqual([]);
  calendar.server.close();
  real.server.close();
});
