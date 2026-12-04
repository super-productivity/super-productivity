/**
 * Task-detail block: shows what blocks the selected task and what it blocks,
 * lets the user jump to either, remove a blocker or add one.
 */
import type { PluginAPI, Task } from '@super-productivity/plugin-api';
import { getBlockerCandidates, getBlocking } from '../graph';
import { groupByProject } from '../labels';
import { addBlocker, loadAllDeps, removeBlocker } from '../store';
import { h, renderIfChanged, Texts } from './dom';

const taskLink = (api: PluginAPI, task: Task, texts: Texts): HTMLElement =>
  h(
    'button',
    {
      type: 'button',
      class: `link${task.isDone ? ' done' : ''}`,
      title: texts['BLOCK.OPEN_TASK'],
      onclick: () => void api.selectTask(task.id),
    },
    `${task.isDone ? '✓' : '○'} ${task.title}`,
  );

const list = (items: HTMLElement[], emptyText: string): HTMLElement =>
  items.length ? h('ul', {}, ...items) : h('p', { class: 'muted' }, emptyText);

const addForm = (
  candidates: { label: string; tasks: Task[] }[],
  texts: Texts,
  onAdd: (blockerId: string) => void,
): HTMLElement => {
  const select = h(
    'select',
    { id: 'add-blocker' },
    h('option', { value: '' }, texts['DIALOG.CHOOSE']),
    ...candidates.map((g) =>
      h(
        'optgroup',
        { label: g.label },
        ...g.tasks.map((x) => h('option', { value: x.id }, x.title)),
      ),
    ),
  ) as HTMLSelectElement;
  return h(
    'form',
    {
      class: 'add',
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (select.value) onAdd(select.value);
      },
    },
    h('label', { for: 'add-blocker' }, texts['DIALOG.ADD']),
    select,
    h('button', { type: 'submit' }, texts['BLOCK.ADD_BUTTON']),
  );
};

export const renderDetailBlock = async (
  api: PluginAPI,
  root: HTMLElement,
  taskId: string,
  texts: Texts,
): Promise<void> => {
  const [tasks, projects, deps] = await Promise.all([
    api.getTasks(),
    api.getAllProjects(),
    loadAllDeps(api, [taskId]),
  ]);
  const task = tasks.find((x) => x.id === taskId);
  if (!task) {
    renderIfChanged(root, '', () => []);
    return;
  }
  const byId = new Map(tasks.map((x) => [x.id, x]));
  const rerender = (): Promise<void> => renderDetailBlock(api, root, taskId, texts);
  const run = (op: Promise<unknown>): void => {
    op.then(rerender).catch((e: unknown) => {
      api.log.err('task-dependencies: detail block update failed', e);
      api.showSnack({ msg: texts['SNACK.ERROR'], type: 'ERROR' });
    });
  };

  const blockerItems = (deps[taskId] ?? []).map((id) => {
    const blocker = byId.get(id);
    return h(
      'li',
      {},
      blocker
        ? taskLink(api, blocker, texts)
        : h('span', { class: 'muted' }, texts['BLOCK.MISSING_TASK']),
      h(
        'button',
        {
          type: 'button',
          class: 'remove',
          'aria-label': texts['BLOCK.REMOVE'],
          title: texts['BLOCK.REMOVE'],
          onclick: () => run(removeBlocker(api, taskId, id)),
        },
        '×',
      ),
    );
  });
  const blockingItems = getBlocking(deps, taskId)
    .map((id) => byId.get(id))
    .filter((x): x is Task => !!x)
    .map((x) => h('li', {}, taskLink(api, x, texts)));
  const candidates = groupByProject(
    getBlockerCandidates(tasks, deps, taskId),
    new Map(projects.map((p) => [p.id, p.title])),
    task.projectId,
    texts['NO_PROJECT'],
  );

  const addSection = task.isDone
    ? []
    : [
        addForm(candidates, texts, (blockerId) =>
          run(
            addBlocker(api, taskId, blockerId).then((r) => {
              if (r === 'cycle')
                api.showSnack({ msg: texts['SNACK.CYCLE'], type: 'WARNING' });
            }),
          ),
        ),
      ];
  const brief = (x: Task | undefined): unknown => x && [x.id, x.title, x.isDone];
  const signature = JSON.stringify({
    isDone: task.isDone,
    blockers: (deps[taskId] ?? []).map((id) => [id, brief(byId.get(id))]),
    blocking: getBlocking(deps, taskId).map((id) => brief(byId.get(id))),
    candidates: candidates.map((g) => [g.label, g.tasks.map((x) => [x.id, x.title])]),
  });
  renderIfChanged(root, signature, () => [
    h('h3', {}, texts['DIALOG.CURRENT']),
    list(blockerItems, texts['DIALOG.NONE']),
    h('h3', {}, texts['BLOCK.BLOCKS']),
    list(blockingItems, texts['DIALOG.NONE']),
    ...addSection,
  ]);
};
