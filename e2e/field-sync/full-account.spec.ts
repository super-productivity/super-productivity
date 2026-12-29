import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  waitForTask,
} from '../utils/supersync-helpers';

const SERVER = path.join(__dirname, '../../tools/field-sync/server.sh');
/** The space that an account has, in bytes. */
const setQuota = (userId: number, bytes: number): void => {
  execFileSync(SERVER, [
    'sql',
    `update users set storage_quota_bytes=${bytes} where id=${userId}`,
  ]);
};

/** The account is full: somebody has to hear of it, and nothing may be lost. */
test('a full account says so, and goes on once there is space', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(240_000);
  const id = `full-${Date.now()}-${info.workerIndex}`;
  const user = await createTestUser(id);
  const config = getSuperSyncConfig(user);
  const a = await createSimulatedClient(browser as never, baseURL!, 'A', id);
  await a.sync.setupSuperSync(config);
  await a.sync.syncAndWait();
  setQuota(user.userId, 1);

  await a.workView.addTask('Written in a full account');
  const notice = a.page.locator('snack-custom', { hasText: 'Sync storage is full' });
  // Uploads right after a change are off in these tests, so somebody presses the button.
  await a.sync.triggerSync().catch(() => undefined);
  const isTold = await notice
    .waitFor({ timeout: 20_000 })
    .then(() => true)
    .catch(() => false);

  setQuota(user.userId, 100 * 1024 * 1024);
  await a.sync.syncAndWait();
  const b = await createSimulatedClient(browser as never, baseURL!, 'B', id);
  await b.sync.setupSuperSync(config);
  await b.sync.syncAndWait();
  await waitForTask(b.page, 'Written in a full account');
  await closeClient(a);
  await closeClient(b);
  // Known and open, number 13 in tools/field-sync/checks/findings: nothing is lost, but nobody
  // is told. Once this is repaired, `test.fail` turns this red: then it can go.
  test.fail();
  expect(isTold).toBe(true);
});
