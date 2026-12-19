import {
  getMatchSnippet,
  getSearchTier,
  HighlightSegment,
  highlightMatches,
  normalizeSearchText,
  parseSearchQuery,
} from './search-match.util';

const tier = (query: string, title: string, body = ''): number =>
  getSearchTier(
    parseSearchQuery(query),
    normalizeSearchText(title),
    normalizeSearchText(body),
  );

// Matched runs in brackets: "Send Q3 [report] to Anna".
const marked = (segments: HighlightSegment[] | null): string | null =>
  segments && segments.map((s) => (s.isMatch ? `[${s.text}]` : s.text)).join('');

describe('search-match.util', () => {
  describe('normalizeSearchText', () => {
    it('lowercases and drops accents (#11649)', () => {
      expect(normalizeSearchText('Réunion Électricité TÂCHE')).toBe(
        'reunion electricite tache',
      );
    });

    it('keeps scripts whose letters decompose, so they still match themselves', () => {
      expect(normalizeSearchText('회의')).toBe('회의');
      expect(normalizeSearchText('Встреча')).toBe('встреча');
    });

    it('keeps marks that are part of the letter (#12444)', () => {
      expect(normalizeSearchText('かぎ')).toBe('かぎ');
      expect(normalizeSearchText('カギ')).toBe('カギ');
      expect(normalizeSearchText('й')).toBe('й');
      expect(tier('かき', 'かぎ')).toBe(0);
      expect(tier('маи', 'май')).toBe(0);
    });

    it('drops accents in Greek and other non-ASCII letters', () => {
      expect(normalizeSearchText('Αθήνα')).toBe('αθηνα');
      expect(normalizeSearchText('ёлка')).toBe('елка');
      expect(tier('αθηνα', 'Αθήνα')).toBeGreaterThan(0);
      expect(tier('елка', 'ёлка')).toBeGreaterThan(0);
      expect(tier('ø', 'ǿ')).toBeGreaterThan(0);
    });
  });

  describe('parseSearchQuery', () => {
    it('splits words and collapses whitespace', () => {
      expect(parseSearchQuery('  Q3   Réport ')).toEqual({
        text: 'q3 report',
        terms: ['q3', 'report'],
      });
    });

    it('has no words for a blank query', () => {
      expect(parseSearchQuery('   ').terms).toEqual([]);
    });
  });

  describe('getSearchTier', () => {
    it('does not match when a word is missing', () => {
      expect(tier('report q4', 'Send Q3 report')).toBe(0);
    });

    it('does not match a blank query', () => {
      expect(tier(' ', 'Anything')).toBe(0);
    });

    it('ranks a title that starts with the query first', () => {
      expect(tier('report', 'Report template')).toBe(1);
    });

    it('ranks words at word starts, in any order, second', () => {
      expect(tier('report q3', 'Send Q3 report to Anna')).toBe(2);
      expect(tier('rep q3', 'Send Q3 report to Anna')).toBe(2);
    });

    it('ranks words inside title words third', () => {
      expect(tier('port', 'Send Q3 report')).toBe(3);
    });

    it('ranks a match that needs the notes last', () => {
      expect(tier('invoice', 'Call tax advisor', 'Bring the invoice folder')).toBe(4);
      expect(tier('tax invoice', 'Call tax advisor', 'Bring the invoice folder')).toBe(4);
    });

    it('matches without accents in either direction', () => {
      expect(tier('reunion', 'Préparer la réunion')).toBe(2);
      expect(tier('réunion', 'Preparer la reunion')).toBe(2);
    });

    it('treats punctuation as a word boundary', () => {
      expect(tier('142', '#142 Review homepage copy')).toBe(2);
    });
  });

  describe('highlightMatches', () => {
    it('marks every occurrence of every word', () => {
      expect(marked(highlightMatches('Report: Q3 report', ['report', 'q3']))).toBe(
        '[Report]: [Q3] [report]',
      );
    });

    it('marks the original accented letters', () => {
      expect(marked(highlightMatches('Book table at Café Lumière', ['cafe']))).toBe(
        'Book table at [Café] Lumière',
      );
    });

    it('marks text written with combining accents', () => {
      expect(marked(highlightMatches('Café Lumière', ['cafe']))).toBe('[Café] Lumière');
    });

    it('marks an accented letter in the middle of a word', () => {
      expect(marked(highlightMatches('Re\u0301union', ['reunion']))).toBe(
        '[Re\u0301union]',
      );
      expect(marked(highlightMatches('The Cafe\u0301 note', ['cafe']))).toBe(
        'The [Cafe\u0301] note',
      );
    });

    it('returns the text unmarked when nothing matches', () => {
      expect(marked(highlightMatches('Renew passport', ['tax']))).toBe('Renew passport');
    });
  });

  describe('getMatchSnippet', () => {
    it('returns null when the text does not match', () => {
      expect(getMatchSnippet('Six people, 19:30.', ['invoice'])).toBeNull();
    });

    it('finds a match written with a combining accent', () => {
      expect(marked(getMatchSnippet('Meet at Re\u0301union', ['reunion']))).toBe(
        'Meet at [Re\u0301union]',
      );
    });

    it('shows a short text whole', () => {
      expect(marked(getMatchSnippet('Bring the invoice folder.', ['invoice']))).toBe(
        'Bring the [invoice] folder.',
      );
    });

    it('cuts around the first match on word boundaries, with ellipses', () => {
      const notes =
        'Client wants a shorter hero line and fewer stock photos. Check the tone report from last week before replying to them, then update the copy deck and send it over.';
      expect(marked(getMatchSnippet(notes, ['report']))).toBe(
        '…stock photos. Check the tone [report] from last week before replying to them, then update the copy…',
      );
    });

    it('puts line breaks on one line', () => {
      expect(marked(getMatchSnippet('Line one\n\nline two report', ['report']))).toBe(
        'Line one line two [report]',
      );
    });
  });
});
