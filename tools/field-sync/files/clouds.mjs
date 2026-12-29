// Stand-ins for the parts of Dropbox and OneDrive that the app uses, written from their
// documentation. They refuse outdated writes, slow down and limit as documented:
// - Dropbox: /files/upload with `add` or `update`, 409 path/conflict, "nothing gets written;
//   no conflict" for the same content, 429 too_many_write_operations with retry_after when two
//   writes meet in one account (docs.dropboxapi.com, files/upload and performance).
// - OneDrive: PUT content with If-Match. Microsoft does not document that header for this
//   request; 412 is from its general page on errors. 429 with Retry-After.
// Not documented for either, so assumed: a file changes in one step, and an upload that
// breaks off leaves nothing behind.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const json = (status, body, headers = {}) => ({
  status,
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

export class Cloud {
  files = new Map();
  /** Tests set these. */
  latency = [5, 60];
  random = Math.random;
  /** Part of the writes that meet another one and are told to wait. */
  limitRate = 0.3;
  retryAfter = 0.05;
  /** A planted fault: accepts everything, like some WebDAV servers. */
  ignoresRevisions = false;
  count = { requests: 0, up: 0, down: 0, refused: 0, limited: 0 };
  _writing = 0;

  constructor(kind) {
    this.kind = kind;
  }
  /** A `fetch` for the app's provider. */
  fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
    const h = Object.fromEntries(
      [...new Headers(headers)].map(([k, v]) => [k.toLowerCase(), v]),
    );
    const {
      status,
      headers: out,
      body: text,
    } = await this.handle(String(url), method, h, body);
    return new Response(status === 204 ? null : text, { status, headers: out });
  };
  async handle(url, method, headers, body) {
    this.count.requests++;
    this.count.up += body?.length ?? 0;
    const [min, max] = this.latency;
    await sleep(min + this.random() * (max - min));
    const answer = await (this.kind === 'dropbox'
      ? this._dropbox(new URL(url), headers, body)
      : this._oneDrive(new URL(url), method, headers, body));
    this.count.down += answer.body?.length ?? 0;
    // The way back takes time, too: by then the file may be another one.
    await sleep((min + this.random() * (max - min)) / 2);
    return answer;
  }
  _isLimited() {
    const isLimited = this._writing > 1 && this.random() < this.limitRate;
    if (isLimited) this.count.limited++;
    return isLimited;
  }
  async _write(name, body, isAllowed) {
    this._writing++;
    try {
      if (this._isLimited()) return 'limited';
      const [min, max] = this.latency;
      await sleep(min + this.random() * (max - min));
      const was = this.files.get(name);
      if (!this.ignoresRevisions && !isAllowed(was)) {
        this.count.refused++;
        return 'refused';
      }
      const file = {
        at: Date.now(),
        text: body,
        at: Date.now(),
        rev: `${(++n).toString(16).padStart(9, '0')}a`,
      };
      this.files.set(name, file);
      return file;
    } finally {
      this._writing--;
    }
  }

  async _dropbox({ pathname }, headers, body) {
    if (!headers.authorization)
      return json(401, { error_summary: 'invalid_access_token/' });
    if (pathname === '/oauth2/token')
      return json(200, { access_token: 'a', expires_in: 1e4 });
    const arg = JSON.parse(headers['dropbox-api-arg'] ?? body ?? '{}');
    const file = this.files.get(arg.path);
    const metaOf = (f) => ({
      '.tag': 'file',
      server_modified: new Date(f.at).toISOString(),
      name: arg.path,
      rev: f.rev,
      size: Buffer.byteLength(f.text),
    });
    const none = json(409, {
      error_summary: 'path/not_found/..',
      error: { '.tag': 'path', path: { '.tag': 'not_found' } },
    });
    switch (pathname) {
      case '/2/files/get_metadata':
        return file ? json(200, metaOf(file)) : none;
      case '/2/files/download':
        return file
          ? {
              status: 200,
              headers: { 'dropbox-api-result': JSON.stringify(metaOf(file)) },
              body: file.text,
            }
          : none;
      case '/2/files/upload': {
        if (file?.text === body) return json(200, metaOf(file));
        const { mode } = arg;
        const done = await this._write(arg.path, body, (was) =>
          mode['.tag'] === 'overwrite'
            ? true
            : mode['.tag'] === 'add'
              ? !was
              : was?.rev === mode.update,
        );
        if (done === 'limited')
          return json(
            429,
            {
              error_summary: 'too_many_write_operations/.',
              error: {
                reason: { '.tag': 'too_many_write_operations' },
                retry_after: this.retryAfter,
              },
            },
            { 'retry-after': '1' },
          );
        if (done === 'refused')
          return json(409, {
            error_summary: 'path/conflict/file/..',
            error: {
              '.tag': 'path',
              reason: { '.tag': 'conflict', conflict: { '.tag': 'file' } },
            },
          });
        return json(200, metaOf(done));
      }
      case '/2/files/delete_v2':
        if (!file) return json(409, { error_summary: 'path_lookup/not_found/' });
        this.files.delete(arg.path);
        return json(200, { metadata: metaOf(file) });
      default:
        return json(400, { error_summary: `unknown ${pathname}` });
    }
  }

  async _oneDrive({ pathname, searchParams }, method, headers, body) {
    if (!headers.authorization)
      return json(401, { error: { code: 'InvalidAuthenticationToken' } });
    const match = /approot:\/(.+?)(:(\/content)?)?$/.exec(decodeURIComponent(pathname));
    const name = match?.[1];
    // The folder of the app is always there.
    if (!match || !/\.json$/.test(name)) return json(200, { id: 'folder', folder: {} });
    const file = this.files.get(name);
    const none = json(404, { error: { code: 'itemNotFound' } });
    const metaOf = (f) => ({
      id: name,
      eTag: `"{${f.rev}},1"`,
      size: Buffer.byteLength(f.text),
    });
    if (method === 'GET')
      return !file
        ? none
        : match[3]
          ? { status: 200, headers: {}, body: file.text }
          : json(200, metaOf(file));
    if (method === 'DELETE') {
      if (!file) return none;
      this.files.delete(name);
      return { status: 204, headers: {}, body: '' };
    }
    const fails = searchParams.get('@microsoft.graph.conflictBehavior') === 'fail';
    const done = await this._write(name, body, (was) =>
      headers['if-match']
        ? !!was && metaOf(was).eTag === headers['if-match']
        : !(fails && was),
    );
    if (done === 'limited')
      return json(
        429,
        { error: { code: 'activityLimitReached' } },
        { 'retry-after': '1' },
      );
    if (done === 'refused')
      return headers['if-match']
        ? json(412, { error: { code: 'resourceModified' } })
        : json(409, { error: { code: 'nameAlreadyExists' } });
    return json(200, metaOf(done));
  }
}
