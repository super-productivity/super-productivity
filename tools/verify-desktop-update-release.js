#!/usr/bin/env node
'use strict';

// Stable release gate, run on the signing platform BEFORE publishing the draft.
// No CLI bypass for OS signature/notarization verification.
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { readFile, readdir, mkdtemp, rm, rmdir } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const yaml = require('js-yaml');
const { MacUpdater } = require('electron-updater/out/MacUpdater');
const { findFile } = require('electron-updater/out/providers/Provider');
const execute = promisify(execFile);
const WINDOWS_PUBLISHER = 'SignPath Foundation';

const assert = (condition, reason) => {
  if (!condition) throw new Error(reason);
};
const assetName = (value) => {
  assert(
    typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value),
    'Feed must use plain local asset names, not paths or URLs',
  );
  return value;
};

const verifyWindowsSignature = async (file) => {
  assert(process.platform === 'win32', 'Authenticode verification requires Windows');
  // File paths are data in a child-only environment variable, never interpolated
  // into PowerShell source. Check OS trust AND the expected publisher identity.
  const command = [
    "$ErrorActionPreference = 'Stop'",
    '$s = Get-AuthenticodeSignature -LiteralPath $env:SP_UPDATE_SIGNED_FILE',
    "if ($s.Status -ne 'Valid') { throw 'Invalid Authenticode signature' }",
    `$name = $s.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)`,
    `if ($name -cne '${WINDOWS_PUBLISHER}') { throw 'Unexpected publisher' }`,
  ].join('; ');
  await execute(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    {
      timeout: 60000,
      windowsHide: true,
      env: { ...process.env, SP_UPDATE_SIGNED_FILE: file },
    },
  );
};

const verifyMacSignature = async (file, version) => {
  assert(
    process.platform === 'darwin',
    'Squirrel signature/notarization verification requires macOS',
  );
  const team = process.env.APPLE_TEAM_ID;
  assert(
    typeof team === 'string' && /^[A-Z0-9]{10}$/.test(team),
    'APPLE_TEAM_ID is required for macOS publisher verification',
  );
  const verifySigner = async (target) => {
    await execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', target], {
      timeout: 60000,
    });
    const displayed = await execute(
      '/usr/bin/codesign',
      ['--display', '--verbose=4', target],
      { timeout: 15000 },
    );
    assert(
      new RegExp(`^TeamIdentifier=${team}$`, 'm').test(displayed.stderr),
      'Unexpected macOS signing team',
    );
  };
  const verifyApp = async (directory) => {
    const apps = (await readdir(directory)).filter((name) => name.endsWith('.app'));
    assert(apps.length === 1, 'Update artifact must contain exactly one application');
    const bundle = path.join(directory, apps[0]);
    await verifySigner(bundle);
    await execute('/usr/bin/xcrun', ['stapler', 'validate', bundle], { timeout: 60000 });
    await execute('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle], {
      timeout: 60000,
    });
    const plist = path.join(bundle, 'Contents/Info.plist');
    const field = async (key) =>
      (
        await execute('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], {
          timeout: 15000,
        })
      ).stdout.trim();
    assert(
      (await field('CFBundleIdentifier')) === 'com.super-productivity.app',
      'Unexpected macOS bundle identity',
    );
    assert(
      (await field('CFBundleShortVersionString')) === version,
      'Update app version differs from feed',
    );
    const executable = await field('CFBundleExecutable');
    assert(path.basename(executable) === executable, 'Invalid application executable');
    const architectures = (
      await execute(
        '/usr/bin/lipo',
        ['-archs', path.join(bundle, 'Contents/MacOS', executable)],
        { timeout: 15000 },
      )
    ).stdout.split(/\s+/);
    if (file.includes('-arm64.'))
      assert(architectures.includes('arm64'), 'ARM64 ZIP contains the wrong executable');
    else if (file.includes('-x64.'))
      assert(architectures.includes('x86_64'), 'Intel ZIP contains the wrong executable');
    else if (file.includes('-universal.'))
      assert(
        architectures.includes('arm64') && architectures.includes('x86_64'),
        'Universal ZIP must contain both executable architectures',
      );
    else throw new Error('Update artifact architecture must be explicit');
  };
  if (file.endsWith('.dmg')) {
    // Builder staples the app, not the signed DMG. Verify that actual app rather
    // than demanding a ticket the configured pipeline does not produce.
    await verifySigner(file);
    const directory = await mkdtemp(path.join(tmpdir(), 'sp-signed-update-dmg-'));
    let attached = false;
    try {
      await execute(
        '/usr/bin/hdiutil',
        ['attach', '-readonly', '-nobrowse', '-mountpoint', directory, file],
        { timeout: 120000 },
      );
      attached = true;
      await verifyApp(directory);
    } finally {
      try {
        if (attached)
          await execute('/usr/bin/hdiutil', ['detach', directory], { timeout: 60000 });
      } finally {
        // Never recursively delete a mount point, including when detach fails.
        await rmdir(directory).catch(() => {});
      }
    }
    return;
  }
  assert(file.endsWith('.zip'), 'Unsupported macOS update artifact');
  const directory = await mkdtemp(path.join(tmpdir(), 'sp-signed-update-'));
  try {
    await execute('/usr/bin/ditto', ['-x', '-k', file, directory], { timeout: 120000 });
    await verifyApp(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

const verifyPlatformAsset = async (file, platform, version) => {
  if (platform === 'windows') await verifyWindowsSignature(file);
  else await verifyMacSignature(file, version);
  return true;
};

/** verifyAsset injection is for unit fixtures only; CLI always uses OS trust. */
const verifyDesktopUpdateRelease = async ({
  directory,
  platform,
  expectedVersion,
  verifyAsset = verifyPlatformAsset,
}) => {
  assert(['windows', 'mac'].includes(platform), 'Platform must be windows or mac');
  const feedName = platform === 'windows' ? 'latest.yml' : 'latest-mac.yml';
  const feed = yaml.load(await readFile(path.join(directory, feedName), 'utf8'));
  assert(
    feed && typeof feed === 'object' && feed.version === expectedVersion,
    'Feed version differs from release tag',
  );
  assert(/^\d+\.\d+\.\d+$/.test(feed.version), 'This gate supports stable releases only');
  assert(!('stagingPercentage' in feed), 'Percentage rollouts are not supported');
  assert(!('packages' in feed), 'Web/package installers are not supported');
  assert(Array.isArray(feed.files) && feed.files.length > 0, 'Feed has no artifacts');
  const records = new Map();
  const trustedWindowsHashes = new Set();
  for (const entry of feed.files) {
    const name = assetName(entry?.url);
    assert(!records.has(name), 'Duplicate update artifact');
    assert(
      platform === 'windows'
        ? /^Super-Productivity-Setup(?:-(?:x64|arm64))?\.exe$/.test(name)
        : /\.(?:zip|dmg)$/.test(name),
      'Unexpected update artifact',
    );
    const bytes = await readFile(path.join(directory, name));
    const hash = createHash('sha512').update(bytes).digest('base64');
    assert(
      entry.sha512 === hash && entry.size === bytes.length && bytes.length > 0,
      `Final signed-byte hash/size mismatch: ${name}`,
    );
    if (platform === 'windows') {
      const blockmap = await readFile(path.join(directory, `${name}.blockmap`));
      assert(
        blockmap.length > 0 && entry.blockMapSize === blockmap.length,
        `Missing/stale blockmap size: ${name}`,
      );
    }
    if (platform !== 'windows' || !trustedWindowsHashes.has(hash)) {
      assert(
        (await verifyAsset(path.join(directory, name), platform, feed.version)) === true,
        'OS signature verification failed',
      );
      trustedWindowsHashes.add(hash);
    }
    records.set(name, entry);
  }
  const legacy = records.get(assetName(feed.path));
  assert(
    legacy && legacy.sha512 === feed.sha512,
    'Legacy feed path/hash differs from final artifacts',
  );
  if (platform === 'mac') {
    // Engine-selectable ZIPs alone do not preserve manual download URLs or the
    // universal payload. Once publication is immutable, missing assets cannot
    // be repaired in place: require the complete promised distribution matrix.
    for (const arch of ['arm64', 'x64', 'universal']) {
      for (const extension of ['zip', 'dmg']) {
        const name = `superProductivity-${arch}.${extension}`;
        assert(records.has(name), `Missing required macOS artifact: ${name}`);
      }
    }
    const resolved = [...records].map(([name, info]) => ({
      url: new URL(name, 'https://unused.invalid/'),
      info,
    }));
    for (const arm64 of [false, true]) {
      const selected = findFile(MacUpdater.filterFilesForArch(resolved, arm64), 'zip', [
        'pkg',
        'dmg',
      ]);
      assert(
        selected && selected.url.pathname.endsWith('.zip'),
        `No selectable ${arm64 ? 'ARM64/Rosetta' : 'Intel'} signed ZIP`,
      );
    }
  } else {
    // Portable artifacts are not updater candidates, but must never be published
    // unsigned alongside a valid updater feed. Verify the final aliases too.
    for (const name of await readdir(directory)) {
      if (!name.endsWith('.exe') || records.has(name)) continue;
      const file = path.join(directory, assetName(name));
      const hash = createHash('sha512')
        .update(await readFile(file))
        .digest('base64');
      if (!trustedWindowsHashes.has(hash)) {
        assert(
          (await verifyAsset(file, platform, feed.version)) === true,
          'OS signature verification failed',
        );
        trustedWindowsHashes.add(hash);
      }
    }
  }
  return { version: feed.version, artifacts: records.size };
};

if (require.main === module) {
  const [platform, directory, tag] = process.argv.slice(2);
  if (!platform || !directory || !tag) {
    console.error(
      'Usage: verify-desktop-update-release.js windows|mac <asset-directory> <vX.Y.Z>',
    );
    process.exitCode = 2;
  } else
    verifyDesktopUpdateRelease({
      platform,
      directory,
      expectedVersion: tag.replace(/^v/, ''),
    }).then(
      (result) =>
        console.log(
          `Verified ${result.artifacts} signed ${platform} feed artifacts for ${result.version}`,
        ),
      (error) => {
        console.error(`Desktop update release rejected: ${error.message}`);
        process.exitCode = 1;
      },
    );
}
module.exports = { verifyDesktopUpdateRelease, WINDOWS_PUBLISHER };
