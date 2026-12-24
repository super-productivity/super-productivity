/*
 * Regression (providers-native): a transient WebDAV 404 must not reset the remote.
 *
 * A reverse proxy whose backend is down (e.g. Traefik, for up to a minute after a
 * restart) answers every request with a plain `404 page not found`. The provider
 * must not read that as "the remote file is gone" and let the next sync overwrite a
 * peer's data; it must treat it as a transient outage and retry. #12876; the probe
 * lives in webdav-api.ts `download()`. #12691/#12702 fixed the 200 + web-page form.
 *
 * Real: WebDAV provider (package class, web fetch path), FileBasedSyncAdapterService,
 * download/upload/migration/conflict services, op log, reducers (SyncFuzzHarness).
 * Fake: the HTTP server only. It behaves like a compliant WebDAV server (strong
 * ETags, If-Match, If-None-Match, 409 for a missing parent); while `outage` is on,
 * every request (the base PROPFIND included) gets the proxy's 404/503.
 */
import { NOOP_SYNC_LOGGER } from '@sp/sync-core';
import { Webdav, type WebdavPrivateCfg } from '@sp/sync-providers/webdav';
import { Log } from '../../../../core/log';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, Intent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const CFG: WebdavPrivateCfg = {
  baseUrl: 'https://cloud.example.com/dav/',
  userName: 'u',
  password: 'p',
  syncFolderPath: 'sp',
};

class FakeDav {
  readonly files = new Map<string, { body: string; etag: string }>();
  readonly dirs = new Set<string>(['/dav', '/dav/sp']);
  readonly requests: string[] = [];
  private _etag = 0;
  /** Returns the status to answer instead of the real one, or 0. */
  outage: (nr: number, method: string, path: string) => number = () => 0;
  private _nr = 0;

  resetCount(): void {
    this._nr = 0;
    this.requests.length = 0;
  }

  readonly fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const path = new URL(String(input)).pathname;
    const headers = new Headers(init?.headers);
    const nr = ++this._nr;
    const res = this._answer(nr, method, path, headers, init?.body as string);
    this.requests.push(`${nr}:${method} ${path.split('/').pop()} ${res.status}`);
    return res;
  };

  private _answer(
    nr: number,
    method: string,
    path: string,
    headers: Headers,
    body: string,
  ): Response {
    const outage = this.outage(nr, method, path);
    if (outage) {
      return new Response(
        outage === 404 ? '404 page not found\n' : 'Service Unavailable\n',
        {
          status: outage,
          headers: { ['content-type']: 'text/plain; charset=utf-8' },
        },
      );
    }
    const file = this.files.get(path);
    const parent = path.replace(/\/[^/]*$/, '');
    switch (method) {
      case 'GET':
        return file
          ? new Response(file.body, { status: 200, headers: { etag: file.etag } })
          : new Response('Not Found', { status: 404 });
      case 'PUT': {
        if (!this.dirs.has(parent)) return new Response('', { status: 409 });
        const ifMatch = headers.get('if-match');
        if (headers.get('if-none-match') === '*' && file) {
          return new Response('', { status: 412 });
        }
        if (ifMatch && ifMatch !== file?.etag) return new Response('', { status: 412 });
        const etag = `"e${++this._etag}"`;
        this.files.set(path, { body, etag });
        return new Response(null, { status: file ? 204 : 201, headers: { etag } });
      }
      case 'MKCOL':
        if (this.dirs.has(path)) return new Response('', { status: 405 });
        if (!this.dirs.has(parent)) return new Response('', { status: 409 });
        this.dirs.add(path);
        return new Response('', { status: 201 });
      case 'DELETE':
        if (!file) return new Response('', { status: 404 });
        this.files.delete(path);
        return new Response(null, { status: 204 });
      case 'PROPFIND':
        // A folder (used by "Test connection" and by the fix prototype only).
        if (this.dirs.has(path.replace(/\/$/, ''))) {
          return new Response(
            `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${path}</D:href>` +
              `<D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop>` +
              `<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`,
            { status: 207, headers: { ['content-type']: 'application/xml' } },
          );
        }
        if (!file) return new Response('', { status: 404 });
        return new Response(
          `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${path}</D:href>` +
            `<D:propstat><D:prop><D:displayname>f</D:displayname><D:getcontentlength>${file.body.length}</D:getcontentlength>` +
            `<D:getetag>${file.etag}</D:getetag><D:resourcetype/></D:prop>` +
            `<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`,
          { status: 207, headers: { ['content-type']: 'application/xml' } },
        );
      default:
        return new Response('', { status: 405 });
    }
  }
}

const installRealWebdav = (h: SyncFuzzHarness, dav: FakeDav): void => {
  const real = new Webdav({
    logger: NOOP_SYNC_LOGGER,
    platformInfo: {
      isNativePlatform: false,
      isAndroidWebView: false,
      isIosNative: false,
      isElectron: true,
    },
    webFetch: () => dav.fetch as typeof fetch,
    nativeHttp: async () => {
      throw new Error('not native');
    },
    credentialStore: {
      load: async () => CFG,
      setComplete: async () => undefined,
      updatePartial: async () => undefined,
      upsertPartial: async () => undefined,
      clear: async () => undefined,
    },
  });
  const p = h.fileTransport!.provider;
  p.downloadFile = (path) => real.downloadFile(path);
  p.getFileRev = (path, rev) => real.getFileRev(path, rev);
  p.uploadFile = (path, data, rev, isForce) =>
    real.uploadFile(path, data, rev as string, isForce);
  p.removeFile = (path) => real.removeFile(path);
};

const taskIds = (h: SyncFuzzHarness, d: FuzzDevice): Promise<string[]> =>
  h.as(d, async () =>
    viewOf(await h.state())
      .tasks.map((t) => t.id)
      .sort(),
  );

interface Setup {
  h: SyncFuzzHarness;
  dav: FakeDav;
  a: FuzzDevice;
  b: FuzzDevice;
  run: (d: FuzzDevice, i: Intent) => Promise<unknown>;
}

/** What the sync services logged about their decisions since the last clear. */
const decisions = (): string =>
  Log.getLogHistory()
    .map((e) => e.msg)
    .filter((m) =>
      /strictly ahead|Server migration|SYNC_IMPORT|conflict dialog|Uploading snapshot|Snapshot upload complete|[Ff]iltered|no longer empty/.test(
        m,
      ),
    )
    .map((m) => m.slice(0, 170))
    .join(' || ');

/** A and B share one folder; A has uploaded x1, which B has not downloaded yet. */
const setup = async (split: boolean, isAAhead = true): Promise<Setup> => {
  const h = await SyncFuzzHarness.create({ split, providerId: SyncProviderId.WebDAV });
  const dav = new FakeDav();
  installRealWebdav(h, dav);
  const run = (d: FuzzDevice, i: Intent): Promise<unknown> =>
    h.as(d, () => executeIntent(h, i));
  const a = await h.addDevice('A');
  const b = await h.addDevice('B');
  for (const i of SETUP_INTENTS) await run(a, i);
  expect(await h.sync(a))
    .withContext('A first sync')
    .toBe(true);
  h.tick();
  expect(await h.sync(b))
    .withContext('B first sync')
    .toBe(true);
  h.tick();
  await run(b, ['addTask', 'b1', 'P']);
  expect(await h.sync(b))
    .withContext('B own upload')
    .toBe(true);
  h.tick();
  expect(await h.sync(a))
    .withContext('A gets b1')
    .toBe(true);
  h.tick();
  if (isAAhead) {
    await run(a, ['addTask', 'x1', 'P']);
    expect(await h.sync(a))
      .withContext('A uploads x1')
      .toBe(true);
    h.tick();
  }
  expect(h.events).toEqual([]);
  dav.resetCount();
  return { h, dav, a, b, run };
};

for (const split of [false, true]) {
  describe(`WebDAV: a transient 404 (proxy backend down) must not reset the remote (split=${split})`, () => {
    beforeEach(() => (jasmine.DEFAULT_TIMEOUT_INTERVAL = 60000));
    afterEach(() => SyncFuzzHarness.dispose());

    for (const status of [503, 404]) {
      it(`P1 merges on the next sync after every request of one sync got ${status}`, async () => {
        const { h, dav, a, b } = await setup(split);
        dav.outage = () => status;
        const during = await h.sync(b);
        const duringEvents = JSON.stringify(h.events);
        const duringRequests = dav.requests.join(' | ');
        h.events.length = 0;
        dav.outage = () => 0;
        dav.resetCount();
        h.tick();
        const after = await h.sync(b);
        const trace =
          `during=${during} ${duringEvents} [${duringRequests}] ` +
          `after=${after} ${JSON.stringify(h.events)} [${dav.requests.join(' | ')}] ` +
          `pending=${await h.pendingOpCount(b)} B=${await taskIds(h, b)} A=${await taskIds(h, a)}`;
        expect(during).withContext('the failed sync reports an error').toBe(false);
        expect(h.events).withContext(trace).toEqual([]);
        expect(await taskIds(h, b))
          .withContext(trace)
          .toContain('x1');
      });
    }

    for (const answer of ['USE_LOCAL', 'USE_REMOTE'] as const) {
      it(`P4 x1 is still on A after B's next sync (dialog answer ${answer})`, async () => {
        const { h, dav, a, b } = await setup(split);
        dav.outage = () => 404;
        await h.sync(b);
        dav.outage = () => 0;
        h.events.length = 0;
        h.stopDialogAnswer = answer;
        h.tick();
        Log.clearLogHistory();
        await h.sync(b);
        const bDecisions = decisions();
        const bEvents = JSON.stringify(h.events);
        h.events.length = 0;
        h.tick();
        await h.sync(a);
        h.tick();
        const trace =
          `B: ${bEvents} {${bDecisions}} A: ${JSON.stringify(h.events)} ` +
          `A=${await taskIds(h, a)} B=${await taskIds(h, b)}`;
        expect(await taskIds(h, a))
          .withContext(trace)
          .toContain('x1');
      });
    }

    it('P3 keeps an unsynced change of A when only B met the 404 and nobody else synced', async () => {
      const { h, dav, a, b, run } = await setup(split, false);
      await run(a, ['addTask', 'x2', 'P']);
      dav.outage = () => 404;
      await h.sync(b);
      dav.outage = () => 0;
      h.events.length = 0;
      h.tick();
      const bClean = await h.sync(b);
      h.tick();
      Log.clearLogHistory();
      const aClean = await h.sync(a);
      const trace =
        `B clean=${bClean} A clean=${aClean} ${JSON.stringify(h.events)} {${decisions()}} ` +
        `A=${await taskIds(h, a)} pendingA=${await h.pendingOpCount(a)}`;
      expect(h.events).withContext(trace).toEqual([]);
      expect(await taskIds(h, a))
        .withContext(trace)
        .toContain('x2');
    });

    // The everyday case: a phone (A) made a change offline, the desktop (B) kept
    // working and synced, and one of B's syncs met the outage. Then A comes back.
    for (const [status, answer] of [
      [503, 'USE_LOCAL'],
      [404, 'USE_LOCAL'],
      [404, 'USE_REMOTE'],
    ] as const) {
      it(`P5 offline change x2 of A and synced change y1 of B both survive (${status}, a question is answered ${answer})`, async () => {
        const { h, dav, a, b, run } = await setup(split, false);
        await run(a, ['addTask', 'x2', 'P']);
        h.tick();
        await run(b, ['addTask', 'y1', 'P']);
        expect(await h.sync(b))
          .withContext('B uploads y1')
          .toBe(true);
        h.tick();
        dav.outage = () => status;
        await h.sync(b);
        dav.outage = () => 0;
        h.events.length = 0;
        h.stopDialogAnswer = answer;
        h.tick();
        const bClean = await h.sync(b);
        const bEvents = JSON.stringify(h.events);
        h.events.length = 0;
        h.tick();
        const aClean = await h.sync(a);
        const aEvents = JSON.stringify(h.events);
        h.tick();
        await h.sync(b);
        h.tick();
        await h.sync(a);
        const trace =
          `B clean=${bClean} ${bEvents} then A clean=${aClean} ${aEvents} ` +
          `A=${await taskIds(h, a)} B=${await taskIds(h, b)}`;
        for (const d of [a, b]) {
          const ids = await taskIds(h, d);
          expect(ids).withContext(trace).toContain('x2');
          expect(ids).withContext(trace).toContain('y1');
        }
      });
    }

    // What happens to later, ordinary edits once the P5 question was answered.
    // B's log still holds the SERVER_MIGRATION import that the outage created.
    for (const [status, answer] of [
      [503, 'USE_LOCAL'],
      [404, 'USE_LOCAL'],
      [404, 'USE_REMOTE'],
    ] as const) {
      it(`P6 later edits still reach the other device (${status}, a question is answered ${answer})`, async () => {
        const { h, dav, a, b, run } = await setup(split, false);
        await run(a, ['addTask', 'x2', 'P']);
        h.tick();
        await run(b, ['addTask', 'y1', 'P']);
        expect(await h.sync(b))
          .withContext('B uploads y1')
          .toBe(true);
        h.tick();
        dav.outage = () => status;
        await h.sync(b);
        dav.outage = () => 0;
        h.stopDialogAnswer = answer;
        for (const d of [b, a, b, a]) {
          h.tick();
          await h.sync(d);
        }
        h.events.length = 0;
        // Three ordinary rounds: each device adds a task, both sync twice.
        for (const n of [3, 4, 5]) {
          h.tick();
          await run(a, ['addTask', `x${n}`, 'P']);
          h.tick();
          await h.sync(a);
          h.tick();
          await h.sync(b);
          h.tick();
          await run(b, ['addTask', `y${n}`, 'P']);
          h.tick();
          await h.sync(b);
          h.tick();
          await h.sync(a);
        }
        const aIds = await taskIds(h, a);
        const bIds = await taskIds(h, b);
        const trace =
          `events=${JSON.stringify(h.events)} pending A=${await h.pendingOpCount(a)} ` +
          `B=${await h.pendingOpCount(b)} A=${aIds} B=${bIds}`;
        const later = ['x3', 'x4', 'x5', 'y3', 'y4', 'y5'];
        expect(later.filter((id) => !aIds.includes(id)))
          .withContext(`missing on A: ${trace}`)
          .toEqual([]);
        expect(later.filter((id) => !bIds.includes(id)))
          .withContext(`missing on B: ${trace}`)
          .toEqual([]);
      });
    }

    // Control for any fix: the sync files (or the whole folder) really are gone.
    for (const isFolderGone of [false, true]) {
      it(`P7 a real reset still re-seeds the folder (isFolderGone=${isFolderGone})`, async () => {
        const { h, dav, a, b, run } = await setup(split);
        dav.files.clear();
        if (isFolderGone) dav.dirs.delete('/dav/sp');
        const bClean = await h.sync(b);
        const files = [...dav.files.keys()].map((f) => f.split('/').pop());
        h.tick();
        await run(b, ['addTask', 'y9', 'P']);
        for (const d of [b, a, b]) {
          h.tick();
          await h.sync(d);
        }
        const trace =
          `B clean=${bClean} files=${files} ${JSON.stringify(h.events)} ` +
          `A=${await taskIds(h, a)} B=${await taskIds(h, b)}`;
        expect(files.length).withContext(trace).toBeGreaterThan(0);
        expect(await taskIds(h, a))
          .withContext(trace)
          .toContain('y9');
      });
    }

    it('P2 sweep: the proxy recovers after the k-th answer of the same sync', async () => {
      const lost: string[] = [];
      for (let k = 1; k <= 14; k++) {
        const { h, dav, a, b } = await setup(split);
        dav.outage = (nr) => (nr <= k ? 404 : 0);
        const during = await h.sync(b);
        const requests = dav.requests.join(' | ');
        const events = JSON.stringify(h.events);
        dav.outage = () => 0;
        h.tick();
        h.events.length = 0;
        const aClean = await h.sync(a);
        h.tick();
        const aTasks = await taskIds(h, a);
        const bTasks = await taskIds(h, b);
        const isLost = !aTasks.includes('x1') && !bTasks.includes('x1');
        const line =
          `k=${k} B clean=${during} ${events} [${requests}] then A clean=${aClean} ` +
          `${JSON.stringify(h.events)} A=${aTasks} B=${bTasks}`;
        if (isLost) lost.push(line);
      }
      expect(lost).withContext('x1 is gone on both devices').toEqual([]);
    });
  });
}
