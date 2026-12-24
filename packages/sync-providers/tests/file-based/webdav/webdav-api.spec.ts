import { describe, expect, it, vi } from 'vitest';
import { md5 as md5HashWasm } from 'hash-wasm';
import { NOOP_SYNC_LOGGER, type SyncLogger } from '@sp/sync-core';
import { WebdavApi } from '../../../src/file-based/webdav/webdav-api';
import { WebDavHttpHeader } from '../../../src/file-based/webdav/webdav.const';
import type {
  WebDavHttpAdapter,
  WebDavHttpResponse,
} from '../../../src/file-based/webdav/webdav-http-adapter';
import type { WebdavPrivateCfg } from '../../../src/webdav';
import {
  AuthFailSPError,
  EmptyRemoteBodySPError,
  HttpNotOkAPIError,
  InvalidDataSPError,
  MissingCredentialsSPError,
  NetworkUnavailableSPError,
  PotentialCorsError,
  RemoteFileChangedUnexpectedly,
  RemoteFileNotFoundAPIError,
  WebDavNativeRequestError,
  WebDavSyncFolderUnusableSPError,
  WebPageResponseSPError,
} from '../../../src/errors';

const cfg: WebdavPrivateCfg = {
  baseUrl: 'https://dav.example.com/dav/',
  userName: 'alice',
  password: 'secret',
  syncFolderPath: 'sp',
};

const sampleListing = `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/dav/sp/</D:href>
    <D:propstat>
      <D:prop>
        <D:displayname>sp</D:displayname>
        <D:getcontentlength>0</D:getcontentlength>
        <D:resourcetype><D:collection/></D:resourcetype>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
  <D:response>
    <D:href>/dav/sp/op-1.json</D:href>
    <D:propstat>
      <D:prop>
        <D:displayname>op-1.json</D:displayname>
        <D:getcontentlength>10</D:getcontentlength>
        <D:resourcetype/>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;

interface MockAdapter {
  request: ReturnType<typeof vi.fn>;
}

const makeAdapter = (): MockAdapter => ({
  request: vi.fn<(_: unknown) => Promise<WebDavHttpResponse>>(),
});

const makeApi = (
  adapter: MockAdapter,
  logger: SyncLogger = NOOP_SYNC_LOGGER,
  overrideCfg: WebdavPrivateCfg = cfg,
  useCanonicalOcEtag = false,
): WebdavApi =>
  new WebdavApi({
    logger,
    getCfg: async () => overrideCfg,
    httpAdapter: adapter as unknown as WebDavHttpAdapter,
    useCanonicalOcEtag,
    // Instant delay so verification retries do not slow the suite down.
    delay: async () => {},
  });

const makeNextcloudApi = (adapter: MockAdapter): WebdavApi =>
  makeApi(adapter, NOOP_SYNC_LOGGER, cfg, true);

const okResponse = (
  data: string,
  status = 200,
  headers: Record<string, string> = {},
): WebDavHttpResponse => ({
  status,
  headers,
  data,
});

const propfindXml = (etag: string): string => `<?xml version="1.0" encoding="utf-8"?>
<D:multistatus xmlns:D="DAV:">
  <D:response>
    <D:href>/dav/sp/op-1.json</D:href>
    <D:propstat>
      <D:prop>
        <D:getetag>${etag}</D:getetag>
        <D:resourcetype/>
      </D:prop>
      <D:status>HTTP/1.1 200 OK</D:status>
    </D:propstat>
  </D:response>
</D:multistatus>`;

interface DavRequest {
  method: string;
  headers?: Record<string, string>;
  body?: string | null;
}

interface FakeDavFile {
  body: string;
  tag: string;
}

/**
 * Minimal stateful WebDAV origin: a single file that honours `If-Match` and
 * bumps its entity tag on every write.
 *
 * `etagSuffix` reproduces Apache `mod_deflate` under its default
 * `DeflateAlterETag AddSuffix`: a compressed GET advertises `"<tag>-gzip"`
 * while `If-Match` is still compared against the bare `"<tag>"`. A client that
 * echoes back the tag it was served therefore can never satisfy the
 * precondition — see #9154 / #9196.
 *
 * `If-Match` is evaluated as the RFC 7232 list it is: split on `,`, trimmed,
 * and satisfied if ANY member matches. That mirrors both evaluators that matter
 * — Apache's `ap_find_list_item` (verified live against 2.4 + mod_dav) and
 * sabre/dav's `explode(',', $ifMatch)`, which is what Nextcloud runs.
 *
 * PROPFIND reports the bare tag as `getetag`: content-coding suffixes are added
 * to the HTTP header only, never to the DAV property.
 *
 * `ignoreIfMatch` reproduces servers that serve strong ETags but PUT
 * unconditionally — e.g. hacdias/webdav v5, our self-hosting compose (#9030).
 */
const makeFakeDavServer = (
  file: FakeDavFile,
  {
    etagSuffix = '',
    exposeOcEtag = false,
    ignoreIfMatch = false,
  }: { etagSuffix?: string; exposeOcEtag?: boolean; ignoreIfMatch?: boolean } = {},
): MockAdapter => {
  const adapter = makeAdapter();
  let writes = 0;
  const servedTag = (): string => `"${file.tag}${etagSuffix}"`;
  const comparedTag = (): string => `"${file.tag}"`;

  adapter.request.mockImplementation(async (raw: unknown) => {
    const { method, headers, body } = raw as DavRequest;

    if (method === 'GET') {
      return okResponse(file.body, 200, {
        etag: servedTag(),
        ...(exposeOcEtag ? { ['OC-ETag']: comparedTag() } : {}),
      });
    }
    if (method === 'PROPFIND') {
      return okResponse(propfindXml(comparedTag()), 207);
    }
    if (method === 'PUT') {
      const ifMatch = ignoreIfMatch ? undefined : headers?.[WebDavHttpHeader.IF_MATCH];
      const candidates = ifMatch?.split(',').map((t) => t.trim());
      if (candidates !== undefined && !candidates.includes(comparedTag())) {
        throw new HttpNotOkAPIError(new Response('', { status: 412 }));
      }
      file.body = body ?? '';
      file.tag = `tag-${(writes += 1)}`;
      return okResponse('', 204, { etag: comparedTag() });
    }
    throw new Error(`FakeDavServer: unexpected ${method}`);
  });

  return adapter;
};

const putsOf = (adapter: MockAdapter): DavRequest[] =>
  adapter.request.mock.calls
    .map((call: unknown[]) => call[0] as DavRequest)
    .filter((req) => req.method === 'PUT');

const getsOf = (adapter: MockAdapter): DavRequest[] =>
  adapter.request.mock.calls
    .map((call: unknown[]) => call[0] as DavRequest)
    .filter((req) => req.method === 'GET');

const headerValue = (req: DavRequest, name: string): string | undefined =>
  Object.entries(req.headers ?? {}).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  )?.[1];

describe('WebdavApi', () => {
  describe('download', () => {
    it('returns dataStr and md5 rev', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse('hello world'));
      const r = await makeApi(adapter).download({ path: 'op-1.json' });
      expect(r.dataStr).toBe('hello world');
      expect(r.rev).toBe(await md5HashWasm('hello world'));
    });

    it('returns sync file content that contains the error sentence', async () => {
      // A task title or note can contain the sentence; the file must not read
      // as "remote file not found" on every download.
      const body = 'pf_2__{"state":{"task":{"title":"There is nothing here, sorry"}}}';
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse(body));
      const r = await makeApi(adapter).download({ path: 'sync-data.json' });
      expect(r.dataStr).toBe(body);
    });

    // RFC 7617 §2.1 worked example: user "test", password "123£" as UTF-8.
    it('sends non-ASCII Basic credentials as UTF-8', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse('hello world'));
      await makeApi(adapter, NOOP_SYNC_LOGGER, {
        ...cfg,
        userName: 'test',
        password: '123£',
      }).download({ path: 'op-1.json' });
      expect(adapter.request.mock.calls[0]?.[0].headers.Authorization).toBe(
        'Basic dGVzdDoxMjPCow==',
      );
    });

    it('uses a strong ETag as the download revision', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(
        okResponse('hello world', 200, { ETag: '"strong-rev"' }),
      );

      const result = await makeApi(adapter).download({ path: 'op-1.json' });

      expect(result.rev).toBe('"strong-rev"');
    });

    it('uses the canonical OC-ETag when Nextcloud HTTP ETag was rewritten', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(
        okResponse('hello world', 200, {
          ETag: '"strong-rev-gzip"',
          ['OC-ETag']: '"different-rev"',
        }),
      );

      const result = await makeNextcloudApi(adapter).download({ path: 'op-1.json' });

      expect(result.rev).toBe('"different-rev"');
    });

    it('ignores a matching OC-ETag for a generic WebDAV origin', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(
        okResponse('hello world', 200, {
          ETag: '"strong-rev-gzip"',
          ['OC-ETag']: '"strong-rev"',
        }),
      );

      const result = await makeApi(adapter).download({ path: 'op-1.json' });

      // Not `"strong-rev"`: the vendor header is ignored, and the content-coded
      // ETag cannot drive `If-Match`, so the rev is the content hash (#10808).
      expect(result.rev).toBe(await md5HashWasm('hello world'));
    });

    it.each(['"strong-rev-gzip"', '"strong-rev-br"', '"strong-rev-deflate"'])(
      'uses the content hash for a content-coded generic ETag %s (#10808)',
      async (etag) => {
        const adapter = makeAdapter();
        adapter.request.mockResolvedValue(okResponse('hello world', 200, { etag }));

        const result = await makeApi(adapter).download({ path: 'op-1.json' });

        expect(result.rev).toBe(await md5HashWasm('hello world'));
      },
    );

    it('uses a canonical OC-ETag when the HTTP ETag is not exposed', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(
        okResponse('hello world', 200, { ['OC-ETag']: '"strong-rev"' }),
      );

      const result = await makeNextcloudApi(adapter).download({ path: 'op-1.json' });

      expect(result.rev).toBe('"strong-rev"');
    });

    it('uses the content hash when Nextcloud OC-ETag is not exposed', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(
        okResponse('hello world', 200, { ETag: '"strong-rev-gzip"' }),
      );

      const result = await makeNextcloudApi(adapter).download({ path: 'op-1.json' });

      expect(result.rev).toBe(await md5HashWasm('hello world'));
    });

    it('does not trust a weak ETag as an atomic revision', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(
        okResponse('hello world', 200, { etag: 'W/"weak-rev"' }),
      );

      const result = await makeApi(adapter).download({ path: 'op-1.json' });

      expect(result.rev).toBe(await md5HashWasm('hello world'));
    });

    it('throws EmptyRemoteBodySPError on empty body', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse(''));
      await expect(
        makeApi(adapter).download({ path: 'op-1.json' }),
      ).rejects.toBeInstanceOf(EmptyRemoteBodySPError);
    });

    it('throws WebPageResponseSPError when body is HTML (#12691)', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse('<!DOCTYPE html><html/>'));
      await expect(
        makeApi(adapter).download({ path: 'op-1.json' }),
      ).rejects.toBeInstanceOf(WebPageResponseSPError);
    });

    it('throws RemoteFileNotFoundAPIError when a 200 body is the bare not-found sentence', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse('There is nothing here, sorry.'));
      await expect(
        makeApi(adapter).download({ path: 'op-1.json' }),
      ).rejects.toBeInstanceOf(RemoteFileNotFoundAPIError);
    });

    // A missing file is an ordinary answer: format discovery meets one on every app
    // start. Whether the server is down is asked elsewhere (assertServerAnswers).
    it('reports a missing file without a second request (#12876)', async () => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(new RemoteFileNotFoundAPIError('op-1.json'));
      await expect(
        makeApi(adapter).download({ path: 'op-1.json' }),
      ).rejects.toBeInstanceOf(RemoteFileNotFoundAPIError);
      expect(adapter.request).toHaveBeenCalledTimes(1);
    });
  });

  describe('upload', () => {
    it('rejects empty data upfront', async () => {
      const adapter = makeAdapter();
      await expect(
        makeApi(adapter).upload({ path: 'op-1.json', data: '   ' }),
      ).rejects.toBeInstanceOf(InvalidDataSPError);
      expect(adapter.request).not.toHaveBeenCalled();
    });

    it('uploads when expectedRev matches current content hash', async () => {
      const adapter = makeAdapter();
      const data = 'updated body';
      const currentRev = await md5HashWasm('current body');
      // 1. GET current for conditional check
      adapter.request.mockResolvedValueOnce(okResponse('current body'));
      // 2. PUT new data
      adapter.request.mockResolvedValueOnce(okResponse('', 201));
      // 3. verify GET returns same data we sent
      adapter.request.mockResolvedValueOnce(okResponse(data));

      // First call expects same-rev semantics — force the first GET to return
      // bytes whose hash != expectedRev triggers conflict; here we set
      // expectedRev to the hash of "current body" so PUT proceeds.
      const r = await makeApi(adapter).upload({
        path: 'op-1.json',
        data,
        expectedRev: currentRev,
      });

      expect(r.rev).toBe(await md5HashWasm(data));
      expect(adapter.request).toHaveBeenCalledTimes(3);
    });

    it('uses If-Match atomically when the expected revision is a strong ETag', async () => {
      const adapter = makeAdapter();
      const data = 'updated body';
      // #9030 pre-check: an unchanged getetag needs no body download.
      adapter.request.mockResolvedValueOnce(okResponse(propfindXml('"old-rev"'), 207));
      adapter.request.mockResolvedValueOnce(okResponse('', 204));
      adapter.request.mockResolvedValueOnce(okResponse(data, 200, { etag: '"new-rev"' }));

      const result = await makeApi(adapter).upload({
        path: 'op-1.json',
        data,
        expectedRev: '"old-rev"',
      });

      expect(result.rev).toBe('"new-rev"');
      expect(adapter.request).toHaveBeenCalledTimes(3);
      expect(adapter.request.mock.calls[0]?.[0]).toMatchObject({ method: 'PROPFIND' });
      expect(adapter.request.mock.calls[1]?.[0]).toMatchObject({
        method: 'PUT',
        headers: expect.objectContaining({
          [WebDavHttpHeader.IF_MATCH]: '"old-rev"',
        }),
      });
    });

    it('uses If-None-Match for an atomic create', async () => {
      const adapter = makeAdapter();
      const data = 'new body';
      adapter.request.mockResolvedValueOnce(okResponse('', 201));
      adapter.request.mockResolvedValueOnce(okResponse(data));

      await makeApi(adapter).upload({
        path: 'op-1.json',
        data,
        expectedRev: null,
      });

      expect(adapter.request.mock.calls[0]?.[0]).toMatchObject({
        method: 'PUT',
        headers: expect.objectContaining({
          [WebDavHttpHeader.IF_NONE_MATCH]: '*',
        }),
      });
    });

    it('maps a failed HTTP precondition to RemoteFileChangedUnexpectedly', async () => {
      const adapter = makeAdapter();
      // The pre-check passes; the write then races and loses on `If-Match`.
      adapter.request.mockResolvedValueOnce(okResponse(propfindXml('"stale-rev"'), 207));
      adapter.request.mockRejectedValueOnce(
        new HttpNotOkAPIError(new Response('', { status: 412 })),
      );

      await expect(
        makeApi(adapter).upload({
          path: 'op-1.json',
          data: 'mine',
          expectedRev: '"stale-rev"',
        }),
      ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
      expect(putsOf(adapter)).toHaveLength(1);
    });

    describe('servers that rewrite the ETag they serve (#9154 / #9196)', () => {
      it("completes the upload when the served ETag carries mod_deflate's -gzip suffix", async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, {
          etagSuffix: '-gzip',
          exposeOcEtag: true,
        });
        const api = makeNextcloudApi(adapter);

        // Nextcloud supplies the canonical validator explicitly. The app must
        // not reconstruct it from the opaque, content-coded HTTP ETag.
        const { rev } = await api.download({ path: 'op-1.json' });
        expect(rev).toBe('"abc"');

        await api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev });

        expect(file.body).toBe('my new body');
        // The write stays atomic and costs no retry: one exact conditional PUT
        // using the validator that Nextcloud itself supplied.
        const puts = putsOf(adapter);
        expect(puts).toHaveLength(1);
        expect(puts[0]?.headers?.[WebDavHttpHeader.IF_MATCH]).toBe('"abc"');
      });

      it('still refuses to overwrite a genuine concurrent write', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, {
          etagSuffix: '-gzip',
          exposeOcEtag: true,
        });
        const api = makeNextcloudApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });

        // Another client writes between our download and our upload.
        file.body = 'their body';
        file.tag = 'xyz';

        await expect(
          api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev }),
        ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
        expect(file.body).toBe('their body');
      });

      it('does not treat a derived bare tag as the revision that was downloaded', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc-gzip' };
        const adapter = makeFakeDavServer(file);
        const api = makeNextcloudApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });

        // Entity tags are opaque. `"abc"` is a distinct, newer revision — it
        // must not match merely because the downloaded tag ended in `-gzip`.
        file.body = 'their body';
        file.tag = 'abc';

        await expect(
          api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev }),
        ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
        expect(file.body).toBe('their body');
      });

      it('sends a single unexpanded tag to a compliant server', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file);
        const api = makeApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });

        await api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev });

        const puts = putsOf(adapter);
        expect(puts).toHaveLength(1);
        expect(puts[0]?.headers?.[WebDavHttpHeader.IF_MATCH]).toBe('"abc"');
      });

      it('keeps working once the server re-mangles the tag it just returned', async () => {
        // The rev handed back after an upload is mangled too, so a fix that only
        // recovered once would 412 forever from the second upload on.
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, {
          etagSuffix: '-gzip',
          exposeOcEtag: true,
        });
        const api = makeNextcloudApi(adapter);

        const first = await api.download({ path: 'op-1.json' });
        const { rev } = await api.upload({
          path: 'op-1.json',
          data: 'body two',
          expectedRev: first.rev,
        });
        await api.upload({ path: 'op-1.json', data: 'body three', expectedRev: rev });

        expect(file.body).toBe('body three');
        expect(putsOf(adapter)).toHaveLength(2);
      });

      it('never derives a bare tag, even from a tag that is only the suffix', async () => {
        // `"-gzip"` must not turn into the degenerate `""` either.
        const file: FakeDavFile = { body: 'remote body', tag: '' };
        const adapter = makeFakeDavServer(file, { etagSuffix: '-gzip' });
        const api = makeApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });
        expect(rev).toBe(await md5HashWasm('remote body'));

        await api.upload({ path: 'op-1.json', data: 'mine', expectedRev: rev });

        expect(file.body).toBe('mine');
        expect(headerValue(putsOf(adapter)[0]!, WebDavHttpHeader.IF_MATCH)).toBe(
          undefined,
        );
      });

      it('treats a 412 on an atomic create as a conflict, never a retry', async () => {
        // `expectedRev: null` sends `If-None-Match: *` — a 412 there means the
        // file EXISTS, which must never be resolved by overwriting it.
        const adapter = makeAdapter();
        adapter.request.mockRejectedValueOnce(
          new HttpNotOkAPIError(new Response('', { status: 412 })),
        );

        await expect(
          makeApi(adapter).upload({ path: 'op-1.json', data: 'mine', expectedRev: null }),
        ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
        expect(putsOf(adapter)).toHaveLength(1);
      });
    });

    describe('generic WebDAV behind mod_deflate without OC-ETag (#10808)', () => {
      it('keeps uploading instead of failing every conditional PUT with 412', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, { etagSuffix: '-gzip' });
        const api = makeApi(adapter);

        const first = await api.download({ path: 'op-1.json' });
        const second = await api.upload({
          path: 'op-1.json',
          data: 'body two',
          expectedRev: first.rev,
        });
        // The rev returned after an upload is content-coded too; the next
        // upload must not regress to echoing it.
        await api.upload({
          path: 'op-1.json',
          data: 'body three',
          expectedRev: second.rev,
        });

        expect(file.body).toBe('body three');
        expect(second.rev).toBe(await md5HashWasm('body two'));
        const puts = putsOf(adapter);
        expect(puts).toHaveLength(2);
        for (const put of puts) {
          expect(headerValue(put, WebDavHttpHeader.IF_MATCH)).toBe(undefined);
        }
      });

      it('still refuses to overwrite a concurrent write, via the content hash', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, { etagSuffix: '-gzip' });
        const api = makeApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });

        file.body = 'their body';
        file.tag = 'xyz';

        await expect(
          api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev }),
        ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
        expect(file.body).toBe('their body');
        expect(putsOf(adapter)).toHaveLength(0);
      });

      it('makes the PUT conditional on the OC-ETag ownCloud/Nextcloud send alongside', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, {
          etagSuffix: '-gzip',
          exposeOcEtag: true,
        });
        const api = makeApi(adapter);

        const { rev } = await api.download({ path: 'op-1.json' });
        // Same-second writes keep the tag on these servers, so the rev stays
        // the content hash; the tag only guards the GET→PUT window.
        expect(rev).toBe(await md5HashWasm('remote body'));
        const next = await api.upload({
          path: 'op-1.json',
          data: 'body two',
          expectedRev: rev,
        });
        await api.upload({
          path: 'op-1.json',
          data: 'body three',
          expectedRev: next.rev,
        });

        expect(file.body).toBe('body three');
        expect(
          putsOf(adapter).map((put) => headerValue(put, WebDavHttpHeader.IF_MATCH)),
        ).toEqual(['"abc"', '"tag-1"']);
      });

      it('refuses a concurrent write landing between the content check and the PUT', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, {
          etagSuffix: '-gzip',
          exposeOcEtag: true,
        });
        const serve = adapter.request.getMockImplementation() as (
          raw: unknown,
        ) => Promise<WebDavHttpResponse>;
        adapter.request.mockImplementation(async (raw: unknown) => {
          if ((raw as DavRequest).method === 'PUT' && file.body === 'remote body') {
            file.body = 'their body';
            file.tag = 'xyz';
          }
          return serve(raw);
        });
        const api = makeApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });

        await expect(
          api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev }),
        ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
        expect(file.body).toBe('their body');
      });

      it('ignores OC-ETag while the generic ETag is usable', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, { exposeOcEtag: true });
        const api = makeApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });
        expect(rev).toBe('"abc"');

        await api.upload({ path: 'op-1.json', data: 'mine', expectedRev: rev });
        expect(headerValue(putsOf(adapter)[0]!, WebDavHttpHeader.IF_MATCH)).toBe('"abc"');
      });

      it('never sends a content-coded rev stored by an earlier version in If-Match', async () => {
        // The mismatch is reported as a conflict without a PUT; the adapter's
        // normal retry re-downloads and gets a content-hash rev.
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, { etagSuffix: '-gzip' });
        const api = makeApi(adapter);

        await expect(
          api.upload({ path: 'op-1.json', data: 'mine', expectedRev: '"abc-gzip"' }),
        ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
        expect(putsOf(adapter)).toHaveLength(0);

        const { rev } = await api.download({ path: 'op-1.json' });
        await api.upload({ path: 'op-1.json', data: 'mine', expectedRev: rev });
        expect(file.body).toBe('mine');
      });
    });

    describe('servers that ignore If-Match on PUT (#9030)', () => {
      it('refuses to overwrite a concurrent write', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, { ignoreIfMatch: true });
        const api = makeApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });

        file.body = 'their body';
        file.tag = 'xyz';

        await expect(
          api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev }),
        ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
        expect(file.body).toBe('their body');
        expect(putsOf(adapter)).toHaveLength(0);
      });

      it('checks an unchanged file without downloading its body', async () => {
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, { ignoreIfMatch: true });
        const api = makeApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });

        await api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev });

        expect(file.body).toBe('my new body');
        // The initial download plus the post-upload verification only.
        expect(getsOf(adapter)).toHaveLength(2);
      });

      it('confirms via GET instead of failing when getetag differs from the served ETag', async () => {
        // A false conflict here would repeat on every sync and wedge uploads.
        // A served spelling that is not a content coding stays a strong rev.
        const file: FakeDavFile = { body: 'remote body', tag: 'abc' };
        const adapter = makeFakeDavServer(file, {
          etagSuffix: '-served',
          ignoreIfMatch: true,
        });
        const api = makeApi(adapter);
        const { rev } = await api.download({ path: 'op-1.json' });
        expect(rev).toBe('"abc-served"');

        await api.upload({ path: 'op-1.json', data: 'my new body', expectedRev: rev });

        expect(file.body).toBe('my new body');
        expect(getsOf(adapter)).toHaveLength(3);
      });

      it('does not log a swallowed PROPFIND failure as critical', async () => {
        // The pre-check runs on every upload; a server rejecting PROPFIND
        // must not flood the exportable log while GET still confirms the rev.
        const critical = vi.fn();
        const adapter = makeAdapter();
        adapter.request.mockRejectedValueOnce(
          new HttpNotOkAPIError(new Response('', { status: 405 })),
        );
        adapter.request.mockResolvedValueOnce(okResponse('old', 200, { etag: '"old"' }));
        adapter.request.mockResolvedValueOnce(okResponse('', 204));
        adapter.request.mockResolvedValueOnce(okResponse('mine', 200, { etag: '"new"' }));

        const result = await makeApi(adapter, {
          ...NOOP_SYNC_LOGGER,
          critical,
        }).upload({ path: 'op-1.json', data: 'mine', expectedRev: '"old"' });

        expect(result.rev).toBe('"new"');
        expect(critical).not.toHaveBeenCalled();
      });

      it('treats a file deleted since the download as a conflict', async () => {
        const adapter = makeAdapter();
        adapter.request.mockRejectedValueOnce(
          new RemoteFileNotFoundAPIError('op-1.json'),
        );
        adapter.request.mockRejectedValueOnce(
          new RemoteFileNotFoundAPIError('op-1.json'),
        );

        await expect(
          makeApi(adapter).upload({
            path: 'op-1.json',
            data: 'mine',
            expectedRev: '"old-rev"',
          }),
        ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
        expect(putsOf(adapter)).toHaveLength(0);
      });
    });

    it('throws RemoteFileChangedUnexpectedly when remote hash drift detected', async () => {
      const adapter = makeAdapter();
      // GET returns body whose hash differs from expectedRev
      adapter.request.mockResolvedValueOnce(okResponse('remote-changed'));

      await expect(
        makeApi(adapter).upload({
          path: 'op-1.json',
          data: 'mine',
          expectedRev: 'stale-rev',
        }),
      ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
    });

    it('rejects when a hash-matched file disappeared before upload', async () => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValueOnce(new RemoteFileNotFoundAPIError('op-1.json'));

      await expect(
        makeApi(adapter).upload({
          path: 'op-1.json',
          data: 'new content',
          expectedRev: 'legacy-content-hash',
        }),
      ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
      expect(adapter.request).toHaveBeenCalledTimes(1);
    });

    it('throws RemoteFileChangedUnexpectedly when verify-after-upload hash mismatches', async () => {
      const adapter = makeAdapter();
      const data = 'good';
      // skip conditional (no expectedRev)
      adapter.request.mockResolvedValueOnce(okResponse('', 201)); // PUT
      // Every verification attempt sees the same truncated copy.
      adapter.request.mockResolvedValue(okResponse('truncated'));

      await expect(
        makeApi(adapter).upload({ path: 'op-1.json', data }),
      ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);
    });

    it('creates parent directory on 409 then retries PUT', async () => {
      const adapter = makeAdapter();
      const data = 'fresh';
      // First PUT → 409
      adapter.request.mockRejectedValueOnce(
        new HttpNotOkAPIError(new Response('', { status: 409 })),
      );
      // MKCOL → success
      adapter.request.mockResolvedValueOnce(okResponse('', 201));
      // Retry PUT → success
      adapter.request.mockResolvedValueOnce(okResponse('', 201));
      // verify GET
      adapter.request.mockResolvedValueOnce(okResponse(data));

      const r = await makeApi(adapter).upload({ path: 'sp/op-1.json', data });
      expect(r.rev).toBe(await md5HashWasm(data));
      // PUT + MKCOL + PUT + GET
      expect(adapter.request).toHaveBeenCalledTimes(4);
    });

    // A 409 that persists after we create the parent dir means the
    // Base URL / Sync Folder Path is misconfigured (classic Synology /
    // raw-WebDAV setup mistake). Surface an actionable error instead of a
    // bare `HTTP 409 Conflict` so the user knows what to fix.
    it('throws an actionable WebDavSyncFolderUnusableSPError when 409 persists after creating parent', async () => {
      const adapter = makeAdapter();
      const data = 'fresh';
      // First PUT → 409
      adapter.request.mockRejectedValueOnce(
        new HttpNotOkAPIError(new Response('', { status: 409 })),
      );
      // MKCOL → success
      adapter.request.mockResolvedValueOnce(okResponse('', 201));
      // Retry PUT → 409 again (folder path still unresolvable)
      adapter.request.mockRejectedValueOnce(
        new HttpNotOkAPIError(new Response('', { status: 409 })),
      );

      const err = await makeApi(adapter)
        .upload({ path: 'sp/op-1.json', data })
        .catch((e) => e);
      expect(err).toBeInstanceOf(WebDavSyncFolderUnusableSPError);
      // Privacy-safe + actionable message, no path or response body.
      expect(err.message).toContain('Base URL');
      expect(err.message).toContain('Sync Folder Path');
      expect(err.message).not.toContain('op-1.json');
    });
  });

  /**
   * #9985: STRATO HiDrive answers a GET that reuses the keep-alive connection of
   * the PUT which just succeeded with the PREVIOUS version's body/ETag (and a
   * Content-Length that then truncates, surfacing in Chromium as
   * net::ERR_CONTENT_LENGTH_MISMATCH). The write itself landed, so the read-back
   * is the only thing that is wrong — re-reading is safe and idempotent, and it
   * must never re-issue the PUT.
   */
  describe('post-upload verification resilience (#9985)', () => {
    const makeApiWithDelay = (
      adapter: MockAdapter,
      delay: (ms: number) => Promise<void>,
    ): WebdavApi =>
      new WebdavApi({
        logger: NOOP_SYNC_LOGGER,
        getCfg: async () => cfg,
        httpAdapter: adapter as unknown as WebDavHttpAdapter,
        delay,
      });

    it('re-reads when the verification GET serves the previous version', async () => {
      const adapter = makeAdapter();
      const data = 'the new body';
      adapter.request.mockResolvedValueOnce(okResponse('', 204)); // PUT
      adapter.request.mockResolvedValueOnce(
        okResponse('the previous body', 200, { etag: '"old-rev"' }),
      );
      adapter.request.mockResolvedValueOnce(okResponse(data, 200, { etag: '"new-rev"' }));

      const r = await makeApi(adapter).upload({ path: 'op-1.json', data });

      expect(r.rev).toBe('"new-rev"');
      expect(putsOf(adapter)).toHaveLength(1);
      expect(getsOf(adapter)).toHaveLength(2);
    });

    it('fails when a web page answers the PUT and every verification GET (#12691)', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse('<!DOCTYPE html><html/>'));

      await expect(
        makeApi(adapter).upload({ path: 'op-1.json', data: 'new', expectedRev: null }),
      ).rejects.toBeInstanceOf(WebPageResponseSPError);
    });

    it('re-reads when the verification GET fails at transport level', async () => {
      const adapter = makeAdapter();
      const data = 'the new body';
      adapter.request.mockResolvedValueOnce(okResponse('', 204)); // PUT
      adapter.request.mockRejectedValueOnce(
        new HttpNotOkAPIError(new Response('', { status: 500 })),
      );
      adapter.request.mockResolvedValueOnce(okResponse(data));

      const r = await makeApi(adapter).upload({ path: 'op-1.json', data });

      expect(r.rev).toBe(await md5HashWasm(data));
      expect(putsOf(adapter)).toHaveLength(1);
    });

    it('re-reads when the verification GET returns an empty body', async () => {
      const adapter = makeAdapter();
      const data = 'the new body';
      adapter.request.mockResolvedValueOnce(okResponse('', 204)); // PUT
      adapter.request.mockResolvedValueOnce(okResponse(''));
      adapter.request.mockResolvedValueOnce(okResponse(data));

      const r = await makeApi(adapter).upload({ path: 'op-1.json', data });

      expect(r.rev).toBe(await md5HashWasm(data));
      expect(putsOf(adapter)).toHaveLength(1);
    });

    it('re-reads when the verification GET 404s right after a successful PUT', async () => {
      const adapter = makeAdapter();
      const data = 'the new body';
      adapter.request.mockResolvedValueOnce(okResponse('', 204)); // PUT
      adapter.request.mockRejectedValueOnce(new RemoteFileNotFoundAPIError('op-1.json'));
      adapter.request.mockResolvedValueOnce(okResponse(data));

      const r = await makeApi(adapter).upload({ path: 'op-1.json', data });

      expect(r.rev).toBe(await md5HashWasm(data));
      expect(putsOf(adapter)).toHaveLength(1);
    });

    it('still reports a conflict when every attempt disagrees, without re-PUTting', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValueOnce(okResponse('', 204)); // PUT
      // A genuine concurrent write stays visible on every re-read.
      adapter.request.mockResolvedValue(okResponse('another clients body'));

      await expect(
        makeApi(adapter).upload({ path: 'op-1.json', data: 'mine' }),
      ).rejects.toBeInstanceOf(RemoteFileChangedUnexpectedly);

      expect(putsOf(adapter)).toHaveLength(1);
      expect(getsOf(adapter)).toHaveLength(3);
    });

    it('surfaces the transport error when every attempt fails to read', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValueOnce(okResponse('', 204)); // PUT
      adapter.request.mockRejectedValue(new AuthFailSPError('Authentication failed'));

      await expect(
        makeApi(adapter).upload({ path: 'op-1.json', data: 'mine' }),
      ).rejects.toBeInstanceOf(AuthFailSPError);
      expect(putsOf(adapter)).toHaveLength(1);
    });

    it('waits between verification attempts instead of hammering the server', async () => {
      const waited: number[] = [];
      const adapter = makeAdapter();
      const data = 'the new body';
      adapter.request.mockResolvedValueOnce(okResponse('', 204)); // PUT
      adapter.request.mockResolvedValueOnce(okResponse('stale'));
      adapter.request.mockResolvedValueOnce(okResponse(data));

      await makeApiWithDelay(adapter, async (ms) => {
        waited.push(ms);
      }).upload({ path: 'op-1.json', data });

      expect(waited).toHaveLength(1);
      expect(waited[0]).toBeGreaterThan(0);
    });

    it('sends no Cache-Control request header on the verification GET', async () => {
      // `Cache-Control` is not a CORS-safelisted request header, so on the web
      // build it forces a preflight many WebDAV servers reject — turning every
      // upload verification into a genuine CORS failure. The fetch path already
      // passes `cache: 'no-store'` and the native path adds its own no-cache
      // headers, so the API layer must not add one of its own.
      const adapter = makeAdapter();
      const data = 'body';
      adapter.request.mockResolvedValueOnce(okResponse('', 204)); // PUT
      adapter.request.mockResolvedValueOnce(okResponse(data));

      await makeApi(adapter).upload({ path: 'op-1.json', data });

      const verifyGet = getsOf(adapter).at(-1) as DavRequest;
      expect(headerValue(verifyGet, WebDavHttpHeader.CACHE_CONTROL)).toBeUndefined();
    });
  });

  describe('remove', () => {
    it('issues a DELETE for the full path', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse('', 204));
      await makeApi(adapter).remove('op-1.json');
      const call = adapter.request.mock.calls[0]?.[0] as { method: string };
      expect(call.method).toBe('DELETE');
    });
  });

  describe('assertServerAnswers (#12876)', () => {
    const requestsOf = (adapter: MockAdapter): string[] =>
      adapter.request.mock.calls.map(([raw]) => {
        const { method, url } = raw as DavRequest & { url: string };
        return `${method} ${new URL(url).pathname}`;
      });
    const httpError = (status: number): HttpNotOkAPIError =>
      new HttpNotOkAPIError(new Response('', { status }));

    it('asks the base address for its properties', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse(sampleListing, 207));
      await makeApi(adapter).assertServerAnswers('/sp/DEV/');
      expect(requestsOf(adapter)).toEqual(['PROPFIND /dav/']);
      const request = adapter.request.mock.calls[0]?.[0] as DavRequest;
      expect(request.headers?.[WebDavHttpHeader.DEPTH]).toBe('0');
    });

    // Sync does not need PROPFIND, so a server may refuse it and still work.
    it.each([
      ['401', new AuthFailSPError('Authentication failed (HTTP 401)')],
      ['403', httpError(403)],
      ['405', httpError(405)],
      ['501', httpError(501)],
      ['an answer that CORS hides', new PotentialCorsError('dav.example.com')],
    ])('counts a refusal with %s as an answer', async (_refusal, error) => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(error);
      await makeApi(adapter).assertServerAnswers('sp');
      expect(requestsOf(adapter)).toEqual([
        'PROPFIND /dav/',
        'PROPFIND /dav/sp/',
        'GET /dav/sp/',
      ]);
    });

    it('looks for a server that only starts below the base address', async () => {
      const adapter = makeAdapter();
      adapter.request.mockImplementation(async (raw: unknown) => {
        if ((raw as { url: string }).url.endsWith('/dav/files/alice/sp/')) {
          return okResponse(sampleListing, 207);
        }
        throw new RemoteFileNotFoundAPIError('dav.example.com');
      });
      await makeApi(adapter).assertServerAnswers('files/alice/sp');
      expect(requestsOf(adapter)).toEqual([
        'PROPFIND /dav/',
        'PROPFIND /dav/files/alice/sp/',
      ]);
    });

    it('counts it as an answer that the server creates the missing sync folder', async () => {
      const adapter = makeAdapter();
      adapter.request.mockImplementation(async (raw: unknown) => {
        if ((raw as DavRequest).method === 'MKCOL') return okResponse('', 201);
        throw new RemoteFileNotFoundAPIError('dav.example.com');
      });
      await makeApi(adapter).assertServerAnswers('/');
      expect(requestsOf(adapter).slice(-2)).toEqual(['GET /dav/', 'MKCOL /dav/']);
    });

    it('counts it as an answer that the server misses a folder above', async () => {
      const adapter = makeAdapter();
      adapter.request.mockImplementation(async (raw: unknown) => {
        if ((raw as DavRequest).method === 'MKCOL') throw httpError(409);
        throw new RemoteFileNotFoundAPIError('dav.example.com');
      });
      await makeApi(adapter).assertServerAnswers('sp');
      expect(requestsOf(adapter).at(-1)).toBe('MKCOL /dav/sp/');
    });

    // It has a home page at the base address, but not the sync folder.
    it.each([
      ['refuses WebDAV methods', true],
      ['ignores the method', false],
    ])('is not satisfied by a website that %s', async (_name, isRefusing) => {
      const adapter = makeAdapter();
      adapter.request.mockImplementation(async (raw: unknown) => {
        const { method, url } = raw as DavRequest & { url: string };
        if (isRefusing && method !== 'GET') throw httpError(405);
        if (url.endsWith('/dav/')) return okResponse('<html>Welcome</html>');
        throw new RemoteFileNotFoundAPIError('dav.example.com');
      });
      await expect(makeApi(adapter).assertServerAnswers('sp')).rejects.toBeInstanceOf(
        NetworkUnavailableSPError,
      );
    });

    it.each([
      ['404', new RemoteFileNotFoundAPIError('dav.example.com')],
      ['502', httpError(502)],
      ['503', httpError(503)],
      ['no response', new NetworkUnavailableSPError('Network request failed.')],
    ])('throws when every request gets %s', async (_answer, error) => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(error);
      const result = makeApi(adapter).assertServerAnswers('sp');
      await expect(result).rejects.toBeInstanceOf(NetworkUnavailableSPError);
      // Logged, so it must not carry the user's server or folder.
      await expect(result).rejects.toThrow(/^[^/]*WebDAV server is not available[^/]*$/);
      expect(requestsOf(adapter)).toEqual([
        'PROPFIND /dav/',
        'PROPFIND /dav/sp/',
        'GET /dav/sp/',
        'MKCOL /dav/sp/',
      ]);
    });
  });

  describe('testConnection', () => {
    it('returns success on 207', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse(sampleListing, 207));
      const r = await makeApi(adapter).testConnection(cfg);
      expect(r.success).toBe(true);
    });

    // `printf 'e2e-euro:pw-€-e2e' | base64`; `btoa` on the raw string throws.
    it('sends credentials beyond Latin-1 as UTF-8', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse(sampleListing, 207));
      const r = await makeApi(adapter).testConnection({
        ...cfg,
        userName: 'e2e-euro',
        password: 'pw-€-e2e',
      });
      expect(r.success).toBe(true);
      expect(adapter.request.mock.calls[0]?.[0].headers.Authorization).toBe(
        'Basic ZTJlLWV1cm86cHct4oKsLWUyZQ==',
      );
    });

    // Regression: issue #7617. The probe must hit the WebDAV base ROOT,
    // not `baseUrl + syncFolderPath`. On a first-time setup the sync
    // folder does not exist yet (created lazily on first upload), so
    // probing it would 404 and falsely fail an otherwise valid config.
    it('probes the base root, not the configured sync folder', async () => {
      const adapter = makeAdapter();
      adapter.request.mockResolvedValue(okResponse(sampleListing, 207));
      const r = await makeApi(adapter).testConnection(cfg);
      expect(r.success).toBe(true);
      expect(adapter.request).toHaveBeenCalledTimes(1);
      const arg = adapter.request.mock.calls[0][0] as { url: string };
      expect(arg.url).toBe('https://dav.example.com/dav/');
      expect(arg.url).not.toContain('/sp');
      // ...but the result still reports the configured sync folder (where
      // data will sync), NOT the probed root — UI invariant.
      expect(r.fullUrl).toBe('https://dav.example.com/dav/sp');
    });

    // A wrong username / base path makes the base root itself 404 on
    // Nextcloud — that is a genuine misconfig and must still fail.
    it('returns success: false when the base root is 404 (wrong base/username)', async () => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(
        new RemoteFileNotFoundAPIError('https://dav.example.com/dav/'),
      );
      const r = await makeApi(adapter).testConnection(cfg);
      expect(r.success).toBe(false);
    });

    // Issue #7617 follow-up: a 404 must surface a readable, actionable
    // message + a 404 errorCode discriminator (so the Nextcloud UI can show
    // its "Username is not your email" hint). The old behaviour leaked the
    // bare scrubbed host as the message, which users misread as a stripped
    // URL. The message must NOT echo the host/URL.
    it('maps a 404 to a readable message + errorCode 404 (not the bare host)', async () => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(
        new RemoteFileNotFoundAPIError('dav.example.com'),
      );
      const r = await makeApi(adapter).testConnection(cfg);
      expect(r.success).toBe(false);
      expect(r.errorCode).toBe(404);
      expect(r.error).toContain('404');
      expect(r.error).not.toBe('dav.example.com');
      expect(r.error).not.toContain('dav.example.com');
    });

    // Safety invariant for #7617: relaxing the folder check must NOT let a
    // bad password through. A 401 on the base root surfaces as
    // AuthFailSPError and must still fail the test (its readable message
    // passes through unchanged; only the 404 case is remapped).
    it('returns success: false on bad credentials (401 → AuthFailSPError)', async () => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(
        new AuthFailSPError('Authentication failed (HTTP 401)'),
      );
      const r = await makeApi(adapter).testConnection(cfg);
      expect(r.success).toBe(false);
      expect(r.error).toContain('401');
    });

    it('returns success: false with user-facing error + fullUrl on failure', async () => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(new Error('Network unreachable'));
      const r = await makeApi(adapter).testConnection(cfg);
      expect(r.success).toBe(false);
      expect(r.error).toBe('Network unreachable');
      expect(r.fullUrl).toContain('dav.example.com');
    });

    // Issue #8053: on native platforms the adapter wraps a thrown native
    // request error (SSL/timeout/DNS) into WebDavNativeRequestError carrying a
    // readable, already-redacted message. testConnection must surface that
    // message verbatim as `result.error` so the "Test connection" snackbar
    // shows something actionable instead of "Unknown error". This guards the
    // seam between the adapter (proven to redact in webdav-http-adapter.spec)
    // and the user-facing return value.
    it('surfaces a native WebDavNativeRequestError message to the user', async () => {
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(
        new WebDavNativeRequestError(
          'SSL error: Trust anchor for certification path not found',
          'SSL_ERROR',
        ),
      );
      const r = await makeApi(adapter).testConnection(cfg);
      expect(r.success).toBe(false);
      expect(r.error).toBe('SSL error: Trust anchor for certification path not found');
      expect(r.error).not.toBe('Unknown error');
      expect(r.fullUrl).toContain('dav.example.com');
    });

    it('privacy invariant: logger meta on failure carries no raw error / URL', async () => {
      const calls: Array<{ msg: string; meta?: unknown }> = [];
      const push = (msg: string, meta?: unknown): void => {
        calls.push({ msg, meta });
      };
      const logger: SyncLogger = {
        ...NOOP_SYNC_LOGGER,
        normal: push,
        critical: push,
      };
      const adapter = makeAdapter();
      adapter.request.mockRejectedValue(
        new Error('Embedded https://user:pass@dav.example.com/dav/?token=secret'),
      );
      await makeApi(adapter, logger).testConnection(cfg);

      // The returned error string is user-facing and intentionally readable;
      // privacy invariant lives on the logger side. testConnection logs at
      // `normal` (not `critical`) since misconfig retries are expected, but
      // either level the meta must be structured.
      const meta = calls[0]?.meta as { errorName?: string };
      expect(meta?.errorName).toBe('Error');
      expect(JSON.stringify(calls)).not.toContain('user:pass');
      expect(JSON.stringify(calls)).not.toContain('secret');
    });
  });

  describe('_buildFullPath (via download)', () => {
    it('throws MissingCredentialsSPError when baseUrl is missing', async () => {
      const adapter = makeAdapter();
      const api = makeApi(adapter, NOOP_SYNC_LOGGER, {
        ...cfg,
        baseUrl: '',
      } as WebdavPrivateCfg);
      await expect(api.download({ path: '/' })).rejects.toBeInstanceOf(
        MissingCredentialsSPError,
      );
    });

    it('throws InvalidDataSPError for paths with .. (no path echo in message)', async () => {
      const adapter = makeAdapter();
      const api = makeApi(adapter);
      try {
        await api.download({ path: '../escape' });
        expect.fail('expected throw');
      } catch (e) {
        expect(e).toBeInstanceOf(InvalidDataSPError);
        expect((e as Error).message).not.toContain('../escape');
      }
    });
  });
});
