/** A line that starts a list item. */
export interface ListItem {
  readonly index: number;
  /** The lines of the list items that it is nested in, from the outside in. */
  readonly around: readonly number[];
}

/** What is left of a line: the columns of space in front of its text, and the text. */
interface Rest {
  indent: number;
  text: string;
}

/** A quote or a list item. It goes on as long as the lines below can enter it. */
interface Container {
  /** The line of a list item; null for a quote. */
  index: number | null;
  enter: (rest: Rest) => Rest | null;
}

/** What is open below a line. */
interface Place {
  /** The containers, from the outside in. */
  containers: readonly Container[];
  /** Tells the last line of the code or comment in the innermost container. */
  isBlockEnd: ((text: string) => boolean) | null;
  /** Text goes on in the next line, even if that is too far to the left for its item. */
  isText: boolean;
}

/** With this much space in front of it, `- [ ]` is code or belongs to the text above. */
const CODE_INDENT = 4;
const LIST_MARK = /^(?:[-*+]|\d+[.)])(?=\s|$)/;
const CODE_FENCE = /^(`{3,}|~{3,})(.*)$/s;
const COMMENT = /^(%%|<!--)(.*)$/s;
const HEADING_OR_RULE = /^(?:#{1,6}\s|([-*_])(?:\s*\1){2,}\s*$)/;

const toRest = (text: string): Rest => {
  const space = /^\s*/.exec(text)?.[0] ?? '';
  return {
    indent: space.replace(/\t/g, '    ').length,
    text: text.slice(space.length),
  };
};

const enterQuote = ({ indent, text }: Rest): Rest | null =>
  indent < CODE_INDENT && text.startsWith('>') ? toRest(text.replace(/^> ?/, '')) : null;

/** Opens the quote or the list item that starts here, if one does. */
const openContainer = (
  rest: Rest,
  index: number,
): { container: Container; rest: Rest } | null => {
  const quoted = enterQuote(rest);
  if (quoted) {
    return { container: { index: null, enter: enterQuote }, rest: quoted };
  }
  const mark = rest.indent < CODE_INDENT && LIST_MARK.exec(rest.text)?.[0];
  if (!mark) {
    return null;
  }
  const { indent, text } = toRest(rest.text.slice(mark.length));
  const width = rest.indent + mark.length + indent;
  const enter = (next: Rest): Rest | null =>
    next.indent < width ? null : { ...next, indent: next.indent - width };
  return { container: { index, enter }, rest: { indent: 0, text } };
};

/** Tells the last line of the code or comment that starts here, if one does. */
const getBlockEnd = ({ indent, text }: Rest): Place['isBlockEnd'] => {
  if (indent >= CODE_INDENT) {
    return null;
  }
  const [, fence = '', info = ''] = CODE_FENCE.exec(text) ?? [];
  // "```code```" in one line opens no block.
  if (fence && !(fence.startsWith('`') && info.includes('`'))) {
    return (next) => {
      const [, mark = '', after = ''] = CODE_FENCE.exec(next) ?? [];
      return mark.startsWith(fence) && !after.trim();
    };
  }
  const [, start = '', comment = ''] = COMMENT.exec(text) ?? [];
  const end = start === '%%' ? '%%' : '-->';
  return start && !comment.includes(end) ? (next) => next.includes(end) : null;
};

const getFrontMatterLength = (lines: readonly string[]): number => {
  if (lines[0].replace(/^\uFEFF/, '').trimEnd() !== '---') {
    return 0;
  }
  // Without an end, `---` is just a line across the page.
  return lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(line)) + 1;
};

/** Follows a line into the open containers, as far as it belongs to them. */
const enterAll = (
  containers: readonly Container[],
  line: Rest,
): { depth: number; rest: Rest } => {
  let depth = 0;
  let rest = line;
  for (
    let next = containers[0]?.enter(rest);
    next;
    next = containers[depth]?.enter(rest)
  ) {
    rest = next;
    depth++;
  }
  return { depth, rest };
};

/** Opens every quote and list item that starts in a line, as in `> - [ ] Task`. */
const openAll = (line: Rest, index: number): { added: Container[]; rest: Rest } => {
  const added: Container[] = [];
  let rest = line;
  for (let next = openContainer(rest, index); next; next = openContainer(rest, index)) {
    rest = next.rest;
    added.push(next.container);
  }
  return { added, rest };
};

const getNextPlace = (place: Place, line: string, index: number): Place => {
  const { containers, isBlockEnd, isText } = place;
  const { depth, rest: inner } = enterAll(containers, toRest(line));
  if (!inner.text) {
    // A blank line ends a quote, but no list item.
    const end = containers.findIndex((open, i) => i >= depth && open.index === null);
    const next =
      end < 0 ? place : { containers: containers.slice(0, end), isBlockEnd: null };
    return { ...next, isText: false };
  }
  if (isBlockEnd && depth === containers.length) {
    return isBlockEnd(inner.text) ? { ...place, isBlockEnd: null } : place;
  }
  const { added, rest } = openAll(inner, index);
  const nextBlockEnd = getBlockEnd(rest);
  if (isText && !added.length && !nextBlockEnd && !HEADING_OR_RULE.test(rest.text)) {
    return place;
  }
  return {
    containers: [...containers.slice(0, depth), ...added],
    isBlockEnd: nextBlockEnd,
    isText: !nextBlockEnd,
  };
};

/**
 * Finds the list items as Obsidian does, so without lines that only look like one: in
 * front matter, code and comments. A block without an end goes on to the end of the note.
 */
export const getListItems = (lines: readonly string[]): ListItem[] => {
  const items: ListItem[] = [];
  let place: Place = { containers: [], isBlockEnd: null, isText: false };
  for (let index = getFrontMatterLength(lines); index < lines.length; index++) {
    place = getNextPlace(place, lines[index], index);
    const around = place.containers.flatMap((container) => container.index ?? []);
    if (around.at(-1) === index) {
      items.push({ index, around: around.slice(0, -1) });
    }
  }
  return items;
};
