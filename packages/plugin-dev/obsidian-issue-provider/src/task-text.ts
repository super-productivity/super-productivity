import { insertBeforeFields, TAG, TITLE_FIELDS } from './task-fields';
import { TaskLine } from './task-line';

/**
 * Which tasks belong to Super Productivity: the ones with this tag (lower case, without
 * `#`), or every task.
 */
export type Marker = string;
export const EVERY_TASK: Marker = '*';
const DEFAULT_TAG: Marker = 'sp';

const NO_SP = /%%\s*no-sp\s*%%/i;
// sync.md writes `<!--id-->` after the checkbox, FlowTask and sp-obsidian `%%sp-id:id%%`.
// With `*`, a task that sync.md writes into its note would otherwise come back as a new
// one, be written into the note again, and so on.
const OTHER_PLUGIN = /^<!--\s*[^\s>]+\s*-->|%%\s*sp-id:/;

const COMMENTS = /%%.*?%%|<!--.*?-->/gs;
const WIKI_LINKS = /!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const TAGS = new RegExp(`(^|\\s)(${TAG})`, 'gu');
const TAGS_AT_START = new RegExp(`^(?:\\s*${TAG}(?=\\s|$))+`, 'u');
const TAGS_AT_END = new RegExp(`(?:(?:^|\\s+)${TAG})+\\s*$`, 'u');

export const toMarker = (setting: string | undefined): Marker =>
  setting?.trim().replace(/^#/, '').toLowerCase() || DEFAULT_TAG;

const isMarkerTag = (tag: string, marker: Marker): boolean =>
  tag.toLowerCase() === `#${marker}`;

/** Leaves a space, so that a tag right behind a comment still starts a word. */
const removeComments = (text: string): string => text.replace(COMMENTS, ' ');

const getAllTags = (text: string): string[] =>
  [...text.matchAll(TAGS)].map(([, , tag]) => tag);

const removeTag = (text: string, marker: Marker): string =>
  text
    .replace(TAGS, (found, _space, tag: string) =>
      isMarkerTag(tag, marker) ? '' : found,
    )
    .trimStart();

export const isMarked = (line: TaskLine, marker: Marker): boolean => {
  if (OTHER_PLUGIN.test(line.text)) {
    return false;
  }
  return marker === EVERY_TASK
    ? !NO_SP.test(line.text)
    : getAllTags(line.text).some((tag) => isMarkerTag(tag, marker));
};

/** The line as one that doesn't belong to Super Productivity any more. */
export const withoutMarker = (line: TaskLine, marker: Marker): TaskLine =>
  marker === EVERY_TASK
    ? insertBeforeFields(line, '%%no-sp%%')
    : { ...line, text: removeTag(line.text, marker) };

/** Tags without `#`, each once and without the marker. */
export const getTags = (line: TaskLine, marker: Marker): string[] => {
  const tags = getAllTags(removeComments(line.text));
  const others = tags.filter((tag) => !isMarkerTag(tag, marker));
  return [...new Set(others.map((tag) => tag.slice(1)))];
};

/** What Obsidian shows for a link: its alias, or the name of the note. */
const toLinkText = (_link: string, target: string, alias?: string): string =>
  alias ?? target.split('#').filter(Boolean)[0]?.split('/').pop() ?? '';

/**
 * The text of the task alone. No `#` may be left in front of a word: the app would ask
 * for every unknown tag whether to create it.
 */
export const getTitle = (line: TaskLine, marker: Marker): string => {
  const text = removeComments(line.text)
    .replace(TITLE_FIELDS, ' ')
    .replace(WIKI_LINKS, toLinkText);
  const title = removeTag(text, marker)
    .replace(TAGS_AT_START, '')
    .replace(TAGS_AT_END, '')
    .replace(TAGS, (_found, space: string, tag: string) => space + tag.slice(1))
    .replace(/\s+/g, ' ')
    .trim();
  return title || getTags(line, marker).join(' ');
};
