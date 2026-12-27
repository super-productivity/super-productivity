import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device } from '../../mcp-on-log/e2e/device';
import { ProgramAssistant } from './assistant';

/** Cutting off while the server refuses, or never answers, `claim`. Prints, asserts nothing. */
test('cut off against a server that does not hand out the mailbox', async ({
  browser,
}) => {
  const user = await createTestUser(`atk2-${Date.now()}`);
  const phone = await Device.create(browser, 'phone', user);
  await phone.do('create_tasks', { tasks: [{ title: 'a' }] });
  const one = await ProgramAssistant.add(phone, 'one');
  const cut = (ms: number): Promise<any> =>
    phone.page.evaluate(async (limit) => {
      const s = (window as any).sp.get('AgentMailboxService');
      const end = await Promise.race([
        s.cutOff(s._key().assistants[0].id).then(
          () => 'cut',
          (e: Error) => e.message,
        ),
        new Promise((r) => setTimeout(() => r('no end'), limit)),
      ]);
      return [end, s._key().assistants.map((x: any) => x.name)];
    }, ms);
  await phone.page.route('**/app/claim', (r) => r.fulfill({ status: 500 }));
  console.log(`\n@@ claim fails: ${JSON.stringify(await cut(20_000))}`);
  await phone.page.unroute('**/app/claim');
  await phone.page.route('**/app/claim', () => undefined);
  console.log(`\n@@ claim never answers: ${JSON.stringify(await cut(20_000))}`);
  console.log(
    `\n@@ one still reads: ${JSON.stringify((await one.do('find_tasks', {})).total)}`,
  );
  await phone.close();
});
