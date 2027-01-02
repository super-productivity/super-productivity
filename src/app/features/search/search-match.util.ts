/**
 * Matching for global search: forgiving about case, accents and word order,
 * strict about every word being present. Pure, so the panel only calls it.
 * See docs/plans/2026-12-08-search-concept.md § 5.2 and § 5.3.
 */

const COMBINING_MARK = /\p{M}/u;
const KANA_VOICING_MARK = /[\u3099\u309a]/u;
const CYRILLIC_LETTER = /\p{Script=Cyrillic}/u;
const NON_ASCII = /[\u0080-\uffff]/;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Marks that are a distinct letter rather than an accent on the base. */
const keepsMark = (base: string, mark: string): boolean =>
  KANA_VOICING_MARK.test(mark) || (mark === '\u0306' && CYRILLIC_LETTER.test(base));

/**
 * Lowercase, without accents: `Réunion` → `reunion` (#11649). Recomposed
 * after the marks are gone, so scripts whose letters decompose into other
 * letters (Hangul) match themselves again. Kana voicing marks and the
 * Cyrillic breve are letters of their own (`かぎ` is not `かき`, `й` is
 * not `и`), so they stay (#12444); every other mark is an accent.
 */
export const normalizeSearchText = (text: string): string => {
  const lower = text.toLowerCase();
  if (!NON_ASCII.test(lower)) {
    return lower;
  }
  // `toLowerCase` gives a final sigma `ς` at the end of a word, but a lone `Σ` (as
  // highlighting lowercases one character at a time) becomes `σ`. One letter, so
  // the query and the text agree (#12814).
  const folded = lower.replace(/ς/g, 'σ');
  let unaccented = '';
  let base = '';
  for (const char of folded.normalize('NFD')) {
    if (COMBINING_MARK.test(char)) {
      if (keepsMark(base, char)) {
        unaccented += char;
      }
      continue;
    }
    base = char;
    unaccented += char;
  }
  return unaccented.normalize('NFC');
};

export interface SearchQuery {
  /** The normalized query, whitespace collapsed: what a title may start with. */
  readonly text: string;
  /** Its words; every one must match. */
  readonly terms: readonly string[];
}

export const parseSearchQuery = (raw: string): SearchQuery => {
  const terms = normalizeSearchText(raw).split(/\s+/).filter(Boolean);
  return { text: terms.join(' '), terms };
};

/**
 * How well an item matches; lower is better, `0` is no match.
 * 1: the title starts with the query. 2: every word starts a word of the
 * title. 3: every word is in the title. 4: a word matched only elsewhere
 * (notes, link URLs), so the row shows a snippet.
 */
export type SearchTier = 0 | 1 | 2 | 3 | 4;

export const SEARCH_TIER_ELSEWHERE: SearchTier = 4;

const isAtWordStart = (text: string, term: string): boolean => {
  let i = text.indexOf(term);
  while (i > -1) {
    if (i === 0 || !WORD_CHAR.test(text[i - 1])) {
      return true;
    }
    i = text.indexOf(term, i + 1);
  }
  return false;
};

/** `title` and `body` already normalized with `normalizeSearchText`. */
export const getSearchTier = (
  query: SearchQuery,
  title: string,
  body: string,
): SearchTier => {
  if (!query.terms.length) {
    return 0;
  }
  let isAllInTitle = true;
  for (const term of query.terms) {
    if (title.includes(term)) {
      continue;
    }
    if (!body.includes(term)) {
      return 0;
    }
    isAllInTitle = false;
  }
  if (!isAllInTitle) {
    return 4;
  }
  if (title.startsWith(query.text)) {
    return 1;
  }
  return query.terms.every((term) => isAtWordStart(title, term)) ? 2 : 3;
};

export interface HighlightSegment {
  readonly text: string;
  readonly isMatch: boolean;
}

/**
 * Normalizes per character and records where each normalized character came
 * from, so matches found in normalized text map back onto the original.
 */
const normalizeWithSourceIndex = (text: string): { norm: string; src: number[] } => {
  if (!NON_ASCII.test(text)) {
    // Lowercasing ASCII keeps every index: the common case, kept cheap for long
    // notes.
    return {
      norm: text.toLowerCase(),
      src: Array.from({ length: text.length }, (_, i) => i),
    };
  }
  let norm = '';
  const src: number[] = [];
  // A base character and the marks after it normalize together, so an
  // accent written as its own code point still maps to its letter.
  for (const cluster of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const piece = normalizeSearchText(cluster[0]);
    for (let k = 0; k < piece.length; k++) {
      src.push(cluster.index ?? 0);
    }
    norm += piece;
  }
  return { norm, src };
};

/** `text` split into runs, each word of `terms` marked wherever it occurs. */
export const highlightMatches = (
  text: string,
  terms: readonly string[],
): HighlightSegment[] => {
  if (!text) {
    return [];
  }
  const { norm, src } = normalizeWithSourceIndex(text);
  const isMatch = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    let i = norm.indexOf(term);
    while (i > -1) {
      const from = src[i];
      const lastSrc = src[i + term.length - 1];
      // lastSrc is the start of the cluster that ends the match.
      const step = (at: number): number => (text.codePointAt(at)! > 0xffff ? 2 : 1);
      let to = lastSrc + step(lastSrc);
      // Take along the accents that normalizing dropped (`e` + U+0301).
      while (
        to < text.length &&
        COMBINING_MARK.test(String.fromCodePoint(text.codePointAt(to)!))
      ) {
        to += step(to);
      }
      isMatch.fill(true, from, to);
      i = norm.indexOf(term, i + term.length);
    }
  }
  const segments: HighlightSegment[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i === text.length || isMatch[i] !== isMatch[start]) {
      segments.push({ text: text.slice(start, i), isMatch: isMatch[start] });
      start = i;
    }
  }
  return segments;
};

const MARKDOWN_LINE_MARKS = /^[ \t]*(?:#{1,6}|>|[-*+])[ \t]+(?:\[[ xX]\][ \t]+)?/gm;

/**
 * Drops the marks of Markdown headings, quotes, lists and checkboxes. Marks
 * within a line stay: they may be text (`2**3`, `a[b](c)`) or hold the match
 * (a link's URL).
 */
export const stripMarkdownLineMarks = (text: string): string =>
  text.replace(MARKDOWN_LINE_MARKS, '');

const SNIPPET_BEFORE = 30;
const SNIPPET_AFTER = 70;

/**
 * One line of `text` around the first match of any word, with the matches
 * marked and an ellipsis where it was cut (#7076). `null` if nothing matches.
 * Has a dot where a line ended, in place of Markdown's line marks, unless only
 * a mark matches (`[x]`).
 */
export const getMatchSnippet = (
  text: string,
  terms: readonly string[],
): HighlightSegment[] | null =>
  cutAroundMatch(stripMarkdownLineMarks(text), terms) ?? cutAroundMatch(text, terms);

const cutAroundMatch = (
  text: string,
  terms: readonly string[],
): HighlightSegment[] | null => {
  const flat = text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' · ');
  const { norm, src } = normalizeWithSourceIndex(flat);
  let first = -1;
  for (const term of terms) {
    const i = norm.indexOf(term);
    if (i > -1 && (first === -1 || i < first)) {
      first = i;
    }
  }
  if (first === -1) {
    return null;
  }
  const at = src[first];
  let from = Math.max(0, at - SNIPPET_BEFORE);
  if (from > 0) {
    // Start on a word, not in the middle of one.
    const space = flat.indexOf(' ', from);
    from = space > -1 && space < at ? space + 1 : from;
  }
  let to = Math.min(flat.length, at + SNIPPET_AFTER);
  if (to < flat.length) {
    // End on a word too.
    const space = flat.lastIndexOf(' ', to);
    to = space > at ? space : to;
  }
  const segments = highlightMatches(flat.slice(from, to), terms);
  return [
    ...(from > 0 ? [{ text: '…', isMatch: false }] : []),
    ...segments,
    ...(to < flat.length ? [{ text: '…', isMatch: false }] : []),
  ];
};
