import { test } from '@playwright/test';
import { createTestUser } from '../../../e2e/utils/supersync-helpers';
import { Device } from '../../mcp-on-log/e2e/device';
import { newAssistant } from './assistant';

/** What do the two seconds after a sync protect? The same requests with the wait and without it. */
const day = (): string =>
  new Date().toLocaleDateString('sv', { timeZone: 'Europe/Berlin' });

for (const isWaiting of [true, false])
  test(`requests about Today right after a sync, ${isWaiting ? 'with' : 'without'} the wait`, async ({
    browser,
  }) => {
    const user = await createTestUser(`pause-${Date.now()}-${isWaiting}`);
    const phone = await Device.create(browser, 'phone', user);
    const add = async (...tasks: any[]): Promise<string[]> =>
      (await phone.do('create_tasks', { tasks })).results.map((t: any) => t.id);
    const [p1, p2, other] = await add(
      { title: 'parent in Today', dueDay: day() },
      { title: 'parent' },
      { title: 'other', dueDay: day() },
    );
    const [s1] = await add({ title: 'sub 1', parentId: p1 });
    const [s2] = await add({ title: 'sub 2 in Today', parentId: p2, dueDay: day() });
    const assistant = await newAssistant(phone);
    await phone.sync();
    await phone.page.waitForTimeout(3000);
    await phone.page.evaluate((keeps) => {
      const get = (window as any).sp.get;
      const s = get('AgentMailboxService');
      const h = get('HydrationStateService');
      const real = s._syncNow.bind(s);
      s._syncNow = async () => {
        await real();
        h.startPostSyncCooldown();
      };
      if (!keeps) s._hydration = { isInSyncWindow: () => h.isApplyingRemoteOps() };
    }, isWaiting);
    const names: Record<string, string> = {
      [p1]: 'p1',
      [p2]: 'p2',
      [s1]: 's1',
      [s2]: 's2',
      [other]: 'other',
    };
    const look = async (what: string): Promise<void> => {
      await phone.page.waitForTimeout(3500);
      const s = await phone.state();
      const list = s.tag.entities.TODAY.taskIds.map(
        (x: string) => names[x] ?? s.task.entities[x]?.title ?? x,
      );
      console.log(
        `PAUSE ${isWaiting ? 'with   ' : 'without'} ${what}: ${list.join(', ')}`,
      );
    };
    await look('before');
    await assistant.do('edit_tasks', { tasks: [{ id: s1, dueDay: day() }] });
    await look('a subtask whose parent is in Today');
    await assistant.do('edit_tasks', { tasks: [{ id: p2, dueDay: day() }] });
    await look('a parent whose subtask is in Today');
    await assistant.do('create_tasks', {
      tasks: [
        { title: 'new', dueDay: day() },
        { title: 'deadline', deadlineDay: day() },
      ],
    });
    await look('new ones');
    await assistant.do('edit_tasks', { tasks: [{ id: other, dueDay: null }] });
    await look('one taken out');
    await phone.close();
  });
