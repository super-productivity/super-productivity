#!/usr/bin/env node

/**
 * Updates a really installed app on Windows (.github/workflows/windows-self-update.yml).
 *
 * The app under test is this branch packaged as version 1.0.0, so the newest
 * published release is an update for it. `reject` serves bad downloads from this
 * machine in place of GitHub and expects the old version to stay. `update` uses
 * the real file, checksum and signature. Only the release record comes from this
 * machine, as a copy of the real one: the app asks for it without an account, which
 * GitHub limits per IP address, and build machines can share theirs.
 *
 * Changes the hosts file and the installed app, so run it only on a throwaway machine.
 */
const { execFileSync, spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const { chromium, expect } = require('@playwright/test');

const PORT = 9333;
const OLD_VERSION = '1.0.0';
const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
const HOSTS_API_ENTRY = '\r\n127.0.0.1 api.github.com\r\n';
const HOSTS_ENTRIES = `${HOSTS_API_ENTRY}127.0.0.1 github.com\r\n`;
const INSTALL_DIR = path.join(process.env.LOCALAPPDATA, 'Programs', 'superproductivity');
const LOG_FILE = path.join(process.env.APPDATA, 'superProductivity/logs/main.log');
const UPDATE_DIR = path.join(process.env.TEMP, 'super-productivity-update');

let lastPage;
const appConsole = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const powershell = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, PSModulePath: undefined },
  }).trim();

const findExe = () => {
  const location = powershell(
    `(Get-ItemProperty 'HKCU:\\Software\\50dcac04-ae56-5b20-97aa-2c97dcd03d4b').InstallLocation`,
  );
  return path.join(location || INSTALL_DIR, 'Super Productivity.exe');
};
const installedVersion = (exe) =>
  fs.existsSync(exe)
    ? powershell(`(Get-Item -LiteralPath '${exe}').VersionInfo.ProductVersion`)
        // Written as 1.0.0.0 in the app, unlike in the installer.
        .split('.')
        .slice(0, 3)
        .join('.')
    : 'none';
const isRunning = () =>
  powershell(
    `@(Get-Process 'Super Productivity' -ErrorAction SilentlyContinue).Count`,
  ) !== '0';
const killApp = () =>
  powershell(
    `Stop-Process -Name 'Super Productivity' -Force -ErrorAction SilentlyContinue`,
  );

const waitUntil = async (what, check, timeoutMs) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(1000);
  }
  throw new Error(`Timed out: ${what}`);
};

const launch = async (exe) => {
  spawn(exe, [`--remote-debugging-port=${PORT}`], { stdio: 'ignore' }).unref();
  const endpoint = `http://127.0.0.1:${PORT}`;
  await waitUntil(
    'app start',
    () =>
      fetch(`${endpoint}/json/version`).then(
        (r) => r.ok,
        () => false,
      ),
    60_000,
  );
  const browser = await chromium.connectOverCDP(endpoint);
  let page;
  await waitUntil(
    'main window',
    () => {
      page = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().includes('index.html'));
      return !!page;
    },
    30_000,
  );
  // The only place where the app reports a failed update check.
  page.on('console', (message) => appConsole.push(message.text()));
  await page.locator('.route-wrapper').first().waitFor({ timeout: 60_000 });
  lastPage = page;
  return { browser, page };
};

const skipOnboarding = async (page) => {
  await page.evaluate(() => {
    localStorage.setItem('SUP_ONBOARDING_PRESET_DONE', 'true');
    localStorage.setItem('SUP_ONBOARDING_HINTS_DONE', 'true');
    localStorage.setItem('SUP_IS_SHOW_TOUR', 'true');
    localStorage.setItem('SUP_EXAMPLE_TASKS_CREATED', 'true');
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.route-wrapper').first().waitFor({ timeout: 60_000 });
};

const banner = (page) => page.locator('banner .content-wrapper');
// The automatic check comes 30 seconds after the start.
const clickUpdate = async (page) => {
  await banner(page)
    .getByRole('button', { name: 'Update', exact: true })
    .click({ timeout: 90_000 });
};

const startFakeGithub = (fixture) =>
  new Promise((resolve) => {
    const server = https.createServer(
      { pfx: fs.readFileSync(process.env.TLS_PFX), passphrase: 'test' },
      (req, res) => {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.headers.host === 'api.github.com') {
          // GitHub refuses requests without it, and the app rewrites its headers.
          if (!req.headers['user-agent']) {
            res.writeHead(403).end();
            return;
          }
          res.setHeader('Content-Type', 'application/json');
          res.end(
            fixture.release ??
              JSON.stringify({
                tag_name: `v${fixture.version}`,
                assets: [
                  {
                    name: 'Super-Productivity-Setup.exe',
                    size: fixture.body.length,
                    digest: `sha256:${createHash('sha256').update(fixture.body).digest('hex')}`,
                  },
                ],
              }),
          );
          return;
        }
        res.setHeader('Content-Length', fixture.body.length);
        if (fixture.isCut) {
          res.write(fixture.body.subarray(0, 5_000_000), () => req.socket.destroy());
          return;
        }
        res.end(fixture.body);
      },
    );
    server.listen(443, '127.0.0.1', () => resolve(server));
  });

const reject = async () => {
  const exe = findExe();
  const genuine = fs.readFileSync(process.env.RELEASE_SETUP);
  const releaseVersion = process.env.RELEASE_VERSION;
  const changed = Buffer.from(genuine);
  changed[Math.floor(changed.length / 2)] ^= 0xff;
  const cases = [
    {
      name: 'cut download',
      body: genuine,
      isCut: true,
      log: 'Self-update download failed',
    },
    { name: 'changed file', body: changed, log: 'Installer rejected: HashMismatch' },
    {
      name: 'other signer',
      body: fs.readFileSync(process.env.OTHER_SIGNER_SETUP),
      log: 'Installer rejected: Valid, CN=Someone Else',
    },
    {
      name: 'old installer under a new version',
      version: '99.0.0',
      body: genuine,
      log: 'Installer rejected: Valid, CN=SignPath Foundation',
    },
  ];

  const hosts = fs.readFileSync(HOSTS, 'utf8');
  const fixture = {};
  const server = await startFakeGithub(fixture);
  fs.writeFileSync(HOSTS, hosts + HOSTS_ENTRIES);
  try {
    for (const { name, log, ...rest } of cases) {
      Object.assign(fixture, { version: releaseVersion, isCut: false }, rest);
      fs.rmSync(UPDATE_DIR, { recursive: true, force: true });
      const logStart = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE).size : 0;
      const { browser, page } = await launch(exe);
      await skipOnboarding(page);
      await clickUpdate(page);
      await expect(banner(page)).toContainText('The update did not work', {
        timeout: 120_000,
      });
      await browser.close().catch(() => undefined);
      expect(isRunning()).toBe(true);
      killApp();
      await waitUntil('app end', () => !isRunning(), 20_000);
      expect(fs.readFileSync(LOG_FILE).subarray(logStart).toString()).toContain(log);
      expect(installedVersion(exe)).toBe(OLD_VERSION);
      console.log(`Rejected: ${name}`);
    }
  } finally {
    fs.writeFileSync(HOSTS, hosts);
    server.closeAllConnections();
    server.close();
  }
};

// Nobody touches this machine, so the idle dialog would cover the app as soon as
// a task is tracked. Moving the mouse counts as input.
const keepAwake = () =>
  spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Add-Type -Namespace Test -Name Mouse -MemberDefinition '[DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, System.IntPtr e);'
while ($true) { foreach ($x in 1, -1) { [Test.Mouse]::mouse_event(1, $x, 0, 0, [IntPtr]::Zero); Start-Sleep 5 } }`,
    ],
    { stdio: 'ignore', env: { ...process.env, PSModulePath: undefined } },
  );

const update = async () => {
  const mouse = keepAwake();
  process.once('exit', () => mouse.kill());
  const hosts = fs.readFileSync(HOSTS, 'utf8');
  process.once('exit', () => fs.writeFileSync(HOSTS, hosts));
  await startFakeGithub({ release: fs.readFileSync(process.env.RELEASE_RECORD) });
  fs.writeFileSync(HOSTS, hosts + HOSTS_API_ENTRY);
  const exe = findExe();
  expect(installedVersion(exe)).toBe(OLD_VERSION);
  const { browser, page } = await launch(exe);
  await skipOnboarding(page);

  // New installations have it off, and with it the question before quitting.
  await page.evaluate(() => (location.hash = '#/config'));
  const finishDay = page.getByRole('switch', { name: 'Finish day', exact: true });
  await finishDay.click();
  await expect(finishDay).toBeChecked();
  await page.evaluate(() => (location.hash = '#/tag/TODAY/tasks'));

  const addTask = async (title) => {
    const input = page.locator('add-task-bar.global .main-input').first();
    if (!(await input.isVisible())) await page.locator('.tour-addBtn').click();
    await input.fill(title);
    await input.press('Enter');
    await expect(page.locator('task').filter({ hasText: title })).toBeVisible();
  };
  await addTask('Tracked during the update');
  await addTask('Done before the update');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  // A done task brings up the finish-day question, tracking and the tray are the
  // other two things that a quit has to get past.
  await page
    .locator('task')
    .filter({ hasText: 'Done before the update' })
    .first()
    .focus();
  await page.keyboard.press('d');
  await page
    .locator('task')
    .filter({ hasText: 'Tracked during the update' })
    .first()
    .focus();
  await page.keyboard.press('y');
  await expect(page.locator('task.isCurrent')).toHaveCount(1);
  await page.evaluate(() =>
    window.ea.sendSettingsUpdate({ misc: { isMinimizeToTray: true } }),
  );

  await clickUpdate(page);
  const restart = banner(page).getByRole('button', { name: 'Restart now' });
  await restart.waitFor({ timeout: 300_000 });
  console.log('Downloaded and accepted the real release');

  const question = page.locator('dialog-finish-day-before-close');
  await restart.click();
  await question.waitFor();
  await question.getByRole('button').first().click(); // don't quit
  await sleep(8000);
  expect(isRunning()).toBe(true);
  expect(installedVersion(exe)).toBe(OLD_VERSION);
  console.log('Canceled at the finish-day question: nothing installed');

  await restart.click();
  await question.waitFor();
  await question.getByRole('button').nth(1).click(); // quit
  await browser.close().catch(() => undefined);

  await waitUntil(
    'new version installed',
    () => installedVersion(exe) === process.env.RELEASE_VERSION,
    180_000,
  );
  await waitUntil('app reopened', isRunning, 120_000);
  console.log(`Updated ${OLD_VERSION} to ${installedVersion(exe)} and reopened`);

  await sleep(5000);
  killApp();
  await waitUntil('app end', () => !isRunning(), 20_000);
  const reopened = await launch(exe);
  // The done task sits in a collapsed list.
  await expect(
    reopened.page
      .locator('task')
      .filter({ hasText: 'Tracked during the update' })
      .first(),
  ).toBeVisible({ timeout: 30_000 });
  console.log('The task is still there');
  await reopened.browser.close().catch(() => undefined);
  killApp();
};

const screenshotDesktop = () =>
  powershell(`Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
New-Item -ItemType Directory -Force .tmp | Out-Null
$i.Save((Join-Path (Get-Location) '.tmp\\windows-self-update.png'))`);

({ reject, update })
  [process.argv[2]]()
  .catch(async (error) => {
    console.error(error);
    await lastPage
      ?.locator('body')
      .innerText({ timeout: 5000 })
      .then(
        (text) => console.error(`Shown in the app:\n${text}`),
        () => console.error('The app window is gone'),
      );
    console.error(`Console of the app:\n${appConsole.join('\n')}`);
    try {
      screenshotDesktop();
      console.error(fs.readFileSync(LOG_FILE, 'utf8').slice(-6000));
    } catch (e) {
      console.error(e);
    }
    process.exitCode = 1;
  })
  // The launched app keeps handles open.
  .finally(() => process.exit());
