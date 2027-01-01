/**
 * Pure helpers for .github/workflows/contributor-fixes.yml and bug-fixer.yml.
 *
 * The model reads text and code written by strangers, so its answer is hostile
 * input: it can hold a fix back, but it cannot wave one through. A fix merges
 * unattended only if fix-guard.js finds nothing AND every behavior change the
 * model names quotes a line that really is on master.
 */

const { parseModelJson } = require('./triage.js');

const STATUS_CONTEXT = 'fix-review';
const LABEL = {
  auto: 'fix: merges on its own',
  maintainer: 'fix: ready for maintainer',
  hold: 'hold',
};
const BOT = 'github-actions[bot]';
const FIXER_BRANCH = /^autofix\/issue-\d+$/;
const KNOWN_AUTHOR_MIN_MERGED = 3;
const MAX_REVIEWS_PER_RUN = 12;
const MAX_MERGES_PER_RUN = 3;
// From one weekday run to the next, so a maintainer has a day to object.
const MIN_HOURS_BEFORE_MERGE = 20;
const MIN_QUOTE_LENGTH = 15;
const VERDICTS = ['ready', 'needs-changes', 'question'];

/** Model text for a public comment: no links, HTML, mentions or line breaks. */
const plain = (value, max = 400) =>
  String(value ?? '')
    .replace(/\p{C}+/gu, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\b(https?:\/\/|www\.)\S+/gi, '(link removed)')
    .replace(/[<>]/g, (char) => (char === '<' ? '‹' : '›'))
    .replace(/@(?=\w)/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** Whether `text` holds a piece of `secret`. Encoded pieces are not recognized. */
const leaks = (text, secret) => {
  if (!secret) return false;
  const size = Math.min(12, secret.length);
  for (let i = 0; i + size <= secret.length; i++) {
    if (text.includes(secret.slice(i, i + size))) return true;
  }
  return false;
};

const squash = (text) => text.replace(/\s+/g, ' ').trim();

/**
 * @param {{path?: string, quote?: string}} proof
 * @param {(path: string) => string | null} readMaster content of a file on master
 */
const isProven = (proof, readMaster) => {
  const path = proof?.path;
  const quote = squash(String(proof?.quote ?? ''));
  if (typeof path !== 'string' || quote.length < MIN_QUOTE_LENGTH) return false;
  if (!/^(docs|src|e2e)\/[\w./-]+$/.test(path) || path.includes('..')) return false;
  const content = readMaster(path);
  return typeof content === 'string' && squash(content).includes(quote);
};

/** @returns {object|null} null when the answer is unusable, which never merges */
const parseReview = (raw) => {
  const json = parseModelJson(raw);
  if (!json || !VERDICTS.includes(json.verdict)) return null;
  const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
  return {
    verdict: json.verdict,
    summary: plain(json.summary, 500),
    findings: list(json.findings, 12).map((f) => ({
      isBlocking: f?.isBlocking === true,
      where: plain(f?.where, 160).replace(/`/g, ''),
      text: plain(f?.text, 700),
    })),
    changes: list(json.changes, 12).map((c) => ({
      before: plain(c?.before, 240),
      after: plain(c?.after, 240),
      isReportedBug: c?.isReportedBug === true,
      proof: { path: c?.proof?.path, quote: c?.proof?.quote },
    })),
    // Cut off lists would hide a change, so they count as incomplete.
    isComplete:
      list(json.changes, 13).length <= 12 && list(json.findings, 13).length <= 12,
  };
};

/** The second reading only ever adds reasons. */
const parseObjections = (raw) => {
  const json = parseModelJson(raw);
  if (!json || !Array.isArray(json.objections)) return null;
  return json.objections.slice(0, 6).map((o) => plain(o?.text, 300));
};

const reasonsFromReview = (review, readMaster) => {
  const reasons = [];
  if (!review.isComplete) reasons.push('the review found more changes than it can list');
  if (!review.changes.length) reasons.push('the review names no change in behavior');
  for (const change of review.changes) {
    if (!change.isReportedBug) {
      reasons.push(`changes more than the bug: ${change.after}`);
    } else if (!isProven(change.proof, readMaster)) {
      reasons.push(`nothing on master shows that this was wrong: ${change.before}`);
    }
  }
  return reasons;
};

/**
 * @param {object} p
 * @param {object|null} p.review from parseReview
 * @param {string[]|null|undefined} p.objections null: unusable answer, undefined: not asked
 * @param {string[]} p.guardReasons from fix-guard.js
 * @param {boolean} p.isKnownAuthor
 * @param {(path: string) => string | null} p.readMaster
 * @returns {{route: 'auto'|'maintainer'|'author'|'none', reasons: string[]}}
 */
const decide = ({ review, objections, guardReasons, isKnownAuthor, readMaster }) => {
  if (!review) return { route: 'none', reasons: ['the review gave no usable answer'] };
  if (review.verdict !== 'ready' || review.findings.some((f) => f.isBlocking)) {
    return { route: 'author', reasons: [] };
  }
  const reasons = [...guardReasons, ...reasonsFromReview(review, readMaster)];
  if (!isKnownAuthor) {
    reasons.push(
      `the author has fewer than ${KNOWN_AUTHOR_MIN_MERGED} merged pull requests`,
    );
  }
  // Asked only when nothing else stands in the way, see needsSecondReading.
  if (!reasons.length) {
    if (!objections) reasons.push('the second reading gave no usable answer');
    else
      reasons.push(...objections.map((o) => `somebody may want the old behavior: ${o}`));
  }
  return { route: reasons.length ? 'maintainer' : 'auto', reasons };
};

const needsSecondReading = (input) =>
  decide({ ...input, isKnownAuthor: true, objections: [] }).route === 'auto';

const cell = (text) => text.replace(/[\\|]/g, '\\$&');

const proofText = ({ path, quote }) =>
  path && quote ? `${plain(path, 160)}: “${plain(quote, 200)}”` : 'no source found';

const buildComment = ({ review, route, reasons, sha, isAutoMergeOn }) => {
  const title = {
    auto: '✅ Ready to merge',
    maintainer: '✅ Ready, waits for a maintainer',
    author: review?.verdict === 'question' ? '💬 Question first' : '🔧 Needs changes',
  }[route];
  const parts = [`**${title}** at \`${sha.slice(0, 7)}\``, review.summary];
  const section = (name, items) => {
    if (items.length) {
      parts.push(
        `### ${name}\n\n` +
          items.map((f) => `- ${f.where ? `\`${f.where}\`: ` : ''}${f.text}`).join('\n'),
      );
    }
  };
  section(
    'Before merge',
    review.findings.filter((f) => f.isBlocking),
  );
  section(
    'Optional',
    review.findings.filter((f) => !f.isBlocking),
  );
  if (review.changes.length) {
    parts.push(
      '### What changes for users\n\n| Before | After | Why the old way was wrong |\n| --- | --- | --- |\n' +
        review.changes
          .map(
            (c) =>
              `| ${cell(c.before)} | ${cell(c.after)} | ${cell(proofText(c.proof))} |`,
          )
          .join('\n'),
    );
  }
  if (route === 'auto') {
    parts.push(
      isAutoMergeOn
        ? `Merges on its own in the next weekday run. To stop it, add the label \`${LABEL.hold}\`.`
        : 'Would merge on its own, but automatic merging is switched off.',
    );
  }
  if (route === 'maintainer') {
    parts.push(
      '### Why a maintainer decides\n\n' + reasons.map((r) => `- ${r}`).join('\n'),
    );
  }
  parts.push('<sub>🤖 Automated review. If something is wrong, please say so.</sub>');
  return parts.join('\n\n');
};

const isFixerPr = (pr) =>
  pr.user?.login === BOT &&
  pr.head?.repo?.full_name === pr.base?.repo?.full_name &&
  FIXER_BRANCH.test(pr.head?.ref ?? '');

/** Fixes from contributors and from bug-fixer.yml, not from maintainers or other bots. */
const isCandidate = (pr) =>
  !pr.draft &&
  pr.base?.ref === 'master' &&
  /^fix\b/i.test(pr.title ?? '') &&
  (isFixerPr(pr) ||
    (pr.user?.type === 'User' && !['OWNER', 'MEMBER'].includes(pr.author_association)));

/** The newest status of ours on a commit. Only the workflow token can have set it. */
const ownStatus = (statuses) =>
  statuses
    .filter((s) => s.context === STATUS_CONTEXT && s.creator?.login === BOT)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];

/** @returns {string[]} what stops the merge right now; empty means merge */
const mergeBlockers = ({ pr, statuses, guardReasons, now }) => {
  const labels = (pr.labels ?? []).map((l) => l.name);
  const status = ownStatus(statuses);
  const blockers = [...guardReasons];
  if (!isCandidate(pr)) blockers.push('not an open fix for master');
  if (pr.state !== 'open') blockers.push('not open');
  if (!labels.includes(LABEL.auto)) blockers.push('label removed');
  if (labels.includes(LABEL.hold)) blockers.push('on hold');
  if (status?.description !== 'auto') blockers.push('this commit was not cleared');
  else if (now - Date.parse(status.created_at) < MIN_HOURS_BEFORE_MERGE * 3600 * 1000) {
    blockers.push('cleared less than a day ago');
  }
  // `clean`: no conflict, required checks passed, no other check failed.
  if (pr.mergeable_state !== 'clean') blockers.push(`GitHub says ${pr.mergeable_state}`);
  return blockers;
};

/**
 * @param {number[]} autoMerged pull requests that were merged unattended
 * @param {string[]} messages commit messages on master since then
 * @returns {number|undefined} the first of them that somebody reverted
 */
const findReverted = (autoMerged, messages) => {
  const reverts = messages.filter((m) => /\brevert/i.test(m));
  return autoMerged.find((n) => reverts.some((m) => new RegExp(`#${n}\\b`).test(m)));
};

module.exports = {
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
  isProven,
  leaks,
  mergeBlockers,
  needsSecondReading,
  ownStatus,
  parseObjections,
  parseReview,
  plain,
};
