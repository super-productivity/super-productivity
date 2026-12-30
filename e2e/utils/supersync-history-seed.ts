/**
 * Seeds a SuperSync account with a long encrypted history the real app
 * produced, for tests of a device catching up on it.
 */
import { expect, type Page } from '@playwright/test';
import {
  SUPER_SYNC_MAX_OPS_PER_UPLOAD,
  SuperSyncDownloadOpsResponseSchema,
  SuperSyncOperationSchema,
  SuperSyncUploadOpsResponseSchema,
  type SuperSyncOperation,
} from '@sp/shared-schema/supersync-http-contract';
import { clearSessionKeyCache, decryptBatch, encryptBatch } from '@sp/sync-core';
import { uuidv7 } from 'uuidv7';
import {
  SUPERSYNC_BASE_URL,
  getSuperSyncConfig,
  getTaskTimeSpentFromState,
  isFullStateOpType,
  startTimeTracking,
  stopTimeTracking,
  type SimulatedE2EClient,
} from './supersync-helpers';

export type DownloadHistory = ReturnType<typeof SuperSyncDownloadOpsResponseSchema.parse>;

const jsonHeaders = (token: string): Headers => {
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  headers.set('Content-Type', 'application/json');
  return headers;
};

/** One server page of ops after `sinceSeq`. */
export const getServerHistory = async (
  token: string,
  sinceSeq = 0,
): Promise<DownloadHistory> => {
  const response = await fetch(
    `${SUPERSYNC_BASE_URL}/api/sync/ops?sinceSeq=${sinceSeq}`,
    {
      headers: jsonHeaders(token),
    },
  );
  if (!response.ok) throw new Error(`History read failed: ${response.status}`);
  return SuperSyncDownloadOpsResponseSchema.parse(await response.json());
};

export const getLatestSeq = async (token: string): Promise<number> => {
  const response = await fetch(`${SUPERSYNC_BASE_URL}/api/sync/ops?sinceSeq=0&limit=1`, {
    headers: jsonHeaders(token),
  });
  if (!response.ok) throw new Error(`Latest seq read failed: ${response.status}`);
  return SuperSyncDownloadOpsResponseSchema.parse(await response.json()).latestSeq;
};

export const getCursor = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const key = Object.keys(localStorage).find((candidate) =>
      candidate.startsWith('super_sync_last_server_seq_'),
    );
    return Number(key ? localStorage.getItem(key) : 0);
  });

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// The per-user upload limit (100 requests/min) stays on in TEST_MODE, so a
// 429 means "wait for the window", not failure.
const uploadBatch = async (
  token: string,
  clientId: string,
  ops: SuperSyncOperation[],
): Promise<void> => {
  for (let attempt = 0; attempt < 60; attempt++) {
    const response = await fetch(`${SUPERSYNC_BASE_URL}/api/sync/ops`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ clientId, ops }),
    });
    if (response.status === 429) {
      await sleep(2000);
      continue;
    }
    if (!response.ok) throw new Error(`Seed upload failed: ${response.status}`);
    const result = SuperSyncUploadOpsResponseSchema.parse(await response.json());
    expect(result.results.every((entry) => entry.accepted)).toBe(true);
    return;
  }
  throw new Error('Seed upload stayed rate-limited for 2 minutes');
};

// The app re-salts once per process session; clearing the key cache does the
// same here, so every session's copies need their own key on download.
export const encryptPerSession = async (
  templates: SuperSyncOperation[],
  password: string,
  sessionCount: number,
): Promise<string[][]> => {
  const ciphertexts = templates.map(({ payload }) => {
    if (typeof payload !== 'string') throw new Error('Encrypted payload is not a string');
    return payload;
  });
  const plaintexts = await decryptBatch(ciphertexts, password);
  const sessions: string[][] = [];
  for (let session = 0; session < sessionCount; session++) {
    clearSessionKeyCache();
    sessions.push(await encryptBatch(plaintexts, password));
  }
  return sessions;
};

// Each copy is a genuine encrypted op the real app produced (time tracking),
// with a fresh UUIDv7 and an advancing clock, so the server stores, pages and
// serves it like production history. Devices take turns per batch, as a
// user's laptop and phone do; each op's clock covers everything before it.
// `total` is whole template cycles, so each task's time grows predictably.
export const seedTail = async (
  token: string,
  seed: {
    clientIds: string[];
    templates: SuperSyncOperation[];
    sessionPayloads: string[][];
    baseClock: Record<string, number>;
    total: number;
  },
): Promise<void> => {
  const { templates, sessionPayloads, total } = seed;
  const clock = { ...seed.baseClock };
  for (let offset = 0; offset < total; offset += SUPER_SYNC_MAX_OPS_PER_UPLOAD) {
    const clientId =
      seed.clientIds[(offset / SUPER_SYNC_MAX_OPS_PER_UPLOAD) % seed.clientIds.length];
    const size = Math.min(SUPER_SYNC_MAX_OPS_PER_UPLOAD, total - offset);
    const ops = Array.from({ length: size }, (_, index): SuperSyncOperation => {
      const position = offset + index;
      const session = Math.floor((position * sessionPayloads.length) / total);
      clock[clientId] = (clock[clientId] ?? 0) + 1;
      return {
        ...templates[position % templates.length],
        id: uuidv7(),
        payload: sessionPayloads[session][position % templates.length],
        clientId,
        vectorClock: { ...clock },
        timestamp: Date.now(),
      };
    });
    await uploadBatch(token, clientId, ops);
  }
};

export const mergeClock = (history: DownloadHistory): Record<string, number> => {
  const merged: Record<string, number> = {};
  for (const { op } of history.ops) {
    for (const [id, counter] of Object.entries(op.vectorClock)) {
      merged[id] = Math.max(merged[id] ?? 0, counter);
    }
  }
  return merged;
};

// Real app activity: encryption setup leaves a SYNC_IMPORT on the server, and
// time tracking produces the encrypted UPD ops that dominate real tails (#11397).
// Returns each task's tracked time, which its synced deltas add up to.
export const createAccountWithImport = async (
  client: SimulatedE2EClient,
  syncConfig: ReturnType<typeof getSuperSyncConfig>,
  taskNames: string[],
): Promise<number[]> => {
  await client.workView.waitForTaskList();
  for (const taskName of taskNames) await client.workView.addTask(taskName);
  await client.sync.setupSuperSync(syncConfig);
  for (const taskName of taskNames) {
    await startTimeTracking(client, taskName);
    await client.page.waitForTimeout(2000); // real elapsed time to track
    await stopTimeTracking(client, taskName);
  }
  await client.sync.syncAndWait();
  const tracked: number[] = [];
  for (const taskName of taskNames) {
    tracked.push((await getTaskTimeSpentFromState(client, taskName)) ?? 0);
  }
  return tracked;
};

export const readSeedSource = async (
  token: string,
): Promise<{
  history: DownloadHistory;
  importSeq: number;
  templates: SuperSyncOperation[];
}> => {
  const history = await getServerHistory(token);
  const importOp = [...history.ops]
    .reverse()
    .find(({ op }) => isFullStateOpType(op.opType));
  if (!importOp) throw new Error('Setup produced no full-state op to start from');
  const templates = history.ops
    .filter(({ op }) => op.opType === 'UPD' && op.isPayloadEncrypted === true)
    .map(({ op }) => SuperSyncOperationSchema.parse(op));
  if (templates.length === 0) throw new Error('No genuine encrypted UPD op to seed');
  return { history, importSeq: importOp.serverSeq, templates };
};
