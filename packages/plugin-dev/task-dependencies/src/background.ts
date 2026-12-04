/**
 * Background script (plugin.js). Runs in the host page once per plugin load:
 * registers the context-menu entry, the task-detail block and the shortcut,
 * and reacts to task completion (calm notices) and deletion (link cleanup).
 * The Gantt view and the detail block UI live in the iframe (src/ui/).
 */
import type {
  PluginAPI,
  Task,
  TaskCompletePayload,
} from '@super-productivity/plugin-api';
import { buildDialogHtml, readDialogForm } from './dialog';
import {
  getBlockerCandidates,
  getBlocking,
  getDeleteCleanup,
  getNewlyUnblocked,
  getOpenBlockers,
} from './graph';
import { groupByProject } from './labels';
import { addBlocker, loadAllDeps, removeBlocker, saveBlockers } from './store';

declare const PluginAPI: PluginAPI;
const api = PluginAPI;
const t = (key: string, params?: Record<string, string | number>): string =>
  api.translate(key, params);

const reportError = (context: string, error: unknown): void => {
  // Only the context and error go to the log — never task titles (log history is exportable).
  api.log.err(`task-dependencies: ${context} failed`, error);
  api.showSnack({ msg: t('SNACK.ERROR'), type: 'ERROR' });
};

const applyDialogChanges = async (taskId: string): Promise<void> => {
  const { removeIds, addId } = readDialogForm(document);
  for (const id of removeIds) await removeBlocker(api, taskId, id);
  if (addId && (await addBlocker(api, taskId, addId)) === 'cycle') {
    api.showSnack({ msg: t('SNACK.CYCLE'), type: 'WARNING' });
  }
};

const openBlockedByDialog = async (taskId: string): Promise<void> => {
  const [tasks, projects, deps] = await Promise.all([
    api.getTasks(),
    api.getAllProjects(),
    loadAllDeps(api, [taskId]),
  ]);
  const task = tasks.find((x) => x.id === taskId);
  if (!task) return;
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const blockers = (deps[taskId] ?? [])
    .map((id) => byId.get(id))
    .filter((x): x is Task => !!x);
  const groups = groupByProject(
    getBlockerCandidates(tasks, deps, taskId),
    new Map(projects.map((p) => [p.id, p.title])),
    task.projectId,
    t('NO_PROJECT'),
  );
  await api.openDialog({
    title: t('DIALOG.TITLE'),
    htmlContent: buildDialogHtml({
      blockers,
      groups,
      text: {
        currentBlockers: t('DIALOG.CURRENT'),
        none: t('DIALOG.NONE'),
        addBlocker: t('DIALOG.ADD'),
        choose: t('DIALOG.CHOOSE'),
        done: t('DONE'),
      },
    }),
    buttons: [
      { label: t('CANCEL') },
      {
        label: t('SAVE'),
        color: 'primary',
        raised: true,
        onClick: () => applyDialogChanges(taskId).catch((e) => reportError('save', e)),
      },
    ],
  });
};

/** One calm notice per completion; the warning wins when both apply. */
const onTaskComplete = async ({ taskId }: TaskCompletePayload): Promise<void> => {
  const deps = await loadAllDeps(api);
  if (!deps[taskId] && !getBlocking(deps, taskId).length) return;
  const tasks = await api.getTasks();
  const openBlockers = getOpenBlockers(tasks, deps, taskId);
  if (openBlockers.length) {
    api.showSnack({
      msg: t('SNACK.DONE_WHILE_BLOCKED', { count: openBlockers.length }),
      type: 'WARNING',
    });
    return;
  }
  const unblocked = getNewlyUnblocked(tasks, deps, taskId);
  if (!unblocked.length) return;
  const first = tasks.find((x) => x.id === unblocked[0]);
  api.showSnack({
    msg:
      unblocked.length === 1 && first
        ? t('SNACK.UNBLOCKED_ONE', { title: first.title })
        : t('SNACK.UNBLOCKED_MANY', { count: unblocked.length }),
    type: 'INFO',
    action: { label: t('SNACK.SHOW'), onClick: () => void api.selectTask(unblocked[0]) },
  });
};

/** Drop links to/from deleted tasks. Hooks fire for local actions only, so this is one write per user intent. */
const onTaskDelete = async (payload: {
  taskId?: string;
  taskIds?: string[];
}): Promise<void> => {
  const ids = payload.taskIds ?? (payload.taskId ? [payload.taskId] : []);
  if (!ids.length) return;
  const writes = getDeleteCleanup(await loadAllDeps(api, ids), ids);
  for (const [taskId, blockedBy] of Object.entries(writes)) {
    await saveBlockers(api, taskId, blockedBy);
  }
};

const openForCurrentTask = async (): Promise<void> => {
  const task = (await api.getFocusedTask()) ?? (await api.getSelectedTask());
  if (!task) {
    api.showSnack({ msg: t('SNACK.SELECT_TASK_FIRST'), type: 'INFO' });
    return;
  }
  await openBlockedByDialog(task.id);
};

api.registerTaskContextMenuEntry({
  id: 'blocked-by',
  label: t('MENU.BLOCKED_BY'),
  icon: 'link',
  onClick: ({ taskId }) =>
    openBlockedByDialog(taskId).catch((e) => reportError('dialog', e)),
});
api.registerTaskDetailBlock({ id: 'dependencies', label: t('BLOCK.LABEL') });
api.registerShortcut({
  id: 'blocked-by',
  label: t('MENU.BLOCKED_BY'),
  onExec: () => void openForCurrentTask().catch((e) => reportError('shortcut', e)),
});
api.registerHook(api.Hooks.TASK_COMPLETE, (payload) =>
  onTaskComplete(payload).catch((e) => reportError('complete', e)),
);
api.registerHook(api.Hooks.TASK_DELETE, (payload) =>
  onTaskDelete(payload as { taskId?: string; taskIds?: string[] }).catch((e) =>
    reportError('delete', e),
  ),
);
