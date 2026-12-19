#!/usr/bin/env node
// Upload a release's .appx to the Microsoft Store through the Partner Center
// website and fill "What's new in this version".
//
// Why a browser script: the Store submission API needs a Microsoft Entra
// tenant, which this personal developer account does not have.
// shortcut: drives Partner Center's UI, so selectors break when Microsoft
// redesigns it — switch to the submission API (msstore CLI) if the account ever
// gets an Entra tenant.
//
// Usage: npm run release:ms-store -- [vX.Y.Z] [--submit]
//   vX.Y.Z    defaults to the newest published non-prerelease GitHub release;
//             pass it explicitly to upload a release whose GitHub draft is unpublished
//   --submit  also clicks "Submit for certification"; without it the script
//             stops at the finished draft so you can review it first. Ignored
//             when the run continued an existing draft (e.g. after a failed run)
//
// The first run opens a browser window to sign in; the session is kept in
// ~/.cache/sp-ms-store-playwright (override: SP_MS_STORE_PROFILE_DIR) for later runs.

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { buildMsStoreReleaseNotes } = require('./ms-store-release-notes');

const PRODUCT_ID = '9NHFVG8361TW';
const OVERVIEW_URL = `https://partner.microsoft.com/en-us/dashboard/products/${PRODUCT_ID}/overview`;
const WORKFLOW = 'build-create-windows-store-on-release.yml';
const PROFILE_DIR =
  process.env.SP_MS_STORE_PROFILE_DIR ||
  path.join(os.homedir(), '.cache', 'sp-ms-store-playwright');
const LISTING_LANGUAGE = 'English (United States)';
const MINUTE = 60_000;

const gh = (args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();

/**
 * Picks the tag of the newest non-prerelease from `gh release list` output
 * (newest first). Refuses a draft rather than skipping it: skipping would
 * silently pick the previous, already-uploaded version.
 * @param {{ tagName: string, isPrerelease: boolean, isDraft: boolean }[]} releases
 * @returns {string}
 */
const pickLatestTag = (releases) => {
  const latest = releases.find((r) => !r.isPrerelease);
  if (!latest) {
    throw new Error('No non-prerelease GitHub release found; pass a tag.');
  }
  if (latest.isDraft) {
    throw new Error(
      `${latest.tagName} is still a draft on GitHub; publish it or pass the tag explicitly.`,
    );
  }
  return latest.tagName;
};

const resolveTag = (argTag) =>
  argTag ||
  normalizeTag(
    pickLatestTag(
      JSON.parse(
        gh([
          'release',
          'list',
          '--limit',
          '10',
          '--json',
          'tagName,isPrerelease,isDraft',
        ]),
      ),
    ),
  );

// Downloads the WinStoreRelease artifact built for the tag by the release workflow.
const downloadAppx = (tag) => {
  const runs = JSON.parse(
    gh([
      'run',
      'list',
      '--workflow',
      WORKFLOW,
      '--branch',
      tag,
      '--status',
      'success',
      '--limit',
      '1',
      '--json',
      'databaseId',
    ]),
  );
  if (!runs.length) {
    throw new Error(`No successful ${WORKFLOW} run for ${tag}.`);
  }
  const dir = path.join(__dirname, '..', '.tmp', 'ms-store', tag);
  fs.rmSync(dir, { recursive: true, force: true });
  gh(['run', 'download', String(runs[0].databaseId), '-n', 'WinStoreRelease', '-D', dir]);
  const appx = fs.readdirSync(dir).find((f) => f.endsWith('.appx'));
  if (!appx) {
    throw new Error(`WinStoreRelease artifact for ${tag} contains no .appx.`);
  }
  return path.join(dir, appx);
};

// "20.4.0" → "v20.4.0". Prerelease tags are rejected: they have no four-part
// appx version to wait for in Partner Center.
const normalizeTag = (raw) => {
  const tag = `v${raw.replace(/^v/, '')}`;
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) {
    throw new Error(`Expected a release tag like v20.4.0, got ${raw}.`);
  }
  return tag;
};

/**
 * Parses CLI args: an optional release tag ("v20.4.0" or "20.4.0") and --submit.
 * @param {string[]} argv
 * @returns {{ tag: string | undefined, shouldSubmit: boolean }}
 */
const parseArgs = (argv) => {
  const unknown = argv.filter((a) => a.startsWith('-') && a !== '--submit');
  const positional = argv.filter((a) => !a.startsWith('-'));
  if (unknown.length || positional.length > 1) {
    throw new Error(
      `Unexpected arguments: ${[...unknown, ...positional.slice(1)].join(' ')}`,
    );
  }
  return {
    tag: positional[0] && normalizeTag(positional[0]),
    shouldSubmit: argv.includes('--submit'),
  };
};

// Partner Center shows the four-part appx version, e.g. "v20.4.0.0". Bounded on
// both sides so v2.4.0.0 does not match v12.4.0.0.
const toVersionPattern = (tag) =>
  new RegExp(`(?<![\\d.])v${tag.replace(/^v/, '').replace(/[\\.]/g, '\\$&')}\\.0(?![\\d.])`);

/**
 * Removes query strings and fragments from URLs before logging: sign-in URLs
 * carry account hints and tokens, and logs get pasted into chats and issues.
 * @param {string} text
 * @returns {string}
 */
const stripUrlQueries = (text) =>
  text.replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/g, '$1');

const logError = (err) =>
  console.error(stripUrlQueries(err instanceof Error ? err.message : String(err)));

const isOverview = (url) => url.href.startsWith(OVERVIEW_URL);

const openOverview = async (page) => {
  console.log('Opening Partner Center; sign in in the browser window if asked (10 min)…');
  await page.goto(OVERVIEW_URL);
  await page.waitForURL(isOverview, { timeout: 10 * MINUTE });
};

// Starts a new update, or continues an open draft. Returns whether it continued
// one, since a draft from earlier may hold changes this run did not make.
const ensureDraft = async (page) => {
  const start = page.getByText('Start update', { exact: true }).first();
  const draft = page.getByText('Delete submission', { exact: true }).first();
  await start
    .or(draft)
    .first()
    .waitFor({ timeout: MINUTE })
    .catch((err) => {
      throw new Error(
        `Found neither "Start update" nor a draft; is a submission in certification? (${err.message})`,
      );
    });
  if (await draft.isVisible()) {
    console.log('*** Continuing an EXISTING draft submission; review all of it. ***');
    return true;
  }
  await start.click();
  await draft.waitFor({ timeout: 2 * MINUTE });
  return false;
};

// The row label itself is not clickable; each row has a link labelled
// "<name> Status: - <state>" (observed 2026-12).
const openModule = (page, name) =>
  page.locator(`a[aria-label^="${name} Status"]`).click();

// Partner Center's Save normally returns to the overview; if it stays (e.g. a
// validation error), fail naming the step instead of continuing on stale state.
const saveAndReturn = async (page, saveButton, step) => {
  await saveButton.click();
  await page.waitForURL(isOverview, { timeout: 5 * MINUTE }).catch((err) => {
    throw new Error(
      `Saving ${step} did not return to the overview; check the page. (${err.message})`,
    );
  });
};

// One component per package (observed 2026-12). Older packages are kept: the
// Store serves each device the highest compatible version, and an old one may
// still be the only package for some architecture or OS version.
const packages = (page) => page.locator('app-package-details-submission');

// Waits for the new version's row, logging every minute so a rejected upload
// (shown in the window, not detectable here) does not look like a hang.
const waitForUpload = async (row) => {
  const timer = setInterval(
    () =>
      console.log(
        'Still processing… if the window shows an upload error, stop with Ctrl+C.',
      ),
    MINUTE,
  );
  try {
    await row.waitFor({ timeout: 30 * MINUTE });
  } finally {
    clearInterval(timer);
  }
};

const uploadPackage = async (page, appxPath, versionPattern) => {
  await openModule(page, 'Packages');
  const input = page.locator('input[type=file][name=fileuploader]');
  await input.waitFor({ state: 'attached' });
  // Let the package list render before counting, so a re-run does not miss
  // its earlier upload. An update draft normally lists the previous package;
  // none showing within the wait means the draft really has no packages.
  await packages(page)
    .first()
    .waitFor({ timeout: 30_000 })
    .catch(() => console.log('No packages listed yet; uploading.'));
  const uploaded = packages(page).filter({ hasText: versionPattern });
  // A re-run on the same draft finds the package already there; uploading the
  // same version again would be rejected as a duplicate.
  if ((await uploaded.count()) === 0) {
    await input.setInputFiles(appxPath);
    console.log(`Uploading ${path.basename(appxPath)}; this takes a few minutes…`);
    await waitForUpload(uploaded.first());
  }
  await saveAndReturn(
    page,
    page.getByRole('button', { name: 'Save', exact: true }),
    'packages',
  );
};

const fillReleaseNotes = async (page, notes) => {
  await openModule(page, 'Store listings');
  await page.getByRole('link', { name: LISTING_LANGUAGE, exact: true }).click();
  const field = page.locator('textarea#releaseNotes');
  // Partner Center sometimes answers with "Unexpected error … try again later"
  // (seen 2026-12); nothing is typed yet, so one reload is safe.
  await field.waitFor().catch(async (err) => {
    console.log(
      stripUrlQueries(
        `No release notes field at ${page.url()}; reloading once. (${err.message})`,
      ),
    );
    await page.reload();
  });
  await field.fill(notes);
  await saveAndReturn(page, page.locator('button[name=save_button]'), 'release notes');
};

// Waits for the overview's own confirmation (observed 2026-12): the button also
// disappears on an error or sign-in page.
const submit = async (page) => {
  await page.getByText('Submit for certification', { exact: true }).first().click();
  await page
    .getByText('Update in certification', { exact: true })
    .first()
    .waitFor({ timeout: 5 * MINUTE });
};

const prepare = (argv) => {
  const { tag: argTag, shouldSubmit } = parseArgs(argv);
  const tag = resolveTag(argTag);
  const body = gh(['release', 'view', tag, '--json', 'body', '-q', '.body']);
  const notes = buildMsStoreReleaseNotes(body);
  if (!notes) {
    throw new Error(`Release ${tag} has no usable notes for the Store.`);
  }
  return { tag, notes, appxPath: downloadAppx(tag), shouldSubmit };
};

const finish = async (page, tag, { shouldSubmit, continuedDraft }) => {
  if (shouldSubmit && continuedDraft) {
    console.log(
      'Not submitting: the draft existed before this run. Review it and submit by hand.',
    );
  } else if (shouldSubmit) {
    await submit(page);
    console.log(`Submitted ${tag} for certification.`);
    return;
  }
  console.log(
    `Draft for ${tag} is ready. Review it, click "Submit for certification", close the window.`,
  );
  await page.waitForEvent('close', { timeout: 0 });
};

const main = async () => {
  const { tag, notes, appxPath, shouldSubmit } = prepare(process.argv.slice(2));
  console.log(`Release ${tag}; "What's new" (${notes.length} chars):\n${notes}\n`);
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
  });
  const page = context.pages()[0] || (await context.newPage());
  try {
    await openOverview(page);
    const continuedDraft = await ensureDraft(page);
    await uploadPackage(page, appxPath, toVersionPattern(tag));
    await fillReleaseNotes(page, notes);
    await finish(page, tag, { shouldSubmit, continuedDraft });
  } catch (err) {
    logError(err);
    process.exitCode = 1;
    // Partner Center shows the actual reason only on the page.
    if (!page.isClosed()) {
      console.error('The window stays open so you can check the page; close it to exit.');
      await page.waitForEvent('close', { timeout: 0 });
    }
  } finally {
    await context.close();
  }
};

if (require.main === module) {
  main().catch((err) => {
    logError(err);
    process.exit(1);
  });
}

module.exports = { parseArgs, pickLatestTag, toVersionPattern, stripUrlQueries };
