/**
 * Iframe entry. The same index.html serves two places:
 * - the task-detail block (the host passes `cfg.taskDetail`)
 * - the full-page Gantt view (side-nav entry)
 */
import type { PluginAPI } from '@super-productivity/plugin-api';
import { renderDetailBlock } from './detail-block';
import { GanttState, renderGantt } from './gantt-view';
import { Texts } from './dom';

declare const PluginAPI: PluginAPI;
const api = PluginAPI;

const TEXT_KEYS = [
  'BLOCK.ADD_BUTTON',
  'BLOCK.BLOCKS',
  'BLOCK.MISSING_TASK',
  'BLOCK.OPEN_TASK',
  'BLOCK.REMOVE',
  'DIALOG.ADD',
  'DIALOG.CHOOSE',
  'DIALOG.CURRENT',
  'DIALOG.NONE',
  'GANTT.ALL_PROJECTS',
  'GANTT.BLOCKED_BY_COUNT',
  'GANTT.DEADLINE',
  'GANTT.EMPTY',
  'GANTT.LATE',
  'GANTT.LATE_BADGE',
  'GANTT.PROJECT',
  'GANTT.PROJECTED',
  'GANTT.SHOW_DONE',
  'GANTT.UNSCHEDULED',
  'GANTT.UNSCHEDULED_HINT',
  'NO_PROJECT',
  'SNACK.CYCLE',
  'SNACK.ERROR',
] as const;

const loadTexts = async (): Promise<Texts> =>
  Object.fromEntries(
    await Promise.all(TEXT_KEYS.map(async (k) => [k, await api.translate(k)] as const)),
  );

/** Coalesce bursts of change hooks into one re-render per frame. */
const scheduler = (render: () => Promise<void>): (() => void) => {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      render().catch((e: unknown) => api.log.err('task-dependencies: render failed', e));
    });
  };
};

const initialGanttState = async (): Promise<GanttState> => {
  const ctx = await api.getActiveWorkContext();
  return { projectId: ctx?.type === 'PROJECT' ? ctx.id : '', showDone: false };
};

const init = async (): Promise<void> => {
  const root = document.getElementById('app') as HTMLElement;
  const texts = await loadTexts();
  const taskDetail = api.cfg.taskDetail;
  let render: () => Promise<void>;
  if (taskDetail) {
    document.body.classList.add('detail');
    render = () => renderDetailBlock(api, root, taskDetail.taskId, texts);
  } else {
    let state = await initialGanttState();
    render = () =>
      renderGantt(api, root, state, texts, (next) => {
        state = next;
        render().catch((e: unknown) =>
          api.log.err('task-dependencies: render failed', e),
        );
      });
  }
  const schedule = scheduler(render);
  // DATA_CHANGED covers task edits incl. remote sync; PERSISTED_DATA_CHANGED covers synced links.
  api.registerHook(api.Hooks.DATA_CHANGED, schedule);
  api.registerHook(api.Hooks.PERSISTED_DATA_CHANGED, schedule);
  await render();
};

init().catch((e: unknown) => api.log.err('task-dependencies: init failed', e));
