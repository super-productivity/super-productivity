import { DEFAULT_JIRA_CFG, JIRA_CONFIG_FORM_SECTION } from './providers/jira/jira.const';
import {
  IssueProviderBase,
  BuiltInIssueProviderKey,
  MigratedIssueProviderKey,
} from './issue.model';
// GitHub is now a plugin — no built-in config needed
// GitLab is now a plugin — no built-in config needed
import { T } from '../../t.const';
// Gitea is now a plugin — no built-in config needed
// Redmine is now a plugin — no built-in config needed
import {
  CALENDAR_FORM_CFG_NEW,
  DEFAULT_CALENDAR_CFG,
} from './providers/calendar/calendar.const';
// Trello is now a plugin — no built-in config needed
// Linear is now a plugin — no built-in config needed
// ClickUp is now a plugin — no built-in config needed
// Azure DevOps is now a plugin — no built-in config needed
// Nextcloud Deck is now a plugin — no built-in config needed
// OpenProject is now a plugin — no built-in config needed
// CalDAV is now a plugin — no built-in config needed
import {
  DEFAULT_PLAINSPACE_CFG,
  PLAINSPACE_CONFIG_FORM_SECTION,
} from './providers/plainspace/plainspace.const';

export const DELAY_BEFORE_ISSUE_POLLING = 8000;

export const GITHUB_TYPE: MigratedIssueProviderKey = 'GITHUB';
export const JIRA_TYPE: BuiltInIssueProviderKey = 'JIRA';
export const ICAL_TYPE: BuiltInIssueProviderKey = 'ICAL';
export const TRELLO_TYPE: MigratedIssueProviderKey = 'TRELLO';
export const CLICKUP_TYPE: MigratedIssueProviderKey = 'CLICKUP';
export const AZURE_DEVOPS_TYPE: MigratedIssueProviderKey = 'AZURE_DEVOPS';
export const PLAINSPACE_TYPE: BuiltInIssueProviderKey = 'PLAINSPACE';

export const ISSUE_PROVIDER_TYPES: BuiltInIssueProviderKey[] = [
  JIRA_TYPE,
  ICAL_TYPE,
  PLAINSPACE_TYPE,
] as const;

export const ISSUE_PROVIDER_ICON_MAP = {
  [JIRA_TYPE]: 'jira',
  [ICAL_TYPE]: 'calendar',
  [PLAINSPACE_TYPE]: 'plainspace',
} as const;

export const ISSUE_PROVIDER_HUMANIZED = {
  [JIRA_TYPE]: 'Jira',
  [ICAL_TYPE]: 'Calendar',
  [PLAINSPACE_TYPE]: 'Plainspace',
} as const;

export const DEFAULT_ISSUE_PROVIDER_CFGS = {
  [JIRA_TYPE]: DEFAULT_JIRA_CFG,
  [ICAL_TYPE]: DEFAULT_CALENDAR_CFG,
  [PLAINSPACE_TYPE]: DEFAULT_PLAINSPACE_CFG,
} as const;

export const ISSUE_PROVIDER_FORM_CFGS_MAP = {
  [JIRA_TYPE]: JIRA_CONFIG_FORM_SECTION,
  [ICAL_TYPE]: CALENDAR_FORM_CFG_NEW as any,
  [PLAINSPACE_TYPE]: PLAINSPACE_CONFIG_FORM_SECTION,
} as const;

export const DEFAULT_ISSUE_STRS: { ISSUE_STR: string; ISSUES_STR: string } = {
  ISSUE_STR: T.F.ISSUE.DEFAULT.ISSUE_STR,
  ISSUES_STR: T.F.ISSUE.DEFAULT.ISSUES_STR,
} as const;

export const ISSUE_STR_MAP: Record<
  BuiltInIssueProviderKey,
  { ISSUE_STR: string; ISSUES_STR: string }
> = {
  [JIRA_TYPE]: DEFAULT_ISSUE_STRS,
  [ICAL_TYPE]: {
    ISSUE_STR: T.F.CALENDARS.EVENT_STRINGS.EVENT_STR,
    ISSUES_STR: T.F.CALENDARS.EVENT_STRINGS.EVENTS_STR,
  },
  [PLAINSPACE_TYPE]: DEFAULT_ISSUE_STRS,
} as const;

export const ISSUE_PROVIDER_DEFAULT_COMMON_CFG: Omit<
  IssueProviderBase,
  'id' | 'issueProviderKey' | 'isEnabled'
> = {
  isAutoPoll: true,
  isAutoAddToBacklog: false,
  isIntegratedAddTaskBar: false,
  defaultProjectId: null,
  defaultSchedule: 'today',
  pinnedSearch: null,
  pollingMode: 'whenProjectOpen',
  defaultTagIds: [],
  defaultNote: null,
} as const;

// TODO: Remove after a few releases.
// Released clients still validate these keys against the built-in provider
// shape and repair the whole state when a field is missing. Seeding new plugin
// providers with the legacy fields avoids that repair: those clients see an
// unconfigured provider (OpenProject: no time tracking or transitions). Their
// polls still report it as not configured: the task poll while its tasks are in
// the current context, and for CalDAV, which imports into the backlog by
// default, the backlog poll while its default project is open (a repair would
// leave the same values). Mirroring the connection settings into the legacy
// fields on every save would avoid that, at the cost of a second copy of the
// credentials to keep in step; not worth it for a few releases. Only CalDAV's
// sync opt-ins are mirrored (mirror-legacy-provider-fields.util.ts), as they
// decide whether a released client writes to the server.
export const MIGRATED_PROVIDER_LEGACY_FIELDS: Partial<
  Record<MigratedIssueProviderKey, Readonly<Record<string, unknown>>>
> = {
  OPEN_PROJECT: {
    host: null,
    projectId: null,
    token: null,
    filterUsername: null,
    isShowTimeTrackingDialog: false,
    isShowTimeTrackingDialogForEachSubTask: false,
    isTransitionIssuesEnabled: false,
    isSetProgressOnTaskDone: false,
  },
  CALDAV: {
    caldavUrl: null,
    resourceName: null,
    username: null,
    password: null,
    categoryFilter: null,
  },
};
