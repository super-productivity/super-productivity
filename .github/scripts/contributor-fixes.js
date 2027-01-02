/**
 * The steps of .github/workflows/contributor-fixes.yml that talk to GitHub.
 * Each takes `{ github, context, core, isDryRun }` from actions/github-script;
 * a dry run logs its writes instead of sending them. No step here runs a model or
 * code from a pull request.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { hasNodeCode, reasonsForMaintainer } = require('./fix-guard.js');
const {
  LABEL,
  MAX_FAILED_REVIEWS,
  MAX_REVIEWS_PER_RUN,
  STATUS_CONTEXT,
  buildComment,
  decide,
  findReverted,
  isAuthorListed,
  isCandidate,
  mergeState,
  needsSecondReading,
  ownStatuses,
  parseAuthors,
  parseObjections,
  parseReview,
  plain,
  reasonsFromPr,
  visible,
} = require('./fix-review.js');

const ROOT = path.join(__dirname, '..', '..');
const REQUIRED_CHECKS = ['CI Gate', 'SuperSync E2E Gate', 'WebDAV E2E Gate'];
const MAINTAINERS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const MAX_TEST_STARTS_PER_RUN = 15;
// No config and no dependency: they would run code on the runner.
const SAFE_TO_TEST = /^(src\/(app|assets)|e2e\/tests|docs)\//;
// The required checks, and nothing else. pr-preview-build.yml above all stays with a
// person: it puts the app of the pull request online and invites people to try it.
const TEST_WORKFLOWS = ['ci.yml', 'codeql-analysis.yml', 'e2e-sync-pr.yml'].map(
  (name) => `.github/workflows/${name}`,
);
const REVERT_WINDOW_DAYS = 60;
const MERGE_NOTE = 'Merged on its own by contributor-fixes.yml.';

const api = ({ github, context, core, isDryRun }) => {
  const { owner, repo } = context.repo;
  const base = `/repos/${owner}/${repo}`;
  return {
    get: async (url, params = {}) =>
      (await github.request(`GET ${base}${url}`, params)).data,
    all: (url, params = {}) =>
      github.paginate(`GET ${base}${url}`, { per_page: 100, ...params }),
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

/** Everything that was written on an issue or pull request, oldest first. */
const talkOn = async (gh, { number, user, isPr = true }) => {
  const items = [
    ...(await gh.all(`/issues/${number}/comments`)),
    ...(isPr ? await gh.all(`/pulls/${number}/comments`) : []),
    ...(isPr ? await gh.all(`/pulls/${number}/reviews`) : []),
  ];
  return items
    .map((c) => ({
      isBot: c.user?.type === 'Bot',
      isAuthor: c.user?.login === user?.login,
      isMaintainer: MAINTAINERS.includes(c.author_association),
      // An edited comment counts as a new one.
      at: c.updated_at ?? c.submitted_at ?? '',
      body: c.body ?? '',
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
};

/** When the last of the required checks turned green; null if one of them is not green. */
const checkedAt = async (gh, sha) => {
  const { check_runs: runs } = await gh.get(`/commits/${sha}/check-runs`, {
    per_page: 100,
  });
  const green = REQUIRED_CHECKS.map((name) =>
    runs.find((run) => run.name === name && run.conclusion === 'success'),
  );
  return green.every(Boolean) ? green.map((run) => run.completed_at).sort()[0] : null;
};

/** Every reason against an unattended merge that needs no model. */
const reasonsOf = async (gh, pr, talk) => [
  ...reasonsForMaintainer(await filesOf(gh, pr.number), readMaster),
  ...reasonsFromPr({
    talk,
    checkedAt: await checkedAt(gh, pr.head.sha),
    now: Date.now(),
  }),
];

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

/**
 * Why nothing may be merged on its own right now.
 * @param {Array<{number: number, mergedAt: string}>} labeled merged fixes with our label
 */
const whyMergingStops = async (gh, labeled, since) => {
  const messages = (await gh.all('/commits', { since })).map((c) => c.commit.message);
  // A person may have merged one before its turn.
  const merged = labeled.filter(({ number }) =>
    messages.some(
      (m) => m.includes(MERGE_NOTE) && m.split('\n')[0].endsWith(`(#${number})`),
    ),
  );
  if (!merged.length) return null;
  const reverted = findReverted(
    merged.map((m) => m.number),
    messages,
  );
  if (reverted) {
    return (
      `#${reverted} was merged on its own and reverted later. ` +
      `To go on, remove the label "${LABEL.auto}" from #${reverted}.`
    );
  }
  // mergeCleared starts CI on master after each merge, because nothing else does.
  const last = merged.reduce((a, b) => (a.mergedAt > b.mergedAt ? a : b));
  const { workflow_runs: runs } = await gh.get('/actions/workflows/ci.yml/runs', {
    event: 'workflow_dispatch',
    branch: 'master',
    per_page: 1,
  });
  const [run] = runs.filter((r) => r.created_at >= last.mergedAt);
  return run?.conclusion === 'success'
    ? null
    : `CI on master is not green since #${last.number} was merged on its own. ` +
        'To go on, start the workflow "CI" on master.';
};

/**
 * Merges the oldest fix that an earlier run cleared and nobody objected to. One for each
 * run, so that CI on master and the people who test it can tell which one broke something.
 */
const mergeCleared = async (tools, authorList) => {
  const { core } = tools;
  const gh = api(tools);
  const authors = parseAuthors(authorList);
  const since = daysAgo(REVERT_WINDOW_DAYS);
  const labeled = await gh.all('/issues', { labels: LABEL.auto, state: 'all', since });
  const merged = labeled
    .filter((i) => i.pull_request?.merged_at && i.pull_request.merged_at >= since)
    .map((i) => ({ number: i.number, mergedAt: i.pull_request.merged_at }));
  const stop = merged.length ? await whyMergingStops(gh, merged, since) : null;
  if (stop) {
    core.setFailed(`Automatic merging has stopped: ${stop}`);
    return;
  }

  const open = labeled.filter((i) => i.state === 'open' && i.pull_request);
  for (const { number } of open.sort((a, b) => a.number - b.number)) {
    const pr = await getMergeablePr(gh, number, tools.waitMs);
    const talk = await talkOn(gh, pr);
    const { isCleared, isWaiting, blockers } = mergeState({
      pr,
      statuses: await gh.all(`/commits/${pr.head.sha}/statuses`),
      talk,
      authors,
      otherReasons: await reasonsOf(gh, pr, talk),
      now: Date.now(),
    });
    const handOver = async (why) => {
      core.info(`#${number} does not merge on its own: ${why}`);
      // After a push, the next review decides.
      if (isCleared) {
        await gh.write('POST', `/issues/${number}/labels`, {
          labels: [LABEL.maintainer],
        });
      }
      await gh.write(
        'DELETE',
        `/issues/${number}/labels/${encodeURIComponent(LABEL.auto)}`,
      );
    };
    if (blockers.length) {
      await handOver(blockers.join('; '));
      continue;
    }
    if (isWaiting) continue;
    try {
      // `sha` makes GitHub refuse if somebody pushed in the meantime.
      await gh.write('PUT', `/pulls/${number}/merge`, {
        sha: pr.head.sha,
        merge_method: 'squash',
        commit_title: `${plain(pr.title, 120)} (#${number})`,
        commit_message: MERGE_NOTE,
      });
    } catch (err) {
      await handOver(err.message);
      continue;
    }
    core.notice(`Merged #${number}: ${pr.title}`);
    // A merge with the job token starts no workflow, except one that is asked for.
    await gh.write('POST', '/actions/workflows/ci.yml/dispatches', { ref: 'master' });
    return;
  }
};

/** Starts the tests that wait for approval, for fixes that only change app code, tests and docs. */
const startTests = async (tools) => {
  const { core } = tools;
  const gh = api(tools);
  const prs = (await gh.all('/pulls', { state: 'open' })).filter(isCandidate);
  let count = 0;
  for (const { number, head } of prs) {
    if (count >= MAX_TEST_STARTS_PER_RUN) break;
    const { workflow_runs: waiting } = await gh.get('/actions/runs', {
      head_sha: head.sha,
      status: 'action_required',
      per_page: 100,
    });
    const runs = waiting.filter((run) => TEST_WORKFLOWS.includes(run.path));
    if (!runs.length) continue;
    const files = await filesOf(gh, number);
    // Read after the files: they have to be those of this commit, and all of them.
    const pr = await gh.get(`/pulls/${number}`);
    if (pr.head.sha !== head.sha) continue;
    if (
      files.length !== pr.changed_files ||
      !files.every((f) => SAFE_TO_TEST.test(f.filename) && !hasNodeCode(f))
    ) {
      core.info(`#${number} waits for a click: it changes more than app code and tests`);
      continue;
    }
    for (const run of runs) {
      try {
        await gh.write('POST', `/actions/runs/${run.id}/approve`);
      } catch (err) {
        core.warning(`Could not start the tests of #${number}: ${err.message}`);
      }
    }
    count++;
  }
  core.info(`Started the tests of ${count} fixes.`);
};

/** Whether this commit still needs a review, and how often that has failed. */
const reviewState = async (gh, pr) => {
  const statuses = ownStatuses(await gh.all(`/commits/${pr.head.sha}/statuses`));
  const done = statuses.find((s) => s.description !== 'failed');
  const failures = done ? statuses.indexOf(done) : statuses.length;
  if (done && done.description !== 'author') return { isOpen: false };
  if (failures >= MAX_FAILED_REVIEWS) return { isOpen: false };
  if (!(await checkedAt(gh, pr.head.sha))) return { isOpen: false };
  const talk = await talkOn(gh, pr);
  // An answer in words, without a push, needs another look.
  if (done) {
    const hasAnswer = talk.some((t) => !t.isBot && t.at > done.created_at);
    return { isOpen: hasAnswer, failures };
  }
  // The maintainer's own review run marks its comments with the commit it read.
  const mark = `friday-review:sha=${pr.head.sha}`;
  return {
    isOpen: !talk.some((t) => t.isMaintainer && t.body.includes(mark)),
    failures,
  };
};

/**
 * Fixes to review now, oldest first. One whose review broke down goes to the end, so
 * that it can't keep the others waiting.
 * @returns {Promise<Array<{number: number, sha: string}>>}
 */
const selectFixes = async (tools, only) => {
  const gh = api(tools);
  const open = (await gh.all('/pulls', { state: 'open' })).filter((pr) =>
    only ? pr.number === only : isCandidate(pr),
  );
  const picked = [];
  for (const pr of open.sort((a, b) => a.number - b.number)) {
    const { isOpen, failures } = only
      ? { isOpen: true, failures: 0 }
      : await reviewState(gh, pr);
    if (!isOpen) continue;
    if (!only && (await gh.get(`/pulls/${pr.number}`)).mergeable === false) continue;
    picked.push({ number: pr.number, sha: pr.head.sha, failures });
    if (picked.filter((p) => !p.failures).length >= MAX_REVIEWS_PER_RUN) break;
  }
  return picked
    .sort((a, b) => a.failures - b.failures)
    .slice(0, MAX_REVIEWS_PER_RUN)
    .map(({ number, sha }) => ({ number, sha }));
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
  // take instruction files for the project's. From Git's list: walking through the
  // directory would follow the links.
  for (const entry of git('ls-tree', '-r', '-z', sha, 'src', 'e2e', 'docs').split('\0')) {
    const [about, name] = entry.split('\t');
    const isLink = about.startsWith('120000');
    if (isLink || /(^|\/)(\.claude\/|(CLAUDE|AGENTS)\b[^/]*\.md$)/i.test(name ?? '')) {
      fs.rmSync(path.join(head, name), { force: true });
    }
  }

  const pr = await gh.get(`/pulls/${number}`);
  const talk = await talkOn(gh, pr);
  const show = (t) => {
    const who = t.isMaintainer ? 'a maintainer' : t.isAuthor ? 'the author' : 'a user';
    return `## Comment by ${who}, ${t.at.slice(0, 10)}\n\n${visible(t.body)}`;
  };
  const linked = [...`${pr.title} ${pr.body ?? ''}`.matchAll(/#(\d{2,6})\b/g)].map(
    (m) => +m[1],
  );
  const text = [
    `# ${pr.title}`,
    visible(pr.body),
    ...talk.filter((t) => !t.isBot).map(show),
  ];
  for (const id of [...new Set(linked)].filter((n) => n !== number).slice(0, 3)) {
    try {
      const issue = await gh.get(`/issues/${id}`);
      text.push(
        `# Issue ${id} (${issue.type?.name ?? 'no type'}): ${issue.title}`,
        visible(issue.body),
        ...(await talkOn(gh, { ...issue, isPr: false }))
          .filter((t) => t.isMaintainer)
          .map(show),
      );
    } catch {
      // A number that is no issue is none of the reviewer's business.
    }
  }
  fs.writeFileSync(path.join(dir, 'pr.md'), text.join('\n\n').slice(0, 60000));
  fs.writeFileSync(
    path.join(dir, 'reasons.json'),
    JSON.stringify(await reasonsOf(gh, pr, talk)),
  );
};

const wantsSecondReading = ({ dir, answer }) =>
  needsSecondReading({
    review: parseReview(answer),
    otherReasons: JSON.parse(fs.readFileSync(path.join(dir, 'reasons.json'), 'utf8')),
    readMaster,
  });

const publishReview = async (tools, { number, sha }, result, authors) => {
  const { context, core } = tools;
  const gh = api(tools);
  const pr = await gh.get(`/pulls/${number}`);
  if (pr.head.sha !== sha || pr.state !== 'open') {
    core.info(`#${number} has changed since the review, skipped.`);
    return;
  }
  const runUrl = `https://github.com/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
  const earlier = ownStatuses(await gh.all(`/commits/${sha}/statuses`));
  // Somebody has started the failed jobs of this run again.
  if (earlier.some((s) => s.target_url === runUrl && s.description !== 'failed')) return;
  const mark = (description) =>
    gh.write('POST', `/statuses/${sha}`, {
      state: 'success',
      context: STATUS_CONTEXT,
      description,
      target_url: runUrl,
    });
  const review = parseReview(result?.review);
  let { route, reasons } = decide({
    review,
    objections:
      result?.objections === undefined ? undefined : parseObjections(result.objections),
    otherReasons: await reasonsOf(gh, pr, await talkOn(gh, pr)),
    readMaster,
  });
  if (route === 'failed') {
    core.warning(`#${number}: ${reasons.join('; ')}. A later run tries again.`);
    await mark(route);
    const isLast =
      earlier.filter((s) => s.description === 'failed').length + 1 >= MAX_FAILED_REVIEWS;
    if (isLast) {
      await gh.write('POST', `/issues/${number}/comments`, {
        body: `🤖 The automated review broke down ${MAX_FAILED_REVIEWS} times, so this needs a person. ([run](${runUrl}))`,
      });
      await gh.write('POST', `/issues/${number}/labels`, { labels: [LABEL.maintainer] });
    }
    return;
  }
  const isAutoMergeOn = authors.length > 0;
  if (route === 'auto' && isAutoMergeOn && !isAuthorListed(pr, authors)) {
    reasons.push('the author is not on the list for automatic merging');
    route = 'maintainer';
  }
  await gh.write('POST', `/issues/${number}/comments`, {
    body: buildComment({ review, route, reasons, sha, isAutoMergeOn }),
  });
  await mark(route);
  const wanted = LABEL[route];
  if (wanted) await gh.write('POST', `/issues/${number}/labels`, { labels: [wanted] });
  for (const { name } of pr.labels) {
    if (name !== wanted && [LABEL.auto, LABEL.maintainer].includes(name)) {
      await gh.write('DELETE', `/issues/${number}/labels/${encodeURIComponent(name)}`);
    }
  }
};

/**
 * @param {Array<{number: number, sha: string}>} fixes what selectFixes picked
 * @param {Array<{number: number, review: string, objections?: string}>} results
 * @param {string} authorList the variable FIX_AUTO_MERGE
 */
const publishReviews = async (tools, fixes, results, authorList) => {
  const authors = parseAuthors(authorList);
  // An outage or an expired token says nothing about the fixes, so it counts for none.
  if (!results.some((r) => parseReview(r.review))) {
    tools.core.setFailed('No review gave a usable answer.');
    return;
  }
  const broken = [];
  for (const fix of fixes) {
    try {
      const result = results.find((r) => r.number === fix.number && r.sha === fix.sha);
      await publishReview(tools, fix, result, authors);
    } catch (err) {
      broken.push(`#${fix.number}: ${err.message}`);
    }
  }
  if (broken.length) tools.core.setFailed(`Not finished: ${broken.join('; ')}`);
};

module.exports = {
  historyOf,
  mergeCleared,
  prepareReview,
  publishReviews,
  readMaster,
  selectFixes,
  startTests,
  wantsSecondReading,
};
