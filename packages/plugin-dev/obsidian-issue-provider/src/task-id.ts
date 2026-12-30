import { getHash } from './hash';
import { insertBeforeFields } from './task-fields';
import { TaskLine } from './task-line';

const ID_LENGTH = 8;
const ID_COMMENT = `%%(sp-[0-9a-z]{${ID_LENGTH}})%%`;
const FIRST_ID = new RegExp(ID_COMMENT);
/** With the space in front of it, unless a word follows that would need it. */
const ALL_IDS = new RegExp(`\\s*${ID_COMMENT}(?=\\s|$)|${ID_COMMENT}`, 'g');

/** The same text always gives the same ID. */
export const createId = (seed: string): string =>
  `sp-${(getHash(seed) % 36 ** ID_LENGTH).toString(36).padStart(ID_LENGTH, '0')}`;

/** The ID that the plugin has written. */
export const getId = ({ text }: TaskLine): string | null =>
  FIRST_ID.exec(text)?.[1] ?? null;

/**
 * Writes the ID as a comment, which Obsidian hides, in front of the tags and dates at the
 * end. It is no block ID: that would have to be the last thing in the line, and what stands
 * there goes along to the next line when the user presses Enter.
 */
export const withId = (line: TaskLine, id: string | null): TaskLine => {
  if (id && getId(line) === id) {
    return line;
  }
  const rest = { ...line, text: line.text.replace(ALL_IDS, '').trimStart() };
  return id ? insertBeforeFields(rest, `%%${id}%%`) : rest;
};
