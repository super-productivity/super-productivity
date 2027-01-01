import type { Browser } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import {
  addFamily,
  archiveAndRestore,
  blockBackgroundSync,
  clickTaskMenuItem,
  deleteRow,
  dragRowInto,
  expectNoRepair,
  expectOutline,
  indent,
  openInbox,
  renameRow,
  rowOf,
} from '../../utils/nested-subtask-sync';
import { serveReleasedClientAssets } from '../../utils/released-client-assets';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  getTaskTimeSpentFromState,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/**
 * Released devices know nothing about nesting: they store the link as plain
 * data and show every sub-subtask as an ordinary subtask. Whatever such a
 * device does with a nested tree, no task and no tracked time may be lost, and
 * neither side may see a corrupt state. Only a grouping may come undone.
 */

type Names = (name: string) => string;
type Families = Record<string, string[]>;

const addFamilies = async (
  client: SimulatedE2EClient,
  id: Names,
  families: Families,
): Promise<void> => {
  for (const [root, subTasks] of Object.entries(families)) {
    await addFamily(client, id(root), subTasks.map(id));
  }
};

const expectEverywhere = async (
  { current, released }: Devices,
  runId: string,
  expected: { current: string[]; released: string[] },
): Promise<void> => {
  await expectOutline(current, runId, expected.current);
  await expectOutline(released, runId, expected.released);
  await current.page.reload();
  await current.workView.waitForTaskList();
  await expectOutline(current, runId, expected.current);
};

interface Devices {
  current: SimulatedE2EClient;
  released: SimulatedE2EClient;
  join: (name: string) => Promise<SimulatedE2EClient>;
}

// Supply the untouched released web assets (COMPAT_OLD_ASSETS, see
// e2e/README.md). The scheduled workflow runs this file against each pin.
test.describe('@supersync released device beside nested subtasks', () => {
  const oldAssets = process.env.COMPAT_OLD_ASSETS;
  test.skip(!oldAssets, 'Set COMPAT_OLD_ASSETS to the unmodified released assets');
  let assets: Awaited<ReturnType<typeof serveReleasedClientAssets>>;
  test.beforeAll(async () => {
    // A free port: other released suites may serve their bundle concurrently.
    assets = await serveReleasedClientAssets({ old: oldAssets!, new: oldAssets! }, 0);
  });
  test.afterAll(async () => assets?.close());

  /** Both devices hold the families, all ordinary, before `run` starts. */
  const withDevices = async (
    context: { browser: Browser; baseURL?: string; testRunId: string },
    families: Families,
    run: (devices: Devices, id: Names) => Promise<void>,
  ): Promise<void> => {
    const { browser, baseURL, testRunId } = context;
    const id: Names = (name) => `${name}-${testRunId}`;
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const clients: SimulatedE2EClient[] = [];
    const join = async (
      name: string,
      url = baseURL || 'http://localhost:4242',
    ): Promise<SimulatedE2EClient> => {
      const client = await createSimulatedClient(browser, url, name, testRunId, {
        serviceWorkers: url === assets.url ? 'block' : 'allow',
      });
      clients.push(client);
      await client.sync.setupSuperSync(config);
      await client.sync.syncAndWait();
      return client;
    };
    try {
      const current = await join('A');
      await addFamilies(current, id, families);
      await current.sync.syncAndWait();
      const released = await join('Released', assets.url);
      for (const client of clients) await blockBackgroundSync(client);
      await run({ current, released, join: (name) => join(name) }, id);
      for (const client of clients) await expectNoRepair(client);
    } finally {
      for (const client of clients) await closeClient(client);
    }
  };

  test('its edits of a nested tree keep every task and the tracked time', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(420000);
    const families: Families = {
      R1: ['M1', 'G1'],
      R2: ['M2', 'G2', 'X2'],
      R3: ['M3', 'G3'],
      S3: ['Y3'],
      R4: ['M4', 'G4'],
      R5: ['M5', 'G5'],
      R6: ['M6', 'G6'],
    };
    await withDevices({ browser, baseURL, testRunId }, families, async (devices, id) => {
      const { current, released } = devices;
      for (const nested of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6']) {
        await indent(current, id(nested));
      }
      await current.sync.syncAndWait();
      await released.sync.syncAndWait();
      await expectOutline(
        released,
        testRunId,
        Object.entries(families).flatMap(([root, subTasks]) => [
          root,
          ...subTasks.map((title) => `  ${title}`),
        ]),
      );

      // Play on R starts its first open subtask, here the middle task.
      await rowOf(released, id('R1')).press('y');
      await expect(rowOf(released, id('M1'))).toHaveClass(/\bisCurrent\b/);
      await released.page.waitForTimeout(2500);
      await rowOf(released, id('M1')).press('y');
      await expect(rowOf(released, id('M1'))).not.toHaveClass(/\bisCurrent\b/);

      await deleteRow(released, id('M2'));
      await dragRowInto(released, id('M3'), id('S3'));
      await clickTaskMenuItem(released, id('M4'), 'Convert to parent task');
      await expect(rowOf(released, id('M4')).locator('xpath=ancestor::task')).toHaveCount(
        0,
      );
      await deleteRow(released, id('R6'));
      await archiveAndRestore(released, id('R5'), [id('M5'), id('G5')]);
      await released.sync.syncAndWait();
      await current.sync.syncAndWait();

      // Released readers must still apply a delete carrying the hadSiblings marker.
      await deleteRow(current, id('X2'));
      await current.sync.syncAndWait();
      await released.sync.syncAndWait();
      await openInbox(current);

      const moved = ['R2', '  G2', 'R3', '  G3', 'S3', '  M3', '  Y3'];
      const converted = ['R4', '  G4', 'M4'];
      const nested = ['R1', '  M1', '    G1', 'R5', '  M5', '    G5'];
      const onCurrent = [...nested, ...moved, ...converted];
      await expectEverywhere(devices, testRunId, {
        current: onCurrent,
        released: onCurrent.map((line) => line.replace(/^ {4}/, '  ')),
      });
      const tracked = await getTaskTimeSpentFromState(current, id('M1'));
      expect(tracked).toBeGreaterThan(0);
      expect(await getTaskTimeSpentFromState(current, id('R1'))).toBe(tracked);
      expect(await getTaskTimeSpentFromState(current, id('G1'))).toBe(0);
      const fresh = await devices.join('C');
      await openInbox(fresh);
      await expectOutline(fresh, testRunId, onCurrent);
    });
  });

  test('its title edit crossing a nesting edit survives on every device', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(300000);
    const families: Families = { R1: ['M1', 'G1'], R2: ['M2', 'G2'] };
    await withDevices({ browser, baseURL, testRunId }, families, async (devices, id) => {
      const { current, released } = devices;
      const syncAll = async (order: SimulatedE2EClient[]): Promise<void> => {
        for (const client of [...order, ...order]) await client.sync.syncAndWait();
      };

      // The nesting edit reaches the server first.
      await indent(current, id('G1'));
      await renameRow(released, id('G1'), id('T1'));
      await syncAll([current, released]);

      // The title edit reaches the server first.
      await renameRow(released, id('G2'), id('T2'));
      await indent(current, id('G2'));
      await syncAll([released, current]);

      const outline = ['R1', '  M1', '    T1', 'R2', '  M2', '    T2'];
      await expectEverywhere(devices, testRunId, {
        current: outline,
        released: outline.map((line) => line.replace(/^ {4}/, '  ')),
      });
      await expectOutline(await devices.join('C'), testRunId, outline);
    });
  });
});
