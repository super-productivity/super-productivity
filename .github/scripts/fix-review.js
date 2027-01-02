/**
 * Pure helpers for .github/workflows/contributor-fixes.yml and bug-fixer.yml.
 *
 * The model reads text and code written by strangers, so its answer is hostile
 * input: it can hold a fix back, but it cannot wave one through. A fix merges
 * unattended only if fix-guard.js finds nothing, every behavior change the model
 * names quotes a doc, a test or a comment that really is on master, nobody else has
 * commented, and its author is on the list in FIX_AUTO_MERGE.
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
// On the list, this stands for the pull requests of bug-fixer.yml. The brackets keep a
// GitHub user of that name from counting as it.
const FIXER_NAME = '[bug-fixer]';
const MAX_REVIEWS_PER_RUN = 12;
const MAX_FAILED_REVIEWS = 4;
// From one weekday run to the next, so a maintainer has a day to object.
const MIN_HOURS_BEFORE_MERGE = 20;
// Checks run on the master of their day.
const MAX_CHECK_AGE_DAYS = 7;
const MIN_QUOTE_WORDS = 5;
const VERDICTS = ['ready', 'needs-changes', 'question'];

/** What a reader of an issue or pull request sees: no HTML comments or invisible characters. */
const visible = (text) =>
  String(text ?? '')
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/^ {0,3}\[[^\]]*\]:.*$/gm, '')
    .replace(/[^\P{C}\n\t]/gu, '');

/** @returns {string[]} who may merge unattended, from the variable FIX_AUTO_MERGE */
const parseAuthors = (value) =>
  String(value ?? '')
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);

/** Model text for a public comment: no links, HTML, mentions or line breaks. */
const plain = (value, max = 400) => {
  const text = String(value ?? '')
    .replace(/\p{C}+/gu, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\b(https?:\/\/|www\.)\S+/gi, '(link removed)')
    .replace(/[<>]/g, (char) => (char === '<' ? '‹' : '›'))
    .replace(/@(?=\w)/g, '@\u200b')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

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
const withoutCommentSigns = (text) => text.replace(/^[ \t]*(\/\/+|\/?\*+\/?)/gm, '');
const commentsIn = (code) =>
  code
    .split('\n')
    .filter((line) => /^\s*(\/\/|\/?\*)/.test(line))
    .join('\n');

/**
 * Whether the quote is a statement about wanted behavior that is on master: from the
 * docs, a test, or a comment in the code. Plain code says what happens, not what should.
 *
 * @param {{path?: string, quote?: string}} proof
 * @param {(path: string) => string | null} readMaster content of a file on master
 */
const isProven = (proof, readMaster) => {
  const path = proof?.path;
  const quote = String(proof?.quote ?? '');
  if ((quote.match(/\p{L}{2,}/gu) ?? []).length < MIN_QUOTE_WORDS) return false;
  if (typeof path !== 'string' || path.includes('..')) return false;
  const isDoc = /^docs\/wiki\/[\w./-]+\.md$/.test(path);
  const isTest = /^(src\/app|e2e\/tests)\/[\w./-]+\.spec\.ts$/.test(path);
  if (!isDoc && !isTest && !/^src\/app\/[\w./-]+\.ts$/.test(path)) return false;
  const content = readMaster(path);
  if (typeof content !== 'string') return false;
  if (isDoc) return squash(content).includes(squash(quote));
  const clean = (text) => squash(withoutCommentSigns(text));
  return clean(isTest ? content : commentsIn(content)).includes(clean(quote));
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
      before: plain(c?.before, 400),
      after: plain(c?.after, 400),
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
 * @param {string[]} p.otherReasons from fix-guard.js and the pull request itself
 * @param {(path: string) => string | null} p.readMaster
 * @returns {{route: 'auto'|'maintainer'|'author'|'failed', reasons: string[]}}
 */
const decide = ({ review, objections, otherReasons, readMaster }) => {
  if (!review) return { route: 'failed', reasons: ['the review gave no usable answer'] };
  if (review.verdict !== 'ready' || review.findings.some((f) => f.isBlocking)) {
    return { route: 'author', reasons: [] };
  }
  const reasons = [...otherReasons, ...reasonsFromReview(review, readMaster)];
  // Asked only when nothing else stands in the way, see needsSecondReading.
  if (!reasons.length) {
    if (!objections) reasons.push('the second reading gave no usable answer');
    else
      reasons.push(...objections.map((o) => `somebody may want the old behavior: ${o}`));
  }
  return { route: reasons.length ? 'maintainer' : 'auto', reasons };
};

const needsSecondReading = (input) =>
  decide({ ...input, objections: [] }).route === 'auto';

const cell = (text) => text.replace(/[\\|]/g, '\\$&');

const proofText = ({ path, quote }) => {
  if (!path || !quote) return 'no source found';
  const text = /\.ts$/.test(path) ? withoutCommentSigns(String(quote)) : quote;
  return `${plain(path, 160)}: “${plain(text, 300)}”`;
};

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
        ? `Merges on its own in the next weekday run. Any comment here stops that, and so does the label \`${LABEL.hold}\`.`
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

const isAuthorListed = (pr, authors) =>
  authors.includes(isFixerPr(pr) ? FIXER_NAME : pr.user.login.toLowerCase());

/** Our statuses on a commit, newest first. Only the workflow token can have set them. */
const ownStatuses = (statuses) =>
  statuses
    .filter((s) => s.context === STATUS_CONTEXT && s.creator?.login === BOT)
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

/**
 * What the pull request itself says against an unattended merge, before the review
 * and again right before the merge.
 *
 * @param {object} p
 * @param {object[]} p.talk from `talkOn` in contributor-fixes.js
 * @param {string|null} p.checkedAt when its required checks turned green
 * @param {number} p.now
 */
const reasonsFromPr = ({ talk, checkedAt, now }) => {
  const reasons = [];
  // The marked comments come from the maintainer's own review run.
  const isOwnRun = (t) => t.isMaintainer && t.body.includes('friday-review:sha=');
  if (talk.some((t) => !t.isBot && !t.isAuthor && !isOwnRun(t))) {
    reasons.push('somebody other than the author has commented');
  }
  if (!checkedAt || now - Date.parse(checkedAt) > MAX_CHECK_AGE_DAYS * 24 * 3600 * 1000) {
    reasons.push(
      `its tests are older than ${MAX_CHECK_AGE_DAYS} days, so they ran on an old master`,
    );
  }
  return reasons;
};

/**
 * @returns {{isCleared: boolean, isWaiting: boolean, blockers: string[]}} whether a run
 * cleared this very commit, whether it is only too early, and what stops the merge
 */
const mergeState = ({ pr, statuses, talk, authors, otherReasons, now }) => {
  const labels = (pr.labels ?? []).map((l) => l.name);
  const [status] = ownStatuses(statuses);
  const isCleared = status?.description === 'auto';
  const blockers = [...otherReasons];
  if (!isCandidate(pr)) blockers.push('not an open fix for master');
  if (pr.state !== 'open') blockers.push('not open');
  if (!isAuthorListed(pr, authors)) blockers.push('the author is not on the list');
  if (labels.includes(LABEL.hold)) blockers.push('on hold');
  if (!isCleared) blockers.push('this commit was not cleared');
  // Whoever writes something now may object, in words that no script understands.
  else if (talk.some((t) => !t.isBot && t.at > status.created_at)) {
    blockers.push('somebody has commented since');
  }
  // `clean`: no conflict, required checks passed, no other check failed.
  const { mergeable_state: state } = pr;
  if (state !== 'clean' && state !== 'unknown') blockers.push(`GitHub says ${state}`);
  const isTooEarly =
    isCleared &&
    now - Date.parse(status.created_at) < MIN_HOURS_BEFORE_MERGE * 3600 * 1000;
  return { isCleared, isWaiting: isTooEarly || state === 'unknown', blockers };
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
  LABEL,
  MAX_FAILED_REVIEWS,
  MAX_REVIEWS_PER_RUN,
  STATUS_CONTEXT,
  buildComment,
  decide,
  findReverted,
  isAuthorListed,
  isCandidate,
  isFixerPr,
  isProven,
  leaks,
  mergeState,
  needsSecondReading,
  ownStatuses,
  parseAuthors,
  parseObjections,
  parseReview,
  plain,
  reasonsFromPr,
  visible,
};
