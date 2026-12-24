import { test, expect } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { waitForStatePersistence } from '../../utils/waits';
import {
  WEBDAV_CONFIG_TEMPLATE,
  setupSyncClient,
  createSyncFolder,
  waitForSyncComplete,
  generateSyncFolderName,
  closeContextsSafely,
} from '../../utils/sync-helpers';

/**
 * #12876: a reverse proxy whose backend is down (e.g. Traefik for up to a minute
 * after a container restart, as in the official Docker WebDAV setups) answers
 * every request with a plain `404 page not found`. The app read a 404 for the
 * sync file as "the remote file does not exist" and prepared a full import of its
 * local data; the next healthy sync then force-uploaded that stale snapshot over
 * the peer's data. (#12691/#12702 fixed the sibling 200 + web-page form.)
 *
 * Unlike #12691, the whole WebDAV origin is unreachable here, so the fix's base-
 * address probe must see the outage too — the route intercepts the origin, not
 * just the sync folder.
 */
const WEBDAV_ORIGIN = /127\.0\.0\.1:2345/;
const PROXY_404_BODY = '404 page not found\n';

test.describe('@webdav WebDAV server answers 404 during an outage (#12876)', () => {
  for (const { name, hasUnsyncedTask = false } of [
    { name: 'nothing unsynced on B' },
    { name: 'an unsynced task on B', hasUnsyncedTask: true },
  ]) {
    test(`a transient 404 does not reset the remote, with ${name}`, async ({
      browser,
      baseURL,
      request,
      webdavServerUp,
    }) => {
      void webdavServerUp;
      test.slow();
      const url = baseURL || 'http://localhost:4242';
      const folder = generateSyncFolderName('e2e-transient-404-12876');
      const config = { ...WEBDAV_CONFIG_TEMPLATE, syncFolderPath: `/${folder}` };
      await createSyncFolder(request, folder);

      const { context: contextA, page: pageA } = await setupSyncClient(browser, url);
      const { context: contextB, page: pageB } = await setupSyncClient(browser, url);
      try {
        const syncA = new SyncPage(pageA);
        const syncB = new SyncPage(pageB);
        const workA = new WorkViewPage(pageA);
        const workB = new WorkViewPage(pageB);
        const taskOnA = (title: string): ReturnType<typeof pageA.locator> =>
          pageA.locator('task', { hasText: title });
        const taskOnB = (title: string): ReturnType<typeof pageB.locator> =>
          pageB.locator('task', { hasText: title });

        // Both devices share one folder and have nothing left to upload.
        await workA.waitForTaskList();
        await workA.addTask('A-first');
        await waitForStatePersistence(pageA);
        await syncA.setupWebdavSync(config);
        await syncA.triggerSync();
        expect(await waitForSyncComplete(pageA, syncA)).toBe('success');

        await workB.waitForTaskList();
        await syncB.setupWebdavSync(config);
        await syncB.triggerSync();
        expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
        await expect(taskOnB('A-first')).toBeVisible();
        await workB.addTask('B-first');
        await waitForStatePersistence(pageB);
        await syncB.triggerSync();
        expect(await waitForSyncComplete(pageB, syncB)).toBe('success');

        // A keeps working, so the server holds a change that B has not seen.
        await syncA.triggerSync();
        expect(await waitForSyncComplete(pageA, syncA)).toBe('success');
        await workA.addTask('A-meanwhile');
        await waitForStatePersistence(pageA);
        await syncA.triggerSync();
        expect(await waitForSyncComplete(pageA, syncA)).toBe('success');

        if (hasUnsyncedTask) {
          await workB.addTask('B-unsynced');
          await waitForStatePersistence(pageB);
        }

        // Every WebDAV request from B gets the proxy's plain 404, as if the proxy
        // backend were restarting. The CORS header lets the web app read the body,
        // as the desktop and mobile apps always can; OPTIONS reaches the real
        // server so the browser can deliver the faked 404.
        const methodsDuringOutage: string[] = [];
        await pageB.route(WEBDAV_ORIGIN, async (route) => {
          const method = route.request().method();
          if (method === 'OPTIONS') return route.continue();
          methodsDuringOutage.push(method);
          await route.fulfill({
            status: 404,
            contentType: 'text/plain; charset=utf-8',
            headers: { ['access-control-allow-origin']: '*' },
            body: PROXY_404_BODY,
          });
        });

        await syncB.triggerSync();
        // The sync must fail rather than conclude the remote was reset.
        await expect(waitForSyncComplete(pageB, syncB)).rejects.toThrow(/sync/i);
        // B tried to read the sync file but, without a real answer about it, must
        // not try to replace it: no write may reach the "server" during the outage.
        expect(methodsDuringOutage).toContain('GET');
        expect.soft(methodsDuringOutage).not.toContain('PUT');
        expect.soft(methodsDuringOutage).not.toContain('DELETE');
        await pageB.unroute(WEBDAV_ORIGIN);

        // Let any lingering error snack clear so it is not read as the next sync's.
        const anySnack = pageB.locator('.mat-mdc-snack-bar-container');
        await anySnack
          .first()
          .waitFor({ state: 'hidden', timeout: 20000 })
          .catch(() => {});

        // The real server is back: B merges without a keep-local / keep-remote
        // dialog (waitForSyncComplete throws on an unexpected conflict dialog).
        await syncB.triggerSync();
        expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
        const titles = ['A-first', 'B-first', 'A-meanwhile'];
        if (hasUnsyncedTask) titles.push('B-unsynced');
        for (const title of titles) {
          await expect(taskOnB(title)).toBeVisible();
        }

        // B's next change still reaches A, and nothing on A was replaced.
        await workB.addTask('B-afterwards');
        await waitForStatePersistence(pageB);
        await syncB.triggerSync();
        expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
        await syncA.triggerSync();
        expect(await waitForSyncComplete(pageA, syncA)).toBe('success');
        titles.push('B-afterwards');
        for (const title of titles) {
          await expect(taskOnA(title)).toBeVisible();
        }
        await expect(pageA.locator('task')).toHaveCount(titles.length);
        await expect(pageB.locator('task')).toHaveCount(titles.length);
      } finally {
        await closeContextsSafely(contextA, contextB);
      }
    });
  }
});
