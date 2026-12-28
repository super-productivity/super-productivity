import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, ElectronApplication, Page, test } from '@playwright/test';
import { SuperSyncPage } from '../../../e2e/pages/supersync.page';
import { createTestUser, getSuperSyncConfig } from '../../../e2e/utils/supersync-helpers';
import { Assistant, call } from './assistant';
import { install } from './device';

/**
 * The same as fresh.spec.ts with the real desktop app, quit two seconds after a change.
 *   npm run electron:build, and the web build in .tmp/angular-dist with an empty base href;
 *   xvfb-run -a npx playwright test --config ... fresh-desktop.spec.ts
 */
const TRIES = Number(process.env.TRIES ?? 25);
const WAIT = Number(process.env.WAIT ?? 2000);
const OUT = process.env.OUT ?? '.tmp/connector/fresh-desktop.jsonl';
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const launch = async (dir: string): Promise<{ app: ElectronApplication; page: Page }> => {
  const app = await _electron.launch({
    args: ['.', '--no-sandbox', `--user-data-dir=${dir}`],
    env: { ...(process.env as Record<string, string>), NODE_ENV: 'PROD' },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!(window as any).__e2eTestHelpers, null, {
    timeout: 60_000,
  });
  await install(page);
  return { app, page };
};
/** As with Quit: the app may finish what it has to, but not for ever. */
const quit = async (app: ElectronApplication): Promise<void> => {
  const child = app.process();
  await Promise.race([app.close(), later(20_000)]);
  if (child.exitCode === null) child.kill('SIGKILL');
};

for (let lane = 0; lane < Number(process.env.LANES ?? 2); lane++)
  test(`desktop, closed after ${WAIT} ms, lane ${lane}`, async () => {
    test.setTimeout(2_400_000);
    const dir = mkdtempSync(path.join(tmpdir(), 'sp-fresh-'));
    const user = await createTestUser(`desktop-${Date.now()}-${lane}`);
    let { app, page } = await launch(dir);
    await new SuperSyncPage(page).setupSuperSync(getSuperSyncConfig(user));
    const { results } = await page.evaluate(() =>
      (window as any).sp.do('create_tasks', {
        tasks: [{ title: 'one' }, { title: 'two' }],
      }),
    );
    const token = await page.evaluate(
      async () =>
        (await (window as any).sp.get('AgentCaptureService').createToken('T', 'change'))
          .token,
    );
    const assistant = new Assistant(token);
    for (let i = 0; i < TRIES; i++) {
      await page.waitForTimeout(1500);
      const title = `d${lane}-${i}`;
      await page.evaluate(
        ([id, t]) => (window as any).sp.get('TaskService').update(id, { title: t }),
        [results[i % 2].id, title],
      );
      await page.waitForTimeout(WAIT);
      const from = Date.now();
      await quit(app);
      const quitMs = Date.now() - from;
      const answer = await assistant.do('find_tasks', { includeDone: true });
      const has = (await call(token, 'find_tasks', { query: title })).total === 1;
      appendFileSync(
        OUT,
        `${JSON.stringify({ wait: WAIT, lane, i, has, saysNewer: !!answer.hasNewerChanges, quitMs })}\n`,
      );
      ({ app, page } = await launch(dir));
    }
    await quit(app);
  });
