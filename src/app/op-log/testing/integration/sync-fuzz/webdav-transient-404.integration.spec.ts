/*
 * Regression: a transient WebDAV 404 must not reset the remote (#12876), and a
 * healthy server must not be mistaken for one that is down.
 *
 * A reverse proxy whose backend is down (e.g. Traefik, for up to a minute after a
 * restart) answers every request with a plain `404 page not found`. A device that
 * has synced before read that as "the remote was reset" and prepared a full import
 * that overwrote its peer's data on the next sync. ServerMigrationService now asks
 * the provider for a real answer first (WebdavApi.assertServerAnswers), and so does
 * OperationLogDownloadService before a device forgets its place.
 * #12691/#12702 fixed the 200 + web-page form.
 *
 * Real: WebDAV provider (package class, web fetch path), FileBasedSyncAdapterService,
 * download/upload/migration/conflict services, op log, reducers (SyncFuzzHarness).
 * Fake: the HTTP server only. It behaves like a compliant WebDAV server (strong
 * ETags, If-Match, If-None-Match, 409 for a missing parent); while `outage` is on,
 * every request (PROPFIND included) gets the proxy's 404/503.
 */
import { EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NOOP_SYNC_LOGGER } from '@sp/sync-core';
import { Webdav, type WebdavPrivateCfg } from '@sp/sync-providers/webdav';
import { Log } from '../../../../core/log';
import { BackupService } from '../../../backup/backup.service';
import { OperationLogStoreService } from '../../../persistence/operation-log-store.service';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { FileSyncProvider } from '../../../sync-providers/provider.interface';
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
  /** Status a healthy server refuses a PROPFIND of `path` with, or 0. */
  refusedPropfind: (path: string) => number = () => 0;
  /** nginx and Apache without a directory listing; Tomcat says 404. */
  folderGetStatus = 403;
  /** Like nginx with `create_full_put_path on`. */
  createsFoldersOnPut = false;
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
        if (this.dirs.has(path.replace(/\/$/, ''))) {
          return new Response('', { status: this.folderGetStatus });
        }
        return file
          ? new Response(file.body, { status: 200, headers: { etag: file.etag } })
          : new Response('Not Found', { status: 404 });
      case 'PUT': {
        for (let dir = parent; dir && this.createsFoldersOnPut; ) {
          this.dirs.add(dir);
          dir = dir.replace(/\/[^/]*$/, '');
        }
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
      case 'MKCOL': {
        // nginx needs the trailing slash, Apache takes both.
        const dir = path.replace(/\/$/, '');
        if (this.dirs.has(dir)) return new Response('', { status: 405 });
        if (!this.dirs.has(dir.replace(/\/[^/]*$/, ''))) {
          return new Response('', { status: 409 });
        }
        this.dirs.add(dir);
        return new Response('', { status: 201 });
      }
      case 'DELETE':
        if (!file) return new Response('', { status: 404 });
        this.files.delete(path);
        return new Response(null, { status: 204 });
      case 'PROPFIND':
        if (this.refusedPropfind(path)) {
          return new Response('', { status: this.refusedPropfind(path) });
        }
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

const installRealWebdav = (h: SyncFuzzHarness, dav: FakeDav, cfg = CFG): void => {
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
      load: async () => cfg,
      setComplete: async () => undefined,
      updatePartial: async () => undefined,
      upsertPartial: async () => undefined,
      clear: async () => undefined,
    },
  });
  const p: FileSyncProvider<SyncProviderId> = h.fileTransport!.provider;
  p.downloadFile = (path) => real.downloadFile(path);
  p.getFileRev = (path, rev) => real.getFileRev(path, rev);
  p.uploadFile = (path, data, rev, isForce) =>
    real.uploadFile(path, data, rev as string, isForce);
  p.removeFile = (path) => real.removeFile(path);
  p.assertStorageAnswers = () => real.assertStorageAnswers();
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

type Split = boolean | 'auto';

/** A and B share one folder; A has uploaded x1, which B has not downloaded yet. */
const setup = async (
  split: Split,
  isAAhead = true,
  refusedPropfind: FakeDav['refusedPropfind'] = () => 0,
  cfg = CFG,
): Promise<Setup> => {
  const h = await SyncFuzzHarness.create({ split, providerId: SyncProviderId.WebDAV });
  const dav = new FakeDav();
  dav.refusedPropfind = refusedPropfind;
  installRealWebdav(h, dav, cfg);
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

for (const split of [false, true, 'auto'] as const) {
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

    it('P8 a device new to the folder does not replace it after an outage either', async () => {
      const { h, dav, a, b } = await setup(split);
      // B has synced before, but not with this folder, e.g. it just moved to it.
      b.client = h.fileTransport!.createClient(TestBed.inject(EnvironmentInjector));
      dav.outage = () => 404;
      expect(await h.sync(b)).toBe(false);
      dav.outage = () => 0;
      h.events.length = 0;
      for (const d of [b, a]) {
        h.tick();
        await h.sync(d);
      }
      const trace =
        `${JSON.stringify(h.events)} [${dav.requests.join(' | ')}] ` +
        `A=${await taskIds(h, a)} B=${await taskIds(h, b)}`;
      expect(h.events).withContext(trace).toEqual([]);
      for (const d of [a, b]) {
        expect(await taskIds(h, d))
          .withContext(trace)
          .toContain('x1');
      }
    });

    // Such a website has a home page, but not the sync folder.
    const websites: Record<string, FakeDav['outage']> = {
      ['refuses WebDAV methods']: (_, method, path) =>
        method !== 'GET' ? 405 : path === '/' ? 200 : 404,
      ['ignores the method, like many PHP sites']: (_, __, path) =>
        path === '/' ? 200 : 404,
    };
    for (const [name, website] of Object.entries(websites)) {
      it(`P9 does not take a website in its place for the server (${name})`, async () => {
        const { h, dav, a, b } = await setup(split, true, undefined, {
          ...CFG,
          baseUrl: 'https://cloud.example.com/',
          syncFolderPath: 'dav/sp',
        });
        dav.outage = website;
        expect(await h.sync(b))
          .withContext(dav.requests.join(' | '))
          .toBe(false);
        dav.outage = () => 0;
        h.events.length = 0;
        for (const d of [b, a]) {
          h.tick();
          await h.sync(d);
        }
        const trace = `${JSON.stringify(h.events)} [${dav.requests.join(' | ')}]`;
        expect(h.events).withContext(trace).toEqual([]);
        for (const d of [a, b]) {
          expect(await taskIds(h, d))
            .withContext(trace)
            .toContain('x1');
        }
      });
    }

    it('P10 a device that has only received a full snapshot so far keeps its place', async () => {
      const h = await SyncFuzzHarness.create({
        split,
        providerId: SyncProviderId.WebDAV,
      });
      const dav = new FakeDav();
      installRealWebdav(h, dav);
      const a = await h.addDevice('A');
      const b = await h.addDevice('B');
      const run = (d: FuzzDevice, i: Intent): Promise<unknown> =>
        h.as(d, () => executeIntent(h, i));
      for (const i of SETUP_INTENTS) await run(a, i);
      expect(await h.sync(a)).toBe(true);
      // A moves to a new folder, which it fills with a full snapshot. B joins there.
      dav.files.clear();
      a.client = h.fileTransport!.createClient(TestBed.inject(EnvironmentInjector));
      for (const d of [a, b]) {
        h.tick();
        expect(await h.sync(d)).toBe(true);
      }
      await run(a, ['addTask', 'x1', 'P']);
      h.tick();
      expect(await h.sync(a)).toBe(true);

      await run(b, ['addTask', 'y1', 'P']);
      dav.outage = () => 404;
      expect(await h.sync(b)).toBe(false);
      dav.outage = () => 0;
      h.events.length = 0;
      for (const d of [b, a]) {
        h.tick();
        await h.sync(d);
      }
      expect(h.events).toEqual([]);
      for (const d of [a, b]) {
        expect(await taskIds(h, d)).toEqual(jasmine.arrayContaining(['x1', 'y1']));
      }
    });

    it('P11 a device keeps its place after compaction removed all its synced ops', async () => {
      const wrong: string[] = [];
      // The server is back after the k-th answer, or only after the whole sync.
      for (const k of [1, 2, 3, 4, 5, 6, 7, 8, Infinity]) {
        const { h, dav, a, b, run } = await setup(split, false);
        // A works offline for longer than synced ops are kept.
        for (let minute = 0; minute < 8 * 24 * 60; minute++) h.tick();
        await run(b, ['addTask', 'y1', 'P']);
        expect(await h.sync(b)).toBe(true);
        await run(a, ['addTask', 'x1', 'P']);
        await h.compact(a);
        const hasSyncedRows = await h.as(a, () =>
          TestBed.inject(OperationLogStoreService).hasSyncedRows(),
        );
        expect(hasSyncedRows).toBe(false);

        dav.resetCount();
        dav.outage = (nr) => (nr <= k ? 404 : 0);
        await h.sync(a);
        const requests = dav.requests.join(' | ');
        dav.outage = () => 0;
        h.events.length = 0;
        for (const d of [a, b]) {
          h.tick();
          await h.sync(d);
        }
        const ids = [await taskIds(h, a), await taskIds(h, b)];
        const isKept = ids.every((own) => own.includes('x1') && own.includes('y1'));
        if (!isKept || h.events.length) {
          wrong.push(
            `k=${k} ${JSON.stringify(h.events)} [${requests}] A|B=${ids.join('|')}`,
          );
        }
      }
      expect(wrong).toEqual([]);
    });

    it('P12 a restored backup never replaces unseen changes without asking', async () => {
      const wrong: string[] = [];
      for (const k of [0, 1, 2, 3, 4, 5, 6, 7, 8, Infinity]) {
        const { h, dav, a, b } = await setup(split);
        // Not the `importBackup` intent: it also resets the cursor, which the app
        // does for SuperSync only.
        await h.as(b, async () => {
          const backupService = TestBed.inject(BackupService);
          const backup = await backupService.loadCompleteBackup(true);
          await backupService.importCompleteBackup(
            structuredClone(backup),
            false,
            true,
            true,
          );
        });

        dav.outage = (nr) => (nr <= k ? 404 : 0);
        await h.sync(b);
        const requests = dav.requests.join(' | ');
        dav.outage = () => 0;
        // The harness cancels every question.
        for (const d of [b, a]) {
          h.tick();
          await h.sync(d);
        }
        const isAsked = h.events.some(({ kind, detail }) =>
          /dialog|DataConflict/.test(kind + detail),
        );
        const ids = await taskIds(h, a);
        if (!isAsked || !ids.includes('x1')) {
          wrong.push(`k=${k} ${JSON.stringify(h.events)} [${requests}] A=${ids}`);
        }
      }
      expect(wrong).toEqual([]);
    });

    it('P2 sweep: the proxy recovers after the k-th answer of the same sync', async () => {
      const wrong: string[] = [];
      for (let k = 1; k <= 14; k++) {
        const { h, dav, a, b } = await setup(split);
        dav.outage = (nr) => (nr <= k ? 404 : 0);
        await h.sync(b);
        const requests = dav.requests.join(' | ');
        dav.outage = () => 0;
        for (const d of [a, b]) {
          h.tick();
          await h.sync(d);
        }
        const ids = [await taskIds(h, a), await taskIds(h, b)];
        const isKept = ids.every((deviceIds) => deviceIds.includes('x1'));
        // The outage may fail B's first sync, but nobody is asked what to keep.
        const isAsked = h.events.some(({ kind, detail }) =>
          /dialog|DataConflict/.test(kind + detail),
        );
        if (!isKept || isAsked) {
          wrong.push(
            `k=${k} ${JSON.stringify(h.events)} [${requests}] A|B=${ids.join('|')}`,
          );
        }
      }
      expect(wrong).toEqual([]);
    });
  });

  // Sync itself only needs GET, PUT, DELETE and MKCOL, and these servers work.
  describe(`WebDAV: a healthy server that limits PROPFIND keeps syncing (split=${split})`, () => {
    beforeEach(() => (jasmine.DEFAULT_TIMEOUT_INTERVAL = 60000));
    afterEach(() => SyncFuzzHarness.dispose());

    const onBaseAddress = (status: number) => (path: string) =>
      path === '/dav/' ? status : 0;
    const servers: [string, FakeDav['refusedPropfind'], number?][] = [
      ['405 everywhere (nginx built-in DAV module)', () => 405],
      ['501 everywhere', () => 501],
      ['401 on the base address', onBaseAddress(401)],
      ['403 on the base address', onBaseAddress(403)],
      // The base address is above the DAV folder and belongs to another site.
      ['404 on the base address', onBaseAddress(404)],
      ['404 on the base address and for a GET of a folder', onBaseAddress(404), 404],
    ];
    for (const [name, refusedPropfind, folderGetStatus = 403] of servers) {
      it(`N1 first syncs, an app start and a real reset all work with ${name}`, async () => {
        const { h, dav, a, b, run } = await setup(split, true, refusedPropfind);
        dav.folderGetStatus = folderGetStatus;
        await h.restart(b);
        b.client = h.fileTransport!.reloadClient(b.client);
        expect(await h.sync(b))
          .withContext(`after an app start: ${dav.requests.join(' | ')}`)
          .toBe(true);
        expect(await taskIds(h, b)).toContain('x1');

        for (const isFolderGone of [false, true]) {
          dav.resetCount();
          dav.files.clear();
          if (isFolderGone) dav.dirs.delete('/dav/sp');
          h.tick();
          expect(await h.sync(b))
            .withContext(`after a real reset: ${dav.requests.join(' | ')}`)
            .toBe(true);
          expect(dav.files.size).toBeGreaterThan(0);
        }
        h.tick();
        await run(b, ['addTask', 'y9', 'P']);
        for (const d of [b, a]) {
          h.tick();
          await h.sync(d);
        }
        expect(await taskIds(h, a)).toContain('y9');
      });
    }

    it('N2 ordinary syncs do not ask for the folders at all', async () => {
      const h = await SyncFuzzHarness.create({
        split,
        providerId: SyncProviderId.WebDAV,
      });
      const dav = new FakeDav();
      installRealWebdav(h, dav);
      const a = await h.addDevice('A');
      const b = await h.addDevice('B');
      for (const i of SETUP_INTENTS) await h.as(a, () => executeIntent(h, i));
      for (const d of [a, b, a]) {
        expect(await h.sync(d)).toBe(true);
        h.tick();
      }
      await h.restart(b);
      b.client = h.fileTransport!.reloadClient(b.client);
      await h.as(b, () => executeIntent(h, ['addTask', 'b1', 'P']));
      expect(await h.sync(b)).toBe(true);
      expect(dav.requests.length).toBeGreaterThan(0);
      // Folder paths end in a slash, so the logged file name is empty.
      expect(dav.requests.filter((r) => r.includes(':PROPFIND  '))).toEqual([]);
    });

    const deletedFolders: [string, string[], WebdavPrivateCfg][] = [
      [
        'the sync folder, which is the base address itself',
        ['/dav/sp'],
        { ...CFG, baseUrl: `${CFG.baseUrl}sp/`, syncFolderPath: '/' },
      ],
      ['the base address with the sync folder in it', ['/dav', '/dav/sp'], CFG],
    ];
    for (const [name, folders, cfg] of deletedFolders) {
      it(`N3 starts over after someone deleted ${name}`, async () => {
        const { h, dav, a, b, run } = await setup(split, true, undefined, cfg);
        dav.files.clear();
        for (const folder of folders) dav.dirs.delete(folder);
        dav.createsFoldersOnPut = folders.length > 1;
        await run(b, ['addTask', 'y9', 'P']);
        for (const d of [b, a]) {
          expect(await h.sync(d))
            .withContext(dav.requests.join(' | '))
            .toBe(true);
          h.tick();
        }
        expect(dav.files.size).toBeGreaterThan(0);
        expect(await taskIds(h, a)).toContain('y9');
      });
    }
  });
}
