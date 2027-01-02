/**
 * The steps of .github/workflows/bug-fixer.yml and bug-fixer-attempt.yml around the
 * model. `prove` runs code that the model wrote, so the workflow starts it through
 * run-isolated.sh, in a job without secrets:
 *
 *   .github/scripts/run-isolated.sh node .github/scripts/bug-fixer.js prove < fix.patch
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { readMaster } = require('./contributor-fixes.js');
const { reasonsForMaintainer } = require('./fix-guard.js');
const { isProven, plain, visible } = require('./fix-review.js');
const { parseModelJson } = require('./triage.js');

const ROOT = path.join(__dirname, '..', '..');
const TRUSTED = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const PATCHED_FILE = /^src\/(app\/[\w./-]+\.ts|assets\/i18n\/en\.json)$/;
const LOG_TAIL_LINES = 120;

/**
 * The report as a file, so that no text of a stranger lands in the workflow or the prompt.
 * As it was when the maintainer set the label, and only what they could see of it: a later
 * edit or comment has passed nobody.
 */
const writeReport = async ({ github, context }, file) => {
  const { issue } = context.payload;
  const comments = await github.paginate(github.rest.issues.listComments, {
    ...context.repo,
    issue_number: issue.number,
    per_page: 100,
  });
  const text = [
    `# ${issue.title}`,
    visible(issue.body),
    // The reporter adds steps later; anyone else could be pushing for something.
    ...comments
      .filter(
        (c) =>
          c.updated_at <= issue.updated_at &&
          (c.user?.login === issue.user?.login || TRUSTED.includes(c.author_association)),
      )
      .map(
        (c) =>
          `## Comment by ${TRUSTED.includes(c.author_association) ? 'a maintainer' : 'the reporter'}\n\n${visible(c.body)}`,
      ),
  ].join('\n\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text.slice(0, 60000));
};

/** A unified diff in the shape of GitHub's file list, as fix-guard.js reads it. */
const filesOfPatch = (patch) =>
  patch
    .split(/^diff --git /m)
    .slice(1)
    .map((part) => {
      const start = part.search(/^@@ /m);
      const body = start < 0 ? '' : part.slice(start);
      const count = (sign) => body.split('\n').filter((l) => l.startsWith(sign)).length;
      const status = /^new file/m.test(part)
        ? 'added'
        : /^(deleted file|rename from|old mode|Binary files)/m.test(part)
          ? 'other'
          : 'modified';
      return {
        filename: part.split('\n')[0].split(' b/').pop().trim(),
        status,
        patch: body,
        additions: count('+'),
        deletions: count('-'),
      };
    });

const isSpec = (file) => file.filename.endsWith('.spec.ts');

/** @returns {string|null} what is wrong with the patch itself */
const problemOfPatch = (files) => {
  const specs = files.filter(isSpec);
  const odd = files.find(
    (f) => !PATCHED_FILE.test(f.filename) || f.filename.includes('..'),
  );
  if (odd) return `The patch touches ${odd.filename}.`;
  if (files.some((f) => f.status === 'other'))
    return 'The patch deletes, moves or links a file.';
  if (specs.length !== 1)
    return `The patch needs exactly one spec file, it has ${specs.length}.`;
  if (specs.length === files.length) return 'The patch has no fix.';
  return null;
};

const run = (command, args) => {
  const { status, stdout, stderr } = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    timeout: 15 * 60 * 1000,
  });
  const log = `${stdout}${stderr}`
    .replace(/\u001b\[[\d;]*[A-Za-z]/g, '')
    .replace(/\r/g, '\n');
  return { isOk: status === 0, log };
};

const tail = (log) => log.trimEnd().split('\n').slice(-LOG_TAIL_LINES).join('\n');

/** A spec that does not compile fails too, but that proves nothing about the bug. */
const isRedForARealReason = ({ isOk, log }) =>
  !isOk && /Executed \d+ of \d+.*\(\d+ FAILED\)/.test(log);

/**
 * The test has to fail on master and pass with the fix.
 * @returns {{isProven: boolean, log: string}}
 */
const prove = (patchFile, runCommand = run) => {
  const files = filesOfPatch(fs.readFileSync(patchFile, 'utf8'));
  const problem = problemOfPatch(files);
  if (problem) return { isProven: false, log: problem };
  const spec = files.find(isSpec).filename;
  const fail = (what, { log }) => ({ isProven: false, log: `${what}\n\n${tail(log)}` });

  const test = runCommand('git', ['apply', `--include=${spec}`, patchFile]);
  if (!test.isOk) return fail('The patch does not apply.', test);
  const red = runCommand('npm', ['run', 'test:file', spec]);
  if (red.isOk) return fail('The new test passes without the fix.', red);
  if (!isRedForARealReason(red))
    return fail('The new test does not run without the fix.', red);

  const fix = runCommand('git', ['apply', `--exclude=${spec}`, patchFile]);
  if (!fix.isOk) return fail('The patch does not apply.', fix);
  const green = runCommand('npm', ['run', 'test:file', spec]);
  if (!green.isOk) return fail('The test fails with the fix.', green);
  const style = runCommand('npm', [
    'run',
    'checkFile',
    ...files.map((f) => f.filename).filter((name) => name.endsWith('.ts')),
  ]);
  if (!style.isOk) return fail('npm run checkFile fails.', style);
  return { isProven: true, log: 'The test fails on master and passes with the fix.' };
};

/** @returns {{isObviousBug: boolean, reason: string, title: string, cause: string, before: string, after: string, proof: object}|null} */
const parseFix = (raw) => {
  const json = parseModelJson(raw);
  if (!json || typeof json.isObviousBug !== 'boolean') return null;
  return {
    isObviousBug: json.isObviousBug,
    reason: plain(json.reason, 500),
    title: plain(json.title, 90)
      .replace(/^fix(\([^)]*\))?:\s*/i, '')
      .replace(/[`#]/g, ''),
    cause: plain(json.cause, 700),
    before: plain(json.before, 240),
    after: plain(json.after, 240),
    proof: { path: json.proof?.path, quote: json.proof?.quote },
  };
};

/** @returns {string} why the bug is not obvious after all; empty if it is */
const whyNotObvious = (fix) => {
  if (!fix) return 'The attempt gave no usable answer.';
  if (!fix.isObviousBug) return fix.reason || 'It is not clearly a bug.';
  if (!isProven(fix.proof, readMaster)) {
    return 'No test, doc or comment on master shows that today’s behavior is not intended.';
  }
  return '';
};

const buildPrBody = (fix, number, guardReasons) =>
  [
    '## Problem',
    `Fixes #${number}. ${fix.before}.`,
    fix.cause,
    '## Solution',
    `${fix.after}. The new test fails on master and passes with the fix.`,
    `Why the old behavior was not intended, in \`${plain(fix.proof.path, 160)}\`: “${plain(fix.proof.quote, 200)}”`,
    ...(guardReasons.length
      ? ['## Why a maintainer decides', guardReasons.map((r) => `- ${r}`).join('\n')]
      : []),
    '---',
    '🤖 Written by the bug fixer (`.github/workflows/bug-fixer.yml`). The weekday review reads it like any other fix.',
  ].join('\n\n');

/** The pull request for a proven fix, or the comment that explains why there is none. */
const planResult = ({ number, answer, patch, isPatchProven, log }) => {
  const fix = parseFix(answer);
  const doubt = whyNotObvious(fix);
  if (doubt) return { comment: `No automatic fix: ${doubt}` };
  if (!isPatchProven) {
    return { comment: `No automatic fix: ${plain(String(log).split('\n')[0], 300)}` };
  }
  const files = filesOfPatch(patch);
  // Checked again here, because this job can write.
  const problem = problemOfPatch(files);
  if (problem) return { comment: `No automatic fix: ${problem}` };
  return {
    branch: `autofix/issue-${number}`,
    title: `fix: ${fix.title}`,
    body: buildPrBody(fix, number, reasonsForMaintainer(files, readMaster)),
  };
};

/** Opens the pull request, or says on the issue why there is none. */
const publishFix = async ({ github, context, core }, { number, dir, isPatchProven }) => {
  const read = (name) => {
    const file = path.join(dir, name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };
  const patchFile = path.join(dir, 'fix.patch');
  const { comment, branch, title, body } = planResult({
    number,
    answer: read('answer.json'),
    patch: read('fix.patch'),
    isPatchProven,
    log: read('log.txt') || 'The test run broke down.',
  });
  const runUrl = `https://github.com/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`;
  const say = (text) =>
    github.rest.issues.createComment({
      ...context.repo,
      issue_number: number,
      body: `🤖 ${text} ([run](${runUrl}))`,
    });
  if (comment) {
    await say(comment);
    return;
  }

  const git = (...args) => {
    const { isOk, log } = run('git', args);
    if (!isOk)
      throw new Error(
        `git ${args[0]} failed: ${log.replaceAll(process.env.GIT_TOKEN, '***')}`,
      );
  };
  git('switch', '-c', branch);
  git('apply', '--index', patchFile);
  git(
    '-c',
    'user.name=github-actions[bot]',
    '-c',
    'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit',
    '--no-verify',
    '-m',
    `${title}\n\nFixes #${number}`,
  );
  // No force: a branch of an earlier attempt may hold somebody's work.
  git(
    'push',
    `https://x-access-token:${process.env.GIT_TOKEN}@github.com/${context.repo.owner}/${context.repo.repo}.git`,
    branch,
  );
  const { data: pr } = await github.rest.pulls.create({
    ...context.repo,
    base: 'master',
    head: branch,
    title,
    body,
  });
  core.notice(`Opened #${pr.number}`);
  await say(`Proposed a fix in #${pr.number}.`);
};

if (require.main === module && process.argv[2] === 'prove') {
  const patchFile = path.join(ROOT, '.tmp', 'fix.patch');
  fs.mkdirSync(path.dirname(patchFile), { recursive: true });
  fs.writeFileSync(patchFile, fs.readFileSync(0));
  const result = prove(patchFile);
  console.log(result.log);
  process.exitCode = result.isProven ? 0 : 1;
}

module.exports = {
  filesOfPatch,
  parseFix,
  planResult,
  problemOfPatch,
  prove,
  publishFix,
  whyNotObvious,
  writeReport,
};
