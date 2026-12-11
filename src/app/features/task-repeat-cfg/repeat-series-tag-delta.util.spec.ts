import {
  applySeriesTagDelta,
  getTagChange,
  mergeSeriesTagDelta,
  SeriesTagDelta,
  toSeriesTagDelta,
} from './repeat-series-tag-delta.util';
import { TODAY_TAG } from '../tag/tag.const';

// the composition the offer service uses for a single edit
const getSeriesTagDelta = (
  oldTagIds: string[],
  newTagIds: string[],
  seriesTagIds: string[],
): SeriesTagDelta | null =>
  toSeriesTagDelta(getTagChange(oldTagIds, newTagIds), seriesTagIds);

describe('getTagChange + toSeriesTagDelta', () => {
  it('returns the tag the user added when the series lacks it', () => {
    expect(getSeriesTagDelta(['a'], ['a', 'b'], ['a'])).toEqual({
      added: ['b'],
      removed: [],
    });
  });

  it('returns the tag the user removed when the series has it', () => {
    expect(getSeriesTagDelta(['a', 'b'], ['a'], ['a', 'b'])).toEqual({
      added: [],
      removed: ['b'],
    });
  });

  it('returns null when the series already matches the change', () => {
    // e.g. the "update all instances" flow copying series tags onto an instance
    expect(getSeriesTagDelta(['a'], ['a', 'b'], ['a', 'b'])).toBeNull();
    expect(getSeriesTagDelta(['a', 'b'], ['a'], ['a'])).toBeNull();
  });

  it('ignores series tags the instance never had', () => {
    // series gained X after this instance was created; adding Y must not drop X
    expect(getSeriesTagDelta(['a'], ['a', 'y'], ['a', 'x'])).toEqual({
      added: ['y'],
      removed: [],
    });
  });

  it('never offers the virtual TODAY tag', () => {
    expect(getSeriesTagDelta([], [TODAY_TAG.id], [])).toBeNull();
  });
});

describe('applySeriesTagDelta', () => {
  it('adds and removes only the delta, keeping other series tags', () => {
    expect(applySeriesTagDelta(['x', 'b'], { added: ['y'], removed: ['b'] })).toEqual([
      'x',
      'y',
    ]);
  });

  it('does not duplicate a tag already present', () => {
    expect(applySeriesTagDelta(['y'], { added: ['y'], removed: [] })).toEqual(['y']);
  });
});

describe('mergeSeriesTagDelta', () => {
  it('keeps both of two tags added in a row', () => {
    expect(
      mergeSeriesTagDelta({ added: ['a'], removed: [] }, { added: ['b'], removed: [] }),
    ).toEqual({
      added: ['a', 'b'],
      removed: [],
    });
  });

  it('cancels a tag that was added and then removed again', () => {
    expect(
      mergeSeriesTagDelta({ added: ['a'], removed: [] }, { added: [], removed: ['a'] }),
    ).toEqual({
      added: [],
      removed: ['a'],
    });
  });
});
