import { computed, DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { nanoid } from 'nanoid';
import { firstValueFrom } from 'rxjs';
import { asyncScheduler, filter, pairwise, throttleTime } from 'rxjs';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { DateService } from '../../../core/date/date.service';
import { Log } from '../../../core/log';
import { SyncWrapperService } from '../../../imex/sync/sync-wrapper.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { isArchiveAffectingAction } from '../../../op-log/apply/archive-operation-handler.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { StateSnapshotService } from '../../../op-log/backup/state-snapshot.service';
import { OperationLogStoreService } from '../../../op-log/persistence/operation-log-store.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { SyncProviderId } from '../../../op-log/sync-providers/provider.const';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { waitUntilOutsideSyncWindow } from '../../../util/wait-until-outside-sync-window';
import { GlobalConfigService } from '../../config/global-config.service';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { Task } from '../task.model';
import {
  fromBase64,
  lock,
  MailboxCopy,
  MailboxKey,
  MailboxRequest,
  MailboxResult,
  MailboxTask,
  tidy,
  toBase64,
  toMailboxTask,
  unlock,
} from './mailbox-model';
import { MailboxToolsService } from './mailbox-tools.service';
import type { SuperSyncProvider } from '@sp/sync-providers/super-sync';

const DEVICE_KEY = 'sp-agent-mailbox-device';
/** What this device has carried out, but not reported yet: kept over a restart. */
const RECEIPTS_KEY = 'sp-agent-mailbox-receipts';
/** What the server has of the archive, so that it is only sent when it has changed. */
const SENT_KEY = 'sp-agent-mailbox-sent';
const COPY_INTERVAL_MS = 60_000;
const UPCOMING_DAYS = 14;

interface Waiting {
  id: string;
  locked: string;
  isAgain: boolean;
  isElsewhere: boolean;
}
interface Sent {
  /** The last change in this device's log that the server's copy of the archive knows. */
  seq: number;
  prints: Record<string, string>;
}

/** Trial: leaves a locked copy for an assistant, and carries out what it asks for. */
@Injectable({ providedIn: 'root' })
export class AgentMailboxService {
  private _config = inject(GlobalConfigService);
  private _providers = inject(SyncProviderManager);
  private _sync = inject(SyncWrapperService);
  private _syncTrigger = inject(SyncTriggerService);
  private _dataInit = inject(DataInitStateService);
  private _hydration = inject(HydrationStateService);
  private _flush = inject(OperationWriteFlushService);
  private _log = inject(OperationLogStoreService);
  private _state = inject(StateSnapshotService);
  private _repeat = inject(TaskRepeatCfgService);
  private _dates = inject(DateService);
  private _tools = inject(MailboxToolsService);
  private _destroyRef = inject(DestroyRef);

  private _key = computed<MailboxKey | null>(
    () => this._config.sync()?.assistantKey ?? null,
  );
  private _isStopped = false;
  private _busy: Promise<unknown> = Promise.resolve();
  /** For the measurements: how long the last round took, by part. */
  readonly times: Record<string, number> = {};

  start(): void {
    this._destroyRef.onDestroy(() => (this._isStopped = true));
    void this._listen();
    this._sync.isSyncInProgress$
      .pipe(
        pairwise(),
        filter(([was, is]) => was && !is && !!this._key()),
        throttleTime(COPY_INTERVAL_MS, asyncScheduler, { leading: true, trailing: true }),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe(() => void this.leaveCopy());
  }

  /** What the settings would do. Answers the assistant's token. */
  async connect(url: string): Promise<string> {
    let key = this._key();
    if (!key) {
      key = { v: 1, key: toBase64(crypto.getRandomValues(new Uint8Array(32))), url };
      this._config.updateSection('sync', { assistantKey: key }, true);
    }
    const { token } = await this._post<{ token: string }>('/app/connect', {
      key: key.key,
    });
    localStorage.removeItem(SENT_KEY);
    await this._syncNow();
    await this.leaveCopy();
    return token;
  }

  leaveCopy(): Promise<void> {
    return this._alone(async () => {
      if (this._key() && (await this._hasNothingToSend())) await this._report([]);
    });
  }

  /** One device empties the whole mailbox, in order: requests can build on each other. */
  carryOut(): Promise<void> {
    return this._alone(async () => {
      const key = this._key();
      if (!key) return;
      const from = performance.now();
      // First what the others did, so that `was` is compared with the newest state.
      await this._syncNow();
      this.times['syncBefore'] = performance.now() - from;
      const { requests } = await this._post<{ requests: Waiting[] }>('/app/claim', {
        device: deviceId(),
      });
      if (!requests.length) return;
      const receipts = readJson<Record<string, MailboxResult>>(RECEIPTS_KEY, {});
      const done: { id: string; locked: string }[] = [];
      const start = performance.now();
      for (const request of requests) {
        const { id } = request;
        receipts[id] ??= await this._carryOutOne(key, request);
        localStorage.setItem(RECEIPTS_KEY, JSON.stringify(receipts));
        done.push({
          id,
          locked: toBase64(await lock(key.key, `result ${id}`, receipts[id])),
        });
      }
      this.times['carryOut'] = performance.now() - start;
      const send = performance.now();
      await this._syncNow();
      this.times['syncAfter'] = performance.now() - send;
      await this._report(done);
      localStorage.removeItem(RECEIPTS_KEY);
      this.times['all'] = performance.now() - from;
    });
  }

  private async _carryOutOne(
    key: MailboxKey,
    { id, locked, isAgain, isElsewhere }: Waiting,
  ): Promise<MailboxResult> {
    let request: MailboxRequest;
    try {
      request = await unlock(key.key, `request ${id}`, fromBase64(locked));
    } catch {
      return { results: [{ error: 'The app could not open the request' }] };
    }
    do {
      await waitUntilOutsideSyncWindow(() => this._hydration.isInSyncWindow());
    } while (this._hydration.isInSyncWindow());
    const result = await this._tools.run(request, isAgain, isElsewhere);
    // Changes that follow from it come a moment later, then all has to be on disk.
    await new Promise((r) => setTimeout(r, 0));
    await this._flush.flushPendingWrites();
    return result;
  }

  /** Waits at the server for requests. In a product, the socket that sync has open does this. */
  private async _listen(): Promise<void> {
    await firstValueFrom(this._dataInit.isAllDataLoadedInitially$);
    await firstValueFrom(this._syncTrigger.afterInitialSyncDoneStrict$);
    while (!this._isStopped) {
      try {
        if (!this._key() || !this._isSuperSync()) {
          await wait(1000);
          continue;
        }
        const { isWaiting, isCopyOld } = await this._post<{
          isWaiting: boolean;
          isCopyOld: boolean;
        }>('/app/wait', { device: deviceId() });
        if (isWaiting) await this.carryOut();
        else if (isCopyOld) {
          await this._syncNow();
          await this.leaveCopy();
        }
      } catch (e) {
        Log.log('Agent mailbox: will try again', {
          reason: e instanceof Error ? e.name : 'unknown',
        });
        await wait(2000);
      }
    }
  }

  /** The new copy travels with the results, so the assistant never sees one without the other. */
  private async _report(done: { id: string; locked: string }[]): Promise<void> {
    const key = this._key() as MailboxKey;
    const from = performance.now();
    const seq = await this._provider().getLastServerSeq();
    const parts: Record<string, string> = {
      live: toBase64(await lock(key.key, 'live', await this._copy())),
    };
    const sent = readJson<Sent>(SENT_KEY, { seq: 0, prints: {} });
    const last = await this._log.getLastSeq();
    if (!sent.seq || (await this._isArchiveTouched(sent.seq))) {
      const { archiveYoung, archiveOld } = await this._state.getStateSnapshotAsync();
      for (const [name, archive] of Object.entries({ archiveYoung, archiveOld })) {
        const tasks = Object.values(
          (archive as { task: { entities: Record<string, Task> } }).task.entities,
        ).map(toMailboxTask);
        const print = await hash(tasks);
        if (sent.prints[name] === print) continue;
        sent.prints[name] = print;
        parts[name] = toBase64(await lock(key.key, name, tasks));
      }
    }
    this.times['copy'] = performance.now() - from;
    this.times['copyBytes'] = Object.values(parts).reduce((n, p) => n + p.length, 0);
    await this._post('/app/done', { device: deviceId(), seq, done, parts });
    localStorage.setItem(SENT_KEY, JSON.stringify({ ...sent, seq: last }));
  }

  private async _copy(): Promise<MailboxCopy> {
    const s = this._state.getStateSnapshot();
    const all = (slice: unknown): Record<string, unknown>[] =>
      Object.values((slice as { entities: Record<string, never> }).entities);
    return {
      v: 1,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      startOfNextDayDiffMs: this._dates.getStartOfNextDayDiffMs(),
      at: Date.now(),
      tasks: (all(s.task) as object[]).map(toMailboxTask),
      upcoming: await this._upcoming(),
      projects: all(s.project).map((p) =>
        tidy(p, ['id', 'title', 'isArchived', 'isHiddenFromMenu']),
      ),
      tags: all(s.tag).map((t) => tidy(t, ['id', 'title'])),
      notes: all(s.note).map((n) =>
        tidy(n, ['id', 'content', 'projectId', 'isPinnedToToday']),
      ),
      repeating: all(s.taskRepeatCfg).map((c) =>
        tidy(
          c,
          Object.keys(c).filter((k) => !k.startsWith('lastTaskCreation')),
        ),
      ),
    };
  }

  /** Without it, an assistant that asks in the morning would not see the day's repeating tasks. */
  private async _upcoming(): Promise<MailboxTask[]> {
    const found = new Map<string, MailboxTask>();
    const today = this._dates.getLogicalTodayDate().getTime();
    for (let i = 0; i <= UPCOMING_DAYS; i++) {
      const day = new Date(today).setDate(new Date(today).getDate() + i);
      const cfgs = await firstValueFrom(
        this._repeat.getAllUnprocessedRepeatableTasks$(day),
      );
      for (const cfg of cfgs)
        for (const action of await this._repeat._getActionsForTaskRepeatCfg(cfg, day))
          if (action.type === TaskSharedActions.addTask.type) {
            const { task } = action as ReturnType<typeof TaskSharedActions.addTask>;
            if (task.dueDay === getDbDateStr(day))
              found.set(task.id, toMailboxTask({ ...task, created: undefined }));
          }
    }
    return [...found.values()];
  }

  private async _isArchiveTouched(since: number): Promise<boolean> {
    const live = this._state.getStateSnapshot().task as { entities: object };
    return (await this._log.getOpsAfterSeq(since)).some(
      ({ op }) =>
        isArchiveAffectingAction({ type: op.actionType }) &&
        (op.opType !== 'UPD' || !((op.entityId ?? '') in live.entities)),
    );
  }

  private async _syncNow(): Promise<void> {
    for (let i = 0; i < 40; i++) {
      const result = await this._sync.sync();
      if (result !== 'HANDLED_ERROR' && (await this._hasNothingToSend())) return;
      await wait(100);
    }
    throw new Error('Sync did not finish');
  }

  private async _hasNothingToSend(): Promise<boolean> {
    return !(await this._log.getUnsynced()).length;
  }

  /** One at a time, also between the tabs of a browser. */
  private _alone(work: () => Promise<void>): Promise<void> {
    const run = this._busy.then(() =>
      navigator.locks
        ? navigator.locks.request('sp-agent-mailbox', () => work())
        : work(),
    );
    this._busy = run.catch(() => undefined);
    return run as Promise<void>;
  }

  private _isSuperSync(): boolean {
    return this._providers.getActiveProvider()?.id === SyncProviderId.SuperSync;
  }

  private _provider(): SuperSyncProvider {
    return this._providers.getActiveProvider() as SuperSyncProvider;
  }

  private async _post<T>(path: string, body: unknown): Promise<T> {
    const cfg = await this._provider().privateCfg.load();
    const response = await fetch(`${(this._key() as MailboxKey).url}${path}`, {
      method: 'POST',
      headers: {
        ['content-type']: 'application/json',
        authorization: `Bearer ${cfg?.accessToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Mailbox: ${response.status}`);
    return response.json() as Promise<T>;
  }
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const readJson = <T>(key: string, or: T): T =>
  JSON.parse(localStorage.getItem(key) ?? 'null') ?? or;
const hash = async (value: unknown): Promise<string> =>
  toBase64(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(JSON.stringify(value)),
      ),
    ),
  );
const deviceId = (): string => {
  const id = localStorage.getItem(DEVICE_KEY) ?? nanoid();
  localStorage.setItem(DEVICE_KEY, id);
  return id;
};
