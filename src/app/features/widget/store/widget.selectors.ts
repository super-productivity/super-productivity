import { createSelector } from '@ngrx/store';
import { Dictionary } from '@ngrx/entity';
import { deepEqual } from '@sp/sync-core';
import { selectTodayTaskIds } from '../../work-context/store/work-context.selectors';
import {
  selectAllTasks,
  selectCurrentTaskId,
  selectLaterTodayStructure,
  selectOverdueTaskIds,
  selectTaskEntities,
  SnapshotStructureEntry,
} from '../../tasks/store/task.selectors';
import {
  selectProjectFeatureState,
  selectUnarchivedVisibleProjects,
} from '../../project/store/project.selectors';
import { INBOX_PROJECT } from '../../project/project.const';
import {
  selectStartOfNextDayDiffMs,
  selectTodayStr,
} from '../../../root-store/app-state/app-state.selectors';
import {
  WidgetCurrentTask,
  WidgetData,
  WidgetDay,
  WidgetProject,
  WidgetTask,
} from '../widget-data.model';
import { Task } from '../../tasks/task.model';
import { sortDoneTasksByDoneDate } from '../../work-context/work-context.util';
import {
  getEndOfTodayTime,
  isInLaterTodayWindow,
} from '../../tasks/util/later-today-window';
import { selectSectionsByContextIdMap } from '../../section/store/section.selectors';
import { groupTasksBySection } from '../../section/section.util';
import { Section } from '../../section/section.model';
import { TODAY_TAG } from '../../tag/tag.const';
import { getDeviceLabel } from '../../tracking-presence/get-device-label.util';
import {
  PRESENCE_STALE_AFTER_MS,
  RemoteSessionView,
} from '../../tracking-presence/tracking-presence.model';
import { getRepeatableTaskId } from '../../task-repeat-cfg/get-repeatable-task-id.util';
import { selectWidgetNextDayPlans } from './widget-next-days.selectors';
import { selectAllTagsWithoutMyDay } from '../../tag/store/tag.reducer';

/**
 * The instant the logical day `dayStr` stops being "today": local midnight after it,
 * plus the user's start-of-next-day offset. This is the whole of what native needs to
 * judge staleness (`now >= validUntil`), so the app's day rules never get mirrored
 * into Kotlin/Swift — see WidgetData.validUntil.
 *
 * Pure in its arguments — deliberately no Date.now(), so the day boundary stays
 * deterministic (only the task order below reads the clock). `new Date(y, m, d)`
 * normalizes month/year overflow and lands on LOCAL midnight, which keeps the
 * boundary right across DST where a naive +24h would drift by an hour.
 */
export const getWidgetValidUntil = (
  dayStr: string,
  startOfNextDayDiffMs: number,
): number => {
  const [year, month, day] = dayStr.split('-').map(Number);
  return new Date(year, month - 1, day + 1).getTime() + startOfNextDayDiffMs;
};

/**
 * The local device's own current task, in widget-blob shape, or null when nothing
 * is being tracked locally. Exported and pure so the local half of the
 * `currentTask` contract is unit-testable without a store.
 */
export const buildLocalCurrentTask = (
  currentTaskId: string | null,
  taskEntities: Dictionary<Task>,
): WidgetCurrentTask | null => {
  if (!currentTaskId) {
    return null;
  }
  const task = taskEntities[currentTaskId];
  if (!task) {
    return null;
  }
  const currentTask: WidgetCurrentTask = {
    id: task.id,
    title: task.title,
    deviceLabel: getDeviceLabel(),
    isLocal: true,
  };
  if (task.projectId) {
    currentTask.projectId = task.projectId;
  }
  return currentTask;
};

/**
 * Fallback for when nothing is tracked locally: the last-known remote
 * tracking-presence session (SuperSync only), resolved against known task
 * entities. `view` is read from TrackingPresenceService — a service signal, not
 * store state — so this is called from WidgetDataService rather than composed
 * into the createSelector below. Degrades to null (never a title-less stub) when
 * the remote task isn't known locally, is stale, or nothing is tracking.
 */
export const resolveRemoteCurrentTask = (
  view: RemoteSessionView | null,
  taskEntities: Dictionary<Task>,
): WidgetCurrentTask | null => {
  if (!view || view.isStale || view.session.payload.state !== 'tracking') {
    return null;
  }
  const remoteTaskId = view.session.payload.taskId;
  const task = remoteTaskId ? taskEntities[remoteTaskId] : undefined;
  if (!task) {
    return null;
  }
  const currentTask: WidgetCurrentTask = {
    id: task.id,
    title: task.title,
    deviceLabel: view.session.payload.deviceLabel,
    isLocal: false,
    expiresAt: view.session.receivedAt + PRESENCE_STALE_AFTER_MS,
  };
  if (task.projectId) {
    currentTask.projectId = task.projectId;
  }
  return currentTask;
};

/**
 * Today's tasks in the order the Today screen shows them (#11109): the main list
 * (unsectioned tasks, then each Today section), then the "Later Today" panel's
 * entries in the panel's order (by start time), then the done ones newest-first
 * like the Done list. Membership stays today's task ids; only the order follows
 * the screen. Reusing the panel's selector and the work view's section grouping
 * keeps the two from drifting apart. Not mirrored: the per-device customizer
 * sort/group (localStorage, not store state) and collapsed sections — the widget
 * cannot collapse, so their tasks stay listed.
 *
 * Like the main list, only a task's OWN upcoming start moves it to the later
 * block. A parent the panel lists for a scheduled subtask shows in both lists on
 * screen; the widget has one row per task and keeps its manual main-list place.
 *
 * shortcut: the order is a snapshot. Memoization freezes `now` until an input
 * changes, and nothing pushes while the app is in the background, so an
 * appointment whose start passes stays in the later block (still in time order)
 * until a selector input changes — a push alone (pause, sync end) re-sends the
 * memoized order. Following the clock needs start times in the blob and native
 * ordering.
 */
const orderTodayTasksLikeTodayScreen = (
  todayTaskIds: string[],
  taskEntities: Dictionary<Task>,
  screen: {
    laterTodayStructure: readonly SnapshotStructureEntry[];
    todaySections: readonly Section[];
    endOfTodayTime: number;
  },
): Task[] => {
  const now = Date.now();
  const laterTodayRank = new Map(
    screen.laterTodayStructure.map((entry, i) => [entry.id, i]),
  );
  const mainList: Task[] = [];
  const laterToday: Task[] = [];
  const done: Task[] = [];
  for (const task of todayTaskIds.map((id) => taskEntities[id])) {
    if (!task) {
      continue;
    }
    if (task.isDone) {
      done.push(task);
    } else if (
      laterTodayRank.has(task.id) &&
      isInLaterTodayWindow(task.dueWithTime, now, screen.endOfTodayTime)
    ) {
      laterToday.push(task);
    } else {
      mainList.push(task);
    }
  }
  laterToday.sort(
    (a, b) => (laterTodayRank.get(a.id) ?? 0) - (laterTodayRank.get(b.id) ?? 0),
  );
  const { dict, noSection } = groupTasksBySection(mainList, screen.todaySections);
  return [
    ...noSection,
    ...screen.todaySections.flatMap((section) => dict[section.id]),
    ...laterToday,
    ...sortDoneTasksByDoneDate(done),
  ];
};

/** Rows a widget can show for a project or a next day; the native list's MAX_TASKS. */
const MAX_WIDGET_PROJECT_TASKS = 20;

/**
 * Done tasks per project kept for the native tap grace (see selectWidgetData).
 * Covers several checkbox taps within the five seconds; more would only be
 * filtered out natively on every push.
 */
const MAX_WIDGET_PROJECT_DONE_TASKS = 5;

/**
 * A project's or tag's widget list: up to 20 open tasks in stored order, plus
 * the few most recently done in their place (see selectWidgetData).
 */
const toWidgetListTasks = (
  tasks: readonly Task[],
  toWidgetTask: (task: Task) => WidgetTask,
): WidgetTask[] => {
  const listed: Task[] = [];
  const done: Task[] = [];
  let openCount = 0;
  for (const task of tasks) {
    if (task.isDone) {
      done.push(task);
      listed.push(task);
    } else if (openCount < MAX_WIDGET_PROJECT_TASKS) {
      openCount++;
      listed.push(task);
    }
  }
  const recentlyDone = new Set(
    sortDoneTasksByDoneDate(done).slice(0, MAX_WIDGET_PROJECT_DONE_TASKS),
  );
  return listed
    .filter((task) => !task.isDone || recentlyDone.has(task))
    .map(toWidgetTask);
};

const toTasks = (taskIds: readonly string[], taskEntities: Dictionary<Task>): Task[] =>
  taskIds.flatMap((id) => {
    const task = taskEntities[id];
    return task ? [task] : [];
  });

// Tracking replaces a task (and possibly its parent) every second. Ignore only
// the counters, so even an off-list remote current task's title still refreshes.
const isTimeSpentTick = (task: Task, old: Task): boolean => {
  if (task.timeSpent === old.timeSpent) return false;
  const counters = { timeSpent: 0, timeSpentOnDay: null };
  return deepEqual({ ...task, ...counters }, { ...old, ...counters });
};

const createWidgetTaskSnapshot = (): ((
  tasks: Task[],
  entities: Dictionary<Task>,
) => Dictionary<Task>) => {
  let previous: Task[] = [];
  let snapshot: Dictionary<Task>;
  let lastTime = 0;
  return (tasks, entities) => {
    const now = Date.now();
    if (
      !snapshot ||
      tasks.length !== previous.length ||
      tasks.some((task, i) => {
        // The Today order also depends on appointments crossing their start time.
        if (task.dueWithTime) {
          const wasUpcoming = task.dueWithTime >= lastTime;
          const isUpcoming = task.dueWithTime >= now;
          if (wasUpcoming !== isUpcoming) return true;
        }
        const old = previous[i];
        return task !== old && !isTimeSpentTick(task, old);
      })
    ) {
      snapshot = entities;
    }
    previous = tasks;
    lastTime = now;
    return snapshot;
  };
};

export const selectWidgetTaskEntities = createSelector(
  selectAllTasks,
  selectTaskEntities,
  createWidgetTaskSnapshot(),
);

const selectWidgetOverdueTasks = createSelector(
  selectOverdueTaskIds,
  selectWidgetTaskEntities,
  toTasks,
);

/** When a task became due, for listing overdue tasks oldest first. */
const getDueSortKey = (task: Task): number => {
  if (task.dueWithTime) {
    return task.dueWithTime;
  }
  if (!task.dueDay) {
    return 0;
  }
  // Local midnight without dateStrToUtcDate: that one reports a calendar-invalid
  // dueDay (2024-02-30 passes selectOverdueTasks' lexical check) as an error on
  // every recompute of this frequently recomputed selector; the Date constructor
  // rolls it over to a real day instead.
  const [year, month, day] = task.dueDay.split('-').map(Number);
  return new Date(year, month - 1, day).getTime() || 0;
};

/**
 * Projects today's tasks, plus the tasks of every project (#9518) and tag a
 * widget can be pointed at and the overdue tasks (#12368), into the exact `widget_data` blob shape, so downstream
 * consumers get referential stability from the selector memoization and cheap
 * change detection via JSON comparison in WidgetDataService.
 *
 * A project list holds up to 20 open tasks in the project's own order (list, then
 * backlog), plus its few most recently done tasks in their place. Native shows a
 * done task only for five seconds after the widget's own checkbox tap on it, by
 * local tap time (WidgetData.PROJECT_DONE_TASK_GRACE_MS). Such a task is among the
 * newest done, so keeping those lets the row stay checked through the push that
 * applies the tap. Done tasks never count against the 20 open rows.
 */
export const selectWidgetData = createSelector(
  selectTodayTaskIds,
  selectWidgetTaskEntities,
  selectProjectFeatureState,
  selectUnarchivedVisibleProjects,
  selectTodayStr,
  selectStartOfNextDayDiffMs,
  selectCurrentTaskId,
  selectLaterTodayStructure,
  selectSectionsByContextIdMap,
  selectWidgetNextDayPlans,
  selectAllTagsWithoutMyDay,
  selectWidgetOverdueTasks,
  (
    todayTaskIds,
    taskEntities,
    projectState,
    visibleProjects,
    dayStr,
    startOfNextDayDiffMs,
    currentTaskId,
    laterTodayStructure,
    sectionsByContextId,
    nextDayPlans,
    tags,
    overdueTasks,
  ): WidgetData => {
    const tasks: WidgetTask[] = [];
    const projectColors: { [projectId: string]: string } = {};
    const withProject = (
      widgetTask: WidgetTask,
      projectId?: string | null,
    ): WidgetTask => {
      if (projectId) {
        widgetTask.projectId = projectId;
        const color = projectState.entities[projectId]?.theme?.primary;
        if (color) {
          projectColors[projectId] = color;
        }
      }
      return widgetTask;
    };
    const toWidgetTask = (task: Task): WidgetTask =>
      withProject(
        { id: task.id, title: task.title, isDone: task.isDone },
        task.projectId,
      );

    for (const task of orderTodayTasksLikeTodayScreen(todayTaskIds, taskEntities, {
      laterTodayStructure,
      todaySections: sectionsByContextId.get(TODAY_TAG.id) ?? [],
      endOfTodayTime: getEndOfTodayTime(dayStr, startOfNextDayDiffMs),
    })) {
      tasks.push(toWidgetTask(task));
    }

    const inbox = projectState.entities[INBOX_PROJECT.id];
    const selectableProjects =
      inbox && !inbox.isArchived && !inbox.isHiddenFromMenu
        ? [inbox, ...visibleProjects]
        : visibleProjects;
    const projects: WidgetProject[] = selectableProjects.map((project) => ({
      id: project.id,
      title: project.title,
      tasks: toWidgetListTasks(
        toTasks(
          [...(project.taskIds || []), ...(project.backlogTaskIds || [])],
          taskEntities,
        ),
        toWidgetTask,
      ),
    }));
    const widgetTags: WidgetProject[] = tags.map((tag) => ({
      id: tag.id,
      title: tag.title,
      tasks: toWidgetListTasks(toTasks(tag.taskIds, taskEntities), toWidgetTask),
    }));
    // The app's own overdue rule (logical day incl. start-of-next-day offset);
    // the sort is stable, so equal due keys keep the selector's order.
    const overdue = toWidgetListTasks(
      [...overdueTasks].sort((a, b) => getDueSortKey(a) - getDueSortKey(b)),
      toWidgetTask,
    );

    const nextDays: WidgetDay[] = nextDayPlans.map((plan) => {
      const dayTasks = plan.taskIds.flatMap((id) => {
        const task = taskEntities[id];
        return task ? [task] : [];
      });
      // The planner's rule (#8220): a config whose task is already due that day is
      // not listed again; its lastTaskCreationDay can lag behind the task (#7923).
      const coveredRepeatCfgIds = new Set(dayTasks.map((task) => task.repeatCfgId));
      return {
        dayStr: plan.dayStr,
        validUntil: getWidgetValidUntil(plan.dayStr, startOfNextDayDiffMs),
        tasks: [
          ...dayTasks.filter((task) => !task.isDone).map(toWidgetTask),
          ...plan.repeatCfgs
            .filter((cfg) => !coveredRepeatCfgIds.has(cfg.id))
            .map((cfg) =>
              withProject(
                {
                  id: getRepeatableTaskId(cfg.id, plan.dayStr),
                  title: cfg.title as string,
                  isDone: false,
                  isPending: true,
                },
                cfg.projectId,
              ),
            ),
          // As on Today, open tasks (including upcoming repeats) get the first rows.
          ...sortDoneTasksByDoneDate(dayTasks.filter((task) => task.isDone)).map(
            toWidgetTask,
          ),
        ].slice(0, MAX_WIDGET_PROJECT_TASKS),
      };
    });

    return {
      v: 1,
      dayStr,
      validUntil: getWidgetValidUntil(dayStr, startOfNextDayDiffMs),
      tasks,
      projectColors,
      currentTask: buildLocalCurrentTask(currentTaskId, taskEntities),
      projects,
      nextDays,
      tags: widgetTags,
      overdue,
    };
  },
);
