import { expect, test } from '../../fixtures/supersync.fixture';
import { getServerHistory } from '../../utils/supersync-history-seed';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/**
 * #12730: every app start made a new encryption salt, and derived keys were
 * forgotten on close. Each start therefore blocked the page for one Argon2id
 * derivation per start of every other device.
 */

const SALT_LENGTH = 16;
// Argon2id grows its WASM memory to 64 MiB. The password check of the stored
// keys uses 1 MiB, and other WASM modules stay small as well.
const FULL_DERIVATION_MIN_BYTES = 60 * 1024 * 1024;

/** Counts full Argon2id derivations from the next page load on. */
const countKeyDerivations = async (client: SimulatedE2EClient): Promise<void> => {
  await client.page.addInitScript(() => {
    const instances: WebAssembly.Instance[] = [];
    (window as unknown as { __wasmInstances: unknown }).__wasmInstances = instances;
    const original = WebAssembly.instantiate.bind(WebAssembly) as (
      ...args: unknown[]
    ) => Promise<WebAssembly.Instance | WebAssembly.WebAssemblyInstantiatedSource>;
    WebAssembly.instantiate = (async (...args: unknown[]) => {
      const result = await original(...args);
      instances.push('instance' in result ? result.instance : result);
      return result;
    }) as typeof WebAssembly.instantiate;
  });
};

const getKeyDerivationCount = (client: SimulatedE2EClient): Promise<number> =>
  client.page.evaluate(
    (minBytes) =>
      (
        window as unknown as { __wasmInstances: WebAssembly.Instance[] }
      ).__wasmInstances.filter((instance) => {
        const memory = instance.exports['memory'] as WebAssembly.Memory | undefined;
        return !!memory && memory.buffer.byteLength >= minBytes;
      }).length,
    FULL_DERIVATION_MIN_BYTES,
  );

const restart = async (client: SimulatedE2EClient): Promise<void> => {
  await client.page.reload();
  await client.workView.waitForTaskList();
};

const getSalts = async (token: string, sinceSeq: number): Promise<Set<string>> => {
  const { ops } = await getServerHistory(token, sinceSeq);
  return new Set(
    ops.map(({ op }) =>
      Buffer.from(op.payload as string, 'base64')
        .subarray(0, SALT_LENGTH)
        .toString('hex'),
    ),
  );
};

test.describe('@supersync derived encryption keys survive a restart (#12730)', () => {
  test('starting the app derives no key that the device already derived', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(180000);
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const config = { ...getSuperSyncConfig(user), password: `pw-${testRunId}` };

      clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      await clientA.sync.setupSuperSync(config);
      clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await countKeyDerivations(clientB);
      await restart(clientB);
      await clientB.sync.setupSuperSync(config);
      // A new device has to derive keys, so the counter works.
      expect(await getKeyDerivationCount(clientB)).toBeGreaterThan(0);

      // Both devices write once and read each other's change, so each knows
      // the key of the other.
      await clientB.workView.addTask('B before');
      await clientB.sync.syncAndWait();
      await clientA.workView.addTask('A before');
      await clientA.sync.syncAndWait();
      await waitForTask(clientA.page, 'B before');
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, 'A before');
      const seqBefore = (await getServerHistory(user.token, 0)).latestSeq;

      await countKeyDerivations(clientA);

      for (const name of ['B start 1', 'B start 2', 'B start 3']) {
        await restart(clientB);
        await clientB.workView.addTask(name);
        await clientB.sync.syncAndWait();
        expect(await getKeyDerivationCount(clientB)).toBe(0);
      }
      expect((await getSalts(user.token, seqBefore)).size).toBe(1);

      await restart(clientA);
      await waitForTask(clientA.page, 'B start 3');
      await clientA.workView.addTask('A after');
      await clientA.sync.syncAndWait();
      expect(await getKeyDerivationCount(clientA)).toBe(0);

      // The kept key is the right one: the other device can read the change.
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, 'A after');
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});
