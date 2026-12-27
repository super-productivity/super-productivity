/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { ProviderToken } from '@angular/core';
import { Action } from '@ngrx/store';
import { ArchiveDbAdapter } from '../../../../core/persistence/archive-db-adapter.service';
import { ArchiveService } from '../../../../features/archive/archive.service';
import { addNote, updateNote } from '../../../../features/note/store/note.actions';
import { Note } from '../../../../features/note/note.model';
import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { DEFAULT_PROJECT } from '../../../../features/project/project.const';
import { addProject } from '../../../../features/project/store/project.actions';
import { EMPTY_SIMPLE_COUNTER } from '../../../../features/simple-counter/simple-counter.const';
import {
  SimpleCounter,
  SimpleCounterType,
} from '../../../../features/simple-counter/simple-counter.model';
import {
  addSimpleCounter,
  increaseSimpleCounterCounterToday,
  setSimpleCounterCounterToday,
} from '../../../../features/simple-counter/store/simple-counter.actions';
import { addTag, updateTag } from '../../../../features/tag/store/tag.actions';
import { DEFAULT_TAG } from '../../../../features/tag/tag.const';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../../../features/task-repeat-cfg/task-repeat-cfg.model';
import { updateTaskRepeatCfg } from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.actions';
import { addTaskRepeatCfgToTask } from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.actions';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { addSubTask } from '../../../../features/tasks/store/task.actions';
import { sumSubTaskTimeLeft } from '../../../../features/tasks/util/sum-sub-task-time-left';
import { TaskTimeSyncService } from '../../../../features/tasks/task-time-sync.service';
import {
  syncTimeTracking,
  TimeTrackingActions,
} from '../../../../features/time-tracking/store/time-tracking.actions';
import { TimeTrackingState } from '../../../../features/time-tracking/time-tracking.model';
import {
  computeOrderedTaskIdsForToday,
  selectTodayTagRepair,
} from '../../../../features/work-context/store/work-context.selectors';
import { moveTaskInTodayList } from '../../../../features/work-context/store/work-context-meta.actions';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import { AppStateActions } from '../../../../root-store/app-state/app-state.actions';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../../../../util/get-db-date-str';
import type { AppStateSnapshot } from '../../../backup/state-snapshot.service';
import {
  Act,
  AVOIDED,
  HABITS,
  NOTES,
  PROJECTS,
  REPEATS,
  START_TASKS,
  TAGS,
} from './days-script';
import { ARCHIVED } from './days-jobs';

/**
 * Does what a scripted day says, in the simulation and in the running app
 * (`src/app/field-sync/bench/`), and compares what is to be seen afterwards.
 */
const DAY_MS = 86_400_000;
const TODAY = 'TODAY';

// --------------------------------------------------------------- running an act

interface Root {
  tasks: { ids: string[]; entities: Record<string, Task | undefined> };
  projects: {
    ids: string[];
    entities: Record<string, { taskIds: string[] } | undefined>;
  };
  note: { entities: Record<string, Note | undefined> };
  simpleCounter: { entities: Record<string, SimpleCounter | undefined> };
  taskRepeatCfg: { entities: Record<string, TaskRepeatCfg | undefined> };
  tag: { entities: Record<string, { taskIds: string[] } | undefined> };
  timeTracking: TimeTrackingState;
  appState: { todayStr: string };
}

export interface PlayerDevice {
  name: string;
}

/** What the player needs of the app: the test harness, or the app in a real browser. */
export interface PlayerHost {
  readonly current?: PlayerDevice;
  /** The simpler log reads in the op itself that the app did it by itself. */
  readonly isMarkingAutomatic?: boolean;
  inject<T>(token: ProviderToken<T>): T;
  state(): Promise<unknown>;
  dispatch(action: Action): Promise<unknown>;
  as<T>(device: PlayerDevice, fn: () => Promise<T>): Promise<T>;
  /** Writes a backup file, and imports it again. */
  backup(): Promise<unknown>;
  restore(): Promise<unknown>;
}

type Contexts = Map<string, ['PROJECT' | 'TAG', string]>;

export class Player {
  /** Per device: tracked time that is not an op yet, as TaskTimeSyncService keeps it. */
  readonly pending = new Map<string, { id: string; duration: number; date: string }[]>();
  readonly contexts = new Map<string, Contexts>();
  /** Acts whose target was gone on the device, by entity. */
  readonly skipped: string[] = [];
  /** Ideal only: tasks changed after another device archived or deleted them. */
  readonly ambiguous = new Set<string>();
  repairs = 0;
  /** In a week: which of its days it is. */
  day = 0;

  constructor(
    readonly harness: PlayerHost,
    readonly engine: string,
    readonly dayStart: number,
  ) {}

  /** Days from the current one. */
  dayStr(offset: number): string {
    return this.dayAt(this.day + offset);
  }
  dayAt(day: number): string {
    return getDbDateStr(new Date(this.dayStart + day * DAY_MS + 12 * 3_600_000));
  }
  private get _noon(): number {
    return this.dayStart + this.day * DAY_MS + 12 * 3_600_000;
  }

  async state(): Promise<Root> {
    return (await this.harness.state()) as unknown as Root;
  }

  private get _isIdeal(): boolean {
    return this.engine === 'ideal';
  }
  private get _isNew(): boolean {
    return this.engine.startsWith('new');
  }

  /** The un-flushed time belongs to one device, the service is shared by all. */
  async as<T>(device: PlayerDevice, fn: () => Promise<T>): Promise<T> {
    return this.harness.as(device, async () => {
      const service = this.harness.inject(TaskTimeSyncService);
      const accumulator = (
        service as unknown as {
          _accumulator: {
            clear(): void;
            accumulate(id: string, ms: number, day: string): void;
            getPendingEntries(): { id: string; duration: number; date: string }[];
          };
        }
      )._accumulator;
      accumulator.clear();
      for (const e of this.pending.get(device.name) ?? []) {
        accumulator.accumulate(e.id, e.duration, e.date);
      }
      try {
        return await fn();
      } finally {
        this.pending.set(device.name, accumulator.getPendingEntries());
        accumulator.clear();
      }
    });
  }

  private async _run(...actions: Action[]): Promise<void> {
    for (const action of actions) await this.harness.dispatch(action);
  }

  /** Ideal only: what the user meant for a task that is already in the archive. */
  private async _patchArchived(
    id: string,
    /** Returns every task to put in its place, none if somebody deleted it. */
    patch: (task: Task) => Task[],
  ): Promise<void> {
    this.ambiguous.add(id);
    const db = this.harness.inject(ArchiveDbAdapter);
    const young = await db.loadArchiveYoung();
    const task = young?.task.entities[id] as Task | undefined;
    if (!young || !task) return;
    const entities = { ...young.task.entities };
    delete entities[id];
    for (const t of patch(task)) entities[t.id] = t as (typeof entities)[string];
    await db.saveArchiveYoung({
      ...young,
      task: { ...young.task, ids: Object.keys(entities), entities },
    } as typeof young);
  }

  /** The script calls a copy of a repeating task `rpt_<setting>`, and `…@2` on the third day. */
  real(id: string): string {
    const [name, day] = id.split('@');
    return id.startsWith('rpt_') ? `${name}_${this.dayAt(Number(day ?? 0))}` : id;
  }

  async act(scripted: Act): Promise<void> {
    const act = { ...scripted } as Act;
    if ('id' in act) act.id = this.real(act.id);
    if ('parentId' in act) act.parentId = this.real(act.parentId);
    if ('after' in act && act.after) act.after = this.real(act.after);
    if ('ids' in act) act.ids = act.ids.map((id) => this.real(id));
    const root = await this.state();
    const task = (id: string): Task | undefined => root.tasks.entities[id];
    const today = this.dayStr(0);
    const run = this._run.bind(this);
    const gone = async (
      id: string,
      patch?: (t: Task) => Task | Task[],
    ): Promise<void> => {
      this.skipped.push(`${act.k}:${id}`);
      if (this._isIdeal)
        await this._patchArchived(id, (t) => (patch ? [patch(t)].flat() : [t]));
    };
    switch (act.k) {
      case 'add': {
        const isToday = act.due === 0;
        await run(
          TaskSharedActions.addTask({
            task: {
              ...DEFAULT_TASK,
              id: act.id,
              title: act.title,
              projectId: act.projectId,
              created: Date.now(),
              tagIds: act.tagIds ?? [],
              ...(act.due === undefined ? {} : { dueDay: this.dayStr(act.due) }),
            },
            workContextId: isToday ? TODAY : act.projectId,
            workContextType: isToday ? WorkContextType.TAG : WorkContextType.PROJECT,
            isAddToBacklog: false,
            isAddToBottom: !!act.bottom,
          }),
        );
        return;
      }
      case 'sub': {
        const parent = task(act.parentId);
        if (!parent) {
          this.ambiguous.add(act.id);
          return gone(act.parentId, (x) => [
            { ...x, subTaskIds: [...x.subTaskIds, act.id] },
            {
              ...DEFAULT_TASK,
              id: act.id,
              title: act.title,
              projectId: x.projectId,
              parentId: x.id,
              created: Date.now(),
            } as Task,
          ]);
        }
        await run(
          addSubTask({
            task: {
              ...DEFAULT_TASK,
              id: act.id,
              title: act.title,
              projectId: parent.projectId,
              created: Date.now(),
            },
            parentId: act.parentId,
          }),
        );
        return;
      }
      case 'set': {
        const t = task(act.id);
        const changes: Partial<Task> =
          act.what === 'title'
            ? { title: act.value as string }
            : act.what === 'notes'
              ? { notes: act.value as string }
              : act.what === 'estimate'
                ? { timeEstimate: act.value as number }
                : { tagIds: [...new Set([...(t?.tagIds ?? []), act.value as string])] };
        if (!t) return gone(act.id, (x) => ({ ...x, ...changes }));
        await run(TaskSharedActions.updateTask({ task: { id: act.id, changes } }));
        return;
      }
      case 'done': {
        if (!task(act.id)) return gone(act.id, (x) => ({ ...x, isDone: act.isDone }));
        await run(
          TaskSharedActions.updateTask({
            task: {
              id: act.id,
              changes: act.isDone
                ? { isDone: true, doneOn: Date.now() }
                : { isDone: false },
            },
          }),
        );
        return;
      }
      case 'start': {
        const t = task(act.id);
        if (!t) return gone(act.id);
        // Nobody here starts a task they see as done, so it is never reopened.
        const isParentInToday = !!t.parentId && task(t.parentId)?.dueDay === today;
        const plans = !t.dueDay && typeof t.dueWithTime !== 'number' && !isParentInToday;
        // Nobody misses a plan that the app never made because the device did not know that
        // the parent had left today. The other way round, undoing a plan, is damage.
        if (plans && !(this._isIdeal && act.plans === false)) {
          await run(
            TaskSharedActions.planTasksForToday({
              taskIds: [act.id],
              today,
              startOfNextDayDiffMs: 0,
              ...(t.parentId ? { parentTaskMap: { [act.id]: t.parentId } } : {}),
              // One more optional key: older versions ignore it.
              ...(this.harness.isMarkingAutomatic ? { isAutomatic: true } : {}),
            }),
          );
        }
        return;
      }
      case 'tick': {
        const t = task(act.id);
        if (!t) {
          return gone(act.id, (x) => ({
            ...x,
            timeSpentOnDay: {
              ...x.timeSpentOnDay,
              [today]: (x.timeSpentOnDay[today] ?? 0) + act.ms,
            },
            timeSpent: x.timeSpent + act.ms,
          }));
        }
        await run(
          TimeTrackingActions.addTimeSpent({
            task: t,
            date: today,
            duration: act.ms,
            isFromTrackingReminder: false,
          }),
        );
        if (!this._isNew) {
          this.harness.inject(TaskTimeSyncService).accumulate(act.id, act.ms, today);
        }
        const name = this.harness.current!.name;
        const contexts: Contexts = this.contexts.get(name) ?? new Map();
        contexts.set(`PROJECT:${t.projectId}`, ['PROJECT', t.projectId]);
        for (const tagId of [TODAY, ...t.tagIds])
          contexts.set(`TAG:${tagId}`, ['TAG', tagId]);
        this.contexts.set(name, contexts);
        return;
      }
      case 'flush': {
        if (this._isNew) return;
        this.harness.inject(TaskTimeSyncService).flush();
        await run();
        const { timeTracking } = await this.state();
        const name = this.harness.current!.name;
        for (const [contextType, contextId] of this.contexts.get(name)?.values() ?? []) {
          const data = (contextType === 'TAG' ? timeTracking.tag : timeTracking.project)[
            contextId
          ]?.[today];
          if (data)
            await run(syncTimeTracking({ contextType, contextId, date: today, data }));
        }
        this.contexts.delete(name);
        return;
      }
      case 'plan': {
        const t = task(act.id);
        if (!t) return gone(act.id);
        await run(
          act.day === 0
            ? TaskSharedActions.planTasksForToday({
                taskIds: [act.id],
                today,
                startOfNextDayDiffMs: 0,
              })
            : PlannerActions.planTaskForDay({ task: t, day: this.dayStr(act.day) }),
        );
        return;
      }
      case 'schedule': {
        const t = task(act.id);
        if (!t) return gone(act.id);
        const at = this.dayStart + act.at;
        await run(
          TaskSharedActions.scheduleTaskWithTime({
            task: t,
            dueWithTime: at,
            remindAt: at,
            isMoveToBacklog: false,
          }),
        );
        return;
      }
      case 'move': {
        const t = task(act.id);
        if (!t) return gone(act.id, (x) => ({ ...x, projectId: act.projectId }));
        if (t.projectId === act.projectId) return;
        const subTasks = t.subTaskIds.map((id) => task(id)).filter((x): x is Task => !!x);
        await run(
          TaskSharedActions.moveToOtherProject({
            task: { ...t, subTasks },
            targetProjectId: act.projectId,
          }),
        );
        return;
      }
      case 'reorder': {
        if (!task(act.id) || (act.after && !task(act.after))) return;
        const isTag = act.list === TODAY;
        const listed =
          (isTag ? root.tag : root.projects).entities[act.list]?.taskIds ?? [];
        if (!isTag && !listed.includes(act.id)) return;
        await run(
          moveTaskInTodayList({
            taskId: act.id,
            afterTaskId: act.after,
            workContextType: isTag ? WorkContextType.TAG : WorkContextType.PROJECT,
            workContextId: act.list,
            src: 'UNDONE',
            target: 'UNDONE',
          }),
        );
        return;
      }
      case 'habit': {
        const h = root.simpleCounter.entities[act.id]!;
        const newVal = (h.countOnDay[today] ?? 0) + 1;
        await run(
          increaseSimpleCounterCounterToday({ id: act.id, increaseBy: 1, today }),
          setSimpleCounterCounterToday({ id: act.id, newVal, today, increaseBy: 1 }),
        );
        return;
      }
      case 'noteAdd': {
        await run(
          addNote({
            note: {
              id: act.id,
              projectId: act.projectId,
              isPinnedToToday: false,
              content: act.content,
              created: Date.now(),
              modified: Date.now(),
            },
          }),
        );
        return;
      }
      case 'note': {
        await run(
          updateNote({ note: { id: act.id, changes: { content: act.content } } }),
        );
        return;
      }
      case 'archive': {
        const tasks = act.ids
          .map((id) => task(id))
          .filter((t): t is Task => !!t && t.isDone && !t.parentId)
          .map((t) => ({
            ...t,
            subTasks: t.subTaskIds.map((id) => task(id)).filter((x): x is Task => !!x),
          }));
        for (const id of act.ids) {
          if (!tasks.some((t) => t.id === id)) this.skipped.push(`archive:${id}`);
        }
        if (!tasks.length) return;
        if (this._isIdeal && act.unseen?.length)
          for (const id of [...act.ids, ...act.unseen]) this.ambiguous.add(id);
        await this.harness
          .inject(ArchiveService)
          .moveTasksToArchiveAndFlushArchiveIfDue(tasks);
        await run(TaskSharedActions.moveToArchive({ tasks }));
        return;
      }
      case 'unarchive':
      case 'nest':
      case 'archiveOne':
        return this._tidy(act, root, gone);
      case 'delete': {
        const t = task(act.id);
        if (!t) return gone(act.id, () => []);
        await run(TaskSharedActions.deleteTask({ task: { ...t, subTasks: [] } }));
        return;
      }
      case 'backup':
        await this.harness.backup();
        return;
      case 'restore':
        await this.harness.restore();
        return;
      case 'ahead': {
        // The id is already the one the series would use on the day itself.
        const { id } = act;
        const cfg = root.taskRepeatCfg.entities[id.split('_')[1]]!;
        await run(
          TaskSharedActions.addTask({
            task: {
              ...DEFAULT_TASK,
              id,
              title: cfg.title!,
              projectId: cfg.projectId!,
              repeatCfgId: cfg.id,
              created: this._noon,
              dueDay: this.dayStr(0),
            },
            workContextType: WorkContextType.PROJECT,
            workContextId: cfg.projectId!,
            isAddToBacklog: false,
            isAddToBottom: false,
          }),
          TaskSharedActions.updateTask({ task: { id, changes: { isDone: true } } }),
        );
        return;
      }
      case 'morning': {
        for (const id of REPEATS) {
          const cfg = root.taskRepeatCfg.entities[id];
          if (!cfg || cfg.lastTaskCreationDay === today) continue;
          const taskId = `rpt_${id}_${today}`;
          if (!task(taskId)) {
            await run(
              TaskSharedActions.addTask({
                task: {
                  ...DEFAULT_TASK,
                  id: taskId,
                  title: cfg.title!,
                  projectId: cfg.projectId!,
                  repeatCfgId: id,
                  created: this._noon,
                  dueDay: today,
                },
                workContextType: WorkContextType.PROJECT,
                workContextId: cfg.projectId!,
                isAddToBacklog: false,
                isAddToBottom: false,
              }),
            );
          }
          await run(
            updateTaskRepeatCfg({
              taskRepeatCfg: {
                id,
                changes: {
                  lastTaskCreation: this._noon,
                  lastTaskCreationDay: today,
                },
              },
            }),
          );
        }
        return;
      }
    }
  }

  private async _tidy(
    act: Extract<Act, { k: 'unarchive' | 'nest' | 'archiveOne' }>,
    root: Root,
    gone: (id: string) => Promise<void>,
  ): Promise<void> {
    const loose = (...ids: string[]): void => {
      if (this._isIdeal) for (const id of ids) this.ambiguous.add(id).add(`~${id}`);
    };
    loose(...(act.loose ?? []).map((id) => this.real(id)));
    const live = root.tasks.entities;
    const t = live[act.id];
    const others = (ids: string[], from: Root['tasks']['entities']): Task[] =>
      ids.map((id) => from[id]).filter((x): x is Task => !!x);
    if (act.k === 'archiveOne') {
      if (!t || t.parentId) {
        loose(act.id);
        return gone(act.id);
      }
      await this._run(
        ...[t.id, ...t.subTaskIds]
          .filter((id) => !live[id]?.isDone)
          .map((id) =>
            TaskSharedActions.updateTask({ task: { id, changes: { isDone: true } } }),
          ),
      );
      return this.act({ k: 'archive', ids: [act.id] });
    }
    if (act.k === 'nest') {
      const parent = live[act.parentId];
      if (!t || !parent || t.parentId || t.subTaskIds.length || parent.parentId) {
        loose(act.id, act.parentId);
        return gone(act.id);
      }
      return this._run(
        TaskSharedActions.convertToSubTask({
          taskId: act.id,
          targetParentId: act.parentId,
          afterTaskId: null,
        }),
      );
    }
    const db = this.harness.inject(ArchiveDbAdapter);
    for (const part of [await db.loadArchiveYoung(), await db.loadArchiveOld()]) {
      const from = part?.task.entities as Root['tasks']['entities'] | undefined;
      const old = from?.[act.id];
      if (!old || old.parentId) continue;
      return this._run(
        TaskSharedActions.restoreTask({
          task: old,
          subTasks: others(old.subTaskIds, from!),
        }),
      );
    }
    loose(act.id);
    this.skipped.push(`unarchive:${act.id}`);
  }

  /** The new day on one device: only local actions, as TaskDueEffects and the planner do it. */
  async newDay(): Promise<void> {
    const todayStr = this.dayStr(0);
    await this._run(
      AppStateActions.setTodayString({ todayStr, startOfNextDayDiffMs: 0 }),
      PlannerActions.cleanupOldPlannerDays({ today: todayStr }),
    );
    const root = await this.state();
    const overdue = (root.tag.entities[TODAY]?.taskIds ?? []).filter((id) => {
      const due = root.tasks.entities[id]?.dueDay;
      return !!due && due < todayStr;
    });
    if (overdue.length) {
      await this._run(
        TaskSharedActions.localRemoveOverdueFromToday({ taskIds: overdue }),
      );
    }
  }

  /**
   * `repairTodayTagConsistency$`: the app stores the order of Today by itself as soon as
   * the state changes outside a sync. The new design has no such list.
   */
  async repairToday(): Promise<void> {
    if (this._isNew) return;
    const repair = selectTodayTagRepair((await this.harness.state()) as never);
    if (!repair?.needsRepair) return;
    this.repairs++;
    await this._run(
      updateTag({
        tag: { id: TODAY, changes: { taskIds: repair.repairedTaskIds } },
        isSkipSnack: true,
      }),
    );
  }

  /** The evening before: what every simulated day starts from. */
  async setUp(): Promise<void> {
    const run = this._run.bind(this);
    for (const id of PROJECTS.slice(1)) {
      await run(addProject({ project: { ...DEFAULT_PROJECT, id, title: id } }));
    }
    for (const id of TAGS) await run(addTag({ tag: { ...DEFAULT_TAG, id, title: id } }));
    for (const id of HABITS) {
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
    }
    await run(
      addSimpleCounter({
        simpleCounter: {
          ...EMPTY_SIMPLE_COUNTER,
          id: AVOIDED,
          title: AVOIDED,
          isEnabled: true,
          type: SimpleCounterType.ClickCounter,
          streakDirection: 'avoid',
        },
      }),
      setSimpleCounterCounterToday({ id: AVOIDED, newVal: 0, today: this.dayStr(-1) }),
    );
    for (const [i, id] of NOTES.entries()) {
      await run(
        addNote({
          note: {
            id,
            projectId: PROJECTS[i],
            isPinnedToToday: i === 0,
            content: `${id} content`,
            created: Date.now(),
            modified: Date.now(),
          },
        }),
      );
    }
    for (const s of START_TASKS) {
      const t: Task = {
        ...DEFAULT_TASK,
        id: s.id,
        title: s.title,
        projectId: s.projectId,
        created: Date.now(),
        tagIds: s.tagIds,
        ...(s.notes ? { notes: s.notes } : {}),
        ...(s.estimate ? { timeEstimate: s.estimate } : {}),
        ...(s.due === undefined ? {} : { dueDay: this.dayStr(s.due) }),
      };
      await run(
        s.parentId
          ? addSubTask({ task: t, parentId: s.parentId })
          : TaskSharedActions.addTask({
              task: t,
              workContextId: s.projectId,
              workContextType: WorkContextType.PROJECT,
              isAddToBacklog: false,
              isAddToBottom: true,
            }),
      );
    }
    // Repeating tasks: yesterday's copy exists and is done.
    const yesterday = this.dayStr(-1);
    for (const id of REPEATS) {
      const taskId = `rpt_${id}_${yesterday}`;
      await run(
        TaskSharedActions.addTask({
          task: {
            ...DEFAULT_TASK,
            id: taskId,
            title: id,
            projectId: 'pWork',
            created: Date.now(),
            dueDay: yesterday,
          },
          workContextId: 'pWork',
          workContextType: WorkContextType.PROJECT,
          isAddToBacklog: false,
          isAddToBottom: false,
        }),
        addTaskRepeatCfgToTask({
          taskId,
          taskRepeatCfg: {
            ...DEFAULT_TASK_REPEAT_CFG,
            id,
            title: id,
            projectId: 'pWork',
            repeatCycle: 'DAILY',
            quickSetting: 'DAILY',
            startDate: yesterday,
            lastTaskCreation: Date.now(),
            lastTaskCreationDay: yesterday,
            notes: undefined,
          },
        }),
        TaskSharedActions.updateTask({
          task: { id: taskId, changes: { isDone: true, doneOn: Date.now() } },
        }),
      );
    }
    // The archive of the last weeks, as one archive of a day's work.
    const archived = Array.from({ length: ARCHIVED }, (_, i) => ({
      ...DEFAULT_TASK,
      id: `old${i}`,
      title: `archived task number ${i}`,
      projectId: PROJECTS[i % PROJECTS.length],
      created: Date.now(),
      isDone: true,
      doneOn: Date.now(),
      timeSpentOnDay: { [yesterday]: 600_000 },
      timeSpent: 600_000,
      subTasks: [],
    }));
    await this.harness
      .inject(ArchiveService)
      .moveTasksToArchiveAndFlushArchiveIfDue(archived);
    await run(TaskSharedActions.moveToArchive({ tasks: archived }));
  }
}

// -------------------------------------------------------- what the user sees

export interface Seen {
  tasks: Record<string, Record<string, unknown>>;
  others: Record<string, Record<string, unknown>>;
  lists: Record<string, string[]>;
  /** Archived tasks in a state that the app itself never writes. */
  odd: string[];
  /** Per parent: what is left to do in its subtasks right now. */
  timeLeft: Record<string, number>;
}

export const whatIsSeen = (
  snapshot: AppStateSnapshot,
  today: string,
  /** Every simulated day. */
  days = [today],
): Seen => {
  const perDay = (values: Record<string, number> | undefined): number | string =>
    days.length === 1
      ? (values?.[today] ?? 0)
      : days.map((day) => values?.[day] ?? 0).join(' ');
  const s = snapshot as unknown as {
    task: Root['tasks'];
    archiveYoung: { task: Root['tasks'] };
    archiveOld: { task: Root['tasks'] };
    project: Root['projects'];
    tag: Root['tag'];
    note: { ids: string[]; entities: Record<string, Note | undefined> };
    simpleCounter: { ids: string[]; entities: Record<string, SimpleCounter | undefined> };
    taskRepeatCfg: { ids: string[]; entities: Record<string, TaskRepeatCfg | undefined> };
    planner: { days: Record<string, string[]> };
    timeTracking: TimeTrackingState;
  };
  const seen: Seen = { tasks: {}, others: {}, lists: {}, odd: [], timeLeft: {} };
  for (const [where, adapter] of [
    ['archive', s.archiveOld.task],
    ['archive', s.archiveYoung.task],
    ['live', s.task],
  ] as const) {
    for (const id of adapter.ids) {
      const t = adapter.entities[id];
      if (!t) continue;
      seen.tasks[id] = {
        where,
        title: t.title,
        notes: t.notes ?? '',
        isDone: t.isDone,
        project: t.projectId,
        parent: t.parentId ?? '',
        tags: [...(t.tagIds ?? [])].sort().join(),
        // The archive drops the schedule.
        due:
          where === 'archive'
            ? ''
            : t.dueWithTime
              ? `@${t.dueWithTime}`
              : (t.dueDay ?? ''),
        remind: where === 'archive' ? '' : (t.remindAt ?? ''),
        estimate: t.timeEstimate ?? 0,
        time: perDay(t.timeSpentOnDay),
        repeat: t.repeatCfgId ?? '',
      };
      if (t.subTaskIds?.length) {
        seen.lists[`sub:${id}`] = [...t.subTaskIds];
        seen.timeLeft[id] = sumSubTaskTimeLeft(
          t.subTaskIds.map((x) => adapter.entities[x]).filter((x): x is Task => !!x),
        );
      }
      if (where === 'archive' && !t.parentId) {
        const why = [
          ...(t.isDone ? [] : ['not done']),
          ...(t.doneOn ? [] : ['no done date']),
          ...(t.dueDay || t.dueWithTime ? ['planned'] : []),
        ];
        if (why.length) seen.odd.push(`${id}: ${why.join(', ')}`);
      }
    }
  }
  for (const id of s.note.ids) {
    const n = s.note.entities[id];
    if (n)
      seen.others[`note:${id}`] = {
        content: n.content,
        pin: !!n.isPinnedToToday,
        project: n.projectId ?? '',
      };
  }
  for (const id of s.simpleCounter.ids) {
    const h = s.simpleCounter.entities[id];
    if (h)
      seen.others[`habit:${id}`] = {
        title: h.title,
        count: perDay(h.countOnDay),
        ...(id === AVOIDED ? { start: Object.keys(h.countOnDay).sort()[0] } : {}),
      };
  }
  for (const id of s.taskRepeatCfg.ids) {
    const r = s.taskRepeatCfg.entities[id];
    if (r) seen.others[`repeat:${id}`] = { title: r.title, last: r.lastTaskCreationDay };
  }
  for (const type of ['project', 'tag'] as const) {
    for (const [ctx, byDay] of Object.entries(s.timeTracking[type] ?? {})) {
      for (const day of days) {
        const data = (byDay as Record<string, { s?: number; e?: number }>)[day];
        const key = `session:${type}:${ctx}${days.length === 1 ? '' : `:${day}`}`;
        if (data) seen.others[key] = { start: data.s, end: data.e };
      }
    }
  }
  const live = s.task.entities;
  const top = (ids: string[]): string[] => ids.filter((id) => !!live[id]);
  for (const id of s.project.ids)
    seen.lists[`project:${id}`] = top(s.project.entities[id]!.taskIds);
  for (const id of TAGS) seen.lists[`tag:${id}`] = top(s.tag.entities[id]?.taskIds ?? []);
  seen.lists['today'] = computeOrderedTaskIdsForToday(
    s.tag.entities[TODAY],
    live,
    today,
    0,
  );
  const sortedByUser = new Set(s.tag.entities[TODAY]?.taskIds ?? []);
  seen.lists['sortedToday'] = seen.lists['today'].filter((id) => sortedByUser.has(id));
  for (const [day, ids] of Object.entries(s.planner.days)) {
    // The app leaves a task here that was archived and came back without its date.
    const planned = top(ids).filter((id) => live[id]?.dueDay === day);
    if (day > today && planned.length) seen.lists[`plan:${day}`] = planned;
  }
  return seen;
};

/** Differences by kind; `[kind, where]`. Order is only reported when the members agree. */
/** What a person sets counts as a change, even if their device already showed that value. */
export const writesOf = (
  act: Act,
  player: { real(id: string): string },
): { entity: string; field: string }[] => {
  const field =
    act.k === 'set'
      ? { title: 'title', notes: 'notes', estimate: 'timeEstimate', tags: '' }[act.what]
      : { done: 'isDone', plan: 'dueDay', schedule: 'dueDay', move: 'projectId' }[
          act.k as string
        ];
  return field && 'id' in act ? [{ entity: `task:${player.real(act.id)}`, field }] : [];
};

export const compare = (
  a: Seen,
  b: Seen,
  ignored: ReadonlySet<string> = new Set(),
  /** Against the ideal, today's order counts for what somebody has sorted. */
  isIdeal = false,
): [string, string][] => {
  const out: [string, string][] = [];
  const short = (x: unknown): string => String(x).slice(0, 60);
  if (isIdeal) for (const o of a.odd) out.push(['archived task', o]);
  for (const id of new Set([...Object.keys(a.tasks), ...Object.keys(b.tasks)])) {
    let x = a.tasks[id];
    const y = b.tasks[id];
    // The app sums up a parent's estimate only when a subtask's estimate or "done" changes.
    // What is really left in the subtasks is just as right.
    if (x && y && x['estimate'] === b.timeLeft[id]) x = { ...x, estimate: y['estimate'] };
    if (ignored.has(id)) {
      // Changed after somebody else archived or deleted it. Where it ends up is a matter
      // of taste, but what somebody wrote into it must not get lost.
      if (y && !x) out.push(['task missing', id]);
      const fields = ignored.has(`~${id}`)
        ? ['title', 'notes']
        : ['title', 'notes', 'estimate', 'tags', 'time'];
      for (const f of x && y ? fields : []) {
        if (x[f] !== y[f])
          out.push([`task ${f}`, `${id}: ${short(x[f])} | ${short(y[f])}`]);
      }
      continue;
    }
    if (!x || !y) {
      out.push([x ? 'task extra' : 'task missing', id]);
      continue;
    }
    for (const f in x) {
      if (x[f] !== y[f])
        out.push([`task ${f}`, `${id}: ${short(x[f])} | ${short(y[f])}`]);
    }
  }
  for (const id of new Set([...Object.keys(a.others), ...Object.keys(b.others)])) {
    const kind = id.slice(0, id.indexOf(':'));
    const x = a.others[id];
    const y = b.others[id];
    if (!x || !y) {
      out.push([`${kind} ${x ? 'extra' : 'missing'}`, id]);
      continue;
    }
    for (const f in x) {
      const isTime = kind === 'session';
      if (
        isTime ? Math.abs(Number(x[f] ?? 0) - Number(y[f] ?? 0)) > 60_000 : x[f] !== y[f]
      ) {
        out.push([`${kind} ${f}`, `${id}: ${short(x[f])} | ${short(y[f])}`]);
      }
    }
  }
  for (const key of new Set([...Object.keys(a.lists), ...Object.keys(b.lists)])) {
    const kind = key.replace(/:.*/, '');
    if (kind === (isIdeal ? 'nothing' : 'sortedToday')) continue;
    let x = (a.lists[key] ?? []).filter((id) => !ignored.has(id));
    let y = (b.lists[key] ?? []).filter((id) => !ignored.has(id));
    if (kind === 'sortedToday') {
      x = x.filter((id) => y.includes(id));
      y = y.filter((id) => x.includes(id));
    }
    if (x.join() === y.join()) continue;
    if (isIdeal && kind === 'today' && [...x].sort().join() === [...y].sort().join())
      continue;
    if ([...x].sort().join() !== [...y].sort().join()) {
      const only = [
        ...x.filter((id) => !y.includes(id)).map((id) => `+${id}`),
        ...y.filter((id) => !x.includes(id)).map((id) => `-${id}`),
      ];
      out.push([`list ${kind}`, `${key}: ${only.join(' ').slice(0, 80)}`]);
    } else {
      const from = x.findIndex((id, i) => id !== y[i]);
      const part = (ids: string[]): string => ids.slice(from, from + 6).join(',');
      out.push([`order ${kind}`, `${key} @${from}/${x.length}: ${part(x)} | ${part(y)}`]);
    }
  }
  return out;
};
