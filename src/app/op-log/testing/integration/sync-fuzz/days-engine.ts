/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { TestBed } from '@angular/core/testing';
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
import { OpLog } from '../../../../core/log';
import {
  AppStateSnapshot,
  StateSnapshotService,
} from '../../../backup/state-snapshot.service';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { CellCore } from './cells-bridge';
import { DEFECT } from './cells-defect';
import type { RemoteRow, Row, Transport } from './cells-kernel';
import { RecordServer } from './cells-transports';
import {
  Act,
  createRandom,
  DayScript,
  HABITS,
  NOTES,
  PROJECTS,
  REPEATS,
  START_TASKS,
  TAGS,
} from './days-script';
import { ARCHIVED, CLOCK_ERROR } from './days-jobs';
import { executeIntent } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/** A benchmark for the field sync trial: replays one scripted day on one engine. */
export type EngineName =
  | 'ideal'
  | 'today server'
  | 'today webdav'
  | 'today webdav split'
  | 'today dropbox'
  | 'new server'
  | 'new server+rules'
  | 'new folder+rules'
  | 'new file+rules'
  | 'new folder'
  | 'new file'
  // Experiment: `simple` = every device, `mixed` = one device beside today's version.
  | `simple ${Transports}${string}`
  | `mixed ${Transports}${string}`;
type Transports = 'server' | 'webdav' | 'dropbox';

const DAY_MS = 86_400_000;
const TODAY = 'TODAY';

// ------------------------------------------------------------------ the clock

const RealDate = globalThis.Date;
/** `new Date()` follows the harness clock too, so the simulated day can be another day. */
class SimDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length) super(...(args as []));
    else super(RealDate.now());
  }
}
export const withSimDate = async <T>(fn: () => Promise<T>): Promise<T> => {
  (globalThis as { Date: DateConstructor }).Date = SimDate as unknown as DateConstructor;
  try {
    return await fn();
  } finally {
    (globalThis as { Date: DateConstructor }).Date = RealDate;
  }
};

// ------------------------------------------------------------------ wire sizes

const TEXT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Base64 of ciphertext does not compress below its raw bytes; stand-in with the same property. */
const sealed = (plain: string): string => {
  const raw = new TextEncoder().encode(plain).length + 44; // salt, iv and tag
  const n = Math.ceil(raw / 3) * 4;
  let out = '';
  for (let i = 0; i < n; i++) out += TEXT[Math.floor(Math.random() * 64)];
  return out;
};
const gzip = async (text: string): Promise<number> => {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return (await new Response(stream).arrayBuffer()).byteLength;
};

export interface Cost {
  requests: number;
  up: number;
  down: number;
  /** Ops sent, or rows sent. */
  items: number;
  /** What one more day leaves on the server, payload and its own columns. */
  storedBytes: number;
  storedRows: number;
  /** New design only: the same pushes with nothing but the changed cells. */
  upChangedOnly?: number;
  downChangedOnly?: number;
  /** New design only: the same rows if tracked time had a row of its own. */
  upTimeApart?: number;
  downTimeApart?: number;
  stale?: number;
  /** Nothing to send and nothing new: not replayed, but the app would have asked. */
  idleChecks: number;
  /** What the server logs as OP_REJECTED, by code. */
  rejected: Record<string, number>;
  /** Uploaded ops that restore a local win after a conflict. */
  lwwOps: number;
  /** Files: the same transfers if the text were compressed. */
  upGzip?: number;
  downGzip?: number;
  /** Files: everything that lies on the provider at the end. */
  fileBytes?: number;
  /** Files: idle checks replayed for real, and what those read. */
  idleSample?: number;
  idleDown?: number;
  /** The values of the server report (regular-days.sql) for this one day. */
  report?: Record<string, number>;
}
const emptyCost = (): Cost => ({
  requests: 0,
  up: 0,
  down: 0,
  items: 0,
  storedBytes: 0,
  storedRows: 0,
  idleChecks: 0,
  rejected: {},
  lwwOps: 0,
});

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
    readonly harness: SyncFuzzHarness,
    readonly engine: EngineName,
    readonly dayStart: number,
  ) {}

  /** Days from the current one. */
  dayStr(offset: number): string {
    return this.dayAt(this.day + offset);
  }
  dayAt(day: number): string {
    return getDbDateStr(new RealDate(this.dayStart + day * DAY_MS + 12 * 3_600_000));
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
  private get _isSimple(): boolean {
    return !!this.harness.simple?.has(this.harness.current!.name);
  }
  private get _isNew(): boolean {
    return this.engine.startsWith('new');
  }

  /** The un-flushed time belongs to one device, the service is shared by all. */
  async as<T>(device: FuzzDevice, fn: () => Promise<T>): Promise<T> {
    return this.harness.as(device, async () => {
      const service = TestBed.inject(TaskTimeSyncService);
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
    const db = TestBed.inject(ArchiveDbAdapter);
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
              ...(this._isSimple ? { isAutomatic: true } : {}),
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
          TestBed.inject(TaskTimeSyncService).accumulate(act.id, act.ms, today);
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
        TestBed.inject(TaskTimeSyncService).flush();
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
          setSimpleCounterCounterToday({ id: act.id, newVal, today }),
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
        await TestBed.inject(ArchiveService).moveTasksToArchiveAndFlushArchiveIfDue(
          tasks,
        );
        await run(TaskSharedActions.moveToArchive({ tasks }));
        return;
      }
      case 'delete': {
        const t = task(act.id);
        if (!t) return gone(act.id, () => []);
        await run(TaskSharedActions.deleteTask({ task: { ...t, subTasks: [] } }));
        return;
      }
      case 'backup':
        await executeIntent(this.harness, ['exportBackup', 'morning']);
        return;
      case 'restore':
        await executeIntent(this.harness, ['importBackup', 'morning']);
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
    await TestBed.inject(ArchiveService).moveTasksToArchiveAndFlushArchiveIfDue(archived);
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
    if (h) seen.others[`habit:${id}`] = { title: h.title, count: perDay(h.countOnDay) };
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
    if (day > today && top(ids).length) seen.lists[`plan:${day}`] = top(ids);
  }
  return seen;
};

/** Differences by kind; `[kind, where]`. Order is only reported when the members agree. */
/** What a person sets counts as a change, even if their device already showed that value. */
const writesOf = (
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
      for (const f of x && y ? ['title', 'notes', 'estimate', 'tags', 'time'] : []) {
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

// ----------------------------------------------------------------- a whole day

const filesSize = async (provider: object): Promise<number> => {
  const files = Object.values(provider).find((v) => v instanceof Map) as
    | Map<string, unknown>
    | undefined;
  return [...(files?.values() ?? [])].reduce<number>(
    (sum, f) => sum + (typeof f === 'string' ? f.length : JSON.stringify(f).length),
    0,
  );
};

export interface DayResult {
  engine: EngineName;
  final: Record<string, Seen>;
  /** Simple log only: every synced value in which two devices differ, however small. */
  strict: string[];
  faults: Record<string, number>;
  events: string[];
  cost: Cost;
  skipped: string[];
  ambiguous: string[];
  ms: { setUp: number; acts: number; syncs: number };
  errors: [string, number][];
  /** Ops or rows the setup left, for scale. */
  baseItems: number;
}

interface CountedClient {
  uploadOps: (...args: unknown[]) => Promise<unknown>;
  downloadOps: (...args: unknown[]) => Promise<unknown>;
}

/** What the app logged as an error, by message; content never matters here. */
let errors = new Map<string, number>();
const originalErr = OpLog.err;
OpLog.err = ((...args: unknown[]) => {
  const key = args
    .map((a) =>
      a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : '',
    )
    .join(' ')
    .slice(0, 260);
  errors.set(key, (errors.get(key) ?? 0) + 1);
  originalErr.apply(OpLog, args as never);
}) as typeof OpLog.err;

export const runDay = (script: DayScript, engine: EngineName): Promise<DayResult> =>
  withSimDate(async () => {
    errors = new Map();
    const cells = engine.startsWith('new server')
      ? new CellCore(false)
      : engine.startsWith('new folder')
        ? new CellCore(true)
        : engine.startsWith('new file')
          ? new CellCore('file')
          : undefined;
    /** What this benchmark showed to be missing from the design. */
    const isNewRules = engine.endsWith('+rules');
    CellCore.isCheckingJumps = false;
    RecordServer.pageSize = 500;
    RecordServer.isTellingHead = true;
    const harness = await SyncFuzzHarness.create(
      /^(today|simple|mixed) (webdav|dropbox)/.test(engine)
        ? {
            // 'auto' is what a new folder gets today: one file with everything (v2).
            split: engine.includes(' split') ? true : 'auto',
            providerId: / dropbox/.test(engine)
              ? SyncProviderId.Dropbox
              : SyncProviderId.WebDAV,
          }
        : undefined,
      cells,
    );
    if (engine.startsWith('simple') || engine.startsWith('mixed')) {
      const one = script.seed % 2 ? 'A' : 'B';
      harness.useSimpleLog(new Set(engine.split('~')[0].split('+').slice(1)), (name) =>
        engine.startsWith('simple') ? true : name === one,
      );
    }
    // The harness starts at noon of the real day; that is the evening before.
    const midnight = new RealDate(RealDate.now());
    midnight.setHours(0, 0, 0, 0);
    const next = new RealDate(midnight.getTime());
    next.setDate(next.getDate() + 1);
    const dayStart = next.getTime();
    const player = new Player(harness, engine, dayStart);
    const nDays = 1 + Math.floor(script.events[script.events.length - 1].t / DAY_MS);
    const allDays = Array.from({ length: nDays }, (_, day) => player.dayAt(day));
    const cost = emptyCost();
    let isCounting = false;
    let why: string | undefined;
    let seenOps = 0;

    const names =
      engine === 'ideal' ? ['A'] : [...new Set(script.events.map((e) => e.d))].sort();
    const devices = new Map<string, FuzzDevice>();
    const join = async (name: string): Promise<FuzzDevice> => {
      const device = await harness.addDevice(name);
      devices.set(name, device);
      if (/^(today|simple|mixed) server/.test(engine))
        countOps(device.client as unknown as CountedClient);
      if (engine.startsWith('new server')) countRows(cells!.of(name));
      return device;
    };

    // ---- counting
    const accepted: { by: string; action: string; entries: string[]; waited: number }[] =
      [];
    const opSize = (op: Record<string, unknown>): Record<string, unknown> => ({
      ...op,
      payload: sealed(JSON.stringify(op['payload'])),
      isPayloadEncrypted: true,
    });
    const countOps = (client: CountedClient): void => {
      const { uploadOps, downloadOps } = client;
      client.uploadOps = async (...args) => {
        const response = (await uploadOps.apply(client, args)) as {
          results: { accepted: boolean; errorCode?: string }[];
          newOps?: { op: Record<string, unknown> }[];
        };
        if (isCounting) {
          const ops = (args[0] as Record<string, unknown>[]).map(opSize);
          cost.requests++;
          cost.items += ops.length;
          cost.up += await gzip(JSON.stringify({ ops, clientId: args[1] }));
          cost.down += await gzip(
            JSON.stringify({
              ...response,
              newOps: (response.newOps ?? []).map((n) => ({ ...n, op: opSize(n.op) })),
            }),
          );
          ops.forEach((op, i) => {
            if (
              String((op as { actionType?: string }).actionType).endsWith('] LWW Update')
            ) {
              cost.lwwOps++;
            }
            const outcome = response.results[i];
            if (!outcome?.accepted) {
              const code = outcome?.errorCode ?? 'NONE';
              cost.rejected[code] = (cost.rejected[code] ?? 0) + 1;
              return;
            }
            cost.storedRows++;
            cost.storedBytes += JSON.stringify(op).length;
            const o = (args[0] as Record<string, unknown>[])[i];
            accepted.push({
              by: String(args[1]),
              action: String(o['actionType']),
              entries: ((o['entityIds'] as string[] | undefined)?.length
                ? (o['entityIds'] as string[])
                : [o['entityId'] as string]
              ).map((id) => `${o['entityType']}:${id}`),
              waited: Date.now() - Number(o['timestamp']),
            });
          });
        }
        return response;
      };
      client.downloadOps = async (...args) => {
        const response = (await downloadOps.apply(client, args)) as {
          ops: { op: Record<string, unknown> }[];
        };
        if (isCounting && DEFECT.is === ('dropOp' as never)) {
          response.ops = response.ops.filter(() => ++seenOps % 50 !== 0);
        }
        if (isCounting) {
          cost.requests++;
          cost.down += await gzip(
            JSON.stringify({
              ...response,
              ops: response.ops.map((n) => ({ ...n, op: opSize(n.op) })),
            }),
          );
        }
        return response;
      };
    };
    const pendingSizes: Promise<void>[] = [];
    const countRows = (device: { remote: Transport }): void => {
      const inner = device.remote;
      const sent = new Map<string, Row>();
      const wire = (rows: RemoteRow[]): string =>
        JSON.stringify(
          rows.map((r) => [
            r.id.padEnd(22, '0'),
            r.version,
            sealed(JSON.stringify(r.row)),
          ]),
        );
      const size = (text: string, add: (n: number) => void): void => {
        pendingSizes.push(gzip(text).then(add));
      };
      /** The cells this device's last copy of the row on the server did not have. */
      const changedOnly = (r: RemoteRow): RemoteRow => {
        const had = sent.get(r.id) ?? {};
        const row: Row = {};
        for (const c in r.row)
          if (!had[c] || had[c][0] !== r.row[c][0]) row[c] = r.row[c];
        return { ...r, row };
      };
      const timeApart = (r: RemoteRow): RemoteRow[] => {
        const changed = Object.keys(changedOnly(r).row);
        const part = (isTime: boolean): RemoteRow[] =>
          changed.some((c) => c.startsWith('time/') === isTime)
            ? [
                {
                  ...r,
                  row: Object.fromEntries(
                    Object.entries(r.row).filter(
                      ([c]) => c.startsWith('time/') === isTime,
                    ),
                  ),
                },
              ]
            : [];
        return [...part(false), ...part(true)];
      };
      device.remote = {
        isOneRowPerId: inner.isOneRowPerId,
        pull: (from) => {
          const result = inner.pull(from);
          if (isCounting && !(why === 'change' && !result.page.length)) {
            cost.requests++;
            size(wire(result.page), (n) => (cost.down += n));
            size(
              wire(result.page.map(changedOnly)),
              (n) => (cost.downChangedOnly = (cost.downChangedOnly ?? 0) + n),
            );
            size(
              wire(result.page.flatMap(timeApart)),
              (n) => (cost.downTimeApart = (cost.downTimeApart ?? 0) + n),
            );
          }
          for (const r of result.page) sent.set(r.id, r.row);
          return result;
        },
        push: (rows, life) => {
          const before = new Map(
            rows.map((r) => [r.id, cells!.server.rows.get(r.id)?.blob.length ?? 0]),
          );
          const result = inner.push(rows, life);
          if (isCounting) {
            cost.requests++;
            cost.items += rows.length;
            size(wire(rows), (n) => (cost.up += n));
            size(
              wire(rows.map(changedOnly)),
              (n) => (cost.upChangedOnly = (cost.upChangedOnly ?? 0) + n),
            );
            size(
              wire(rows.flatMap(timeApart)),
              (n) => (cost.upTimeApart = (cost.upTimeApart ?? 0) + n),
            );
            if (result === 'stale') cost.stale = (cost.stale ?? 0) + 1;
            else {
              for (const r of rows) {
                const old = before.get(r.id)!;
                const grown = cells!.server.rows.get(r.id)!.blob.length - old;
                if (!old) cost.storedRows++;
                // Base64 of the ciphertext, and an id, a version and an owner for a new row.
                cost.storedBytes += Math.ceil((grown * 4) / 3) + (old ? 0 : 60 + 59);
              }
            }
          }
          if (result !== 'stale') for (const r of rows) sent.set(r.id, r.row);
          return result;
        },
      };
    };

    // ---- the evening before
    const t0 = performance.now();
    for (const name of names) await join(name);
    const capture = async (
      device: FuzzDevice,
      isAutomatic = false,
      writes: { entity: string; field: string }[] = [],
      isRestore = false,
    ): Promise<void> => {
      if (!cells) return;
      cells.captureIntent(
        device.name,
        device.clientId,
        await TestBed.inject(StateSnapshotService).getStateSnapshotAsync(),
        isRestore,
        writes,
        (await player.state()).appState.todayStr,
        isAutomatic && isNewRules ? dayStart + player.day * DAY_MS : undefined,
      );
    };
    const first = devices.get('A')!;
    await player.as(first, async () => {
      await player.setUp();
      await capture(first);
    });
    if (engine !== 'ideal') {
      for (const name of [...names, ...names]) await harness.sync(devices.get(name)!);
    }
    const baseItems = cells ? cells.of('A').store.rows.size : harness.wire.rows.length;
    const eventsBefore = harness.events.length;
    const setUpMs = performance.now() - t0;

    // ---- the day
    isCounting = true;
    const upload = (text: string): void => {
      if (!isCounting) return;
      cost.requests++;
      cost.items++;
      cost.up += text.length;
      pendingSizes.push(
        gzip(text).then((n) => void (cost.upGzip = (cost.upGzip ?? 0) + n)),
      );
    };
    const download = (text: string): void => {
      if (!isCounting) return;
      cost.requests++;
      cost.down += text.length;
      pendingSizes.push(
        gzip(text).then((n) => void (cost.downGzip = (cost.downGzip ?? 0) + n)),
      );
    };
    for (const files of cells ? [cells.folder, cells.file] : []) {
      files.onUpload = upload;
      files.onDownload = download;
      files.onRequest = () => {
        if (isCounting) cost.requests++;
      };
    }
    const provider = harness.fileTransport?.provider;
    if (provider) {
      const { uploadFile, downloadFile, getFileRev } = provider;
      provider.uploadFile = async (...args) => {
        upload(args[1] as string);
        return uploadFile.apply(provider, args);
      };
      provider.downloadFile = async (...args) => {
        const file = await downloadFile.apply(provider, args);
        download(file.dataStr);
        return file;
      };
      provider.getFileRev = async (...args) => {
        if (isCounting) cost.requests++;
        return getFileRev.apply(provider, args);
      };
    }
    /** `~close`, `~lost`, `~late`: every third sync goes wrong like that, `~all` mixes. */
    const faultKind = engine.split('~')[1];
    const random = createRandom(script.seed);
    const setFault = (): void => {
      harness.fault = undefined;
      if (!faultKind || random() > 0.34) return;
      const kinds = ['close', 'lost', 'late'] as const;
      harness.fault = {
        kind: kinds.find((k) => k === faultKind) ?? kinds[Math.floor(random() * 3)],
        left: 1 + Math.floor(random() * 6),
      };
    };
    let isPristineMoved = false;
    // Somebody else restored a backup: "use the restored data".
    harness.importDialogAnswer = 'USE_REMOTE';
    const unrepaired = new Set<string>();
    let actMs = 0;
    let syncMs = 0;
    const clockErrorOf = (d: string): number =>
      engine === 'ideal' ? 0 : (CLOCK_ERROR[d] ?? 0) * 60_000;
    for (const event of script.events) {
      player.day = Math.max(0, Math.floor(event.t / DAY_MS));
      if (event.idle) {
        cost.idleChecks++;
        const isSample =
          harness.fileTransport && isPristineMoved && cost.idleChecks % 25 === 0;
        if (!isSample) continue;
        harness.setTime(Math.round(dayStart + event.t), clockErrorOf(event.d));
        const before = { ...cost };
        await syncAs(player, harness, devices.get(event.d)!);
        await Promise.all(pendingSizes);
        cost.idleSample = (before.idleSample ?? 0) + 1;
        cost.idleDown = (before.idleDown ?? 0) + cost.down - before.down;
        for (const k of [
          'requests',
          'up',
          'down',
          'upGzip',
          'downGzip',
          'items',
        ] as const) {
          cost[k] = before[k] as number;
        }
        continue;
      }
      if (engine === 'ideal' && event.sync) continue;
      harness.setTime(Math.round(dayStart + event.t), clockErrorOf(event.d));
      if (!isPristineMoved) {
        harness.setPristineToday(allDays[0]);
        isPristineMoved = true;
      }
      const device = devices.get(engine === 'ideal' ? 'A' : event.d)!;
      const started = performance.now();
      if (event.restart && engine !== 'ideal') await harness.restart(device);
      if ((event.day && engine !== 'ideal') || event.restart) {
        await player.as(device, () => player.newDay());
      } else if (engine === 'ideal' && event.day) {
        await player.as(device, async () => {
          await player.newDay();
          await player.repairToday();
        });
      }
      if (event.day) unrepaired.add(device.name);
      const { act } = event;
      if (act) {
        await player.as(device, async () => {
          await player.act(act);
          await player.repairToday();
          await capture(
            device,
            act.k === 'morning' || act.k === 'start',
            writesOf(act, player),
            act.k === 'restore',
          );
        });
        actMs += performance.now() - started;
      }
      if (event.sync) {
        // Un-flushed time must be on the device's accumulator while remote ops arrive.
        why = event.sync;
        setFault();
        await syncAs(
          player,
          harness,
          device,
          why === 'change' ? 'upload' : why === 'push' ? 'download' : 'full',
        );
        harness.fault = undefined;
        // The app only turns to the new day once the first sync is through.
        if (unrepaired.delete(device.name)) {
          await player.as(device, () => player.repairToday());
        }
        syncMs += performance.now() - started;
      }
    }
    isCounting = false;
    if (engine === 'today server') {
      const by = new Map<string, Set<string>>();
      for (const o of accepted) {
        for (const e of o.entries) by.set(e, (by.get(e) ?? new Set()).add(o.by));
      }
      const lww = accepted.filter((o) => o.action.endsWith('] LWW Update')).length;
      const late = accepted.filter((o) => o.waited > 60_000).length;
      cost.report = {
        changes: accepted.length,
        twoWrote: Number(new Set(accepted.map((o) => o.by)).size > 1),
        tracked: Number(
          accepted.some((o) => o.action === '[TimeTracking] Sync time spent'),
        ),
        sameEntry: Number([...by.values()].some((d) => d.size > 1)),
        conflict: Number(lww > 0),
        lww,
        late,
        lateDay: Number(late > 0),
      };
    }

    // ---- what everybody ends up with, a new device included
    const final: Record<string, Seen> = {};
    if (engine !== 'ideal') {
      for (const name of [...names, ...names])
        await syncAs(player, harness, devices.get(name)!);
      const fresh = await join('F');
      await player.as(fresh, () => player.newDay());
      await syncAs(player, harness, fresh);
    }
    const strict: string[] = [];
    if (harness.simple) {
      const ours = [...devices.keys()].filter((name) => harness.simple!.has(name));
      for (const name of ours.slice(1))
        strict.push(
          ...harness.simple
            .differences(ours[0], name)
            .map((d) => `${ours[0]}${name} ${d}`),
        );
    }
    for (const [name, device] of devices) {
      final[name] = whatIsSeen(
        await harness.syncedState(device),
        allDays[nDays - 1],
        allDays,
      );
    }
    await Promise.all(pendingSizes);
    if (cells && engine.startsWith('new file'))
      cost.fileBytes = cells.file.content.length;
    if (cells && engine.startsWith('new folder')) {
      cost.fileBytes = [...cells.folder.files.values()].reduce(
        (sum, f) => sum + f.length,
        0,
      );
    }
    if (provider) cost.fileBytes = await filesSize(provider);
    return {
      engine,
      final,
      strict,
      faults: harness.faults,
      events: harness.events
        .slice(eventsBefore)
        .map((e) => `${e.device} ${e.kind}: ${e.detail.slice(0, 200)}`),
      cost,
      skipped: player.skipped,
      errors: [...errors],
      ambiguous: [...player.ambiguous],
      ms: {
        setUp: Math.round(setUpMs),
        acts: Math.round(actMs),
        syncs: Math.round(syncMs),
      },
      baseItems,
    };
  });

/** One sync with the device's own un-flushed time in place, as in the running app. */
const syncAs = async (
  player: Player,
  harness: SyncFuzzHarness,
  device: FuzzDevice,
  path: 'full' | 'upload' | 'download' = 'full',
): Promise<void> => {
  const original = harness.as.bind(harness);
  // `harness.sync` enters the device itself; route that through the player once.
  harness.as = (async (d: FuzzDevice, fn: () => Promise<unknown>) => {
    harness.as = original;
    return player.as(d, fn);
  }) as typeof harness.as;
  try {
    await harness.sync(device, path);
  } finally {
    harness.as = original;
  }
};
