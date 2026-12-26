import { filterToCriteria } from './filter-to-criteria';
import { DEFAULT_OPTIONS, FILTER_OPTION_TYPE, FilterOption } from './types';

describe('filterToCriteria', () => {
  const lookups = {
    tags: [
      { id: 'tag-a', title: 'Work' },
      { id: 'tag-b', title: 'Personal' },
    ],
    projects: [
      { id: 'project-a', title: 'Desktop' },
      { id: 'project-b', title: 'Laptop' },
    ],
  };

  it('combines tag and project exclusions without an include filter', () => {
    const filter: FilterOption = {
      ...DEFAULT_OPTIONS.filter,
      excludedTagIds: ['tag-b'],
      excludedProjectIds: ['project-b'],
    };

    expect(filterToCriteria(filter, lookups)).toEqual({
      excludedTagIds: ['tag-b'],
      excludedProjectIds: ['project-b'],
    });
  });

  it('combines exclusions with the selected include filter', () => {
    const filter: FilterOption = {
      ...DEFAULT_OPTIONS.filter,
      type: FILTER_OPTION_TYPE.tag,
      tagIds: ['tag-a'],
      tagFilterMode: 'AND',
      excludedTagIds: ['tag-b'],
      excludedProjectIds: ['project-b'],
    };

    expect(filterToCriteria(filter, lookups)).toEqual({
      includedTagIds: ['tag-a'],
      includedTagsMatch: 'all',
      excludedTagIds: ['tag-b'],
      excludedProjectIds: ['project-b'],
    });
  });

  it('drops exclusions for tags and projects that no longer exist', () => {
    const filter: FilterOption = {
      ...DEFAULT_OPTIONS.filter,
      excludedTagIds: ['deleted-tag'],
      excludedProjectIds: ['deleted-project'],
    };

    expect(filterToCriteria(filter, lookups)).toBeNull();
  });
});
