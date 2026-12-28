import { appendFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Assistant, open, shut } from './assistant';
import { Device } from './device';

/**
 * Somebody changes something and closes the app two seconds later. Does the next answer have it?
 * If not, does it at least say that there is something newer? HIDE=1: the page is only hidden and
 * then killed, as a phone does it.
 */
const TRIES = Number(process.env.TRIES ?? 25);
const WAIT = Number(process.env.WAIT ?? 2000);
const OUT = process.env.OUT ?? '.tmp/connector/fresh.jsonl';

for (let lane = 0; lane < Number(process.env.LANES ?? 2); lane++)
  test(`closed after ${WAIT} ms, lane ${lane}`, async ({ browser }) => {
    test.setTimeout(900_000);
    const user = await createTestUser(`fresh-${Date.now()}-${lane}`);
    const d = await Device.create(browser, 'phone', user);
    const { results } = await d.do('create_tasks', {
      tasks: [{ title: 'one' }, { title: 'two' }],
    });
    const assistant = await Assistant.add(d);
    for (let i = 0; i < TRIES; i++) {
      // The test helpers hold these back; a person's app doesn't.
      await d.page.evaluate(() => {
        const w = window as any;
        w.__SP_E2E_BLOCK_IMMEDIATE_UPLOAD = false;
        w.__SP_E2E_BLOCK_WS_DOWNLOAD = false;
        w.__SP_E2E_BLOCK_AUTO_SYNC = false;
      });
      await d.page.waitForTimeout(1500);
      const title = `t${lane}-${i}`;
      const from = Date.now();
      await d.page.evaluate(
        ([id, t]) => (window as any).sp.get('TaskService').update(id, { title: t }),
        [results[i % 2].id, title],
      );
      await d.page.waitForTimeout(Math.max(0, WAIT - (Date.now() - from)));
      await shut(d);
      const answer = await assistant.do('find_tasks', { includeDone: true });
      const has = (await assistant.do('find_tasks', { query: title })).total === 1;
      appendFileSync(
        OUT,
        `${JSON.stringify({ wait: WAIT, lane, i, has, saysNewer: !!answer.hasNewerChanges })}\n`,
      );
      await open(d);
    }
    await d.close().catch(() => undefined);
  });
