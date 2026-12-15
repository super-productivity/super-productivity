import { SearchItem, SearchScope } from './search.model';
import { normalizeSearchText, parseSearchQuery } from './search-match.util';
import {
  buildSearchResults,
  MAX_GO_TO_RESULTS,
  MAX_SEARCH_RESULTS,
  MIN_DELETED_SEARCH_RESULTS,
  SearchResults,
} from './search-results.util';
import { Project } from '../project/project.model';
import { RecentlyDeletedEntry } from '../tasks/recently-deleted/recently-deleted.util';

const item = (
  id: string,
  title: string,
  overrides: Partial<SearchItem> & { notes?: string } = {},
): SearchItem => {
  const { notes = '', ...rest } = overrides;
  return {
    id,
    title,
    normTitle: normalizeSearchText(title),
    normBody: normalizeSearchText(notes),
    body: notes,
    projectId: null,
    parentId: null,
    parentTitle: null,
    tagId: '',
    scopeTagIds: [],
    isArchiveTask: false,
    isDone: false,
    sortTime: 0,
    dueDay: null,
    dueWithTime: null,
    doneOn: null,
    issueType: null,
    ctx: { id: 'p', title: 'P' } as Project,
    contextPath: 'P',
    color: '',
    ...rest,
  };
};

const deletedEntry = { id: 'x' } as RecentlyDeletedEntry;

const search = (
  items: SearchItem[],
  query: string,
  scope: SearchScope | null = null,
): SearchResults => buildSearchResults(items, parseSearchQuery(query), scope);

const ids = (hits: { item: SearchItem }[]): string[] => hits.map((h) => h.item.id);

describe('buildSearchResults', () => {
  it('finds nothing for a blank query', () => {
    const results = search([item('a', 'Report')], '  ');
    expect(results.open).toEqual([]);
    expect(results.doneCount).toBe(0);
  });

  it('orders by tier, not by where the item came from', () => {
    const results = search(
      [
        item('notes-only', 'Call plumber', { notes: 'the inspection report' }),
        item('inside', 'Unreported costs'),
        item('word-start', 'Send Q3 report'),
        item('prefix', 'Report template'),
      ],
      'report',
    );
    expect(ids(results.open)).toEqual(['prefix', 'word-start', 'inside', 'notes-only']);
  });

  it('puts the most recently changed first among equal matches', () => {
    const results = search(
      [
        item('old', 'Send report', { sortTime: 1 }),
        item('new', 'Draft report', { sortTime: 5 }),
      ],
      'report',
    );
    expect(ids(results.open)).toEqual(['new', 'old']);
  });

  it('keeps done and archived tasks in their own section, counted exactly', () => {
    const results = search(
      [
        item('open', 'Q1 report'),
        item('done', 'Q1 plan', { isDone: true, sortTime: 2 }),
        item('archived', 'Q1 retro', { isArchiveTask: true, isDone: true, sortTime: 1 }),
      ],
      'q1',
    );
    expect(ids(results.open)).toEqual(['open']);
    expect(ids(results.done)).toEqual(['done', 'archived']);
    expect(results.doneCount).toBe(2);
  });

  it('lists recently deleted tasks with the open ones, after them', () => {
    const results = search(
      [item('deleted', 'Report bug', { deletedEntry }), item('open', 'Send report')],
      'report',
    );
    expect(ids(results.open)).toEqual(['open', 'deleted']);
  });

  it('keeps a few slots for deleted tasks when open matches fill the limit', () => {
    const open = Array.from({ length: MAX_SEARCH_RESULTS }, (_, i) =>
      item(`open-${i}`, 'report'),
    );
    const deleted = Array.from({ length: 8 }, (_, i) =>
      item(`deleted-${i}`, 'report', { deletedEntry }),
    );
    const results = search([...open, ...deleted], 'report');
    expect(results.open.length).toBe(MAX_SEARCH_RESULTS);
    expect(results.open.filter((h) => h.item.deletedEntry).length).toBe(
      MIN_DELETED_SEARCH_RESULTS,
    );
  });

  it('offers at most a few projects and tags, and only word-start matches', () => {
    const results = search(
      [
        item('p1', 'Home', { isProject: true }),
        item('p2', 'Home office', { isProject: true }),
        item('t1', 'home', { isTag: true }),
        item('t2', 'homework', { isTag: true }),
        item('p3', 'Second home', { isProject: true }),
        item('p4', 'Athome', { isProject: true }),
      ],
      'home',
    );
    expect(results.goTo.length).toBe(MAX_GO_TO_RESULTS);
    expect(ids(results.goTo)).not.toContain('p4');
    expect(results.open).toEqual([]);
  });

  describe('scope', () => {
    const work: SearchScope = { type: 'PROJECT', id: 'work', title: 'Work', color: '' };
    const errands: SearchScope = {
      type: 'TAG',
      id: 'errands',
      title: 'errands',
      color: '',
    };
    const items = [
      item('in-work', 'Send report', { projectId: 'work' }),
      item('in-home', 'Read report', { projectId: 'home' }),
      item('tagged', 'Report bulbs', { projectId: 'home', scopeTagIds: ['errands'] }),
      item('project', 'Reports', { isProject: true, projectId: 'reports' }),
    ];

    it('narrows to one project', () => {
      const results = search(items, 'report', work);
      expect(ids(results.open)).toEqual(['in-work']);
      expect(results.goTo).toEqual([]);
    });

    it('narrows to one tag', () => {
      expect(ids(search(items, 'report', errands).open)).toEqual(['tagged']);
    });
  });
});
