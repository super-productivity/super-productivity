// Shows with the app's own encryption that one password with two salts keeps logins closed, with a
// released version as the other device. node tools/one-path/two-salts.mjs <folder with v20.4.0's packages>
import { build } from 'esbuild';
import { createDecipheriv, createCipheriv, randomBytes } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '../..');
const load = async (folder, name) => {
  const outfile = path.join(root, '.tmp/one-path', `sync-core-${name}.mjs`);
  await build({
    entryPoints: [path.join(folder, 'packages/sync-core/src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    nodePaths: [path.join(root, 'node_modules')],
    logLevel: 'error',
  });
  return import(`${pathToFileURL(outfile)}?${Date.now()}`);
};
const now = await load(root, 'now');
const old = await load(process.argv[2], 'v20.4.0');

const password = 'invented password';
const task = JSON.stringify({
  actionPayload: { task: { id: 't', title: 'Water plants' } },
});
const login = JSON.stringify({
  actionPayload: { issueProvider: { password: 'geheim' } },
});
const open = (text, key) => {
  const b = Buffer.from(text, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(16, 28));
  d.setAuthTag(b.subarray(-16));
  try {
    return Buffer.concat([d.update(b.subarray(28, -16)), d.final()]).toString();
  } catch {
    return null;
  }
};
const lock = (text, salt, key) => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([salt, iv, c.update(text), c.final(), c.getAuthTag()]).toString(
    'base64',
  );
};
let isWrong = false;
const check = (what, isRight) => {
  isWrong ||= !isRight;
  console.log(`${isRight ? 'yes' : 'NO '}  ${what}`);
};

const salt = now.newTaskSalt();
// PLANT=1: tasks and logins with the same salt, so that this check has to fail.
const [lockedTask] = await now.encryptBatch([task], password, salt);
const [lockedLogin] = await now.encryptBatch(
  [login],
  password,
  process.env.PLANT ? salt : undefined,
);
const key = Buffer.from(await now.deriveKeyForSalt(password, salt), 'base64');
check(
  'the finished key opens a task of the current version',
  open(lockedTask, key) === task,
);
check('it does not open a login', open(lockedLogin, key) === null);
check(
  'v20.4.0 reads both, one by one',
  (await old.decrypt(lockedTask, password)) === task &&
    (await old.decrypt(lockedLogin, password)) === login,
);
check(
  'v20.4.0 reads both in one batch',
  JSON.stringify(await old.decryptBatch([lockedTask, lockedLogin], password)) ===
    JSON.stringify([task, login]),
);
const byServer = lock(task, Buffer.from(salt, 'base64'), key);
check(
  'v20.4.0 reads what the server has locked',
  (await old.decrypt(byServer, password)) === task,
);
check('the current version, too', (await now.decrypt(byServer, password)) === task);

check(
  'a login has the marked salt, a task and v20.4.0 do not',
  now.isOwnSalt(now.saltOfCiphertext(lockedLogin)) &&
    !now.isOwnSalt(now.saltOfCiphertext(lockedTask)),
);
const [oldTask, oldLogin] = await old.encryptBatch([task, login], password);
const oldSalt = now.saltOfCiphertext(oldTask);
check('the salt of v20.4.0 has no mark', !now.isOwnSalt(oldSalt));
check(
  'the current version reads v20.4.0',
  JSON.stringify(await now.decryptBatch([oldTask, oldLogin], password)) ===
    JSON.stringify([task, login]),
);
check('the task key does not open what v20.4.0 wrote', open(oldTask, key) === null);
const oldKey = Buffer.from(await now.deriveKeyForSalt(password, oldSalt), 'base64');
check(
  'the key that the current version makes for it does',
  open(oldTask, oldKey) === task,
);
check(
  'THE GAP: that key also opens a login which v20.4.0 wrote in the same run',
  open(oldLogin, oldKey) === login,
);
old.clearSessionKeyCache();
const [afterRestart] = await old.encryptBatch([login], password);
check('after a restart of v20.4.0 it does not', open(afterRestart, oldKey) === null);

const newSalt = now.newTaskSalt();
const [later] = await now.encryptBatch([task], password, newSalt);
check(
  'after cutting off (a new salt) the old key opens nothing newer',
  open(later, key) === null,
);
const secret = now.newLinkSecret();
const handed = await now.lockForLink(secret, 'link', 'key', key.toString('base64'));
check(
  'a handed key opens with the secret of the connection',
  (await now.unlockForLink(secret, 'link', 'key', handed)) === key.toString('base64'),
);
check(
  'and not as something else, or for another connection',
  (
    await Promise.allSettled([
      now.unlockForLink(secret, 'link', 'start', handed),
      now.unlockForLink(secret, 'other', 'key', handed),
      now.unlockForLink(now.newLinkSecret(), 'link', 'key', handed),
    ])
  ).every((r) => r.status === 'rejected'),
);
process.exitCode = isWrong ? 1 : 0;
