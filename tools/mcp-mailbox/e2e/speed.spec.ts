/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { readFileSync } from 'node:fs';
import { test } from '@playwright/test';
import { Device } from '../../mcp-on-log/e2e/device';
import { newAssistant } from './assistant';

/** How long a change takes while a real app is open. ACCOUNTS: token files made by fill.cjs. */
const at = (list: number[], p: number): number =>
  Math.round(
    [...list].sort((a, b) => a - b)[
      Math.min(list.length - 1, Math.floor((list.length * p) / 100))
    ],
  );

for (const file of (process.env.ACCOUNTS ?? '').split(',').filter(Boolean))
  test(`speed ${file}`, async ({ browser }) => {
    const token = readFileSync(file, 'utf8').trim();
    const phone = await Device.create(browser, 'phone', {
      token,
      email: 'x',
      userId: 0,
    } as any);
    const say = (row: object): void => console.log(`SPEED ${JSON.stringify(row)}`);
    const times = (): Promise<any> =>
      phone.page.evaluate(() => (window as any).sp.get('AgentMailboxService').times);
    const from = Date.now();
    const assistant = await newAssistant(phone);
    say({ file, connectAndFirstCopy: Date.now() - from, ...(await times()) });
    const { tasks } = await assistant.do('find_tasks', { limit: 1000 });
    const ids = tasks.filter((t: any) => !t.parentId).map((t: any) => t.id);
    const TOOLS: Record<string, (i: number) => Promise<any>> = {
      add1: (i) => assistant.do('create_tasks', { tasks: [{ title: `n${i}` }] }),
      change20: (i) =>
        assistant.do('edit_tasks', {
          tasks: ids.slice(0, 20).map((id: string) => ({ id, title: `c${i}` })),
        }),
      change100: (i) =>
        assistant.do('edit_tasks', {
          tasks: ids.slice(0, 100).map((id: string) => ({ id, title: `d${i}` })),
        }),
      archive5: (i) =>
        assistant.do('archive_tasks', { ids: ids.slice(200 + i * 5, 205 + i * 5) }),
      time: (i) => assistant.do('track_time', { id: ids[150 + i], duration: 60_000 }),
      read: () => assistant.do('find_tasks', { limit: 1000 }),
    };
    const only = process.env.ONLY?.split(',');
    for (const [name, run] of Object.entries(TOOLS)) {
      if (only && !only.includes(name)) continue;
      const ms: number[] = [];
      const answers: string[] = [];
      for (let i = 0; i < 11; i++) {
        const start = performance.now();
        answers.push((await run(i)).status ?? 'read');
        ms.push(performance.now() - start);
        // The sync server takes only so many uploads a minute.
        await phone.page.waitForTimeout(name === 'read' ? 100 : 2000);
      }
      const last = Object.fromEntries(
        Object.entries(await times()).map(([k, v]) => [k, Math.round(v as number)]),
      );
      say({
        what: name,
        p50: at(ms, 50),
        p95: at(ms, 95),
        answers: [...new Set(answers)],
        last,
      });
    }
    await phone.close();
  });
