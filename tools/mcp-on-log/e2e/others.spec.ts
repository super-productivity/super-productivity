import { Browser, expect, Page, test } from '@playwright/test';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  markTaskDone,
  SimulatedE2EClient,
  TestUser,
} from '../../../e2e/utils/supersync-helpers';
import { Assistant, Device, State } from './device';
import { differences, factsOf } from './facts';

/** The assistant beside released versions of the app, and when the password is changed. */

const user = (): Promise<TestUser> =>
  createTestUser(`mcp-other-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);

/** A release has no way in for tests, so read what it has saved and what came after that. */
const savedState = (
  page: Page,
): Promise<{ state: State; isComplete: boolean; pending: number }> =>
  page.evaluate(async () => {
    const wait = <T>(r: IDBRequest<T>): Promise<T> =>
      new Promise((ok, no) => {
        r.onsuccess = () => ok(r.result);
        r.onerror = () => no(r.error);
      });
    const db = await wait(indexedDB.open('SUP_OPS'));
    const all = (name: string): Promise<any[]> =>
      wait(db.transaction(name, 'readonly').objectStore(name).getAll());
    const [cache] = (await all('state_cache')).filter((c) => c.state);
    const ops = await all('ops');
    const [young] = await all('archive_young');
    const [old] = await all('archive_old');
    db.close();
    return {
      state: { ...cache.state, archiveYoung: young?.data, archiveOld: old?.data },
      isComplete: ops.every((o) => o.seq <= cache.lastAppliedOpSeq),
      pending: ops.filter((o) => o.source === 'local' && !o.syncedAt && !o.rejectedAt)
        .length,
    };
  });

const compare = (all: [string, State][]): string[] => {
  const facts = all.map(([, s]) => factsOf(s));
  return all.slice(1).flatMap(([name], i) =>
    differences(facts[0], facts[i + 1])
      .filter((d) => !d.includes('.doneOn:'))
      .map((d) => `${name}: ${d}`),
  );
};

const finish = async (
  browser: Browser,
  account: TestUser,
  helper: Assistant,
  others: [string, () => Promise<State>][],
): Promise<string[]> => {
  const fresh = await Device.create(browser, 'fresh', account);
  try {
    await fresh.sync();
    return compare([
      ['fresh', await fresh.state()],
      ['assistant', await helper.state()],
      ...(await Promise.all(
        others.map(async ([n, f]): Promise<[string, State]> => [n, await f()]),
      )),
    ]);
  } finally {
    await fresh.close();
  }
};

for (const [version, port] of [
  ['v20.4.0', 4251],
  ['v19.1.0', 4252],
] as const)
  test(`the phone still runs ${version}`, async ({ browser }) => {
    const account = await user();
    const phone: SimulatedE2EClient = await createSimulatedClient(
      browser,
      `http://127.0.0.1:${port}`,
      'old',
      'x',
    );
    try {
      await phone.sync.setupSuperSync(getSuperSyncConfig(account));
      for (const t of ['one', 'two', 'three', 'four']) await phone.workView.addTask(t);
      await phone.sync.triggerSync();

      const helper = await Assistant.create(account);
      const { tasks } = await helper.do('find_tasks', {});
      const id = (title: string): string =>
        tasks.find((t: any) => t.title.includes(title)).id;
      const { id: project } = await helper.do('change_project', {
        title: 'From the assistant',
      });
      const { id: tag } = await helper.do('change_tag', { title: 'tagged' });
      const { results } = await helper.do('create_tasks', {
        tasks: Array.from({ length: 100 }, (_, i) => ({
          title: `h${i}`,
          projectId: project,
        })),
      });
      const ids: string[] = results.map((t: any) => t.id);
      await helper.do('create_tasks', { tasks: [{ title: 'sub', parentId: ids[0] }] });
      await helper.do('edit_tasks', {
        tasks: [
          { id: id('one'), notes: 'written by the assistant', tagIds: [tag] },
          {
            id: ids[1],
            dueDay: null,
            projectId: 'INBOX_PROJECT',
            deadlineDay: '2030-01-01',
          },
          { id: ids[2], priority: 'high', timeEstimate: 60_000 },
        ],
      });
      await helper.do('track_time', { id: id('three'), duration: 600_000 });
      await helper.do('notes', { content: 'a note', projectId: project });
      await helper.do('archive_tasks', { ids: ids.slice(50) });
      await helper.do('restore_tasks', { ids: ids.slice(95) });
      await helper.do('delete_tasks', { ids: ids.slice(40, 50) });
      await helper.do('repeating_tasks', {
        settings: { taskId: ids[3], quickSetting: 'DAILY' },
      });
      await phone.sync.triggerSync();

      await phone.context.setOffline(true);
      await markTaskDone(phone, 'two');
      await helper.do('edit_tasks', {
        tasks: [
          { id: id('two'), notes: 'at the same time' },
          { id: id('four'), title: 'four' },
        ],
      });
      await phone.context.setOffline(false);
      await phone.sync.triggerSync();
      await phone.sync.triggerSync();
      await phone.page.waitForTimeout(1500);
      // It saves its state when it starts, if enough has come in since the last time.
      await helper.do('create_tasks', {
        tasks: Array.from({ length: 40 }, (_, i) => ({ title: `last${i}` })),
      });
      await phone.sync.triggerSync();
      await phone.page.reload();
      await phone.page.waitForTimeout(6000);
      const saved = await savedState(phone.page);
      console.log(version, { isComplete: saved.isComplete, pending: saved.pending });
      const differ = await finish(browser, account, helper, [
        ['old', async () => saved.state],
      ]);
      expect([saved.pending, saved.isComplete]).toEqual([0, true]);
      const [two] = (await helper.do('get_tasks', { ids: [id('two')] })).results;
      expect([two.isDone, two.notes]).toEqual([true, 'at the same time']);
      expect(differ).toEqual([]);
    } finally {
      await closeClient(phone);
    }
  });

test('the password is changed in the app', async ({ browser }) => {
  const account = await user();
  const phone = await Device.create(browser, 'phone', account);
  try {
    await phone.do('create_tasks', { tasks: [{ title: 'before' }] });
    await phone.sync();
    const helper = await Assistant.create(account);
    await helper.do('create_tasks', { tasks: [{ title: 'by the assistant' }] });
    await phone.sync();
    await phone.client.sync.changeEncryptionPassword('a new password 1');
    const said = await helper.do('create_tasks', { tasks: [{ title: 'too late' }] }).then(
      () => '',
      (e: Error) => e.message,
    );
    expect(said).toContain('password was changed');
    const again = await Assistant.create(account, 'a new password 1');
    await again.do('create_tasks', { tasks: [{ title: 'after' }] });
    await phone.sync();
    const titles = Object.values<any>((await phone.state()).task.entities).map(
      (t) => t.title,
    );
    expect(titles.sort()).toEqual(['after', 'before', 'by the assistant']);
    expect(
      compare([
        ['phone', await phone.state()],
        ['assistant', await again.state()],
      ]),
    ).toEqual([]);
  } finally {
    await phone.close();
  }
});
