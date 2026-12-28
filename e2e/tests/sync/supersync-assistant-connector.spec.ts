import { createHash, randomBytes } from 'node:crypto';
import type { Locator } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  SUPERSYNC_BASE_URL,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * An assistant reads and changes tasks while no app is open, through a connection made in the
 * settings and a sign-in as Claude does it. Needs CONNECTOR_FULL_ACCESS_ENABLED=true.
 */

const CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const RESOURCE = `${SUPERSYNC_BASE_URL}/mcp`;

interface Tokens {
  access_token: string;
  refresh_token: string;
}
interface ToolAnswer {
  isError?: boolean;
  content: { text: string }[];
  structuredContent: {
    status?: string;
    note?: string;
    ids?: string[];
    tasks?: { id: string; title: string; isDone?: boolean }[];
    earlierChanges?: { problems: { problem: string }[] }[];
  };
}

const tokenRequest = async (params: Record<string, string>): Promise<Tokens> => {
  const response = await fetch(`${SUPERSYNC_BASE_URL}/oauth/token`, {
    method: 'POST',
    body: new URLSearchParams({ client_id: CLIENT_ID, resource: RESOURCE, ...params }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as Tokens;
};

const rpc = async <T>(token: string, method: string, params: object): Promise<T> => {
  const headers = new Headers({ authorization: `Bearer ${token}` });
  headers.set('content-type', 'application/json');
  const response = await fetch(RESOURCE, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return ((await response.json()) as { result: T }).result;
};
const callTool = (token: string, name: string, args: object): Promise<ToolAnswer> =>
  rpc(token, 'tools/call', { name, arguments: args });
test.describe('@supersync assistant connector', () => {
  let clients: SimulatedE2EClient[] = [];
  test.afterEach(async () => {
    for (const client of clients) await closeClient(client).catch(() => undefined);
    clients = [];
  });

  const openSettings = async (client: SimulatedE2EClient): Promise<Locator> => {
    const dialog = await client.sync.openSuperSyncSettings();
    const capture = dialog.locator('agent-capture-settings');
    await capture.locator('details.agent-capture > summary').click();
    return capture;
  };
  const closeSettings = async (client: SimulatedE2EClient): Promise<void> => {
    const dialog = client.page.locator('mat-dialog-container');
    await dialog.getByRole('button', { name: /cancel/i }).click();
    await expect(dialog).toBeHidden();
  };
  const signIn = async (client: SimulatedE2EClient, code: string): Promise<Tokens> => {
    const verifier = randomBytes(32).toString('base64url');
    const page = await client.page.context().newPage();
    // Never contacts a real assistant account.
    await page.route(`${CALLBACK}**`, (route) => route.fulfill({ body: 'Connected' }));
    await page.goto(
      `${SUPERSYNC_BASE_URL}/oauth/authorize?${new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: CALLBACK,
        resource: RESOURCE,
        response_type: 'code',
        scope: 'tasks:capture offline_access',
        state: 's',
        code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      })}`,
    );
    await expect(page.locator('.consent-permissions')).toContainText('read and change');
    await page.getByLabel('Connection code').fill(code);
    await page.getByRole('button', { name: 'Connect Claude', exact: true }).click();
    await page.waitForURL(`${CALLBACK}**`);
    const authCode = new URL(page.url()).searchParams.get('code')!;
    await page.close();
    return tokenRequest({
      grant_type: 'authorization_code',
      code: authCode,
      code_verifier: verifier,
      redirect_uri: CALLBACK,
    });
  };

  test('changes made while every app is closed reach every device, and stop when cut off', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const user = await createTestUser(testRunId);
    const join = async (name: string): Promise<SimulatedE2EClient> => {
      const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
      clients.push(client);
      await client.sync.setupSuperSync(getSuperSyncConfig(user));
      return client;
    };
    const a = await join('A');
    const mine = `mine-${testRunId}`;
    await a.workView.addTask(mine);
    await a.sync.syncAndWait();

    const settings = await openSettings(a);
    await settings.getByRole('button', { name: 'Let AI assistants add tasks' }).click();
    await settings.locator('[e2e="assistantAccess"]').click();
    await a.page.getByRole('option', { name: 'Read, add and change tasks' }).click();
    await expect(settings).toContainText('opens a copy of your tasks');
    await settings.getByRole('button', { name: 'Create connection code' }).click();
    const codeInput = settings.locator('[e2e="captureConnectCode"]');
    await expect(codeInput).toHaveValue(/^[A-Z0-9]{5}-[A-Z0-9]{5}$/);
    const first = await signIn(a, await codeInput.inputValue());
    await closeSettings(a);

    await a.page.goto('about:blank');
    // As Claude does after an hour: the key has to travel on with the new tokens.
    const { access_token: token } = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: first.refresh_token,
    });
    const found = await callTool(token, 'find_tasks', { query: mine });
    const [{ id }] = found.structuredContent.tasks!;
    const added = `added-${testRunId}`;
    const saved = await callTool(token, 'create_tasks', { tasks: [{ title: added }] });
    expect(saved.structuredContent.note).toContain('Saved. It will appear');
    await callTool(token, 'edit_tasks', { tasks: [{ id, title: `${mine}-renamed` }] });
    const later = await callTool(token, 'find_tasks', { query: testRunId });
    expect(later.structuredContent.tasks!.map((t) => t.title).sort()).toEqual(
      [added, `${mine}-renamed`].sort(),
    );

    await a.page.goto('/');
    await waitForAppReady(a.page);
    await waitForTask(a.page, `${mine}-renamed`);
    await expect
      .poll(async () => {
        const answer = await callTool(token, 'waiting_changes', {});
        return (answer.structuredContent as { waiting?: unknown[] }).waiting?.length;
      })
      .toBe(0);
    await a.sync.syncAndWait();
    const b = await join('B');
    await b.sync.syncAndWait();
    await waitForTask(b.page, `${mine}-renamed`);
    const again = await callTool(token, 'find_tasks', { query: testRunId });
    expect(again.structuredContent.tasks).toHaveLength(2);

    // The person takes rights away, then cuts it off.
    const access = await openSettings(a);
    await expect(access.locator('li').filter({ hasText: 'Claude' })).toHaveCount(1);
    await access.locator('li mat-select').click();
    await a.page.getByRole('option', { name: 'Add tasks only' }).click();
    await expect
      .poll(
        async () =>
          (await rpc<{ tools: unknown[] }>(token, 'tools/list', {})).tools.length,
      )
      .toBe(1);
    await access.getByRole('button', { name: /^Revoke Claude/ }).click();
    await a.page.locator('dialog-confirm [e2e="confirmBtn"]').click();
    await expect
      .poll(() => callTool(token, 'create_task', { title: 'x' }).then(String, String))
      .toContain('HTTP 401');
  });
});
