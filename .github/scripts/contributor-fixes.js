/**
 * The steps of .github/workflows/contributor-fixes.yml that talk to GitHub.
 * Each takes `{ github, context, core, isDryRun }` from actions/github-script;
 * a dry run logs its writes instead of sending them. No step here runs a model or
 * code from a pull request.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { reasonsForMaintainer } = require('./fix-guard.js');
const {
  BOT,
  KNOWN_AUTHOR_MIN_MERGED,
  LABEL,
  MAX_MERGES_PER_RUN,
  MAX_REVIEWS_PER_RUN,
  STATUS_CONTEXT,
  buildComment,
  decide,
  findReverted,
  isCandidate,
  isFixerPr,
  mergeBlockers,
  needsSecondReading,
  ownStatus,
  parseObjections,
  parseReview,
} = require('./fix-review.js');

const ROOT = path.join(__dirname, '..', '..');
const REQUIRED_CHECKS = ['CI Gate', 'SuperSync E2E Gate', 'WebDAV E2E Gate'];
const MAX_TEST_STARTS_PER_RUN = 15;
// Nothing here can change what CI itself does, such as a config or a dependency.
const SAFE_TO_TEST = /^(src|e2e\/tests|docs)\//;
const REVERT_WINDOW_DAYS = 60;

const api = ({ github, context, core, isDryRun }) => {
  const { owner, repo } = context.repo;
  const base = `/repos/${owner}/${repo}`;
  return {
    get: async (url, params = {}) =>
      (await github.request(`GET ${base}${url}`, params)).data,
    all: (url, params = {}) =>
      github.paginate(`GET ${base}${url}`, { per_page: 100, ...params }),
    countPrs: async (query) =>
      (
        await github.request('GET /search/issues', {
          q: `repo:${owner}/${repo} is:pr ${query}`,
          per_page: 1,
        })
      ).data.total_count,
    write: async (method, url, params = {}) => {
      if (isDryRun) core.info(`[dry run] ${method} ${url} ${JSON.stringify(params)}`);
      else await github.request(`${method} ${base}${url}`, params);
    },
  };
};

const readMaster = (file) => {
  const full = path.join(ROOT, file);
  // lstat: a link could point outside the checkout.
  return fs.existsSync(full) && fs.lstatSync(full).isFile()
    ? fs.readFileSync(full, 'utf8')
    : null;
};

const filesOf = (gh, number) => gh.all(`/pulls/${number}/files`);

/** GitHub works out whether a pull request can merge only after somebody asks. */
const getMergeablePr = async (gh, number, waitMs = 5000) => {
  let pr = await gh.get(`/pulls/${number}`);
  for (let i = 0; i < 4 && pr.mergeable_state === 'unknown'; i++) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    pr = await gh.get(`/pulls/${number}`);
  }
  return pr;
};

const daysAgo = (days) => new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();

/** Merges what an earlier run cleared and nobody put on hold. */
const mergeCleared = async (tools) => {
  const { core } = tools;
  const gh = api(tools);
  const since = daysAgo(REVERT_WINDOW_DAYS);
  const labeled = await gh.all('/issues', { labels: LABEL.auto, state: 'all', since });
  const merged = labeled
    .filter((i) => i.pull_request?.merged_at && i.pull_request.merged_at >= since)
    .map((i) => i.number);
  if (merged.length) {
    const commits = await gh.all('/commits', { since });
    const reverted = findReverted(
      merged,
      commits.map((c) => c.commit.message),
    );
    if (reverted) {
      core.setFailed(
        `Automatic merging has stopped: #${reverted} was merged on its own and reverted later. ` +
          `To go on, remove the label "${LABEL.auto}" from #${reverted}.`,
      );
      return;
    }
  }

  let count = 0;
  for (const { number, state } of labeled) {
    if (state !== 'open' || count >= MAX_MERGES_PER_RUN) continue;
    const pr = await getMergeablePr(gh, number, tools.waitMs);
    const blockers = mergeBlockers({
      pr,
      statuses: await gh.all(`/commits/${pr.head.sha}/statuses`),
      guardReasons: reasonsForMaintainer(await filesOf(gh, number)),
      now: Date.now(),
    });
    if (blockers.length) {
      core.info(`#${number} stays open: ${blockers.join('; ')}`);
      continue;
    }
    // `sha` makes GitHub refuse if somebody pushed in the meantime.
    await gh.write('PUT', `/pulls/${number}/merge`, {
      sha: pr.head.sha,
      merge_method: 'squash',
    });
    core.notice(`Merged #${number}: ${pr.title}`);
    count++;
  }
};

/** Starts CI that waits for approval, for fixes that only change app code, tests and docs. */
const startTests = async (tools) => {
  const { core } = tools;
  const gh = api(tools);
  const prs = (await gh.all('/pulls', { state: 'open' })).filter(isCandidate);
  let count = 0;
  for (const pr of prs) {
    if (count >= MAX_TEST_STARTS_PER_RUN) break;
    const { workflow_runs: runs } = await gh.get('/actions/runs', {
      head_sha: pr.head.sha,
      status: 'action_required',
      per_page: 100,
    });
    if (!runs.length) continue;
    const files = await filesOf(gh, pr.number);
    if (!files.every((f) => SAFE_TO_TEST.test(f.filename))) {
      core.info(
        `#${pr.number} waits for a click: it changes more than app code and tests`,
      );
      continue;
    }
    for (const run of runs) {
      try {
        await gh.write('POST', `/actions/runs/${run.id}/approve`);
      } catch (err) {
        core.warning(`Could not start the tests of #${pr.number}: ${err.message}`);
      }
    }
    count++;
  }
  core.info(`Started the tests of ${count} fixes.`);
};

const hasGreenChecks = async (gh, sha) => {
  const { check_runs: runs } = await gh.get(`/commits/${sha}/check-runs`, {
    per_page: 100,
  });
  return REQUIRED_CHECKS.every((name) =>
    runs.some((r) => r.name === name && r.conclusion === 'success'),
  );
};

/** The maintainer's own review run marks its comments with the commit it read. */
const isReviewedByMaintainer = async (gh, number, sha) =>
  (await gh.all(`/issues/${number}/comments`)).some(
    (c) =>
      ['OWNER', 'MEMBER'].includes(c.author_association) &&
      c.body?.includes(`friday-review:sha=${sha}`),
  );

/** @returns {Promise<Array<{number: number, sha: string}>>} fixes to review now, oldest first */
const selectFixes = async (tools, only) => {
  const gh = api(tools);
  const open = (await gh.all('/pulls', { state: 'open' })).filter((pr) =>
    only ? pr.number === only : isCandidate(pr),
  );
  open.sort((a, b) => a.number - b.number);
  const picked = [];
  for (const { number, head } of open) {
    if (picked.length >= MAX_REVIEWS_PER_RUN) break;
    if (!only) {
      if (ownStatus(await gh.all(`/commits/${head.sha}/statuses`))) continue;
      if (!(await hasGreenChecks(gh, head.sha))) continue;
      if (await isReviewedByMaintainer(gh, number, head.sha)) continue;
      if ((await gh.get(`/pulls/${number}`)).mergeable === false) continue;
    }
    picked.push({ number, sha: head.sha });
  }
  return picked;
};

const git = (...args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** For each line that the fix removes: the commit that brought it in. */
const historyOf = (base, sha) => {
  const out = [];
  const diff = git(
    'diff',
    '-U0',
    '--no-renames',
    '--no-color',
    base,
    sha,
    '--',
    'src',
    'docs',
    'e2e',
  );
  let file = null;
  for (const line of diff.split('\n')) {
    if (line.startsWith('--- ')) file = line.startsWith('--- a/') ? line.slice(6) : null;
    const hunk = file && line.match(/^@@ -(\d+)(?:,(\d+))? /);
    if (!hunk || hunk[2] === '0') continue;
    const [start, count] = [+hunk[1], +(hunk[2] ?? 1)];
    const blame = git('blame', '-w', '-s', '-L', `${start},+${count}`, base, '--', file);
    for (const commit of new Set(
      blame.split('\n').map((l) => l.split(' ')[0].replace('^', '')),
    )) {
      if (!commit) continue;
      const about = git('log', '-1', '--format=%h %cs %s%n%b', commit).split('\n');
      out.push(
        `${file}:${start}-${start + count - 1}\n  ${about.slice(0, 25).join('\n  ').trimEnd()}`,
      );
    }
  }
  return [...new Set(out)].join('\n\n') || 'The fix removes no line.';
};

/** Lays out what the reviewer reads. Everything in `dir` is a stranger's text. */
const prepareReview = async (tools, { number, sha, dir }) => {
  const gh = api(tools);
  const head = path.join(dir, 'head');
  fs.mkdirSync(head, { recursive: true });
  git('fetch', '--no-tags', 'origin', `pull/${number}/head`);
  if (git('rev-parse', 'FETCH_HEAD').trim() !== sha)
    throw new Error('The branch has moved on.');
  const base = git('merge-base', 'HEAD', sha).trim();
  fs.writeFileSync(path.join(dir, 'diff.patch'), git('diff', '--no-color', base, sha));
  fs.writeFileSync(path.join(dir, 'history.txt'), historyOf(base, sha));

  const tar = path.join(dir, 'head.tar');
  git('archive', '-o', tar, sha, 'src', 'e2e', 'docs');
  execFileSync('tar', ['-xf', tar, '-C', head]);
  fs.rmSync(tar);
  // A link could lead the reviewer to the runner's own files, and Claude Code would
  // take instruction files for the project's.
  for (const entry of fs.readdirSync(head, { recursive: true, withFileTypes: true })) {
    if (
      entry.isSymbolicLink() ||
      /^(CLAUDE|AGENTS)\b.*\.md$|^\.claude$/i.test(entry.name)
    ) {
      fs.rmSync(path.join(entry.parentPath, entry.name), {
        recursive: true,
        force: true,
      });
    }
  }

  const pr = await gh.get(`/pulls/${number}`);
  const linked = [...`${pr.title} ${pr.body ?? ''}`.matchAll(/#(\d{2,6})\b/g)].map(
    (m) => +m[1],
  );
  const text = [`# ${pr.title}`, pr.body ?? ''];
  for (const issue of [...new Set(linked)].filter((n) => n !== number).slice(0, 3)) {
    try {
      const { title, body, type } = await gh.get(`/issues/${issue}`);
      text.push(`# Issue ${issue} (${type?.name ?? 'no type'}): ${title}`, body ?? '');
    } catch {
      // A number that is no issue is none of the reviewer's business.
    }
  }
  fs.writeFileSync(path.join(dir, 'pr.md'), text.join('\n\n').slice(0, 60000));
  fs.writeFileSync(
    path.join(dir, 'files.json'),
    JSON.stringify(await filesOf(gh, number)),
  );
};

const wantsSecondReading = ({ dir, answer }) =>
  needsSecondReading({
    review: parseReview(answer),
    guardReasons: reasonsForMaintainer(
      JSON.parse(fs.readFileSync(path.join(dir, 'files.json'), 'utf8')),
    ),
    readMaster,
  });

/** @param {Array<{number: number, sha: string, review: string, objections?: string}>} results */
const publishReviews = async (tools, results, isAutoMergeOn) => {
  const { context, core } = tools;
  const gh = api(tools);
  for (const { number, sha, review: answer, objections } of results) {
    const pr = await gh.get(`/pulls/${number}`);
    if (pr.head.sha !== sha || pr.state !== 'open') {
      core.info(`#${number} has changed since the review, skipped.`);
      continue;
    }
    const author = pr.user.login;
    const review = parseReview(answer);
    const { route, reasons } = decide({
      review,
      objections: objections === undefined ? undefined : parseObjections(objections),
      guardReasons: reasonsForMaintainer(await filesOf(gh, number)),
      isKnownAuthor:
        isFixerPr(pr) ||
        (await gh.countPrs(`is:merged author:${author}`)) >= KNOWN_AUTHOR_MIN_MERGED,
      readMaster,
    });
    if (route === 'none') {
      core.warning(`#${number}: ${reasons.join('; ')}. The next run tries again.`);
      continue;
    }
    await gh.write('POST', `/issues/${number}/comments`, {
      body: buildComment({ review, route, reasons, sha, isAutoMergeOn }),
    });
    const wanted = LABEL[route];
    for (const { name } of pr.labels) {
      if (name !== wanted && [LABEL.auto, LABEL.maintainer].includes(name)) {
        await gh.write('DELETE', `/issues/${number}/labels/${encodeURIComponent(name)}`);
      }
    }
    if (wanted) await gh.write('POST', `/issues/${number}/labels`, { labels: [wanted] });
    // Last, because it marks the commit as done.
    await gh.write('POST', `/statuses/${sha}`, {
      state: 'success',
      context: STATUS_CONTEXT,
      description: route,
      target_url: `https://github.com/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`,
    });
  }
};

module.exports = {
  BOT,
  historyOf,
  mergeCleared,
  prepareReview,
  publishReviews,
  readMaster,
  selectFixes,
  startTests,
  wantsSecondReading,
};
