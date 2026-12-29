import { expect, test } from '@playwright/test';
import {
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../utils/supersync-helpers';

/** Two devices with tasks of their own join a new account, both with its password question open. */
test('both devices set the password of a new account', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(240_000);
  const id = `both-${Date.now()}-${info.workerIndex}`;
  const config = {
    ...getSuperSyncConfig(await createTestUser(id)),
    isEncryptionEnabled: true,
    password: `pw-${id}`,
  };
  const make = (name: string): Promise<SimulatedE2EClient> =>
    createSimulatedClient(browser as never, baseURL!, name, id);
  const [a, b] = [await make('A'), await make('B')];
  await a.workView.addTask('Written on A');
  await b.workView.addTask('Written on B');
  // B sees the question, and types slowly.
  let open: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const dialogB = b.page.locator('dialog-enable-encryption');
  const page = b.sync as unknown as Record<string, (...x: unknown[]) => Promise<unknown>>;
  const fill = page['_fillAndConfirmEncryptionDialog'].bind(b.sync);
  page['_fillAndConfirmEncryptionDialog'] = async (...x) => {
    await gate;
    return fill(...x);
  };
  const doneB = b.sync.setupSuperSync(config as never);
  await dialogB.first().waitFor({ timeout: 60_000 });
  await a.sync.setupSuperSync(config as never);
  open!();
  await doneB;
  for (const c of [b, a, b, a]) await c.sync.syncAndWait();
  for (const c of [a, b])
    for (const title of ['Written on A', 'Written on B'])
      await expect(c.page.locator('task', { hasText: title })).toBeVisible();
});
