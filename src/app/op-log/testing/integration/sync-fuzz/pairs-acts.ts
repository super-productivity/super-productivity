import { TestBed } from '@angular/core/testing';
import { Action } from '@ngrx/store';
import { ArchiveDbAdapter } from '../../../../core/persistence/archive-db-adapter.service';
import { DropPasteInputType } from '../../../../core/drop-paste-input/drop-paste.model';
import { ArchiveService } from '../../../../features/archive/archive.service';
import {
  BoardCfg,
  BoardPanelCfg,
  BoardPanelCfgScheduledState,
  BoardPanelCfgTaskDoneState,
  BoardPanelCfgTaskTypeFilter,
} from '../../../../features/boards/boards.model';
import {
  addBoard,
  removeBoard,
  sortBoards,
  updateBoard,
  updatePanelCfgTaskIds,
} from '../../../../features/boards/store/boards.actions';
import { updateGlobalConfigSection } from '../../../../features/config/store/global-config.actions';
import { GlobalConfigState } from '../../../../features/config/global-config.model';
import { ISSUE_PROVIDER_DEFAULT_COMMON_CFG } from '../../../../features/issue/issue.const';
import { IssueProvider } from '../../../../features/issue/issue.model';
import { DEFAULT_CALENDAR_CFG } from '../../../../features/issue/providers/calendar/calendar.const';
import { IssueProviderActions } from '../../../../features/issue/store/issue-provider.actions';
import {
  MenuTreeKind,
  MenuTreeState,
  MenuTreeTreeNode,
} from '../../../../features/menu-tree/store/menu-tree.model';
import {
  deleteFolder,
  updateFolder,
  updateProjectTree,
  updateTagTree,
} from '../../../../features/menu-tree/store/menu-tree.actions';
import { DEFAULT_METRIC_FOR_DAY } from '../../../../features/metric/metric.const';
import { Metric } from '../../../../features/metric/metric.model';
import {
  logFocusSession,
  upsertMetric,
} from '../../../../features/metric/store/metric.actions';
import {
  addNote,
  deleteNote,
  moveNoteToOtherProject,
  updateNote,
  updateNoteOrder,
} from '../../../../features/note/store/note.actions';
import { Note } from '../../../../features/note/note.model';
import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { DEFAULT_PROJECT } from '../../../../features/project/project.const';
import { Project } from '../../../../features/project/project.model';
import {
  addProject,
  archiveProject,
  completeProject,
  moveProjectTaskToBacklogList,
  moveProjectTaskToRegularList,
  updateProject,
  updateProjectAdvancedCfg,
} from '../../../../features/project/store/project.actions';
import {
  addSection,
  addTaskToSection,
  deleteSection,
  removeTaskFromSection,
  updateSection,
  updateSectionOrder,
} from '../../../../features/section/store/section.actions';
import { Section } from '../../../../features/section/section.model';
import { EMPTY_SIMPLE_COUNTER } from '../../../../features/simple-counter/simple-counter.const';
import {
  SimpleCounter,
  SimpleCounterType,
} from '../../../../features/simple-counter/simple-counter.model';
import {
  addSimpleCounter,
  deleteSimpleCounter,
  increaseSimpleCounterCounterToday,
  setSimpleCounterCounterForDate,
  setSimpleCounterCounterToday,
  updateSimpleCounter,
  updateSimpleCounterOrder,
} from '../../../../features/simple-counter/store/simple-counter.actions';
import { DEFAULT_TAG } from '../../../../features/tag/tag.const';
import { Tag } from '../../../../features/tag/tag.model';
import { addTag, deleteTag, updateTag } from '../../../../features/tag/store/tag.actions';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../../../features/task-repeat-cfg/task-repeat-cfg.model';
import {
  addTaskRepeatCfgToTask,
  updateTaskRepeatCfg,
} from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.actions';
import {
  addTaskAttachment,
  deleteTaskAttachment,
  updateTaskAttachment,
} from '../../../../features/tasks/task-attachment/task-attachment.actions';
import {
  DEFAULT_TASK,
  Task,
  TaskWithSubTasks,
} from '../../../../features/tasks/task.model';
import {
  addSubTask,
  moveSubTask,
  removeTimeSpent,
} from '../../../../features/tasks/store/task.actions';
import { moveTaskInTodayList } from '../../../../features/work-context/store/work-context-meta.actions';
import { TimeTrackingState } from '../../../../features/time-tracking/time-tracking.model';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import {
  upsertPluginMetadata,
  upsertPluginUserData,
} from '../../../../plugins/store/plugin.actions';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';

import { fillArchive, makeMoreWorld } from './pairs-world-more';

/**
 * A test for the field sync trial: one of everything the app syncs, and what a person
 * can do with it, sent the way the app sends it. An act returns nothing where the thing it
 * needs is not there on the acting device (only on the single device both acts run on).
 */
interface Adapter<T> {
  ids: string[];
  entities: Record<string, T | undefined>;
}
export interface PairRoot {
  tasks: Adapter<Task>;
  projects: Adapter<Project>;
  tag: Adapter<Tag>;
  note: Adapter<Note> & { todayOrder: string[] };
  section: Adapter<Section>;
  simpleCounter: Adapter<SimpleCounter>;
  taskRepeatCfg: Adapter<TaskRepeatCfg>;
  boards: { boardCfgs: BoardCfg[] };
  menuTree: MenuTreeState;
  globalConfig: GlobalConfigState;
  metric: Adapter<Metric>;
  issueProvider: Adapter<IssueProvider>;
  planner: { days: Record<string, string[]> };
  timeTracking: TimeTrackingState;
}
export interface PairCtx {
  s: PairRoot;
  /** 'a' acts first, 'b' a few minutes later. */
  who: 'a' | 'b';
  day(offset: number): string;
  /** Ms at an hour of today, or of another day. */
  at(hour: number, offset?: number): number;
  dispatch(...actions: Action[]): Promise<void>;
  /** Track time as the running app does: ticks, then the batch that is synced. */
  track(id: string, ms: number): Promise<void>;
}
export interface PairAct {
  /** What it changes or removes; two acts are paired if they share one. */
  on: string[];
  run: (c: PairCtx) => Action[] | Promise<Action[] | void> | void;
}

export const TODAY = 'TODAY';
export const MIN = 60_000;
export const PROJECT = WorkContextType.PROJECT;
export const TAG = WorkContextType.TAG;

export const newTask = (c: PairCtx, id: string, more: Partial<Task> = {}): Task => ({
  ...DEFAULT_TASK,
  id,
  title: id,
  projectId: 'pA',
  created: c.at(8, -1),
  ...more,
});
export const add = (task: Task, isAddToBacklog = false): Action =>
  TaskSharedActions.addTask({
    task,
    workContextId: task.projectId,
    workContextType: PROJECT,
    isAddToBacklog,
    isAddToBottom: true,
  });
export const sub = (task: Task, parentId: string): Action =>
  addSubTask({ task, parentId });
const panel = (id: string, more: Partial<BoardPanelCfg> = {}): BoardPanelCfg => ({
  id,
  title: id,
  taskIds: [],
  includedTagIds: [],
  excludedTagIds: [],
  taskDoneState: BoardPanelCfgTaskDoneState.All,
  scheduledState: BoardPanelCfgScheduledState.All,
  backlogState: BoardPanelCfgTaskTypeFilter.All,
  isParentTasksOnly: true,
  projectIds: [''],
  ...more,
});
const provider = (id: string, more: Partial<IssueProvider> = {}): IssueProvider =>
  ({
    ...ISSUE_PROVIDER_DEFAULT_COMMON_CFG,
    ...DEFAULT_CALENDAR_CFG,
    id,
    isEnabled: true,
    issueProviderKey: 'ICAL',
    icalUrl: `https://example.com/${id}.ics`,
    ...more,
  }) as IssueProvider;
export const folder = (
  id: string,
  children: MenuTreeTreeNode[] = [],
): MenuTreeTreeNode => ({
  k: MenuTreeKind.FOLDER,
  id,
  name: id,
  isExpanded: true,
  children,
});
const projectNode = (id: string): MenuTreeTreeNode => ({ k: MenuTreeKind.PROJECT, id });
export const tagNode = (id: string): MenuTreeTreeNode => ({ k: MenuTreeKind.TAG, id });

/** One of everything, made on one device the day before. */
export const makeWorld = async (c: PairCtx): Promise<void> => {
  const run = c.dispatch;
  for (const id of ['pA', 'pB', 'pC'])
    await run(
      addProject({
        project: { ...DEFAULT_PROJECT, id, title: id, isEnableBacklog: true },
      }),
    );
  for (const id of ['g1', 'g2', 'g3'])
    await run(addTag({ tag: { ...DEFAULT_TAG, id, title: id } }));
  await run(
    add(newTask(c, 'u0', { dueDay: c.day(0) })),
    add(newTask(c, 'k2'), true),
    add(
      newTask(c, 't', {
        notes: 'first line',
        timeEstimate: 30 * MIN,
        tagIds: ['g1'],
        dueDay: c.day(0),
      }),
    ),
    add(newTask(c, 'u', { dueDay: c.day(0) })),
    add(newTask(c, 'v')),
    add(newTask(c, 'x', { tagIds: ['g1'] })),
    add(newTask(c, 'k'), true),
    add(newTask(c, 'k3'), true),
    add(newTask(c, 's')),
    add(newTask(c, 'm')),
    sub(newTask(c, 'm1', { timeEstimate: 20 * MIN }), 'm'),
    sub(newTask(c, 'm2', { timeEstimate: 10 * MIN }), 'm'),
    add(newTask(c, 'e', { timeEstimate: 15 * MIN })),
    add(newTask(c, 'z', { tagIds: ['g1'], projectId: 'pB' })),
    add(newTask(c, 'y')),
    sub(newTask(c, 'y1'), 'y'),
    add(newTask(c, 'r', { dueDay: c.day(0) })),
    TaskSharedActions.updateTask({ task: { id: 'x', changes: { isDone: true } } }),
  );
  await run(
    TaskSharedActions.scheduleTaskWithTime({
      task: newTask(c, 's'),
      dueWithTime: c.at(10, 1),
      remindAt: c.at(10, 1),
      isMoveToBacklog: false,
    }),
    TaskSharedActions.setDeadline({ taskId: 's', deadlineDay: c.day(3) }),
    addTaskAttachment({
      taskId: 't',
      taskAttachment: {
        id: 'a1',
        type: 'LINK' as DropPasteInputType,
        path: 'a1',
        title: 'a1',
      },
    }),
    addTaskAttachment({
      taskId: 't',
      taskAttachment: {
        id: 'a2',
        type: 'LINK' as DropPasteInputType,
        path: 'a2',
        title: 'a2',
      },
    }),
    addTaskRepeatCfgToTask({
      taskId: 'r',
      taskRepeatCfg: {
        ...DEFAULT_TASK_REPEAT_CFG,
        id: 'r1',
        title: 'r',
        projectId: 'pA',
        tagIds: ['g1'],
        repeatCycle: 'DAILY',
        quickSetting: 'DAILY',
        startDate: c.day(-1),
        lastTaskCreationDay: c.day(0),
      },
    }),
  );
  for (const id of ['t', 'm1', 'e']) await c.track(id, 5 * MIN);
  for (const [id, projectId, isPinnedToToday] of [
    ['n1', 'pA', false],
    ['n2', 'pA', true],
    ['n3', 'pB', false],
    ['n4', 'pA', true],
  ] as const)
    await run(
      addNote({
        note: {
          id,
          projectId,
          isPinnedToToday,
          content: id,
          created: c.at(8, -1),
          modified: c.at(8, -1),
        },
      }),
    );
  for (const id of ['h1', 'h2', 'h3'])
    await run(
      addSimpleCounter({
        simpleCounter: {
          ...EMPTY_SIMPLE_COUNTER,
          id,
          title: id,
          isEnabled: true,
          type: SimpleCounterType.ClickCounter,
        },
      }),
    );
  await run(
    setSimpleCounterCounterForDate({ id: 'h1', date: c.day(0), newVal: 2 }),
    ...[
      ['c1', 'pA'],
      ['c2', 'pA'],
      ['c3', 'pA'],
      ['cT', TODAY],
    ].map(([id, contextId]) =>
      addSection({
        section: {
          id,
          contextId,
          contextType: contextId === TODAY ? TAG : PROJECT,
          title: id,
          taskIds: [],
          isExpanded: true,
        },
      }),
    ),
    ...(
      [
        ['c1', 't'],
        ['c1', 'v'],
        ['cT', 'u'],
      ] as const
    ).map(([sectionId, taskId]) =>
      addTaskToSection({ sectionId, taskId, afterTaskId: null, sourceSectionId: null }),
    ),
    addBoard({
      board: {
        id: 'b1',
        title: 'b1',
        cols: 2,
        panels: [panel('b1a', { taskIds: ['t', 'u', 'v'] }), panel('b1b')],
      },
    }),
    addBoard({ board: { id: 'b2', title: 'b2', cols: 1, panels: [panel('b2a')] } }),
    IssueProviderActions.addIssueProvider({
      issueProvider: provider('i1', { defaultProjectId: 'pA' }),
    }),
    IssueProviderActions.addIssueProvider({ issueProvider: provider('i2') }),
    TaskSharedActions.updateTask({
      task: {
        id: 'v',
        changes: { issueId: 'ev1', issueProviderId: 'i1', issueType: 'ICAL' },
      },
    }),
    upsertPluginUserData({ pluginUserData: { id: 'pl1', data: 'one' } }),
    upsertPluginMetadata({ pluginMetadata: { id: 'pl1', isEnabled: true } }),
    upsertMetric({
      metric: { id: c.day(-1), ...DEFAULT_METRIC_FOR_DAY, focusSessions: [25 * MIN] },
    }),
    updateProjectTree({
      tree: [
        folder('f1', [projectNode('pA')]),
        folder('f2'),
        projectNode('pB'),
        projectNode('pC'),
      ],
    }),
    updateTagTree({
      tree: [folder('f3', [tagNode('g1')]), tagNode('g2'), tagNode('g3')],
    }),
  );
  await makeMoreWorld(c);
  await fillArchive(c);
};

const withSubs = (c: PairCtx, id: string): TaskWithSubTasks | undefined => {
  const task = c.s.tasks.entities[id];
  return (
    task && {
      ...task,
      subTasks: task.subTaskIds
        .map((x) => c.s.tasks.entities[x])
        .filter((x): x is Task => !!x),
    }
  );
};
export const archive = async (
  c: PairCtx,
  ids: string[],
  more: Partial<Task> = {},
): Promise<void> => {
  for (const id of ids)
    if (c.s.tasks.entities[id] || c.who === 'a')
      await c.dispatch(
        TaskSharedActions.updateTask({
          task: { id, changes: { isDone: true, ...more } },
        }),
      );
  const now = (await c.track('', 0), c.s);
  const tasks = ids
    .map((id) => withSubs({ ...c, s: now }, id))
    .filter((t): t is TaskWithSubTasks => !!t);
  if (!tasks.length) return;
  await TestBed.inject(ArchiveService).moveTasksToArchiveAndFlushArchiveIfDue(tasks);
  await c.dispatch(TaskSharedActions.moveToArchive({ tasks }));
};

/** Set fields of one task. */
export const set =
  (id: string, changes: (c: PairCtx, t: Task) => Partial<Task>) =>
  (c: PairCtx): Action[] => {
    const t = c.s.tasks.entities[id];
    return t
      ? [TaskSharedActions.updateTask({ task: { id, changes: changes(c, t) } })]
      : [];
  };
export const withTask =
  (id: string, fn: (c: PairCtx, t: TaskWithSubTasks) => Action[]) =>
  (c: PairCtx): Action[] => {
    const t = withSubs(c, id);
    return t ? fn(c, t) : [];
  };
export const plan = (id: string, offset: number): PairAct['run'] =>
  withTask(id, (c, t) => [
    offset
      ? PlannerActions.planTaskForDay({ task: t, day: c.day(offset) })
      : TaskSharedActions.planTasksForToday({
          taskIds: [id],
          today: c.day(0),
          startOfNextDayDiffMs: 0,
        }),
  ]);
export const schedule = (id: string, hour: number, offset: number): PairAct['run'] =>
  withTask(id, (c, t) => [
    TaskSharedActions.scheduleTaskWithTime({
      task: t,
      dueWithTime: c.at(hour, offset),
      remindAt: c.at(hour, offset),
      isMoveToBacklog: false,
    }),
  ]);
const toSection = (id: string, sectionId: string, context = 'pA'): PairAct['run'] =>
  withTask(id, (c) => {
    if (!c.s.section.entities[sectionId]) return [];
    const source = Object.values(c.s.section.entities).find(
      (x) => x?.contextId === context && x.taskIds.includes(id),
    );
    return [
      addTaskToSection({
        sectionId,
        taskId: id,
        afterTaskId: null,
        sourceSectionId: source?.id ?? null,
      }),
    ];
  });
const reorder = (ids: string[], id: string, to: number): string[] => {
  const rest = ids.filter((x) => x !== id);
  return [...rest.slice(0, to), id, ...rest.slice(to)];
};
const editBoard =
  (updates: (b: BoardCfg, c: PairCtx) => Partial<BoardCfg>) =>
  (c: PairCtx): Action[] => {
    // The dialog saves the whole board.
    const board = c.s.boards.boardCfgs.find((b) => b.id === 'b1');
    return board
      ? [updateBoard({ id: 'b1', updates: { ...board, ...updates(board, c) } })]
      : [];
  };
export const walk = (
  nodes: MenuTreeTreeNode[],
  fn: (nodes: MenuTreeTreeNode[], folderId: string) => MenuTreeTreeNode[],
  id = '',
): MenuTreeTreeNode[] =>
  fn(
    nodes.map((n) =>
      n.k === MenuTreeKind.FOLDER ? { ...n, children: walk(n.children, fn, n.id) } : n,
    ),
    id,
  );
/** Dragging in the menu sends the whole tree. */
const drag =
  (id: string, to: string, isFirst = false) =>
  (c: PairCtx): Action[] => {
    let node: MenuTreeTreeNode | undefined;
    let hasTarget = to === '';
    const without = walk(c.s.menuTree.projectTree, (nodes, at) => {
      if (at === to) hasTarget = true;
      node = nodes.find((n) => n.id === id) ?? node;
      return nodes.filter((n) => n.id !== id);
    });
    if (!node || !hasTarget) return [];
    const moved = node;
    return [
      updateProjectTree({
        tree: walk(without, (nodes, at) =>
          at !== to ? nodes : isFirst ? [moved, ...nodes] : [...nodes, moved],
        ),
      }),
    ];
  };
const metric =
  (changes: Partial<Metric>) =>
  (c: PairCtx): Action[] => {
    // The daily summary saves the whole evaluation.
    const id = c.day(0);
    const old = c.s.metric.entities[id] ?? { id, ...DEFAULT_METRIC_FOR_DAY };
    return [upsertMetric({ metric: { ...old, ...changes } as Metric })];
  };
const setting =
  <K extends 'misc' | 'keyboard' | 'schedule' | 'sync'>(
    sectionKey: K,
    changes: (c: PairCtx) => Partial<GlobalConfigState[K]>,
  ) =>
  (c: PairCtx): Action[] => [
    updateGlobalConfigSection({
      sectionKey,
      sectionCfg: { ...c.s.globalConfig[sectionKey], ...changes(c) },
    }),
  ];
export const deleteWholeProject =
  (id: string) =>
  (c: PairCtx): Action[] => {
    const p = c.s.projects.entities[id];
    if (!p) return [];
    const top = [...p.taskIds, ...p.backlogTaskIds];
    return [
      TaskSharedActions.deleteProject({
        projectId: id,
        noteIds: p.noteIds,
        allTaskIds: top.flatMap((x) => [x, ...(c.s.tasks.entities[x]?.subTaskIds ?? [])]),
      }),
    ];
  };
export const editHabit =
  (changes: (c: PairCtx) => Partial<SimpleCounter>) =>
  (c: PairCtx): Action[] =>
    c.s.simpleCounter.entities['h1']
      ? [updateSimpleCounter({ simpleCounter: { id: 'h1', changes: changes(c) } })]
      : [];
const editRepeat =
  (changes: (c: PairCtx, r: TaskRepeatCfg) => Partial<TaskRepeatCfg>) =>
  (c: PairCtx): Action[] => {
    const r = c.s.taskRepeatCfg.entities['r1'];
    return r
      ? [updateTaskRepeatCfg({ taskRepeatCfg: { id: 'r1', changes: changes(c, r) } })]
      : [];
  };
const editNote =
  (changes: (c: PairCtx) => Partial<Note>) =>
  (c: PairCtx): Action[] =>
    c.s.note.entities['n1']
      ? [updateNote({ note: { id: 'n1', changes: changes(c) } })]
      : [];
const editProvider =
  (changes: (c: PairCtx) => Partial<IssueProvider>) =>
  (c: PairCtx): Action[] =>
    c.s.issueProvider.entities['i1']
      ? [
          IssueProviderActions.updateIssueProvider({
            issueProvider: { id: 'i1', changes: changes(c) },
          }),
        ]
      : [];

export const ACTS: Record<string, PairAct> = {
  // ---- a plain task, due today, with a tag, attachments and time
  title: { on: ['t'], run: set('t', (c) => ({ title: `title ${c.who}` })) },
  notes: { on: ['t'], run: set('t', (c, t) => ({ notes: `${t.notes}\n${c.who}` })) },
  estimate: {
    on: ['t'],
    run: set('t', (c) => ({ timeEstimate: c.who === 'a' ? 1 : 2 })),
  },
  tag: {
    on: ['t', 'g2'],
    run: set('t', (c, t) => ({ tagIds: [...t.tagIds, c.who === 'a' ? 'g2' : 'g3'] })),
  },
  untag: {
    on: ['t', 'g1'],
    run: set('t', (_c, t) => ({ tagIds: t.tagIds.filter((x) => x !== 'g1') })),
  },
  done: { on: ['t'], run: set('t', () => ({ isDone: true })) },
  attach: {
    on: ['t'],
    run: withTask('t', (c) => [
      addTaskAttachment({
        taskId: 't',
        taskAttachment: {
          id: `a_${c.who}`,
          type: 'LINK' as DropPasteInputType,
          path: c.who,
          title: c.who,
        },
      }),
    ]),
  },
  attachEdit: {
    on: ['t'],
    run: withTask('t', (c, t) =>
      t.attachments.some((x) => x.id === 'a1')
        ? [
            updateTaskAttachment({
              taskId: 't',
              taskAttachment: { id: 'a1', changes: { title: `edited ${c.who}` } },
            }),
          ]
        : [],
    ),
  },
  attachDelete: {
    on: ['t'],
    run: withTask('t', () => [deleteTaskAttachment({ taskId: 't', id: 'a1' })]),
  },
  track: { on: ['t', 'work'], run: (c) => c.track('t', 10 * MIN) },
  timeLess: {
    on: ['t'],
    run: withTask('t', (c) => [
      removeTimeSpent({ id: 't', date: c.day(0), duration: 2 * MIN }),
    ]),
  },
  timeByHand: {
    on: ['t'],
    run: set('t', (c, t) => ({
      timeSpentOnDay: {
        ...t.timeSpentOnDay,
        [c.day(0)]: c.who === 'a' ? 7 * MIN : 9 * MIN,
      },
    })),
  },
  toProject: {
    on: ['t', 'pB'],
    run: withTask('t', (c, t) =>
      t.projectId === 'pB'
        ? []
        : [TaskSharedActions.moveToOtherProject({ task: t, targetProjectId: 'pB' })],
    ),
  },
  toBacklog: {
    on: ['t'],
    run: withTask('t', (c, t) =>
      c.s.projects.entities[t.projectId]?.taskIds.includes('t')
        ? [
            moveProjectTaskToBacklogList({
              taskId: 't',
              afterTaskId: null,
              workContextId: t.projectId,
            }),
          ]
        : [],
    ),
  },
  orderToday: {
    on: ['t'],
    run: (c) =>
      c.s.tasks.entities['t'] && c.s.tag.entities[TODAY]!.taskIds.includes('t')
        ? [
            moveTaskInTodayList({
              taskId: 't',
              afterTaskId: c.who === 'a' ? null : 'u',
              src: 'UNDONE',
              target: 'UNDONE',
              workContextId: TODAY,
              workContextType: TAG,
            }),
          ]
        : [],
  },
  planLater: { on: ['t'], run: plan('t', 2) },
  timeToday: { on: ['t'], run: schedule('t', 15, 0) },
  section2: { on: ['t', 'c2'], run: toSection('t', 'c2') },
  section3: { on: ['t', 'c3'], run: toSection('t', 'c3') },
  sectionOut: {
    on: ['t', 'c1'],
    run: withTask('t', (c) =>
      c.s.section.entities['c1']?.taskIds.includes('t')
        ? [
            removeTaskFromSection({
              sectionId: 'c1',
              taskId: 't',
              workContextId: 'pA',
              workContextType: PROJECT,
              workContextAfterTaskId: null,
            }),
          ]
        : [],
    ),
  },
  card: {
    on: ['t', 'b1'],
    run: withTask('t', (c) => {
      const cards = c.s.boards.boardCfgs
        .find((b) => b.id === 'b1')
        ?.panels.find((p) => p.id === 'b1a')?.taskIds;
      return cards
        ? [
            updatePanelCfgTaskIds({
              panelId: 'b1a',
              taskIds: reorder(cards, 't', c.who === 'a' ? 1 : 2),
            }),
          ]
        : [];
    }),
  },
  underM: {
    on: ['t', 'm'],
    run: withTask('t', (c, t) =>
      c.s.tasks.entities['m'] && !t.subTaskIds.length && !t.parentId
        ? [
            TaskSharedActions.convertToSubTask({
              taskId: 't',
              targetParentId: 'm',
              afterTaskId: null,
            }),
          ]
        : [],
    ),
  },
  firstSub: {
    on: ['t'],
    run: withTask('t', (c, t) =>
      t.parentId
        ? []
        : [
            addSubTask({
              task: newTask(c, `t_${c.who}`, { projectId: t.projectId }),
              parentId: 't',
              ...(t.subTaskIds.length ? { isIgnoreParentTimes: true } : {}),
            }),
          ],
    ),
  },
  archive: { on: ['t'], run: (c) => archive(c, ['t']) },
  delete: {
    on: ['t'],
    run: withTask('t', (_c, t) => [TaskSharedActions.deleteTask({ task: t })]),
  },

  // ---- a task with a time tomorrow, a reminder and a deadline
  sToday: { on: ['s'], run: plan('s', 0) },
  sTomorrow: { on: ['s'], run: plan('s', 1) },
  sLater: { on: ['s'], run: plan('s', 3) },
  sTimeToday: { on: ['s'], run: schedule('s', 15, 0) },
  sTimeTomorrow: { on: ['s'], run: schedule('s', 16, 1) },
  sUnplan: {
    on: ['s'],
    run: withTask('s', () => [TaskSharedActions.unscheduleTask({ id: 's' })]),
  },
  sDismiss: {
    on: ['s'],
    run: withTask('s', (_c, t) =>
      t.remindAt ? [TaskSharedActions.dismissReminderOnly({ id: 's' })] : [],
    ),
  },
  sDeadline: {
    on: ['s'],
    run: withTask('s', (c) => [
      TaskSharedActions.setDeadline(
        c.who === 'a'
          ? { taskId: 's', deadlineDay: c.day(5) }
          : { taskId: 's', deadlineWithTime: c.at(12, 6), deadlineRemindAt: c.at(11, 6) },
      ),
    ]),
  },
  sNoDeadline: {
    on: ['s'],
    run: withTask('s', () => [TaskSharedActions.removeDeadline({ taskId: 's' })]),
  },
  sDone: {
    on: ['s'],
    run: withTask('s', (_c, t) => [
      TaskSharedActions.updateTask({ task: { id: 's', changes: { isDone: true } } }),
      // Finishing it takes back its reminder.
      ...(t.remindAt ? [TaskSharedActions.dismissReminderOnly({ id: 's' })] : []),
    ]),
  },
  sTitle: { on: ['s'], run: set('s', (c) => ({ title: `title ${c.who}` })) },
  sArchive: { on: ['s'], run: (c) => archive(c, ['s']) },

  // ---- subtasks
  addSub: {
    on: ['m'],
    run: withTask('m', (c, m) => [
      addSubTask({
        task: newTask(c, `m_${c.who}`, { projectId: m.projectId, timeEstimate: 5 * MIN }),
        parentId: 'm',
        isIgnoreParentTimes: true,
      }),
    ]),
  },
  subTitle: { on: ['m', 'm1'], run: set('m1', (c) => ({ title: `title ${c.who}` })) },
  subDone: { on: ['m', 'm1'], run: set('m1', () => ({ isDone: true })) },
  subEstimate: { on: ['m', 'm1'], run: set('m1', () => ({ timeEstimate: 40 * MIN })) },
  subTrack: { on: ['m', 'm1', 'work'], run: (c) => c.track('m1', 10 * MIN) },
  subTrack2: { on: ['m'], run: (c) => c.track('m2', 10 * MIN) },
  subOrder: {
    on: ['m', 'm1'],
    run: withTask('m', (_c, m) =>
      ['m1', 'm2'].every((x) => m.subTaskIds.includes(x))
        ? [
            moveSubTask({
              taskId: 'm1',
              srcTaskId: 'm',
              targetTaskId: 'm',
              afterTaskId: 'm2',
            }),
          ]
        : [],
    ),
  },
  subToE: {
    on: ['m', 'm1', 'e'],
    run: withTask('m1', (c, t) =>
      t.parentId === 'm' && c.s.tasks.entities['e']
        ? [
            moveSubTask({
              taskId: 'm1',
              srcTaskId: 'm',
              targetTaskId: 'e',
              afterTaskId: null,
            }),
          ]
        : [],
    ),
  },
  subToMain: {
    on: ['m', 'm1'],
    run: withTask('m1', (c, t) =>
      t.parentId
        ? [
            TaskSharedActions.convertToMainTask({
              task: t,
              parentTagIds: c.s.tasks.entities[t.parentId]?.tagIds,
              today: c.day(0),
              modified: c.at(12),
            }),
          ]
        : [],
    ),
  },
  subDelete: {
    on: ['m', 'm1'],
    run: withTask('m1', (_c, t) => [
      TaskSharedActions.deleteTask({ task: t, hadSiblings: true }),
    ]),
  },
  eTrack: { on: ['e'], run: (c) => c.track('e', 10 * MIN) },
  eSub: {
    on: ['e'],
    run: withTask('e', (c, e) => [
      addSubTask({
        task: newTask(c, `e_${c.who}`, { projectId: e.projectId }),
        parentId: 'e',
        ...(e.subTaskIds.length ? { isIgnoreParentTimes: true } : {}),
      }),
    ]),
  },
  mTitle: { on: ['m'], run: set('m', (c) => ({ title: `title ${c.who}` })) },
  mToday: { on: ['m'], run: plan('m', 0) },
  mToProject: {
    on: ['m', 'pB'],
    run: withTask('m', (_c, m) =>
      m.projectId === 'pB'
        ? []
        : [TaskSharedActions.moveToOtherProject({ task: m, targetProjectId: 'pB' })],
    ),
  },
  mArchive: { on: ['m'], run: (c) => archive(c, ['m']) },
  mDelete: {
    on: ['m'],
    run: withTask('m', (_c, m) => [TaskSharedActions.deleteTask({ task: m })]),
  },

  // ---- done and archived tasks
  xUndone: { on: ['x'], run: set('x', () => ({ isDone: false })) },
  xArchive: { on: ['x'], run: (c) => archive(c, ['x']) },
  xTitle: { on: ['x'], run: set('x', (c) => ({ title: `title ${c.who}` })) },
  zRestore: {
    on: ['z'],
    run: async (c) => {
      const young = await TestBed.inject(ArchiveDbAdapter).loadArchiveYoung();
      const task = young?.task.entities['z'] as Task | undefined;
      return task ? [TaskSharedActions.restoreTask({ task, subTasks: [] })] : [];
    },
  },
  yRestore: {
    on: ['y'],
    run: async (c) => {
      const young = await TestBed.inject(ArchiveDbAdapter).loadArchiveYoung();
      const task = young?.task.entities['y'] as Task | undefined;
      const sub1 = young?.task.entities['y1'] as Task | undefined;
      return task && sub1
        ? [
            TaskSharedActions.restoreTask({
              task: { ...task, subTasks: [sub1] },
              subTasks: [sub1],
              restoreToToday: { today: c.day(0), startOfNextDayDiffMs: 0 },
            }),
          ]
        : [];
    },
  },
  kRegular: {
    on: ['k'],
    run: (c) =>
      c.s.projects.entities['pA']?.backlogTaskIds.includes('k')
        ? [
            moveProjectTaskToRegularList({
              taskId: 'k',
              afterTaskId: null,
              workContextId: 'pA',
              src: 'BACKLOG',
              target: 'UNDONE',
            }),
          ]
        : [],
  },
  kTitle: { on: ['k'], run: set('k', (c) => ({ title: `title ${c.who}` })) },
  kToday: { on: ['k'], run: plan('k', 0) },

  // ---- projects and tags
  pTitle: {
    on: ['pA'],
    run: (c) =>
      c.s.projects.entities['pA']
        ? [updateProject({ project: { id: 'pA', changes: { title: `title ${c.who}` } } })]
        : [],
  },
  pTheme: {
    on: ['pA'],
    run: (c) => {
      const p = c.s.projects.entities['pA'];
      // The dialog sends the whole theme.
      return p
        ? [
            updateProject({
              project: {
                id: 'pA',
                changes: {
                  theme:
                    c.who === 'a'
                      ? { ...p.theme, primary: '#111111' }
                      : { ...p.theme, isAutoContrast: false },
                },
              },
            }),
          ]
        : [];
    },
  },
  pExport: {
    on: ['pA'],
    run: (c) => {
      const p = c.s.projects.entities['pA'];
      return p
        ? [
            updateProjectAdvancedCfg({
              projectId: 'pA',
              sectionKey: 'worklogExportSettings',
              data: {
                ...p.advancedCfg.worklogExportSettings,
                ...(c.who === 'a'
                  ? { separateTasksBy: '; ' }
                  : { roundWorkTimeTo: 'HOUR' }),
              },
            }),
          ]
        : [];
    },
  },
  pArchive: {
    on: ['pA'],
    run: (c) => (c.s.projects.entities['pA'] ? [archiveProject({ id: 'pA' })] : []),
  },
  pDone: {
    on: ['pA'],
    run: (c) =>
      c.s.projects.entities['pA']
        ? [completeProject({ id: 'pA', doneOn: c.at(12) })]
        : [],
  },
  pDelete: {
    on: [
      'pA',
      't',
      'm',
      'n1',
      'c1',
      'f1',
      'k',
      'r1',
      'i1',
      'a',
      's',
      'd',
      'q',
      'w',
      'y',
      'l',
      'rA',
      'rO',
      'r2',
      'work',
    ],
    run: deleteWholeProject('pA'),
  },
  pBDelete: { on: ['pB', 'f1', 'z'], run: deleteWholeProject('pB') },
  pAdd: {
    on: ['pA', 'f1'],
    run: (c) => [
      addProject({
        project: { ...DEFAULT_PROJECT, id: `p_${c.who}`, title: `p_${c.who}` },
      }),
    ],
  },
  pTask: {
    on: ['pA'],
    run: (c) =>
      c.s.projects.entities['pA']
        ? [add(newTask(c, `t_${c.who}`, { title: `new ${c.who}` }))]
        : [],
  },
  gTitle: {
    on: ['g1'],
    run: (c) =>
      c.s.tag.entities['g1']
        ? [updateTag({ tag: { id: 'g1', changes: { title: `title ${c.who}` } } })]
        : [],
  },
  gColor: {
    on: ['g1'],
    run: (c) => {
      const g = c.s.tag.entities['g1'];
      return g
        ? [
            updateTag({
              tag: {
                id: 'g1',
                changes: {
                  color: '#222222',
                  theme: { ...g.theme, primary: c.who === 'a' ? '#111111' : '#333333' },
                },
              },
            }),
          ]
        : [];
    },
  },
  gDelete: {
    on: ['g1', 't', 'r1', 'x', 'z', 'f3'],
    run: (c) => (c.s.tag.entities['g1'] ? [deleteTag({ id: 'g1' })] : []),
  },
  gDelete2: {
    on: ['g2', 'f3'],
    run: (c) => (c.s.tag.entities['g2'] ? [deleteTag({ id: 'g2' })] : []),
  },
  gToX: { on: ['x', 'g2'], run: set('x', (_c, t) => ({ tagIds: [...t.tagIds, 'g2'] })) },

  // ---- sections
  cAdd: {
    on: ['c1'],
    run: (c) =>
      c.s.projects.entities['pA']
        ? [
            addSection({
              section: {
                id: `c_${c.who}`,
                contextId: 'pA',
                contextType: PROJECT,
                title: c.who,
                taskIds: [],
              },
            }),
          ]
        : [],
  },
  cTitle: {
    on: ['c1'],
    run: (c) =>
      c.s.section.entities['c1']
        ? [updateSection({ section: { id: 'c1', changes: { title: `title ${c.who}` } } })]
        : [],
  },
  cFold: {
    on: ['c1'],
    run: (c) =>
      c.s.section.entities['c1']
        ? [updateSection({ section: { id: 'c1', changes: { isExpanded: false } } })]
        : [],
  },
  cDelete: {
    on: ['c1'],
    run: (c) => (c.s.section.entities['c1'] ? [deleteSection({ id: 'c1' })] : []),
  },
  cDelete2: {
    on: ['c2'],
    run: (c) => (c.s.section.entities['c2'] ? [deleteSection({ id: 'c2' })] : []),
  },
  cOrder: {
    on: ['c1', 'c2'],
    run: (c) => {
      const ids = c.s.section.ids.filter(
        (id) => c.s.section.entities[id]?.contextId === 'pA',
      );
      const first = c.who === 'a' ? 'c2' : 'c3';
      return ids.includes(first)
        ? [updateSectionOrder({ contextId: 'pA', ids: reorder(ids, first, 0) })]
        : [];
    },
  },
  cTaskV: { on: ['c1', 'c2'], run: toSection('v', 'c2') },
  cToday: { on: ['cT', 't'], run: toSection('t', 'cT', TODAY) },
  cTodayDelete: {
    on: ['cT'],
    run: (c) => (c.s.section.entities['cT'] ? [deleteSection({ id: 'cT' })] : []),
  },

  // ---- notes
  nText: { on: ['n1'], run: editNote((c) => ({ content: `text ${c.who}` })) },
  nPin: { on: ['n1'], run: editNote(() => ({ isPinnedToToday: true })) },
  nDelete: {
    on: ['n1'],
    run: (c) => {
      const n = c.s.note.entities['n1'];
      return n
        ? [
            deleteNote({
              id: 'n1',
              projectId: n.projectId,
              isPinnedToToday: n.isPinnedToToday,
              note: n,
            }),
          ]
        : [];
    },
  },
  nMove: {
    on: ['n1', 'pB'],
    run: (c) => {
      const note = c.s.note.entities['n1'];
      return note && note.projectId !== 'pB'
        ? [moveNoteToOtherProject({ note, targetProjectId: 'pB' })]
        : [];
    },
  },
  nOrder: {
    on: ['n1'],
    run: (c) => {
      const ids = c.s.projects.entities['pA']?.noteIds ?? [];
      return ids.includes('n1')
        ? [
            updateNoteOrder({
              ids: reorder(ids, 'n1', c.who === 'a' ? 0 : ids.length),
              activeContextType: PROJECT,
              activeContextId: 'pA',
            }),
          ]
        : [];
    },
  },
  nOrderToday: {
    on: ['n1'],
    run: (c) => [
      updateNoteOrder({
        ids: [...c.s.note.todayOrder].reverse(),
        activeContextType: TAG,
        activeContextId: TODAY,
      }),
    ],
  },
  nAdd: {
    on: ['n1'],
    run: (c) => [
      addNote({
        note: {
          id: `n_${c.who}`,
          projectId: 'pA',
          isPinnedToToday: true,
          content: c.who,
          created: c.at(12),
          modified: c.at(12),
        },
      }),
    ],
  },

  // ---- habits
  hTitle: { on: ['h1'], run: editHabit((c) => ({ title: `title ${c.who}` })) },
  hGoal: {
    on: ['h1'],
    run: editHabit((c) => ({
      streakMinValue: c.who === 'a' ? 3 : 4,
      isTrackStreaks: true,
    })),
  },
  hCount: {
    on: ['h1'],
    run: (c) => {
      const h = c.s.simpleCounter.entities['h1'];
      if (!h) return [];
      return [
        increaseSimpleCounterCounterToday({ id: 'h1', increaseBy: 1, today: c.day(0) }),
        // SimpleCounterService sends the new value, and how much was counted.
        setSimpleCounterCounterToday({
          id: 'h1',
          newVal: (h.countOnDay[c.day(0)] ?? 0) + 1,
          today: c.day(0),
          increaseBy: 1,
        }),
      ];
    },
  },
  hSet: {
    on: ['h1'],
    run: (c) =>
      c.s.simpleCounter.entities['h1']
        ? [
            setSimpleCounterCounterForDate({
              id: 'h1',
              date: c.day(-1),
              newVal: c.who === 'a' ? 5 : 6,
            }),
          ]
        : [],
  },
  hDelete: {
    on: ['h1'],
    run: (c) => {
      const simpleCounter = c.s.simpleCounter.entities['h1'];
      return simpleCounter ? [deleteSimpleCounter({ id: 'h1', simpleCounter })] : [];
    },
  },
  hOrder: {
    on: ['h1'],
    run: (c) => [
      updateSimpleCounterOrder({
        ids: reorder(c.s.simpleCounter.ids, 'h1', c.who === 'a' ? 1 : 9),
      }),
    ],
  },

  // ---- a repeating task
  rTitle: { on: ['r1'], run: editRepeat((c) => ({ title: `title ${c.who}` })) },
  rTime: {
    on: ['r1'],
    run: editRepeat((c) => ({
      startTime: c.who === 'a' ? '09:00' : '10:00',
      remindAt: 'AtStart' as never,
    })),
  },
  rCycle: {
    on: ['r1'],
    run: editRepeat(() => ({
      quickSetting: 'WEEKLY_CURRENT_WEEKDAY' as never,
      repeatCycle: 'WEEKLY',
      monday: true,
      tuesday: false,
    })),
  },
  rPause: { on: ['r1'], run: editRepeat(() => ({ isPaused: true })) },
  rTag: {
    on: ['r1', 'g2'],
    run: editRepeat((_c, r) => ({ tagIds: [...(r.tagIds ?? []), 'g2'] })),
  },
  rSkip: {
    on: ['r1'],
    // The service writes the whole list of dates.
    run: editRepeat((c, r) => ({
      deletedInstanceDates: [
        ...(r.deletedInstanceDates ?? []),
        c.day(c.who === 'a' ? 1 : 2),
      ],
    })),
  },
  rDelete: {
    on: ['r1'],
    run: (c) =>
      c.s.taskRepeatCfg.entities['r1']
        ? [TaskSharedActions.deleteTaskRepeatCfg({ taskRepeatCfgId: 'r1' })]
        : [],
  },
  rTaskDone: { on: ['r1'], run: set('r', () => ({ isDone: true })) },

  // ---- boards
  bTitle: { on: ['b1'], run: editBoard((_b, c) => ({ title: `title ${c.who}` })) },
  bCols: { on: ['b1'], run: editBoard(() => ({ cols: 3 })) },
  bPanelTitle: {
    on: ['b1'],
    run: editBoard((b, c) => ({
      panels: b.panels.map((p) =>
        p.id === 'b1a' ? { ...p, title: `title ${c.who}` } : p,
      ),
    })),
  },
  bPanelTags: {
    on: ['b1', 'g2'],
    run: editBoard((b) => ({
      panels: b.panels.map((p) =>
        p.id === 'b1a' ? { ...p, includedTagIds: ['g2'] } : p,
      ),
    })),
  },
  bPanelAdd: {
    on: ['b1'],
    run: editBoard((b, c) => ({ panels: [...b.panels, panel(`b1_${c.who}`)] })),
  },
  bPanelDelete: {
    on: ['b1'],
    run: editBoard((b) => ({ panels: b.panels.filter((p) => p.id !== 'b1a') })),
  },
  bPanelOrder: {
    on: ['b1'],
    run: editBoard((b) => ({ panels: [...b.panels].reverse() })),
  },
  bDelete: {
    on: ['b1'],
    run: (c) =>
      c.s.boards.boardCfgs.some((b) => b.id === 'b1') ? [removeBoard({ id: 'b1' })] : [],
  },
  bAdd: {
    on: ['b1'],
    run: (c) => [
      addBoard({
        board: {
          id: `b_${c.who}`,
          title: c.who,
          cols: 1,
          panels: [panel(`b_${c.who}1`)],
        },
      }),
    ],
  },
  bOrder: {
    on: ['b1'],
    run: (c) => [
      sortBoards({
        ids: reorder(
          c.s.boards.boardCfgs.map((b) => b.id),
          'b1',
          c.who === 'a' ? 0 : 1,
        ),
      }),
    ],
  },
  bCard2: {
    on: ['b1'],
    run: (c) => {
      const cards = c.s.boards.boardCfgs
        .find((b) => b.id === 'b1')
        ?.panels.find((p) => p.id === 'b1a')?.taskIds;
      return cards
        ? [updatePanelCfgTaskIds({ panelId: 'b1a', taskIds: [...cards, 'e'] })]
        : [];
    },
  },

  // ---- the menu
  fIn: { on: ['f1'], run: drag('pB', 'f1') },
  fOut: { on: ['f1'], run: drag('pA', '') },
  fOut2: { on: ['f1'], run: drag('pA', 'f2') },
  fNest: { on: ['f1'], run: drag('f2', 'f1') },
  fNestBack: { on: ['f1'], run: drag('f1', 'f2') },
  fFirst: { on: ['f1'], run: drag('pC', '', true) },
  fNew: {
    on: ['f1'],
    run: (c) => [
      updateProjectTree({
        tree: [
          ...walk(c.s.menuTree.projectTree, (nodes) =>
            nodes.filter((n) => n.id !== 'pC'),
          ),
          folder(`f_${c.who}`, [projectNode('pC')]),
        ],
      }),
    ],
  },
  fFold: {
    on: ['f1'],
    run: (c) => [
      updateProjectTree({
        tree: walk(c.s.menuTree.projectTree, (nodes) =>
          nodes.map((n) => (n.id === 'f1' ? { ...n, isExpanded: false } : n)),
        ),
      }),
    ],
  },
  fTitle: {
    on: ['f1'],
    run: (c) => [
      updateFolder({
        folderId: 'f1',
        name: `title ${c.who}`,
        treeType: MenuTreeKind.PROJECT,
      }),
    ],
  },
  fDelete: {
    on: ['f1'],
    run: () => [deleteFolder({ folderId: 'f1', treeType: MenuTreeKind.PROJECT })],
  },

  // ---- settings
  oMisc: {
    on: ['misc'],
    run: setting('misc', (c) => ({ customTheme: `theme ${c.who}` })),
  },
  oMisc2: { on: ['misc'], run: setting('misc', () => ({ isMinimizeToTray: true })) },
  oKeys: {
    on: ['misc'],
    run: setting('keyboard', (c) => ({ addNewTask: `Ctrl+${c.who}` })),
  },
  oKeys2: { on: ['misc'], run: setting('keyboard', () => ({ addNewNote: 'Ctrl+9' })) },
  oSync: {
    on: ['misc'],
    run: setting('sync', (c) => ({
      isEnabled: true,
      syncInterval: c.who === 'a' ? 5 * MIN : 10 * MIN,
      isCompressionEnabled: true,
    })),
  },

  // ---- the day's evaluation
  eNotes: { on: ['metric'], run: (c) => metric({ notes: `day ${c.who}` })(c) },
  eImpact: {
    on: ['metric'],
    run: (c) => metric({ impactOfWork: c.who === 'a' ? 3 : 4 })(c),
  },
  eEnergy: { on: ['metric'], run: metric({ energyCheckin: 2 }) },
  eReflect: {
    on: ['metric'],
    run: (c) => metric({ reflections: [{ text: `it was ${c.who}`, created: 1 }] })(c),
  },
  eFocus: {
    on: ['metric'],
    run: (c) => [logFocusSession({ day: c.day(0), duration: 25 * MIN })],
  },
  eFocus2: {
    on: ['metric'],
    run: (c) => [
      logFocusSession({ day: c.day(0), duration: c.who === 'a' ? 10 * MIN : 20 * MIN }),
    ],
  },

  // ---- calendars and issue providers
  iUrl: {
    on: ['i1'],
    run: editProvider((c) => ({ icalUrl: `https://example.com/${c.who}` }) as never),
  },
  iOff: { on: ['i1'], run: editProvider(() => ({ isEnabled: false })) },
  iTags: { on: ['i1', 'g2'], run: editProvider(() => ({ defaultTagIds: ['g2'] })) },
  iDelete: {
    on: ['i1', 't'],
    run: (c) =>
      c.s.issueProvider.entities['i1']
        ? [
            TaskSharedActions.deleteIssueProvider({
              issueProviderId: 'i1',
              taskIdsToUnlink: Object.values(c.s.tasks.entities)
                .filter((t) => t?.issueProviderId === 'i1')
                .map((t) => t!.id),
            }),
          ]
        : [],
  },
  iAdd: {
    on: ['i1'],
    run: (c) => [
      IssueProviderActions.addIssueProvider({ issueProvider: provider(`i_${c.who}`) }),
    ],
  },
  iOrder: {
    on: ['i1'],
    run: (c) => [
      IssueProviderActions.sortIssueProvidersFirst({
        ids: [...c.s.issueProvider.ids].reverse(),
      }),
    ],
  },
  iTask: {
    on: ['i1'],
    run: set('v', (c) => ({ title: `title ${c.who}`, issueWasUpdated: true })),
  },
  iTaskDelete: {
    on: ['i1'],
    run: withTask('v', (_c, t) => [TaskSharedActions.deleteTask({ task: t })]),
  },

  // ---- plugins
  dWrite: {
    on: ['pl1'],
    run: (c) => [upsertPluginUserData({ pluginUserData: { id: 'pl1', data: c.who } })],
  },
  dOther: {
    on: ['pl1'],
    run: (c) => [
      upsertPluginUserData({ pluginUserData: { id: `pl_${c.who}`, data: c.who } }),
    ],
  },
  dOff: {
    on: ['pl1'],
    run: () => [
      upsertPluginMetadata({ pluginMetadata: { id: 'pl1', isEnabled: false } }),
    ],
  },
};
