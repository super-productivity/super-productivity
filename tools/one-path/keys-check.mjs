// Tries every key that a server of the trial ever had open on every locked text in the database.
//   node tools/one-path/keys-check.mjs [<part of the test accounts' addresses>]
// PLANT=1 puts the salt and key of a closed text among them, and it has to turn red.
import { execFileSync } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const DIR = `${homedir()}/.super-productivity-one-path`;
const SECRET = /geheim-4711/;
const open = (blob, key) => {
  try {
    const d = createDecipheriv('aes-256-gcm', key, blob.subarray(16, 28));
    d.setAuthTag(blob.subarray(-16));
    return Buffer.concat([d.update(blob.subarray(28, -16)), d.final()]).toString();
  } catch {
    return undefined;
  }
};

if (!isMainThread) {
  const { texts, keys } = workerData;
  const found = {};
  for (const [who, kind, payload] of texts) {
    const blob = Buffer.from(payload, 'base64');
    for (const key of keys) {
      const text = open(blob, Buffer.from(key, 'base64'));
      const what =
        text === undefined ? null : SECRET.test(text) ? 'WITH A LOGIN' : 'opened';
      if (!what) continue;
      const name = `${who}|${kind}|${what}`;
      found[name] = (found[name] ?? 0) + 1;
      break;
    }
  }
  parentPort.postMessage(found);
} else {
  const sql = (q) =>
    execFileSync(new URL('server.sh', import.meta.url).pathname, ['sql', q], {
      maxBuffer: 2 ** 31 - 1,
    }).toString();
  const like = (process.argv[2] ?? '').replace(/[^\w-]/g, '');
  const rows = sql(
    `select case when exists (select 1 from operations m where m.user_id = o.user_id and m.client_id = o.client_id and left(m.payload #>> '{}', 5) = 'U1BjM') then 'up to date' when o.client_id like 'M\\_%' then 'assistant' else 'older version' end, o.entity_type || ' ' || o.op_type, o.payload #>> '{}'
     from operations o join users u on u.id = o.user_id
     where o.is_payload_encrypted and u.email like '%${like}%'`,
  )
    .split('\n')
    .filter(Boolean)
    .map((r) => r.split('|'));
  const snapshots = sql(
    'select count(*) from user_sync_state where snapshot_data is not null',
  );
  const keys = [
    ...new Set(
      readFileSync(`${DIR}/keys-handed-over`, 'utf8')
        .trim()
        .split('\n')
        .map((l) => l.split(' ')[1]),
    ),
  ];
  if (process.env.PLANT) keys.push(process.env.PLANT);
  const n = 4;
  const all = await Promise.all(
    Array.from(
      { length: n },
      (_, i) =>
        new Promise((ok, no) =>
          new Worker(new URL(import.meta.url), {
            workerData: { keys, texts: rows.filter((_r, k) => k % n === i) },
          })
            .on('message', ok)
            .on('error', no),
        ),
    ),
  );
  const count = {};
  for (const part of all)
    for (const [k, v] of Object.entries(part)) count[k] = (count[k] ?? 0) + v;
  const total = {};
  for (const [who, kind] of rows)
    total[`${who}|${kind}`] = (total[`${who}|${kind}`] ?? 0) + 1;
  console.log(
    `${keys.length} keys, ${rows.length} texts, ${snapshots.trim()} snapshots of the server`,
  );
  let isWrong = false;
  for (const [name, sum] of Object.entries(total).sort()) {
    const [plain, login] = ['opened', 'WITH A LOGIN'].map(
      (w) => count[`${name}|${w}`] ?? 0,
    );
    // Nothing of these kinds may ever open. A setting may, if it is one of the open ones.
    const isClosed =
      /IMPORT|REPAIR|ISSUE_PROVIDER (CRT|UPD)|PLUGIN|METRIC|COUNTER|BOARD|MENU|SECTION|TIME_TR/.test(
        name,
      );
    const isBad =
      (login > 0 && !name.startsWith('older')) ||
      (isClosed && plain > 0 && !name.startsWith('older'));
    isWrong ||= isBad;
    console.log(
      [name.replace('|', ','), sum, plain + login, login, isBad ? 'WRONG' : ''].join(','),
    );
  }
  process.exitCode = isWrong ? 1 : 0;
}
