import {
  IssueProviderPluginDefinition,
  PluginIssue,
} from './plugin-issue-provider.model';
import { getSyncDirectionMapping } from './plugin-sync-direction.util';
import { sortTagLabels } from './plugin-tag-utils';

/**
 * The mapped issue fields' values, stored as `issueLastSyncedValues` and diffed
 * against on the next sync, so import, refresh and two-way sync must all use
 * this. Prefers the plugin's `extractSyncValues`, falling back to the raw field.
 *
 * When `twoWaySync` is provided (baseline seeding), `tagIds` mappings are only
 * included while pulling (`pullOnly` or `both`). Otherwise `_extractInitialTagIds`
 * would skip applying labels while `off`, yet this baseline would already match
 * the remote labels and prevent backfill when the user switches to Pull (#12205).
 */
export const extractPluginSyncValues = (
  definition: IssueProviderPluginDefinition,
  issue: PluginIssue,
  twoWaySync?: Record<string, string>,
): Record<string, unknown> => {
  const fieldMappings = definition.fieldMappings;
  if (!fieldMappings?.length) {
    return {};
  }

  const data = definition.extractSyncValues
    ? definition.extractSyncValues(issue)
    : (issue as Record<string, unknown>);
  const issueRecord = issue as Record<string, unknown>;
  const result: Record<string, unknown> = {};

  for (const mapping of fieldMappings) {
    if (twoWaySync !== undefined && mapping.taskField === 'tagIds') {
      const directionMapping = getSyncDirectionMapping(mapping, fieldMappings);
      const dir =
        twoWaySync[directionMapping.taskField] ?? directionMapping.defaultDirection;
      if (dir !== 'pullOnly' && dir !== 'both') {
        continue;
      }
    }
    const value = Object.prototype.hasOwnProperty.call(data, mapping.issueField)
      ? data[mapping.issueField]
      : issueRecord[mapping.issueField];
    if (value === undefined) {
      continue;
    }
    result[mapping.issueField] =
      mapping.taskField === 'tagIds' ? sortTagLabels(value) : value;
  }

  return result;
};
