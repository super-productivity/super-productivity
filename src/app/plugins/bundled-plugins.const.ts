// Each plugin's `id` (from its manifest.json, distinct from the asset path
// here) becomes the entityId prefix for all data it persists via
// `persistDataSynced` — keyed entries land under `<pluginId>:<key>` in IDB,
// the op-log, and on the sync wire. Once a plugin ships, renaming its id
// orphans every user's stored data: there is no automatic re-keying. Treat
// pluginIds as permanent for any plugin that has ever been published.
export const BUNDLED_PLUGIN_PATHS = [
  'assets/bundled-plugins/yesterday-tasks-plugin',
  'assets/bundled-plugins/sync-md',
  'assets/bundled-plugins/api-test-plugin',
  'assets/bundled-plugins/procrastination-buster',
  'assets/bundled-plugins/automations',
  'assets/bundled-plugins/github-issue-provider',
  'assets/bundled-plugins/clickup-issue-provider',
  'assets/bundled-plugins/gitea-issue-provider',
  'assets/bundled-plugins/onedev-issue-provider',
  'assets/bundled-plugins/linear-issue-provider',
  'assets/bundled-plugins/trello-issue-provider',
  'assets/bundled-plugins/azure-devops-issue-provider',
  'assets/bundled-plugins/redmine-issue-provider',
  'assets/bundled-plugins/nextcloud-deck-issue-provider',
  'assets/bundled-plugins/gitlab-issue-provider',
  'assets/bundled-plugins/open-project-issue-provider',
  'assets/bundled-plugins/caldav-issue-provider',
  'assets/bundled-plugins/brain-dump',
  'assets/bundled-plugins/voice-reminder',
  'assets/bundled-plugins/google-calendar-provider',
  'assets/bundled-plugins/caldav-calendar-provider',
  'assets/bundled-plugins/doc-mode',
  'assets/bundled-plugins/app-auto-track',
  'assets/bundled-plugins/todoist-import',
  'assets/bundled-plugins/ticktick-import',
  'assets/bundled-plugins/ms-todo-import',
  'assets/bundled-plugins/parallel-code',
  'assets/bundled-plugins/ai-command',
  'assets/bundled-plugins/invoicing',
  'assets/bundled-plugins/task-dependencies',
] as const;

export const DISCOVERED_PLUGIN_PATHS = [
  ...BUNDLED_PLUGIN_PATHS,
  'assets/bundled-plugins/ai-productivity-prompts', // discover-only
] as const;

// Reserved ids: an uploaded plugin may not reuse a bundled plugin's manifest id (it would
// let unverified code impersonate a built-in — and, with nodeExecution now openable to
// uploaded plugins, claim a bundled dir's "verified built-in" consent dialog in the main
// process, which decides bundled-vs-uploaded by on-disk dir). This set MUST contain the
// manifest id of every entry in BUNDLED_PLUGIN_PATHS; the invariant is guarded by
// electron/bundled-plugin-ids.test.cjs (a filesystem-reading node test, since a browser
// Karma spec cannot read the manifests) so the two lists cannot silently drift again.
export const BUNDLED_PLUGIN_IDS = new Set<string>([
  'ai-command',
  'ai-productivity-prompts',
  'api-test-plugin',
  'app-auto-track',
  'automations',
  'azure-devops-issue-provider',
  'brain-dump',
  'caldav-calendar-provider',
  'caldav-issue-provider',
  'clickup-issue-provider',
  'doc-mode',
  'gitea-issue-provider',
  'github-issue-provider',
  'gitlab-issue-provider',
  'google-calendar-provider',
  'invoicing',
  'linear-issue-provider',
  'ms-todo-import',
  'nextcloud-deck-issue-provider',
  'onedev-issue-provider',
  'open-project-issue-provider',
  'parallel-code',
  'procrastination-buster',
  'redmine-issue-provider',
  'sync-md',
  'task-dependencies',
  'ticktick-import',
  'todoist-import',
  'trello-issue-provider',
  'voice-reminder',
  'yesterday-tasks',
]);

// Bundled plugins that exist for development and E2E only. The plugins page hides them in
// production builds unless they are already enabled. They still ship and load as before.
export const DEV_ONLY_BUNDLED_PLUGIN_IDS: ReadonlySet<string> = new Set([
  'api-test-plugin',
]);

export type BundledPluginTab = 'features' | 'integrations';

// The Settings → Plugins tab of every bundled plugin that is not an issue provider (those
// always go to Integrations). Integrations takes the ones that connect to another app or
// a file. electron/bundled-plugin-ids.test.cjs fails when a bundled plugin is missing
// here, so each new one is placed on purpose.
export const BUNDLED_PLUGIN_TABS: ReadonlyMap<string, BundledPluginTab> = new Map([
  ['ai-command', 'features'],
  ['ai-productivity-prompts', 'features'],
  ['api-test-plugin', 'features'],
  ['app-auto-track', 'features'],
  ['automations', 'features'],
  ['brain-dump', 'features'],
  ['doc-mode', 'features'],
  ['invoicing', 'features'],
  ['ms-todo-import', 'integrations'],
  ['parallel-code', 'integrations'],
  ['procrastination-buster', 'features'],
  ['sync-md', 'integrations'],
  ['task-dependencies', 'features'],
  ['ticktick-import', 'integrations'],
  ['todoist-import', 'integrations'],
  ['voice-reminder', 'features'],
  ['yesterday-tasks', 'features'],
]);
