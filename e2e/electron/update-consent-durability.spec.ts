import { expect, test } from '@playwright/test';
import { launchDurabilityApp, readyUpdate } from './durability.helpers';

interface ConsentControl {
  consentWriteSeen: boolean;
  holdConsentWrite: (mode: 'pending' | 'failed', atPrepare: boolean) => void;
  consentDisablePromise: Promise<unknown>;
  releaseConsentWrite: () => void;
}

for (const scenario of [
  { mode: 'pending', atPrepare: false },
  { mode: 'failed', atPrepare: false },
  { mode: 'pending', atPrepare: true },
] as const) {
  const { mode, atPrepare } = scenario;
  test(`update cannot restart over ${mode} device-local consent (after confirmation: ${atPrepare})`, async () => {
    const harness = await launchDurabilityApp();
    try {
      let page = await harness.launch();
      await harness.invoke('DESKTOP_UPDATE_SET_AUTOMATIC', true, 'checks-and-downloads');
      await readyUpdate(harness);
      await harness.current().evaluate(({ app }, requestedScenario) => {
        (app as unknown as ConsentControl).holdConsentWrite(
          requestedScenario.mode,
          requestedScenario.atPrepare,
        );
      }, scenario);
      const disable = atPrepare
        ? Promise.resolve()
        : harness.invoke('DESKTOP_UPDATE_SET_AUTOMATIC', false).catch(() => {});
      if (!atPrepare) {
        await expect
          .poll(() =>
            harness
              .current()
              .evaluate(({ app }) => (app as unknown as ConsentControl).consentWriteSeen),
          )
          .toBe(true);
        if (mode === 'failed') await disable;
      }
      const process = harness.current().process();
      await harness.invoke('DESKTOP_UPDATE_INSTALL').catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(process.exitCode, 'restart discarded the unsaved opt-out').toBeNull();
      expect(page.isClosed()).toBe(false);
      await harness
        .current()
        .evaluate(({ app }) => (app as unknown as ConsentControl).releaseConsentWrite());
      await disable;
      if (atPrepare)
        await harness
          .current()
          .evaluate(
            ({ app }) => (app as unknown as ConsentControl).consentDisablePromise,
          );
      if (mode === 'failed') await harness.invoke('DESKTOP_UPDATE_SET_AUTOMATIC', false);
      await harness.invoke('DESKTOP_UPDATE_INSTALL');
      await expect.poll(() => process.exitCode).not.toBeNull();
      await harness.releaseExited();
      page = await harness.launch();
      expect(
        (await page.evaluate(() => window.ea.getDesktopUpdateState()))
          .isAutomaticCheckEnabled,
      ).toBe(false);
    } finally {
      await harness.cleanup();
    }
  });
}
