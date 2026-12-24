import { extractPluginSyncValues } from './plugin-sync-values';
import {
  IssueProviderPluginDefinition,
  PluginFieldMapping,
  PluginIssue,
} from './plugin-issue-provider.model';

const TAG_AND_TITLE_MAPPINGS: PluginFieldMapping[] = [
  {
    taskField: 'title',
    issueField: 'title',
    defaultDirection: 'pullOnly',
    toIssueValue: (v: unknown) => v,
    toTaskValue: (v: unknown) => v,
  },
  {
    taskField: 'tagIds',
    issueField: 'labels',
    defaultDirection: 'off',
    toIssueValue: (v: unknown) => v,
    toTaskValue: (v: unknown) => v,
  },
];

const createDefinition = (
  overrides: Partial<IssueProviderPluginDefinition> = {},
): IssueProviderPluginDefinition => ({
  configFields: [],
  getHeaders: () => ({}),
  searchIssues: () => Promise.resolve([]),
  getById: () => Promise.resolve(SAMPLE_ISSUE),
  getIssueLink: () => 'https://example.com/1',
  issueDisplay: [],
  fieldMappings: TAG_AND_TITLE_MAPPINGS,
  ...overrides,
});

const SAMPLE_ISSUE: PluginIssue = {
  id: 'ISS-1',
  title: 'Example issue',
  labels: ['zebra', 'bug'],
};

describe('extractPluginSyncValues', () => {
  it('omits tagIds baseline when twoWaySync is passed and direction defaults to off', () => {
    const result = extractPluginSyncValues(createDefinition(), SAMPLE_ISSUE, {});

    expect(result).toEqual({ title: 'Example issue' });
  });

  it('omits tagIds baseline when direction is explicitly off or pushOnly', () => {
    expect(
      extractPluginSyncValues(createDefinition(), SAMPLE_ISSUE, { tagIds: 'off' }),
    ).toEqual({ title: 'Example issue' });
    expect(
      extractPluginSyncValues(createDefinition(), SAMPLE_ISSUE, { tagIds: 'pushOnly' }),
    ).toEqual({ title: 'Example issue' });
  });

  it('includes sorted tagIds baseline when direction pulls', () => {
    expect(
      extractPluginSyncValues(createDefinition(), SAMPLE_ISSUE, { tagIds: 'pullOnly' }),
    ).toEqual({ title: 'Example issue', labels: ['bug', 'zebra'] });
    expect(
      extractPluginSyncValues(createDefinition(), SAMPLE_ISSUE, { tagIds: 'both' }),
    ).toEqual({ title: 'Example issue', labels: ['bug', 'zebra'] });
    expect(
      extractPluginSyncValues(
        createDefinition({
          fieldMappings: [
            TAG_AND_TITLE_MAPPINGS[0],
            { ...TAG_AND_TITLE_MAPPINGS[1], defaultDirection: 'pullOnly' },
          ],
        }),
        SAMPLE_ISSUE,
        {},
      ),
    ).toEqual({ title: 'Example issue', labels: ['bug', 'zebra'] });
  });

  it('includes all mapped fields when twoWaySync is omitted', () => {
    const result = extractPluginSyncValues(createDefinition(), SAMPLE_ISSUE);

    expect(result).toEqual({ title: 'Example issue', labels: ['bug', 'zebra'] });
  });
});
