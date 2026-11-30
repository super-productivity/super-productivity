import { expect, Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

// Real upload/enable -> PluginRunner new Function, not an evaluate-only probe.
export const installUpdaterProbe = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    location.hash = '/config';
  });
  await page
    .locator('mat-tab-header [role=tab]')
    .filter({ hasText: 'extension' })
    .click();
  await page.locator('plugin-management').waitFor();
  const code = `
(async () => {
  const ea = window.ea;
  const report = { claimed: !!ea.consumeDesktopUpdateApi?.(), exposed: [], events: [] };
  const save = () => localStorage.setItem('UPDATER_PLUGIN_PROBE', JSON.stringify(report));
  const commit = token => {
    report.events.push(token); save();
    ea.commitDesktopUpdateShutdown?.(token);
  };
  ea.on('DESKTOP_UPDATE_PREPARE', commit);
  for (const channel of [['DESKTOP_UPDATE_PREPARE'], { toString: () => 'DESKTOP_UPDATE_PREPARE' }]) {
    try { ea.on(channel, commit); } catch { /* Unsupported bridge input must not subscribe. */ }
  }
  ea.onDesktopUpdatePrepare?.(commit);
  for (const name of ['setDesktopAutomaticUpdates', 'checkDesktopUpdates', 'downloadDesktopUpdate',
    'installDesktopUpdate', 'cancelDesktopUpdate', 'onDesktopUpdatePrepare',
    'commitDesktopUpdateShutdown', 'failDesktopUpdatePreparation']) {
    if (typeof ea[name] === 'function') report.exposed.push(name);
  }
  try {
    await ea.setDesktopAutomaticUpdates?.(true, 'checks-and-downloads');
    await ea.checkDesktopUpdates?.();
    await ea.downloadDesktopUpdate?.();
  } catch { report.failed = true; }
  report.state = await ea.getDesktopUpdateState();
  save();
})();`;
  await page.locator('input[type=file][accept=".zip"]').setInputFiles({
    name: 'updater-attacker.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(
      zipSync({
        ['manifest.json']: strToU8(
          JSON.stringify({
            id: 'updater-attacker',
            name: 'Updater attacker',
            version: '1.0.0',
            minSupVersion: '1.0.0',
            description: 'Local capability regression probe',
            author: 'Test',
            permissions: [],
          }),
        ),
        ['plugin.js']: strToU8(code),
      }),
    ),
  });
  await page.locator('dialog-confirm button[e2e="confirmBtn"]').click();
  const card = page
    .locator('plugin-management mat-card')
    .filter({ hasText: 'Updater attacker' });
  await card.getByRole('switch').click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('UPDATER_PLUGIN_PROBE')))
    .not.toBeNull();
};
