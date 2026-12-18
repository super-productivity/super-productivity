import { IssueProvider } from './issue.model';

const SYNC_DIRECTIONS: ReadonlySet<unknown> = new Set([
  'off',
  'pullOnly',
  'pushOnly',
  'both',
]);

// TODO: Remove with the legacy field preservation after a few releases.
// A migrated CalDAV provider keeps its built-in `twoWaySync` for released
// clients, which still decide by it whether to write to the user's calendar.
// Mirror the plugin's opt-ins there, so turning delete or create off on an
// upgraded device also stops a device that has not upgraded yet (#10096).
// Credentials are not mirrored: a provider created by an upgraded client stays
// unconfigured, so inert, on released clients.
export const mirrorLegacyProviderFields = <T extends Partial<IssueProvider>>(
  provider: T,
): T => {
  const pluginConfig = (provider as { pluginConfig?: Record<string, unknown> })
    .pluginConfig;
  if (provider.issueProviderKey !== 'CALDAV' || !pluginConfig) {
    return provider;
  }
  const directions = (pluginConfig['twoWaySync'] ?? {}) as Record<string, unknown>;
  const direction = (field: string, fallback: string): string =>
    SYNC_DIRECTIONS.has(directions[field]) ? (directions[field] as string) : fallback;
  return {
    ...provider,
    twoWaySync: {
      isDone: direction('isDone', 'pullOnly'),
      title: direction('title', 'pullOnly'),
      notes: direction('notes', 'off'),
      deleteOnServer: pluginConfig['isDeleteOnServer'] === true,
      createOnServer: pluginConfig['isAutoCreateIssues'] === true,
    },
  };
};
