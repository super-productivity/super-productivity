import { appendFileSync, readFileSync } from 'node:fs';
import { createDecipheriv } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { Browser, expect, test } from '@playwright/test';
import { createTestUser, TestUser } from '../../../e2e/utils/supersync-helpers';
import { Assistant, open, shut, untilDone } from './assistant';
import { Device } from './device';

/**
 * What happens around the keys: a login is changed, all data is replaced, the password is changed,
 * an assistant is cut off. OLD=1 plays the same with v20.4.0 on the phone (needs .tmp/web-v20.4.0).
 */
const OUT = process.env.OUT ?? '.tmp/one-path/changes.jsonl';
/** OLD=1: v20.4.0. OLD=master: the unchanged master, which keeps its key over a restart. */
const IS_MASTER = process.env.OLD === 'master';
const OLD = `http://127.0.0.1:${IS_MASTER ? 4263 : 4261}`;
const OLD_NAME = IS_MASTER ? 'master' : 'v20.4.0';
const LEDGER = `${homedir()}/.super-productivity-one-path/keys-handed-over`;

const say = (row: object): void => {
  console.log('RESULT', JSON.stringify(row));
  appendFileSync(OUT, `${JSON.stringify(row)}\n`);
};
interface Text {
  seq: number;
  kind: string;
  salt: string;
  /** With a key that the server ever had. */
  opened?: string;
}
/** Every text of the account, and what the keys of this server open of it. */
const textsOf = (user: TestUser): Text[] => {
  const keys = new Map(
    readFileSync(LEDGER, 'utf8')
      .trim()
      .split('\n')
      .map((l) => l.split(' ') as [string, string])
      .map(([salt, key]) => [`${salt} ${key}`, key]),
  );
  return execFileSync('tools/one-path/server.sh', [
    'sql',
    `select server_seq, o.entity_type || ' ' || o.op_type, o.payload #>> '{}' from operations o
     join users u on u.id = o.user_id where u.email = '${user.email}' order by 1`,
  ])
    .toString()
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((r) => {
      const [seq, kind, payload] = r.split('|');
      const blob = Buffer.from(payload, 'base64');
      let opened: string | undefined;
      for (const key of keys.values())
        try {
          const d = createDecipheriv(
            'aes-256-gcm',
            Buffer.from(key, 'base64'),
            blob.subarray(16, 28),
          );
          d.setAuthTag(blob.subarray(-16));
          opened = Buffer.concat([
            d.update(blob.subarray(28, -16)),
            d.final(),
          ]).toString();
          break;
        } catch {
          // Another key.
        }
      return { seq: +seq, kind, salt: blob.subarray(0, 16).toString('base64'), opened };
    });
};
const loginsIn = (texts: Text[]): string[] =>
  texts.filter((t) => t.opened?.includes('geheim-4711')).map((t) => t.kind);

const start = async (
  browser: Browser,
  name: string,
  phoneApp?: string,
): Promise<{ user: TestUser; phone: Device; computer: Device; assistant: Assistant }> => {
  const user = await createTestUser(`changes-${name}-${Date.now()}`);
  const computer = await Device.create(browser, 'computer', user);
  await computer.do('create_tasks', { tasks: [{ title: 'one' }, { title: 'two' }] });
  await computer.do('put_logins', { n: 0 });
  await computer.sync();
  const phone = await Device.create(browser, 'phone', user, phoneApp);
  const assistant = await Assistant.add(computer);
  await untilDone([computer, phone]);
  return { user, phone, computer, assistant };
};
const titles = async (a: Assistant): Promise<string> =>
  a
    .do('find_tasks', { includeDone: true })
    .then((x) =>
      [
        ...x.tasks.map((t: any) => t.title).sort(),
        ...(x.hasNewerChanges ? ['(lacks something)'] : []),
      ].join(),
    )
    .catch((e: Error) => `refused: ${e.message.slice(0, 40)}`);
const add = (d: Device, title: string): Promise<any> =>
  d.do('create_tasks', { tasks: [{ title }] });
const settled = async (d: Device): Promise<void> => {
  await untilDone([d]);
  await d.page.waitForTimeout(1500);
};

const replaceBy: Record<string, (d: Device) => Promise<void>> = {
  import: (d) =>
    d.page.evaluate(async () => {
      const { sp } = window as any;
      const data = await sp.get('StateSnapshotService').getStateSnapshotAsync();
      await sp
        .get('BackupService')
        .importCompleteBackup(JSON.parse(JSON.stringify(data)), true, true);
    }),
  repair: (d) =>
    d.page.evaluate(async () => {
      const { sp } = window as any;
      const data = await sp.get('StateSnapshotService').getStateSnapshotAsync();
      const id = await sp.get('ClientIdService').loadClientId();
      await sp.get('RepairOperationService').createRepairOperation(
        data,
        {
          entityStateFixed: 1,
          orphanedEntitiesRestored: 0,
          invalidReferencesRemoved: 0,
          relationshipsFixed: 0,
          structureRepaired: 0,
          typeErrorsFixed: 0,
        },
        id,
      );
    }),
  password: (d) =>
    d.page.evaluate(() =>
      (window as any).sp
        .get('EncryptionPasswordChangeService')
        .changePassword('another one'),
    ),
};

for (const kind of Object.keys(replaceBy))
  for (const phoneApp of process.env.OLD ? [OLD] : [undefined]) {
    const who = phoneApp ? OLD_NAME : 'up to date';
    test(`all data replaced by ${kind}, ${who}`, async ({ browser }) => {
      const { user, phone, computer, assistant } = await start(browser, kind, phoneApp);
      if (phoneApp) {
        // The worst case: the key for this start of the phone is with the server already.
        await add(phone, 'x');
        await phone.sync();
        await settled(computer);
        await titles(assistant);
      }
      await shut(computer);
      await phone.page.waitForTimeout(500);
      const seq = textsOf(user).at(-1)!.seq;
      await replaceBy[kind](phone);
      // The app asks whether the import may replace what is on the server.
      const answer = async (): Promise<void> => {
        if (kind !== 'import') return;
        const dialog = phone.page.locator('mat-dialog-container');
        const old = dialog.locator('button:has-text("Use My Data")');
        const mine = dialog.locator('mat-radio-button', {
          hasText: 'Replace my account',
        });
        await old.or(mine).first().waitFor({ timeout: 30_000 });
        if (await old.isVisible()) return old.click();
        await mine.locator('input').click();
        await dialog.locator('button').last().click();
      };
      await Promise.all([untilDone([phone]), answer()]);

      const atOnce = await titles(assistant);
      await phone.page.waitForTimeout(2500);
      const later = await titles(assistant);
      await add(phone, 'three');
      await settled(phone);
      const afterMore = await titles(assistant);
      let withComputer = '';
      if (kind !== 'password') {
        await open(computer);
        await settled(computer);
        withComputer = await titles(assistant);
        await assistant.do('create_tasks', { tasks: [{ title: 'four' }] });
        await untilDone([computer, phone]);
      }
      const texts = textsOf(user).filter((t) => t.seq > seq);
      const state = kind === 'password' ? phone : computer;
      say({
        what: kind,
        phone: who,
        atOnce,
        later,
        afterMore,
        withComputer,
        onDevice: Object.values<any>((await state.state()).task.entities)
          .map((t) => t.title)
          .sort()
          .join(),
        loginsOpened: loginsIn(texts),
        fullTexts: texts
          .filter((t) => /ALL|IMPORT|REPAIR/.test(t.kind))
          .map((t) => t.kind),
      });
      if (!phoneApp) {
        expect(loginsIn(texts)).toEqual([]);
        expect(afterMore).toBe('one,three,two');
      }
      for (const d of [phone, computer]) await d.close().catch(() => undefined);
    });
  }

test('an assistant is cut off, while another device is away', async ({ browser }) => {
  const { user, phone, computer, assistant } = await start(browser, 'cut');
  const other = await Assistant.add(computer);
  await untilDone([computer, phone]);
  await add(phone, 'before');
  await untilDone([phone, computer]);
  expect(await titles(assistant)).toBe('before,one,two');
  expect(await titles(other)).toBe('before,one,two');
  const old = new Set(textsOf(user).map((t) => t.salt));

  // The phone is away, and changes something without knowing.
  await phone.offline(true);
  await add(phone, 'away');
  const link = /sp_mcp_([^.]+)/.exec(assistant.token)![1];
  await computer.page.evaluate(
    (id) => (window as any).sp.get('AssistantLinkService').disconnect(id),
    link,
  );
  await add(computer, 'after');
  await settled(computer);
  const from = textsOf(user).at(-1)!.seq;
  // As a person's app does it: by itself, not with a click on sync.
  await phone.page.evaluate(() => {
    const w = window as any;
    w.__SP_E2E_BLOCK_IMMEDIATE_UPLOAD = false;
    w.__SP_E2E_BLOCK_WS_DOWNLOAD = false;
    w.__SP_E2E_BLOCK_AUTO_SYNC = false;
  });
  await phone.offline(false);
  await add(phone, 'just back');
  await phone.page.waitForTimeout(4000);
  await settled(phone);
  await untilDone([computer, phone]);
  const written = textsOf(user);
  const late = written.filter((t) => t.seq > from && /TASK/.test(t.kind));
  say({
    what: 'cut off',
    cutOff: await titles(assistant),
    other: await titles(other),
    textsByAwayDevice: late.length,
    withAnOldSalt: late.filter((t) => old.has(t.salt)).length,
  });
  expect(await titles(assistant)).toContain('401');
  expect(await titles(other)).toBe('after,away,before,just back,one,two');
  expect(late.length).toBeGreaterThan(1);
  expect(late.filter((t) => old.has(t.salt))).toEqual([]);
  for (const d of [phone, computer]) await d.close().catch(() => undefined);
});

test(`a login on a phone with ${OLD_NAME}`, async ({ browser }) => {
  test.skip(!process.env.OLD, 'needs v20.4.0');
  const { user, phone, computer, assistant } = await start(browser, 'old', OLD);
  await add(phone, 'by the old one');
  await phone.sync();
  const alone = await titles(assistant);
  await settled(computer);
  const helped = await titles(assistant);
  await add(phone, 'second');
  await phone.sync();
  await shut(computer);
  const secondAlone = await titles(assistant);
  // The key for this start is there. Now a login gets changed in the same start.
  await phone.do('put_logins', { n: 5 });
  await phone.sync();
  await titles(assistant);
  const sameStart = loginsIn(textsOf(user));
  await open(computer);
  await settled(computer);
  await add(phone, 'third');
  await phone.sync();
  const afterDrop = await titles(assistant);
  await settled(computer);
  const afterComputer = await titles(assistant);
  // Another start: another key.
  await shut(phone);
  await open(phone);
  await phone.do('put_logins', { n: 6 });
  await add(phone, 'fourth');
  await phone.sync();
  await settled(computer);
  const afterRestart = await titles(assistant);
  say({
    what: `login on ${OLD_NAME}`,
    alone,
    helped,
    secondAlone,
    sameStart,
    afterDrop,
    afterComputer,
    afterRestart,
    loginsOpened: loginsIn(textsOf(user)),
  });
  for (const d of [phone, computer]) await d.close().catch(() => undefined);
});

test(`three ordinary runs of a phone with ${OLD_NAME}`, async ({ browser }) => {
  test.skip(!process.env.OLD, 'needs an older version');
  const { phone, computer, assistant } = await start(browser, 'ordinary', OLD);
  const { results } = await phone.do('create_tasks', { tasks: [{ title: 'work' }] });
  await phone.sync();
  await settled(computer);
  const link = /sp_mcp_([^.]+)/.exec(assistant.token)![1];
  const starts = (): number =>
    readFileSync(LEDGER.replace('keys-handed-over', 'starts'), 'utf8')
      .split('\n')
      .filter((l) => l.startsWith(link)).length;
  const seen = [starts()];
  for (let run = 0; run < 3; run++) {
    await shut(phone);
    await open(phone);
    await add(phone, `run ${run}`);
    if (run > 0) {
      // Track for a moment, as somebody does who works on a task.
      const track = (id: string | null): Promise<void> =>
        phone.page.evaluate(
          (x) => (window as any).sp.get('TaskService').setCurrentId(x),
          id,
        );
      await track(results[0].id);
      await phone.page.waitForTimeout(4000);
      await track(null);
      await phone.page.waitForTimeout(1500);
    }
    if (run === 2)
      await phone.page.evaluate(() =>
        (window as any).sp.get('MetricService').logFocusSession(60_000),
      );
    await phone.sync();
    await settled(computer);
    await phone.sync();
    seen.push(starts());
  }
  say({
    what: `ordinary runs of ${OLD_NAME}: a task; also tracked; also a focus session`,
    starts: seen,
    told: await titles(assistant),
  });
  for (const d of [phone, computer]) await d.close().catch(() => undefined);
});
