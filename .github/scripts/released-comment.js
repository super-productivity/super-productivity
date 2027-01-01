// Which issues a release closes, and what to tell the people who opened them.
// Run by .github/workflows/comment-released-issues.yml.

const MAINTAINER = 'johannesjo';

const CLOSING_KEYWORD_REG_EX = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)/gi;

/** The stable release published before `tag`, or null for the first one. */
const pickPreviousTag = (releases, tag) => {
  const stable = releases
    .filter((r) => !r.draft && !r.prerelease)
    .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
  const index = stable.findIndex((r) => r.tag_name === tag);
  return index === -1 ? null : (stable[index + 1]?.tag_name ?? null);
};

/** PR numbers from squash-merge subjects, and issues a commit closes itself. */
const parseCommits = (messages) => {
  const prs = new Set();
  const issues = new Set();
  for (const message of messages) {
    const pr = /\(#(\d+)\)$/.exec(message.split('\n')[0].trim());
    if (pr) {
      prs.add(Number(pr[1]));
    }
    for (const match of message.matchAll(CLOSING_KEYWORD_REG_EX)) {
      issues.add(Number(match[1]));
    }
  }
  return { prs: [...prs], issues: [...issues] };
};

/** Closed as completed, and opened by someone who would like to know. */
const shouldNotify = (issue) =>
  !issue.pull_request &&
  !issue.locked &&
  issue.state === 'closed' &&
  issue.state_reason === 'completed' &&
  issue.user?.type === 'User' &&
  issue.user.login !== MAINTAINER;

const buildMarker = (tag) => `<!-- released-in:${tag} -->`;

const buildComment = ({ tag, url }) =>
  `${buildMarker(tag)}
Released in [${tag}](${url}). App stores can take a few days to offer it.

If something is still wrong in this version, please tell us here.`;

module.exports = {
  buildComment,
  buildMarker,
  parseCommits,
  pickPreviousTag,
  shouldNotify,
};
