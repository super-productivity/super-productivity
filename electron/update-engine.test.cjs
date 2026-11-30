const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { promises: fs } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const {
  HttpExecutor,
  configureRequestUrl,
  configureRequestOptions,
} = require('builder-util-runtime');
const { NsisUpdater } = require('electron-updater/out/NsisUpdater');

require('ts-node/register/transpile-only');
const { configureUpdateEngine } = require('./update-engine.ts');
const { DesktopUpdateEngine } = require('./desktop-update-engine.ts');
const { DesktopUpdateCoordinator } = require('./desktop-update-coordinator.ts');

// Exercise the installed engine/provider/cache/hash pipeline over real HTTP.
// Only Electron's transport and OS signature verification are substituted;
// these tests do not establish signed Windows or macOS installability.
class NodeHttpExecutor extends HttpExecutor {
  createRequest(options, callback) {
    return http.request(options, callback);
  }

  download(url, destination, options) {
    return options.cancellationToken.createPromise((resolve, reject, onCancel) => {
      const requestOptions = { headers: options.headers || undefined };
      configureRequestUrl(url, requestOptions);
      configureRequestOptions(requestOptions);
      this.doDownload(
        requestOptions,
        {
          destination,
          options,
          onCancel,
          callback: (error) => (error ? reject(error) : resolve(destination)),
          responseHandler: null,
        },
        0,
      );
    });
  }
}

const setup = async (t, { stagingPercentage, existingId = false } = {}) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'sp-updater-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  if (existingId) {
    await fs.writeFile(
      path.join(directory, '.updaterId'),
      '46682a8c-8088-4e1e-81a7-e5ba02666c70',
    );
  }
  const bytes = Buffer.from('synthetic installer: never execute');
  const hash = createHash('sha512').update(bytes).digest('base64');
  const requests = [];
  const release = { version: '2.0.0', minimumSystemVersion: undefined };
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    if (req.url.startsWith('/feed/setup.exe')) {
      res.writeHead(302, { location: '/installer.exe' });
      res.end();
    } else if (req.url.startsWith('/feed/')) {
      res.writeHead(302, { location: '/metadata.yml' });
      res.end();
    } else if (req.url === '/metadata.yml') {
      res.end(
        `version: ${release.version}\nfiles:\n  - url: setup.exe\n    sha512: ${hash}\n    size: ${bytes.length}\n${release.minimumSystemVersion ? `minimumSystemVersion: ${release.minimumSystemVersion}\n` : ''}${stagingPercentage === undefined ? '' : `stagingPercentage: ${stagingPercentage}\n`}`,
      );
    } else if (req.url === '/installer.exe') {
      res.end(bytes);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const configPath = path.join(directory, 'app-update.yml');
  await fs.writeFile(
    configPath,
    'updaterCacheDirName: test-cache\npublisherName: Test Publisher\n',
  );
  const quitHandlers = [];
  const app = {
    version: '1.0.0',
    name: 'updater-test',
    isPackaged: true,
    userDataPath: directory,
    baseCachePath: directory,
    appUpdateConfigPath: configPath,
    whenReady: async () => {},
    onQuit: (handler) => quitHandlers.push(handler),
  };
  const updater = new NsisUpdater(undefined, app);
  updater.httpExecutor = new NodeHttpExecutor();
  configureUpdateEngine(updater);
  updater.setFeedURL({
    provider: 'generic',
    url: `http://127.0.0.1:${server.address().port}/feed/`,
  });
  // This seam must remain visible: real signature tests require signed artifacts.
  updater.verifyUpdateCodeSignature = async () => null;
  return { updater, directory, requests, quitHandlers, bytes, release };
};

const assertNoIdentity = (requests) => {
  assert.ok(requests.length >= 2, 'must inspect initial and redirected requests');
  for (const request of requests) {
    assert.equal(request.headers['x-user-staging-id'], undefined);
    assert.doesNotMatch(request.url, /updaterId|staging|46682a8c/);
  }
};

test('explicit engine policy disables unsolicited downloads, installs and downgrades', async (t) => {
  const { updater, requests } = await setup(t);
  assert.equal(updater.autoDownload, false);
  assert.equal(updater.autoInstallOnAppQuit, false);
  assert.equal(updater.allowPrerelease, false);
  assert.equal(updater.allowDowngrade, false);
  assert.equal(updater.disableWebInstaller, true);
  assert.equal(updater.disableDifferentialDownload, true);
  assert.equal(requests.length, 0, 'configuration alone must make no requests');
});

test('real check and download send no identity through redirects or create an updater ID', async (t) => {
  const { updater, directory, requests, quitHandlers, bytes } = await setup(t);
  const result = await updater.checkForUpdates();
  assert.equal(result.isUpdateAvailable, true);
  assert.equal(result.downloadPromise, null);
  assert.equal(
    requests.some((request) => request.url.endsWith('.exe')),
    false,
  );
  const files = await updater.downloadUpdate();
  assert.deepEqual(await fs.readFile(files[0]), bytes);
  assertNoIdentity(requests);
  await assert.rejects(fs.access(path.join(directory, '.updaterId')), { code: 'ENOENT' });
  assert.equal(
    quitHandlers.length,
    0,
    'a cached update must not register an install-on-quit handler',
  );
});

test('legacy updater ID is never transmitted', async (t) => {
  const { updater, requests } = await setup(t, { existingId: true });
  await updater.checkForUpdates();
  assertNoIdentity(requests);
});

for (const previousCandidate of [false, true]) {
  test(`unsupported OS never admits or downloads a candidate (previous candidate: ${previousCandidate})`, async (t) => {
    const { updater, release, requests } = await setup(t);
    const engine = new DesktopUpdateEngine(() => {});
    // Test-only fixed-feed transport substitution. Keep the actual upstream
    // availability decision, including its retained old provider descriptor.
    engine._updater = updater;
    const coordinator = new DesktopUpdateCoordinator({
      capability: 'self-install',
      currentVersion: '1.0.0',
      loadPreferences: async () => ({}),
      savePreferences: async () => {},
      fetchLatest: (signal) => engine.check(signal),
      download: (signal, onProgress) => engine.download(signal, onProgress),
      onState: () => {},
    });
    t.after(() => coordinator.dispose());
    if (previousCandidate) {
      assert.equal((await coordinator.check(true)).status, 'available');
      release.version = '3.0.0';
    }
    release.minimumSystemVersion = '9999.0.0';
    const state = await coordinator.check(true);
    assert.equal(state.status, 'upToDate');
    assert.equal(state.version, '1.0.0');
    await coordinator.download();
    await assert.rejects(engine.download(new AbortController().signal, () => {}));
    assert.equal(
      requests.some((request) => request.url.includes('.exe')),
      false,
    );
  });
}

for (const percentage of [0, 50, 100, 'invalid']) {
  test(`percentage rollout ${percentage} is rejected without identity creation`, async (t) => {
    const { updater, directory, requests } = await setup(t, {
      stagingPercentage: percentage,
    });
    await assert.rejects(updater.checkForUpdates(), {
      code: 'ERR_UPDATER_STAGED_ROLLOUT_UNSUPPORTED',
    });
    assertNoIdentity(requests);
    await assert.rejects(fs.access(path.join(directory, '.updaterId')), {
      code: 'ENOENT',
    });
  });
}
