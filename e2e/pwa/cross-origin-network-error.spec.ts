import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.fixture';

const waitForWorkerControl = async (page: Page): Promise<void> => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), {
      timeout: 30000,
    })
    .toBe(true);
};

test.beforeAll(async ({ request }) => {
  const response = await request.post('/__e2e/pwa/version/v1');
  expect(response.ok()).toBeTruthy();
});

// #12000: ngsw answers a failed passthrough fetch with a synthetic
// "504 Gateway Timeout". For a WebDAV server without CORS headers that turned
// the browser's CORS block into "Sync operation timed out" instead of the CORS
// hint. The page must see the same network error it gets without a worker.
test('a CORS-blocked cross-origin request fails like it does without the worker', async ({
  page,
}) => {
  await waitForWorkerControl(page);

  // Same server, other host: a cross-origin origin that sends no CORS headers.
  const outcome = await page.evaluate(async () => {
    try {
      const res = await fetch('http://127.0.0.1:4243/dav/sync-data.json', {
        method: 'PROPFIND',
        headers: { Authorization: 'Basic dTpw', Depth: '0' },
        cache: 'no-store',
      });
      return `status ${res.status}`;
    } catch (e) {
      return e instanceof TypeError ? 'TypeError' : String(e);
    }
  });

  expect(outcome).toBe('TypeError');
});

test('a real 504 from a cross-origin server still reaches the page', async ({ page }) => {
  await waitForWorkerControl(page);

  const status = await page.evaluate(async () => {
    const res = await fetch('http://127.0.0.1:4243/__e2e/pwa/gateway-timeout', {
      cache: 'no-store',
    });
    return res.status;
  });

  expect(status).toBe(504);
});
