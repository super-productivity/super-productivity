import { IS_OWN_TEST_APP } from './own-test';
import { app, ipcMain, net } from 'electron';
import { log, warn } from 'electron-log/main';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, rmdir } from 'node:fs/promises';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import { promisify } from 'node:util';
import { closeWinAndQuit, getWin } from './main-window';
import { getDistChannel } from './shared-with-frontend/get-dist-channel';
import { IPC } from './shared-with-frontend/ipc-events.const';
import { isNewerVersion } from './shared-with-frontend/is-newer-version';
import { quitApp } from './various-shared';

/**
 * Self-update of the Windows installer build (#11932), installed for one user.
 *
 * The renderer only asks for "download" and "install": the address, the version
 * and all checks live here, so a plugin that calls the bridge can at most start
 * an update to the genuine latest release. Every failure leaves the installed
 * version untouched, and the renderer then offers the download page.
 *
 * Privacy: two bare requests to GitHub, without cookies or an installation id.
 */
const RELEASE_API_URL =
  'https://api.github.com/repos/super-productivity/super-productivity/releases/latest';
const RELEASE_DOWNLOAD_URL =
  'https://github.com/super-productivity/super-productivity/releases/download';
const SETUP_NAME = 'Super-Productivity-Setup.exe';
const RELEASE_TAG_REGEX = /^v(\d+\.\d+\.\d+)$/;

// SignPath signs many open source projects with this same name, so the product
// name inside the signed file has to match as well.
const SIGNER_REGEX = /^CN=SignPath Foundation(,|$)/;
const PRODUCT_NAME = 'Super Productivity';

// Where the installer registers itself: UUID.v5(appId) in electron-builder's
// NsisTarget. Pinned by self-update.test.cjs.
export const NSIS_INSTALL_KEY = 'Software\\50dcac04-ae56-5b20-97aa-2c97dcd03d4b';

const STALL_TIMEOUT_MS = 60_000;
// The quit can wait for the finish-day question and the last sync. When it is
// canceled there, a much later quit must not install and reopen the app.
const RESTART_REQUEST_TTL_MS = 10 * 60_000;

interface SetupAsset {
  version: string;
  size: number;
  sha256: string;
}

let readySetupPath: string | undefined;
let restartRequestedAt = -Infinity;
let runningDownload: Promise<string | null> | undefined;
let cleanup: Promise<void> = Promise.resolve();

const getUpdateDir = (): string =>
  path.join(app.getPath('temp'), 'super-productivity-update');

const isWindowsInstallerBuild = (): boolean =>
  app.isPackaged && getDistChannel() === 'win-nsis' && !IS_OWN_TEST_APP;

const runPowerShell = async (
  script: string,
  env: Record<string, string>,
): Promise<string> => {
  // A PSModulePath inherited from PowerShell 7 keeps Windows PowerShell from
  // loading its own modules; without the variable it uses its defaults.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'),
  );
  const { stdout } = await promisify(execFile)(
    path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...inherited, ...env }, timeout: 60_000, windowsHide: true },
  );
  return stdout.trim();
};

/**
 * Whether this copy was installed by the installer for the current user only. An
 * installation for all users needs admin rights to change, so it stays manual.
 */
const isSelfUpdateSupported = async (): Promise<boolean> => {
  if (!isWindowsInstallerBuild()) {
    return false;
  }
  const installDir = path.dirname(app.getPath('exe'));
  try {
    // Compared inside PowerShell, because its output garbles non-ASCII paths.
    const isRegistered = await runPowerShell(
      `$key = '${NSIS_INSTALL_KEY}'
$user = (Get-ItemProperty -LiteralPath "HKCU:\\$key" -ErrorAction SilentlyContinue).InstallLocation
$machine = (Get-ItemProperty -LiteralPath "HKLM:\\$key" -ErrorAction SilentlyContinue).InstallLocation
[bool]($user -and -not $machine -and ($user.TrimEnd('\\') -eq $env:SP_INSTALL_DIR))`,
      { SP_INSTALL_DIR: installDir },
    );
    if (isRegistered !== 'True') {
      return false;
    }
    // Chosen by an admin, the folder can be read-only for the user.
    await rmdir(await mkdtemp(path.join(installDir, '.update-check-')));
    return true;
  } catch (e) {
    warn('Self-update not available', e);
    return false;
  }
};

const fetchLatestSetup = async (): Promise<SetupAsset> => {
  const response = await net.fetch(RELEASE_API_URL, {
    headers: { accept: 'application/vnd.github+json' },
    credentials: 'omit',
    signal: AbortSignal.timeout(STALL_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Release request failed with ${response.status}`);
  }
  const release = (await response.json()) as {
    tag_name?: string;
    assets?: { name?: string; size?: number; digest?: string }[];
  };
  const version = RELEASE_TAG_REGEX.exec(release.tag_name ?? '')?.[1];
  const asset = release.assets?.find(({ name }) => name === SETUP_NAME);
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? '')?.[1];
  if (!version || !asset?.size || !sha256) {
    throw new Error('Release has no usable installer');
  }
  if (!isNewerVersion(version, app.getVersion())) {
    throw new Error('Release is not newer than this version');
  }
  return { version, size: asset.size, sha256 };
};

const downloadSetup = async (
  { version, size, sha256 }: SetupAsset,
  targetPath: string,
): Promise<void> => {
  const partPath = `${targetPath}.part`;
  const abort = new AbortController();
  const stallTimer = setTimeout(
    () => abort.abort(new Error('Download stalled')),
    STALL_TIMEOUT_MS,
  );
  try {
    const response = await net.fetch(
      `${RELEASE_DOWNLOAD_URL}/v${version}/${SETUP_NAME}`,
      { credentials: 'omit', cache: 'no-store', signal: abort.signal },
    );
    if (!response.ok || !response.body) {
      throw new Error(`Download failed with ${response.status}`);
    }
    const hash = createHash('sha256');
    let received = 0;
    let lastPercent = -1;
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream),
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          stallTimer.refresh();
          hash.update(chunk);
          received += chunk.length;
          if (received > size) {
            throw new Error('Download is larger than announced');
          }
          const percent = Math.floor((received / size) * 100);
          if (percent !== lastPercent) {
            lastPercent = percent;
            getWin().webContents.send(IPC.SELF_UPDATE_PROGRESS, percent);
          }
          yield chunk;
        }
      },
      createWriteStream(partPath),
      { signal: abort.signal },
    );
    if (hash.digest('hex') !== sha256) {
      throw new Error('Download does not match the published checksum');
    }
    await rename(partPath, targetPath);
  } finally {
    clearTimeout(stallTimer);
    await rm(partPath, { force: true });
  }
};

const isSetupComplete = async (setupPath: string, sha256: string): Promise<boolean> => {
  if (!existsSync(setupPath)) {
    return false;
  }
  const hash = createHash('sha256');
  await pipeline(createReadStream(setupPath), hash);
  return hash.digest('hex') === sha256;
};

const assertGenuineSetup = async (setupPath: string, version: string): Promise<void> => {
  const { status, signer, product, productVersion } = JSON.parse(
    await runPowerShell(
      `$signature = Get-AuthenticodeSignature -LiteralPath $env:SP_SETUP_PATH
$info = (Get-Item -LiteralPath $env:SP_SETUP_PATH).VersionInfo
@{
  status = "$($signature.Status)"
  signer = "$($signature.SignerCertificate.Subject)"
  product = "$($info.ProductName)".Trim()
  productVersion = "$($info.ProductVersion)".Trim()
} | ConvertTo-Json -Compress`,
      { SP_SETUP_PATH: setupPath },
    ),
  ) as Record<string, string>;
  if (
    status !== 'Valid' ||
    !SIGNER_REGEX.test(signer) ||
    product !== PRODUCT_NAME ||
    productVersion !== version
  ) {
    throw new Error(
      `Installer rejected: ${status}, ${signer}, ${product} ${productVersion}`,
    );
  }
};

/** Resolves to the version that is ready to install, or null on any failure. */
const downloadUpdate = async (): Promise<string | null> => {
  readySetupPath = undefined;
  try {
    if (!(await isSelfUpdateSupported())) {
      return null;
    }
    await cleanup;
    const setup = await fetchLatestSetup();
    await mkdir(getUpdateDir(), { recursive: true });
    const setupPath = path.join(getUpdateDir(), `setup-${setup.version}.exe`);
    if (!(await isSetupComplete(setupPath, setup.sha256))) {
      await downloadSetup(setup, setupPath);
    }
    await assertGenuineSetup(setupPath, setup.version);
    readySetupPath = setupPath;
    return setup.version;
  } catch (e) {
    warn('Self-update download failed', e);
    return null;
  }
};

/**
 * Closes the app the normal way first (finish-day question, last save and sync).
 * The installer starts only once the app is gone, because it ends a running app
 * by force after about a second.
 */
const installUpdate = (): boolean => {
  if (!readySetupPath || !existsSync(readySetupPath)) {
    return false;
  }
  restartRequestedAt = Date.now();
  closeWinAndQuit(quitApp);
  return true;
};

const startInstallerOnQuit = (exitCode: number): void => {
  if (
    exitCode !== 0 ||
    !readySetupPath ||
    Date.now() - restartRequestedAt > RESTART_REQUEST_TTL_MS
  ) {
    return;
  }
  log('Starting the installer for the self-update');
  // cwd: the inherited one is the installation folder, which would stay locked.
  spawn(readySetupPath, ['--updated', '/S', '--force-run'], {
    cwd: path.dirname(readySetupPath),
    detached: true,
    stdio: 'ignore',
  })
    .on('error', (e) => warn('Could not start the installer', e))
    .unref();
};

/** Keeps only downloads that are still an update, so not the one just installed. */
const removeOldDownloads = async (): Promise<void> => {
  for (const name of await readdir(getUpdateDir()).catch((): string[] => [])) {
    const version = /^setup-(.+)\.exe$/.exec(name)?.[1];
    if (!version || !isNewerVersion(version, app.getVersion())) {
      // The installer that started this app can still be closing.
      await rm(path.join(getUpdateDir(), name), {
        force: true,
        maxRetries: 5,
        retryDelay: 500,
      }).catch((e) => warn('Could not remove an old update', e));
    }
  }
};

export const initSelfUpdate = (): void => {
  ipcMain.handle(IPC.SELF_UPDATE_IS_SUPPORTED, isSelfUpdateSupported);
  ipcMain.handle(IPC.SELF_UPDATE_DOWNLOAD, () => {
    runningDownload ??= downloadUpdate().finally(() => (runningDownload = undefined));
    return runningDownload;
  });
  ipcMain.handle(IPC.SELF_UPDATE_INSTALL, installUpdate);

  if (isWindowsInstallerBuild()) {
    cleanup = removeOldDownloads();
    app.on('quit', (_event, exitCode) => startInstallerOnQuit(exitCode));
  }
};
