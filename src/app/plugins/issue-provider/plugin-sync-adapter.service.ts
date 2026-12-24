import { IssueSyncAdapter } from '../../features/issue/two-way-sync/issue-sync-adapter.interface';
import {
  FieldMapping,
  FieldSyncConfig,
  SyncDirection,
} from '../../features/issue/two-way-sync/issue-sync.model';
import { IssueProviderPluginType } from '../../features/issue/issue.model';
import {
  IssueProviderPluginDefinition,
  PluginFieldMapping,
  PluginHttp,
  PluginIssue,
} from './plugin-issue-provider.model';
import { Task } from '../../features/tasks/task.model';
import { TagService } from '../../features/tag/tag.service';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { extractPluginSyncValues } from './plugin-sync-values';
import { getSyncDirectionMapping, isPushableMapping } from './plugin-sync-direction.util';
import { withPluginOAuthTokenKey } from '../oauth/plugin-oauth-token-key.util';

const normalizeSyncDirectionForCapabilities = (
  direction: SyncDirection,
  isPushSupported: boolean,
): SyncDirection =>
  !isPushSupported && (direction === 'pushOnly' || direction === 'both')
    ? 'pullOnly'
    : direction;

const convertMapping = (
  pm: PluginFieldMapping,
  tagService: TagService,
  isPushSupportedByPlugin: boolean,
): FieldMapping => {
  const isPushSupported = isPushSupportedByPlugin && isPushableMapping(pm);
  if (pm.taskField === 'tagIds') {
    return {
      taskField: pm.taskField,
      issueField: pm.issueField,
      defaultDirection: normalizeSyncDirectionForCapabilities(
        pm.defaultDirection,
        isPushSupported,
      ),
      toIssueValue: (taskValue: unknown, ctx): unknown => {
        const tagIds = (taskValue as string[]) || [];
        const allTags = tagService.tags();
        // Defensive: TODAY_TAG is virtual (rule 5) and must never reach a
        // provider as a label. Filter the id out entirely — falling back
        // to id-as-label below would push the literal "TODAY".
        const labels = tagIds
          .filter((id) => id !== TODAY_TAG.id)
          .map((id) => allTags.find((t) => t.id === id)?.title || id)
          .sort();
        return pm.toIssueValue(labels, ctx);
      },
      toTaskValue: pm.toTaskValue,
      ...(pm.mutuallyExclusive
        ? { mutuallyExclusive: pm.mutuallyExclusive as (keyof Task)[] }
        : {}),
    };
  }

  return {
    taskField: pm.taskField,
    issueField: pm.issueField,
    defaultDirection: normalizeSyncDirectionForCapabilities(
      pm.defaultDirection,
      isPushSupported,
    ),
    toIssueValue: pm.toIssueValue,
    toTaskValue: pm.toTaskValue,
    ...(pm.isDirectEditPush ? { isDirectEditPush: true } : {}),
    ...(pm.mutuallyExclusive
      ? { mutuallyExclusive: pm.mutuallyExclusive as (keyof Task)[] }
      : {}),
  };
};

/**
 * Creates an IssueSyncAdapter for a specific plugin issue provider.
 * One instance is created per plugin that declares issue side effects.
 */
export const createPluginSyncAdapter = (
  definition: IssueProviderPluginDefinition,
  createHttpHelper: (
    getHeaders: () => Record<string, string> | Promise<Record<string, string>>,
  ) => PluginHttp,
  tagService: TagService,
  pluginId: string,
): IssueSyncAdapter<IssueProviderPluginType> => {
  const isPushSupported = !!definition.updateIssue;
  const pluginMappings = definition.fieldMappings ?? [];
  const fieldMappings: FieldMapping[] = pluginMappings.map((pm) =>
    convertMapping(pm, tagService, isPushSupported),
  );
  const clearableIssueFields = new Set(
    pluginMappings.filter((pm) => pm.isDirectEditPush).map((pm) => pm.issueField),
  );

  const createHttp = (cfg: IssueProviderPluginType): PluginHttp =>
    createHttpHelper(() =>
      definition.getHeaders(withPluginOAuthTokenKey(pluginId, cfg.pluginConfig, cfg.id)),
    );

  return {
    getFieldMappings: (): FieldMapping[] => fieldMappings,

    getSyncConfig: (cfg: IssueProviderPluginType): FieldSyncConfig => {
      const twoWay = cfg.pluginConfig?.['twoWaySync'] as
        | Record<string, string>
        | undefined;
      if (!twoWay) {
        return {};
      }
      const VALID_DIRECTIONS = new Set(['off', 'pullOnly', 'pushOnly', 'both']);
      const result: FieldSyncConfig = {};
      for (const m of pluginMappings) {
        const direction = twoWay[getSyncDirectionMapping(m, pluginMappings).taskField];
        if (direction && VALID_DIRECTIONS.has(direction)) {
          result[m.taskField] = normalizeSyncDirectionForCapabilities(
            direction as SyncDirection,
            isPushSupported && isPushableMapping(m),
          ) as FieldSyncConfig[keyof FieldSyncConfig];
        }
      }
      return result;
    },

    fetchIssue: async (
      issueId: string,
      cfg: IssueProviderPluginType,
    ): Promise<Record<string, unknown>> => {
      const http = createHttp(cfg);
      const issue = await definition.getById(issueId, cfg.pluginConfig, http);
      return issue as Record<string, unknown>;
    },

    pushChanges: async (
      issueId: string,
      changes: Record<string, unknown>,
      cfg: IssueProviderPluginType,
    ): Promise<void> => {
      if (!definition.updateIssue) {
        throw new Error('Plugin does not implement updateIssue');
      }
      const http = createHttp(cfg);
      // A cleared date is `undefined` here, which a plugin can't tell from a
      // field that is not in the change once it was serialized.
      const pluginChanges = Object.fromEntries(
        Object.entries(changes).map(([key, value]) => [
          key,
          value === undefined && clearableIssueFields.has(key) ? null : value,
        ]),
      );
      await definition.updateIssue(issueId, pluginChanges, cfg.pluginConfig, http);
    },

    extractSyncValues: (
      issue: Record<string, unknown>,
      cfg?: IssueProviderPluginType,
    ): Record<string, unknown> =>
      extractPluginSyncValues(
        definition,
        issue as PluginIssue,
        cfg
          ? ((cfg.pluginConfig?.['twoWaySync'] as Record<string, string>) ?? {})
          : undefined,
      ),

    createIssue: async (
      title: string,
      cfg: IssueProviderPluginType,
      ctx?: { taskId: string },
    ): Promise<{
      issueId: string;
      issueNumber?: number;
      issueData: Record<string, unknown>;
    }> => {
      if (!definition.createIssue) {
        throw new Error('Plugin does not implement createIssue');
      }
      const http = createHttp(cfg);
      const result = await definition.createIssue(title, cfg.pluginConfig, http, ctx);
      return {
        issueId: result.issueId,
        issueNumber: result.issueNumber,
        issueData: result.issueData as Record<string, unknown>,
      };
    },

    getIssueLastUpdated: (issue: Record<string, unknown>): number => {
      const lastUpdated = (issue as { lastUpdated?: number }).lastUpdated;
      return lastUpdated ?? Date.now();
    },

    deleteIssue: definition.deleteIssue
      ? async (issueId: string, cfg: IssueProviderPluginType): Promise<void> => {
          const http = createHttp(cfg);
          await definition.deleteIssue!(issueId, cfg.pluginConfig, http);
        }
      : undefined,
  };
};
