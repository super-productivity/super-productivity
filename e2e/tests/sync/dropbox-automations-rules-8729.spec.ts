import type { BrowserContext, FrameLocator } from '@playwright/test';
import { test, expect } from '../../fixtures/test.fixture';
import {
  enablePluginWithVerification,
  waitForPluginManagementInit,
} from '../../helpers/plugin-test.helpers';
import {
  createDropboxClient,
  setupDropbox,
  syncDropboxNow,
  type DropboxClient,
} from '../../utils/dropbox-sync-client';
import { FakeDropbox } from '../../utils/fake-dropbox';
import { pendingOpCount } from '../../utils/file-sync-churn';
import { closeContextsSafely } from '../../utils/sync-helpers';

/**
 * #8729: all automation rules sync as one entry, and the plugin read them only
 * once at startup. Switching a rule on or off on a running device then saved that
 * old list over the rules another device had added since.
 */

const ACCOUNT = 'dbid:account-1';
const FIRST = 'First rule';
const SECOND = 'Second rule';

const rulesFrame = (c: DropboxClient): FrameLocator =>
  c.page.frameLocator('plugin-index iframe');

const sync = async (c: DropboxClient): Promise<void> => {
  await syncDropboxNow(c);
  // The sync button's tooltip would cover the rules page's buttons.
  await c.page.mouse.move(0, 0);
};

const openRules = async (c: DropboxClient): Promise<void> => {
  // A hash change only: the plugin keeps running, as on a device left open.
  await c.page.goto('/#/plugins/automations/index');
  await c.page.mouse.move(0, 0);
  await expect(rulesFrame(c).getByRole('button', { name: '+ New Rule' })).toBeVisible();
};

const enableAutomations = async (c: DropboxClient): Promise<void> => {
  expect(await waitForPluginManagementInit(c.page)).toBe(true);
  expect(await enablePluginWithVerification(c.page, 'Automations', 15000)).toBe(true);
  await openRules(c);
};

const ruleRow = (c: DropboxClient, name: string): ReturnType<FrameLocator['locator']> =>
  rulesFrame(c).getByRole('row', { name });

const syncChange = async (c: DropboxClient): Promise<void> => {
  await expect.poll(() => pendingOpCount(c.page)).toBeGreaterThan(0);
  await sync(c);
};

const addRule = async (c: DropboxClient, name: string): Promise<void> => {
  const frame = rulesFrame(c);
  await frame.getByRole('button', { name: '+ New Rule' }).click();
  await frame.getByLabel('Rule Name').fill(name);
  await frame.getByRole('button', { name: 'Save Rule' }).click();
  await expect(ruleRow(c, name)).toBeVisible();
  await syncChange(c);
};

const disableRule = async (c: DropboxClient, name: string): Promise<void> => {
  await ruleRow(c, name).getByRole('checkbox').click();
  await expect(ruleRow(c, name)).toContainText('Disabled');
  await syncChange(c);
};

/** What the app has stored, not the list the plugin holds in memory. */
const storedRules = (c: DropboxClient): Promise<Record<string, boolean>> =>
  rulesFrame(c)
    .locator('body')
    .evaluate(async () => {
      const api = (
        window as unknown as {
          PluginAPI: { loadSyncedData: () => Promise<string | null> };
        }
      ).PluginAPI;
      const rules = JSON.parse((await api.loadSyncedData()) ?? '[]') as {
        name: string;
        isEnabled: boolean;
      }[];
      return Object.fromEntries(rules.map((r) => [r.name, r.isEnabled]));
    });

test.describe('Automation rules edited on two devices #8729', () => {
  let contexts: BrowserContext[];
  let a: DropboxClient;
  let b: DropboxClient;

  test.beforeEach(async ({ browser, baseURL }) => {
    test.setTimeout(180000);
    contexts = [];
    const dropbox = new FakeDropbox();
    a = await createDropboxClient(browser, baseURL, contexts, dropbox);
    await setupDropbox(a, ACCOUNT);
    await enableAutomations(a);
    await addRule(a, FIRST);

    b = await createDropboxClient(browser, baseURL, contexts, dropbox);
    await setupDropbox(b, ACCOUNT);
    await enableAutomations(b);
    await expect(ruleRow(b, FIRST)).toBeVisible();
  });

  test.afterEach(async () => {
    await closeContextsSafely(...contexts);
  });

  const expectBothChangesKept = async (): Promise<void> => {
    const expected = { [FIRST]: false, [SECOND]: true };
    expect(await storedRules(b)).toEqual(expected);
    await sync(a);
    expect(await storedRules(a)).toEqual(expected);
  };

  test('a running device keeps a rule added on another device', async () => {
    await addRule(a, SECOND);
    await sync(b);

    await disableRule(b, FIRST);

    await expectBothChangesKept();
  });

  // Rules that arrive in the startup sync do not notify the plugin. Opening a plugin
  // page right away loads the plugin before a sync over a real network is done.
  test('a device reloaded on the rules page keeps a rule from its startup sync', async () => {
    await addRule(a, SECOND);
    const files = /dropboxapi\.com\/2\/files\//;
    let releaseSync: () => void = () => undefined;
    const rulesShown = new Promise<void>((resolve) => (releaseSync = resolve));
    await b.page.context().route(files, async (route) => {
      await rulesShown;
      await route.fallback();
    });
    await b.page.reload();
    await expect(ruleRow(b, FIRST)).toBeVisible({ timeout: 30000 });
    releaseSync();
    await expect
      .poll(async () => Object.keys(await storedRules(b)), { timeout: 60000 })
      .toContain(SECOND);
    // Else the next sync could be mistaken for the end of this one.
    await expect(b.sync.syncSpinner).toBeHidden({ timeout: 30000 });

    await disableRule(b, FIRST);

    await expectBothChangesKept();
  });

  test('the open rules list updates without closing a rule being edited', async () => {
    await ruleRow(b, FIRST).getByRole('button', { name: 'Edit' }).click();
    const nameInput = rulesFrame(b).getByLabel('Rule Name');
    await nameInput.fill('Renamed rule');

    await addRule(a, SECOND);
    await sync(b);

    await expect(rulesFrame(b).getByText(SECOND)).toBeVisible();
    await expect(nameInput).toHaveValue('Renamed rule');
    await rulesFrame(b).getByRole('button', { name: 'Save Rule' }).click();
    await expect(ruleRow(b, 'Renamed rule')).toBeVisible();
    expect(await storedRules(b)).toEqual({ ['Renamed rule']: true, [SECOND]: true });
  });
});
