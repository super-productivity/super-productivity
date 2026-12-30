import { SearchItem, SearchScope } from './search.model';
import { getSearchTier, SearchQuery, SearchTier } from './search-match.util';

/** Rows of open results (projects and tags included), and of done work. */
export const MAX_SEARCH_RESULTS = 50;
/**
 * Deleted matches are listed last but always get a few of the result slots,
 * so the delete message's promise ("Search still finds it") holds for common
 * words too.
 */
export const MIN_DELETED_SEARCH_RESULTS = 5;
/** A common word must not flood the top with every project and tag. */
export const MAX_GO_TO_RESULTS = 3;

export interface SearchHit {
  item: SearchItem;
  tier: SearchTier;
}

export interface SearchResults {
  /** Projects and tags whose title matches at a word start. */
  goTo: SearchHit[];
  /** Open tasks and notes, best first; recently deleted tasks last. */
  open: SearchHit[];
  /** Done and archived tasks, best first. */
  done: SearchHit[];
  /** All done and archived matches, not only the ones listed. */
  doneCount: number;
}

const isInScope = (item: SearchItem, scope: SearchScope): boolean => {
  if (item.isProject || item.isTag) {
    return false;
  }
  return scope.type === 'PROJECT'
    ? item.projectId === scope.id
    : item.scopeTagIds.includes(scope.id);
};

const byRank = (a: SearchHit, b: SearchHit): number =>
  a.tier - b.tier || b.item.sortTime - a.item.sortTime;

/**
 * Ranks every item matching `query` into the result sections
 * (docs/plans/2026-12-08-search-concept.md § 5.3 and § 5.5). An empty query
 * matches nothing.
 */
export const buildSearchResults = (
  items: readonly SearchItem[],
  query: SearchQuery,
  scope: SearchScope | null,
): SearchResults => {
  const goTo: SearchHit[] = [];
  const open: SearchHit[] = [];
  const deleted: SearchHit[] = [];
  const done: SearchHit[] = [];
  if (query.terms.length) {
    for (const item of items) {
      if (scope && !isInScope(item, scope)) {
        continue;
      }
      const tier = getSearchTier(query, item.normTitle, item.normBody);
      if (!tier) {
        continue;
      }
      const hit = { item, tier };
      if (item.isProject || item.isTag) {
        if (tier <= 2) {
          goTo.push(hit);
        }
      } else if (item.deletedEntry) {
        deleted.push(hit);
      } else if (item.isDone || item.isArchiveTask) {
        done.push(hit);
      } else {
        open.push(hit);
      }
    }
  }
  [goTo, open, deleted, done].forEach((hits) => hits.sort(byRank));

  const goToShown = goTo.slice(0, MAX_GO_TO_RESULTS);
  const slots = MAX_SEARCH_RESULTS - goToShown.length;
  const openShown = open.slice(
    0,
    slots - Math.min(deleted.length, MIN_DELETED_SEARCH_RESULTS),
  );
  return {
    goTo: goToShown,
    open: [...openShown, ...deleted.slice(0, slots - openShown.length)],
    done: done.slice(0, MAX_SEARCH_RESULTS),
    doneCount: done.length,
  };
};
