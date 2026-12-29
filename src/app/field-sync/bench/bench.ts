import { Injector, ProviderToken } from '@angular/core';
import { Action, Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { filter, take } from 'rxjs/operators';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { INBOX_PROJECT } from '../../features/project/project.const';
import { DEFAULT_TASK, Task } from '../../features/tasks/task.model';
import { TaskService } from '../../features/tasks/task.service';
import { TimeTrackingActions } from '../../features/time-tracking/store/time-tracking.actions';
import { WorkContextType } from '../../features/work-context/work-context.model';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../../util/get-db-date-str';
import { DateService } from '../../core/date/date.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { SyncConfig } from '../../features/config/global-config.model';
import { SyncConfigService } from '../../imex/sync/sync-config.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { BackupService } from '../../op-log/backup/backup.service';
import { StateSnapshotService } from '../../op-log/backup/state-snapshot.service';
import { ImmediateUploadService } from '../../op-log/sync/immediate-upload.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { WsTriggeredDownloadService } from '../../op-log/sync/ws-triggered-download.service';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { WrappedProviderService } from '../../op-log/sync-providers/wrapped-provider.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import {
  compare,
  Player,
  PlayerHost,
  Seen,
  whatIsSeen,
} from '../../op-log/testing/integration/sync-fuzz/days-player';
import {
  Act,
  DayEvent,
  DayScript,
  makeDay,
  Mode,
} from '../../op-log/testing/integration/sync-fuzz/days-script';
import { automatically } from '../../util/automatic-action';
import { IS_FIELD_SYNC } from '../is-field-sync.const';
import { FieldSyncEngineService } from '../field-sync-engine.service';
import type { FieldSyncFileProvider } from '../field-sync-file-adapter.service';

/** What a device has in memory beside the app, to go on after a restart. */
interface Carried {
  pending: [string, { id: string; duration: number; date: string }[]][];
  contexts: [string, [string, ['PROJECT' | 'TAG', string]][]][];
  skipped: string[];
  ambiguous: string[];
}

/**
 * Plays the scripted days of the simulation in the running app, on either engine. Only in
 * the bench builds. The driver is `tools/field-sync/bench-days.mjs`.
 */
export class Bench {
  private _player!: Player;
  private _dayStart = 0;
  private _isAutomatic = false;
  backup = '';
  /** Since the page was opened, until the app has its data. */
  loadedAt = 0;

  constructor(private readonly _injector: Injector) {
    this._get(DataInitStateService)
      .isAllDataLoadedInitially$.pipe(filter(Boolean), take(1))
      .subscribe(() => (this.loadedAt = performance.now()));
  }

  private _get<T>(token: ProviderToken<T>): T {
    return this._injector.get(token);
  }

  makeDay(seed: number, profile: string, mode: Mode): DayScript {
    return makeDay(seed, profile, mode);
  }

  async init(options: {
    name: string;
    isIdeal: boolean;
    dayStart: number;
    carried?: Carried;
  }): Promise<void> {
    await firstValueFrom(
      this._get(DataInitStateService).isAllDataLoadedInitially$.pipe(filter(Boolean)),
    );
    if (IS_FIELD_SYNC) {
      // The server's clock is the real one, the simulated day another: what the device
      // is off by is given, as a server of that day would have told it.
      const engine = this._get(FieldSyncEngineService);
      const set = engine.setServerTime.bind(engine);
      engine.setServerTime = (_time, askedAt, answeredAt) => {
        const middle = (askedAt + answeredAt) / 2;
        const { __error = 0 } = globalThis as { __error?: number };
        set(middle - __error, askedAt, answeredAt);
      };
    }
    const store = this._get(Store);
    const host: PlayerHost = {
      current: { name: options.name },
      inject: (token) => this._get(token),
      state: () => firstValueFrom(store) as Promise<unknown>,
      dispatch: async (action: Action) => {
        if (this._isAutomatic) automatically(() => store.dispatch(action));
        else store.dispatch(action);
      },
      as: (_device, fn) => fn(),
      backup: async () => {
        const data = await this._get(BackupService).loadCompleteBackup(true);
        this.backup = JSON.stringify(data);
      },
      restore: () =>
        this._get(BackupService).importCompleteBackup(
          JSON.parse(this.backup),
          false,
          true,
          true,
        ),
    };
    this._dayStart = options.dayStart;
    // The app saves tracked time in the same way with both engines.
    const kind = options.isIdeal ? 'ideal' : 'today server';
    this._player = new Player(host, kind, options.dayStart);
    const { carried } = options;
    if (!carried) return;
    for (const [name, value] of carried.pending) this._player.pending.set(name, value);
    for (const [name, value] of carried.contexts)
      this._player.contexts.set(name, new Map(value));
    this._player.skipped.push(...carried.skipped);
    for (const id of carried.ambiguous) this._player.ambiguous.add(id);
  }

  carried(): Carried {
    const { pending, contexts, skipped, ambiguous } = this._player;
    return {
      pending: [...pending],
      contexts: [...contexts].map(([name, map]) => [name, [...map]]),
      skipped,
      ambiguous: [...ambiguous],
    };
  }

  private _run<T>(fn: () => Promise<T>): Promise<T> {
    return this._player.as(this._player.harness.current!, fn);
  }

  flush(): Promise<void> {
    return this._get(OperationWriteFlushService).flushPendingWrites();
  }

  async setUp(): Promise<void> {
    await this._run(() => this._player.setUp());
    await this.flush();
  }

  /** The app turns to the new day by itself. This only waits for it, and helps if need be. */
  private async _turnDay(): Promise<void> {
    const today = this._player.dayStr(0);
    for (let i = 0; i < 30; i++) {
      const { appState } = await this._player.state();
      if (appState.todayStr === today) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    this._isAutomatic = true;
    await this._run(() => this._player.newDay()).finally(
      () => (this._isAutomatic = false),
    );
  }

  /** Returns how long the act itself took, until it was on disk. */
  async act(event: DayEvent, isTurning: boolean): Promise<number> {
    this._player.day = Math.max(0, Math.floor(event.t / 86_400_000));
    if (isTurning) await this._turnDay();
    const { act } = event;
    if (!act) return 0;
    const from = performance.now();
    // As the app marks it, see `automatic-action.ts`.
    this._isAutomatic = act.k === 'morning' || act.k === 'start';
    await this._run(() => this._player.act(act as Act)).finally(
      () => (this._isAutomatic = false),
    );
    await this.flush();
    return performance.now() - from;
  }

  // --------------------------------------------------------------- a lot of tasks

  /** Imports a backup with this many tasks, as somebody who has used the app for years. */
  async fill(live: number, archived: number): Promise<void> {
    const backups = this._get(BackupService);
    const data = await backups.loadCompleteBackup(true);
    const state = JSON.parse(JSON.stringify(data.data)) as Record<string, never>;
    const task = state['task'] as { ids: string[]; entities: Record<string, Task> };
    const old = (state['archiveYoung'] as { task: typeof task }).task;
    const inbox = (
      state['project'] as { entities: Record<string, { taskIds: string[] }> }
    ).entities[INBOX_PROJECT.id];
    const now = Date.now();
    const ago = (minutes: number): number => {
      const ms = minutes * 60_000;
      return now - ms;
    };
    const words = 'call mail fix plan review invoice notes draft garden report'.split(
      ' ',
    );
    const day = (n: number): string => {
      const ms = n * 86_400_000;
      return getDbDateStr(new Date(now - ms));
    };
    for (let i = 0; i < live + archived; i++) {
      const isOld = i >= live;
      const id = `filled-${i}`.padEnd(21, 'x');
      const days = i % 4;
      const entity: Task = {
        ...DEFAULT_TASK,
        id,
        title: Array.from({ length: 5 }, (_, w) => words[(i + w) % 10]).join(' '),
        projectId: INBOX_PROJECT.id,
        created: ago(i),
        timeEstimate: 3_600_000,
        ...(i % 3 ? {} : { notes: words.join(' ').repeat(1 + (i % 5)) }),
        ...(i % 2 || isOld ? {} : { dueDay: day(-(1 + (i % 60))) }),
        timeSpentOnDay: Object.fromEntries(
          Array.from({ length: days }, (_, d) => [day(d + 1), 600_000]),
        ),
        timeSpent: days * 600_000,
        ...(isOld ? { isDone: true, doneOn: ago(i) } : {}),
      };
      const into = isOld ? old : task;
      into.ids.push(id);
      into.entities[id] = entity;
      if (!isOld) inbox.taskIds.push(id);
    }
    await backups.importCompleteBackup(state as never, true, true, true);
    await this.flush();
  }

  async counts(): Promise<{ live: number; archived: number }> {
    const { task, archiveYoung, archiveOld } =
      await this._get(StateSnapshotService).getStateSnapshotAsync();
    return {
      live: (task as { ids: string[] }).ids.length,
      archived: archiveYoung.task.ids.length + archiveOld.task.ids.length,
    };
  }

  /** How long the page is busy with a change, and how long until it is on disk. */
  async measureActs(
    kind: 'title' | 'tick' | 'add',
    n: number,
  ): Promise<{ busy: number[]; saved: number[] }> {
    const store = this._get(Store);
    const root = (await firstValueFrom(store)) as { tasks: { entities: object } };
    const tasks = Object.values(root.tasks.entities) as Task[];
    const today = this._get(DateService).todayStr();
    const busy: number[] = [];
    const saved: number[] = [];
    for (let i = 0; i < n; i++) {
      const task = tasks[(i * 37) % tasks.length];
      const from = performance.now();
      if (kind === 'title')
        store.dispatch(
          TaskSharedActions.updateTask({
            task: { id: task.id, changes: { title: `changed ${i}` } },
          }),
        );
      else if (kind === 'tick')
        store.dispatch(
          TimeTrackingActions.addTimeSpent({
            task,
            date: today,
            duration: 1000,
            isFromTrackingReminder: false,
          }),
        );
      else
        store.dispatch(
          TaskSharedActions.addTask({
            task: {
              ...DEFAULT_TASK,
              id: `added-${Date.now()}-${i}`,
              title: `new ${i}`,
              projectId: INBOX_PROJECT.id,
            },
            workContextId: INBOX_PROJECT.id,
            workContextType: WorkContextType.PROJECT,
            isAddToBacklog: false,
            isAddToBottom: false,
          }),
        );
      // What was put off until right after the change belongs to it.
      await new Promise<void>((resolve) => {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => resolve();
        port2.postMessage(0);
      });
      busy.push(performance.now() - from);
      await this.flush();
      saved.push(performance.now() - from);
      await new Promise((r) => setTimeout(r, 20));
    }
    return { busy, saved };
  }

  rename(id: string, title: string): void {
    this._get(Store).dispatch(
      TaskSharedActions.updateTask({ task: { id, changes: { title } } }),
    );
  }

  async waitForTitle(id: string, title: string): Promise<number> {
    await firstValueFrom(
      this._get(Store).pipe(
        filter(
          (root) =>
            (root as { tasks: { entities: Record<string, Task> } }).tasks.entities[id]
              ?.title === title,
        ),
      ),
    );
    return Date.now();
  }

  async connect(superSync: {
    baseUrl: string;
    accessToken: string;
    encryptKey: string;
  }): Promise<void> {
    const { encryptKey, ...rest } = superSync;
    await this._get(SyncConfigService).updateSettingsFromForm(
      {
        isEnabled: true,
        syncProvider: SyncProviderId.SuperSync,
        syncInterval: 3_600_000,
        isManualSyncOnly: false,
        isEncryptionEnabled: true,
        encryptKey,
        superSync: { ...rest, encryptKey, isEncryptionEnabled: true },
      } as unknown as SyncConfig,
      true,
    );
  }

  /** A folder on a WebDAV server, as the dialog saves it. */
  async connectFolder(o: {
    baseUrl: string;
    folder: string;
    userName?: string;
    password?: string;
    encryptKey?: string;
    /** Today's sync has two formats, field sync does not look at this. */
    isSplit?: boolean;
  }): Promise<void> {
    const { baseUrl, folder: syncFolderPath, encryptKey, isSplit } = o;
    const { userName = 'admin', password = 'admin' } = o;
    const encryption = encryptKey ? { encryptKey, isEncryptionEnabled: true } : {};
    await this._get(SyncConfigService).updateSettingsFromForm(
      {
        isEnabled: true,
        syncProvider: SyncProviderId.WebDAV,
        syncInterval: 3_600_000,
        isManualSyncOnly: false,
        isEncryptionEnabled: false,
        ...(isSplit ? { isUseSplitSyncFiles: true } : {}),
        ...encryption,
        webDav: { baseUrl, userName, password, syncFolderPath, ...encryption },
      } as unknown as SyncConfig,
      true,
    );
  }

  /** What a move would do at its end, see `field-sync-stop-sign.ts`. */
  async stopOldVersions(): Promise<string[]> {
    const provider = this._get(SyncProviderManager).getActiveProvider();
    const files =
      await this._get(WrappedProviderService).getOperationSyncCapable(provider);
    return (files as FieldSyncFileProvider).stopOldVersions();
  }

  addTask(title: string): void {
    this._get(TaskService).add(title);
  }
  change(title: string, changes: Partial<Task>): void {
    const task = this._tasks().find((t) => t.title === title);
    if (task) this._get(TaskService).update(task.id, changes);
  }
  private _tasks(): Task[] {
    let tasks: Record<string, Task> = {};
    this._get(Store)
      .pipe(take(1))
      .subscribe((root) => (tasks = root.tasks.entities));
    return Object.values(tasks);
  }
  notes(): Record<string, string> {
    return Object.fromEntries(this._tasks().map((t) => [t.title, t.notes ?? '']));
  }
  /** Whether somebody has signed in, and with which account, for `try-dropbox.mjs`. */
  async signedIn(): Promise<{ provider: string; email?: string } | undefined> {
    const provider = this._get(SyncProviderManager).getActiveProvider();
    if (!provider || !(await provider.isReady())) return undefined;
    const cfg = (await provider.privateCfg.load()) as { accessToken?: string } | null;
    if (provider.id !== SyncProviderId.Dropbox) return { provider: provider.id };
    const answer = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg?.accessToken}` },
    }).catch(() => undefined);
    const { email } = answer?.ok ? await answer.json() : { email: undefined };
    return { provider: provider.id, email };
  }
  /** Takes everything of the trial out of the folder. */
  async cleanUp(): Promise<void> {
    const provider = this._get(SyncProviderManager).getActiveProvider();
    const files =
      await this._get(WrappedProviderService).getOperationSyncCapable(provider);
    await files?.deleteAllData();
  }
  titles(): string[] {
    return this._tasks().map(({ title }) => title);
  }

  /** The same three ways that the app has: a full sync, only up, only down. */
  async sync(path: 'full' | 'upload' | 'download'): Promise<string> {
    // Over files there is only one way.
    const { sync } = this._get(GlobalConfigService).cfg() ?? {};
    if (sync?.syncProvider !== SyncProviderId.SuperSync) path = 'full';
    if (path === 'full') return String(await this._get(SyncWrapperService).sync(true));
    if (path === 'upload') {
      const service = this._get(ImmediateUploadService) as unknown as {
        _performUpload(): Promise<void>;
      };
      await service._performUpload();
    } else {
      const service = this._get(WsTriggeredDownloadService) as unknown as {
        _downloadOpsInner(latestSeq: number): Promise<boolean>;
      };
      await service._downloadOpsInner(Number.MAX_SAFE_INTEGER);
    }
    return path;
  }

  async seen(days: number): Promise<Seen> {
    await this.flush();
    const all = Array.from({ length: days }, (_, day) => this._player.dayAt(day));
    const state = await this._get(StateSnapshotService).getStateSnapshotAsync();
    // Work sessions of earlier days move to the archive at some point. Both are shown.
    type Sessions = Record<string, Record<string, Record<string, object>>>;
    const timeTracking: Sessions = { project: {}, tag: {} };
    for (const part of [
      state.archiveOld.timeTracking,
      state.archiveYoung.timeTracking,
      state.timeTracking,
    ] as unknown as Sessions[])
      for (const type of ['project', 'tag'])
        for (const [id, byDay] of Object.entries(part[type] ?? {}))
          timeTracking[type][id] = { ...timeTracking[type][id], ...byDay };
    return whatIsSeen({ ...state, timeTracking }, all[days - 1], all);
  }

  compare(a: Seen, b: Seen, ignored: string[] = [], isIdeal = false): [string, string][] {
    return compare(a, b, new Set(ignored), isIdeal);
  }
}
