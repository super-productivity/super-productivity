// The new server side, complete: one table, one request, real Postgres. Contents are opaque bytes.
import http from 'node:http';
import pg from 'pg';
pg.types.setTypeParser(20, Number);
const pool = new pg.Pool({
  host: process.env.PGSOCK,
  port: 54329,
  user: 'bench',
  database: 'postgres',
  max: 20,
});
pool.on('error', () => undefined);
pool.on('connect', (c) => c.on('error', () => undefined));

const syncRequest = async (user, { since, life, ids, bases, blobs }) => {
  const c = await pool.connect();
  let isBroken = false;
  try {
    await c.query('BEGIN');
    // One account at a time; other accounts do not wait.
    const acc = (
      await c.query({
        name: 'acc',
        text: 'SELECT head, life FROM account WHERE user_id = $1 FOR UPDATE',
        values: [user],
      })
    ).rows[0];
    const from = life === acc.life ? since : 0;
    let { head } = acc;
    let landed = null;
    if (ids.length && life === acc.life) {
      const now = new Map(
        (
          await c.query({
            name: 'cur',
            text: 'SELECT id, version FROM entry WHERE user_id = $1 AND id = ANY($2)',
            values: [user, ids],
          })
        ).rows.map((r) => [r.id, r.version]),
      );
      if (process.env.NOCHECK || ids.every((id, i) => (now.get(id) ?? 0) === bases[i])) {
        landed = ids.map(() => ++head);
        await c.query({
          name: 'put',
          text: `INSERT INTO entry (user_id, id, version, blob) SELECT $1, * FROM unnest($2::text[], $3::bigint[], $4::bytea[])
          ON CONFLICT (user_id, id) DO UPDATE SET version = EXCLUDED.version, blob = EXCLUDED.blob`,
          values: [user, ids, landed, blobs.map((b) => Buffer.from(b, 'base64'))],
        });
        await c.query({
          name: 'head',
          text: 'UPDATE account SET head = $2 WHERE user_id = $1',
          values: [user, head],
        });
      }
    }
    const news = (
      await c.query({
        name: 'news',
        text: 'SELECT id, version, blob FROM entry WHERE user_id = $1 AND version > $2 AND version <= $3 ORDER BY version LIMIT 501',
        values: [user, from, acc.head],
      })
    ).rows;
    await c.query('COMMIT');
    const more = news.length > 500;
    if (more) news.length = 500;
    return {
      life: acc.life,
      landed,
      more,
      cursor: more ? news[499].version : head,
      news: news.map((r) => [r.id, r.version, r.blob.toString('base64')]),
    };
  } catch (e) {
    isBroken = true;
    throw e;
  } finally {
    c.release(isBroken);
  }
};
http
  .createServer((q, s) => {
    const parts = [];
    q.on('data', (d) => parts.push(d));
    q.on('end', async () => {
      try {
        const out = await syncRequest(
          Number(q.url.slice(1)),
          JSON.parse(Buffer.concat(parts)),
        );
        s.end(JSON.stringify(out));
      } catch (e) {
        s.statusCode = 500;
        s.end(String(e.message));
      }
    });
  })
  .listen(54330, '127.0.0.1', () => console.log('listening'));
