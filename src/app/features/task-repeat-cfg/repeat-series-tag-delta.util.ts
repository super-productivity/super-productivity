import { TODAY_TAG } from '../tag/tag.const';
import { unique } from '../../util/unique';

export interface SeriesTagDelta {
  added: string[];
  removed: string[];
}

/** The tags a user added and removed in one edit (TODAY is virtual, never stored). */
export const getTagChange = (
  oldTagIds: string[],
  newTagIds: string[],
): SeriesTagDelta => ({
  added: newTagIds.filter((id) => id !== TODAY_TAG.id && !oldTagIds.includes(id)),
  removed: oldTagIds.filter((id) => !newTagIds.includes(id)),
});

/**
 * The part of a tag change that the series does not have yet, or null when
 * there is nothing to offer (#12135).
 * Based on the user's own change, not on instance-vs-series: an instance that
 * missed a later series tag must not offer to drop it from the series.
 */
export const toSeriesTagDelta = (
  change: SeriesTagDelta,
  seriesTagIds: string[],
): SeriesTagDelta | null => {
  const added = change.added.filter((id) => !seriesTagIds.includes(id));
  const removed = change.removed.filter((id) => seriesTagIds.includes(id));
  return added.length || removed.length ? { added, removed } : null;
};

export const getSeriesTagDelta = (
  oldTagIds: string[],
  newTagIds: string[],
  seriesTagIds: string[],
): SeriesTagDelta | null =>
  toSeriesTagDelta(getTagChange(oldTagIds, newTagIds), seriesTagIds);

/** Applies a delta to the series tags, leaving its other tags untouched. */
export const applySeriesTagDelta = (
  seriesTagIds: string[],
  delta: SeriesTagDelta,
): string[] =>
  unique([...seriesTagIds.filter((id) => !delta.removed.includes(id)), ...delta.added]);

/**
 * Combines two consecutive tag changes on the same occurrence, so the offer after
 * the second one still carries the first (the newer edit wins a conflict).
 */
export const mergeSeriesTagDelta = (
  prev: SeriesTagDelta,
  next: SeriesTagDelta,
): SeriesTagDelta => ({
  added: unique([
    ...prev.added.filter((id) => !next.removed.includes(id)),
    ...next.added,
  ]),
  removed: unique([
    ...prev.removed.filter((id) => !next.added.includes(id)),
    ...next.removed,
  ]),
});
