import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Browser, Page } from '@playwright/test';
import { ImportPage } from '../../pages/import.page';
import {
  createSimulatedClient,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { waitForAppReady } from '../../utils/waits';
import { asBackup, State } from './account';

const ROOT = path.resolve(__dirname, '../../..');
export const NEW = 'new';
/** This branch without the move: `ng build --configuration productionWeb`. */
export const TODAY = 'today';
/** The build that a page gets, by a cookie. One origin, so an update keeps the data. */
const directoryOf = (version: string): string =>
  version === NEW
    ? path.join(ROOT, process.env.MOVE_BUILD ?? '.tmp/move-dev/browser')
    : version === TODAY
      ? path.join(ROOT, '.tmp/prod-today/browser')
      : path.join(ROOT, '.tmp/rel', version);
const TYPES: Record<string, string> = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  svg: 'image/svg+xml',
  wasm: 'application/wasm',
  woff2: 'font/woff2',
  png: 'image/png',
};

/**
 * A fault that is planted in the new version, to see that a test notices it. MOVE_PLANT is
 * one of these names.
 */
const PLANTS: Record<string, [from: string, to: string]> = {
  // What was never sent stays behind.
  noReplay: ['(isReplayingSent || !syncedAt)', 'false'],
  // It is done again, but nobody notes that. After a crash it happens twice.
  notNoted: ['this._rows.replayedUpTo = past.seq;', ''],
  // It counts as done now, and beats what others did later.
  asOfNow: ['this._pastMs = past.at', 'this._pastMs = Date.now()'],
  // Something in the account that the rows can't say.
  cannotMove: ['line.startsWith("list ")', 'false'],
  // On the way back, only the account's copy counts.
  forgotten: ['if (!unsent.length)', 'if (unsent)'],
};
const sent = new Map<string, Buffer>();
const newVersion = (file: string): string => {
  let text = readFileSync(file, 'utf8').replace(/(["`])20\.4\.0\1/g, '$120.9.0$1');
  const plant = PLANTS[process.env.MOVE_PLANT ?? ''];
  if (plant && text.includes(plant[0])) {
    text = text.replaceAll(...plant);
    console.log(`planted in ${path.basename(file)}`);
  }
  return text;
};

export const serveVersions = async (
  port = 0,
): Promise<{ url: string; close: () => void }> => {
  const server = createServer((req, res) => {
    const version = /move-version=([\w.]+)/.exec(req.headers.cookie ?? '')?.[1] ?? NEW;
    const root = directoryOf(version);
    const name = new URL(req.url ?? '/', 'http://x').pathname;
    const file = path.join(root, name === '/' ? 'index.html' : decodeURIComponent(name));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile())
      return void res.writeHead(404).end();
    res.setHeader(
      'Content-Type',
      TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream',
    );
    res.setHeader('Cache-Control', 'no-store');
    // The new build says that it is a later version, or the server could not tell.
    // All from memory, so that no version starts faster because of this server.
    if (!sent.has(file))
      sent.set(
        file,
        version === NEW && file.endsWith('.js')
          ? Buffer.from(newVersion(file))
          : readFileSync(file),
      );
    res.end(sent.get(file));
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => (server.close(), server.closeAllConnections()),
  };
};

export interface Device extends SimulatedE2EClient {
  url: string;
  version: string;
}

const pick = (page: Page, url: string, version: string): Promise<void> =>
  page.context().addCookies([{ name: 'move-version', value: version, url }]);

const T0 = Date.now();
export const at = (what: string): void =>
  console.log(`${((Date.now() - T0) / 1000).toFixed(1)} s  ${what}`);

export const newDevice = async (
  browser: Browser,
  url: string,
  name: string,
  version: string,
  run: string,
  beforeBoot?: (page: Page) => Promise<unknown>,
): Promise<Device> => {
  const client = await createSimulatedClient(browser, url, name, run, {
    serviceWorkers: 'block',
    seedBeforeBoot: async (page) => {
      await pick(page, url, version);
      // Files are the second step. The app doesn't offer them without this.
      await page.addInitScript(() => {
        if (location.protocol !== 'about:')
          localStorage.setItem('SUP_SYNC_FILES_CAN_MOVE', 'true');
      });
      await beforeBoot?.(page);
    },
  });
  return { ...client, url, version };
};

/** The app is closed and opened again, in this version. */
export const openWith = async (device: Device, version: string): Promise<void> => {
  device.version = version;
  await pick(device.page, device.url, version);
  await device.page.reload();
  await waitForAppReady(device.page);
};

export const importInto = async (
  { page }: Device,
  data: State,
  file: string,
): Promise<void> => {
  await writeFile(file, asBackup(data));
  const importPage = new ImportPage(page);
  await importPage.navigateToImportPage();
  await importPage.importBackupFile(file);
};

/** What the person would get as a backup: the same button in every version. */
export const exportOf = async ({ page }: Device): Promise<State> => {
  const importPage = new ImportPage(page);
  await importPage.navigateToImportPage();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 20_000 }),
    importPage.exportBackupBtn.click(),
  ]);
  const text = await readFile(await download.path(), 'utf8');
  await page.goto('/#/tag/TODAY/tasks');
  return JSON.parse(text).data as State;
};

const messageOn = async (page: Page): Promise<string> => {
  const found: string[] = [];
  for (const sel of ['.mat-mdc-snack-bar-container', 'mat-dialog-container', 'banner'])
    for (const el of await page.locator(sel).all()) {
      const text = (await el.innerText({ timeout: 500 }).catch(() => ''))
        .replace(/\s+/g, ' ')
        .trim();
      if (text) found.push(text.slice(0, 300));
    }
  return found.join(' || ');
};

export const isMoved = ({ page }: Device): Promise<boolean> =>
  page.evaluate(() => localStorage.getItem('SUP_SYNC_ENGINE') === 'fields');

/** The app starts once more after the move. In how many seconds it is there. */
export const startsAgain = async ({ page }: Device): Promise<number> => {
  const from = Date.now();
  await page.locator('.sync-btn').first().waitFor({ timeout: 120_000 });
  return Math.round((Date.now() - from) / 100) / 10;
};

/** One tap on the sync button, and what the app says until it is quiet again. */
export const tapSync = async (device: Device, timeout = 30_000): Promise<string[]> => {
  const { page } = device;
  const said = new Set<string>();
  await page
    .locator('button.sync-btn')
    .first()
    .click({ noWaitAfter: true, timeout: 5000 })
    .catch(() => undefined);
  let quiet = 0;
  for (const end = Date.now() + timeout; Date.now() < end && quiet < 6; ) {
    await page.waitForTimeout(250);
    const now = await messageOn(page).catch(() => '');
    if (now) said.add(now);
    const isBusy = await page
      .locator('.sync-btn mat-icon.spin')
      .count()
      .catch(() => 1);
    const isThere = await page
      .locator('.sync-btn')
      .count()
      .catch(() => 0);
    quiet = isBusy || !isThere ? 0 : quiet + 1;
  }
  return [...said];
};
