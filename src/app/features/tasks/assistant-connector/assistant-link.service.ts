import { DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed, toObservable } from '@angular/core/rxjs-interop';
import {
  compressWithGzipToString,
  deriveKeyForSalt,
  lockForLink,
  newLinkSecret,
  newTaskSalt,
} from '@sp/sync-core';
import type { SuperSyncProvider } from '@sp/sync-providers/super-sync';
import { nanoid } from 'nanoid';
import { debounceTime, filter, merge, pairwise, skipUntil } from 'rxjs';
import { Store } from '@ngrx/store';
import { Log } from '../../../core/log';
import { SyncBusyService } from '../../../imex/sync/sync-busy.service';
import { SyncWrapperService } from '../../../imex/sync/sync-wrapper.service';
import { StateSnapshotService } from '../../../op-log/backup/state-snapshot.service';
import { LOCK_NAMES } from '../../../op-log/core/operation-log.const';
import { TaskTextsService } from '../../../op-log/encryption/task-texts.service';
import { openPartOfState } from '../../../op-log/encryption/task-texts.util';
import { OperationLogStoreService } from '../../../op-log/persistence/operation-log-store.service';
import { SyncProviderId } from '../../../op-log/sync-providers/provider.const';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { LockService } from '../../../op-log/sync/lock.service';
import { OperationEncryptionService } from '../../../op-log/sync/operation-encryption.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { VectorClockService } from '../../../op-log/sync/vector-clock.service';
import { AssistantLinksConfig } from '../../config/global-config.model';
import { selectSyncConfig } from '../../config/store/global-config.reducer';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { GlobalConfigService } from '../../config/global-config.service';

/** Kept beside the synced setting, as a restored backup could bring an old one back. */
const LAST_KEY = 'sp-assistant-links';
const AFTER_SYNC_MS = 300;

type Link = AssistantLinksConfig['links'][string];

/**
 * Lets an assistant's server take part in sync like one more device, without the password: it gets
 * finished keys that open the tasks and nothing else, and the state to start from.
 */
@Injectable({ providedIn: 'root' })
export class AssistantLinkService {
  private _config = inject(GlobalConfigService);
  private _store = inject(Store);
  private _dataInit = inject(DataInitStateService);
  private _texts = inject(TaskTextsService);
  private _providers = inject(SyncProviderManager);
  private _sync = inject(SyncWrapperService);
  private _syncBusy = inject(SyncBusyService);
  private _log = inject(OperationLogStoreService);
  private _flush = inject(OperationWriteFlushService);
  private _lock = inject(LockService);
  private _clock = inject(VectorClockService);
  private _state = inject(StateSnapshotService);
  private _encryption = inject(OperationEncryptionService);
  private _destroyRef = inject(DestroyRef);
  private _busy: Promise<unknown> = Promise.resolve();
  /** What the servers have from this device since it was opened: link, salt and start. */
  private _handed = new Set<string>();

  constructor() {
    const last = localStorage.getItem(LAST_KEY);
    if (last) this._take(JSON.parse(last) as AssistantLinksConfig);
    // At once, not with the next round of change detection: an upload can follow right away.
    this._store
      .select(selectSyncConfig)
      .pipe(skipUntil(this._dataInit.isAllDataLoadedInitially$), takeUntilDestroyed())
      .subscribe(({ assistant: synced }) => {
        const known = this._texts.links();
        if (synced && synced.n >= (known?.n ?? 0)) this._take(synced);
        // A restored backup or an older app doesn't know of it.
        else if (known) queueMicrotask(() => this._change(known));
      });
    merge(
      this._sync.isSyncInProgress$.pipe(
        pairwise(),
        filter(([was, is]) => was && !is),
      ),
      toObservable(this._texts.known),
      toObservable(this._texts.links),
    )
      .pipe(debounceTime(AFTER_SYNC_MS), takeUntilDestroyed(this._destroyRef))
      .subscribe(() => {
        this._handOver().catch((e: unknown) =>
          Log.log('Assistant link: will try again', {
            reason: e instanceof Error ? e.name : 'unknown',
          }),
        );
      });
  }

  async connect(url: string): Promise<string> {
    await this._syncNow();
    const { provider, key } = await this._superSync();
    // What do the salts have behind them that older versions have used so far?
    for (let seq = 0, more = true; more; ) {
      const page = await provider.downloadOps(seq, undefined, 500);
      const ops = page.ops.map(({ op }) => op);
      this._texts.note(
        page.ops,
        await this._encryption.decryptOperations(ops, key),
        true,
      );
      seq = page.ops.at(-1)?.serverSeq ?? seq;
      more = page.hasMore && !!page.ops.length;
    }
    const id = nanoid();
    const link: Link = { url, secret: newLinkSecret() };
    const { token } = await this._post<{ token: string }>(link, 'connect', {
      link: id,
      secret: link.secret,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    const now = this._texts.links();
    this._change({
      v: 1,
      n: (now?.n ?? 0) + 1,
      taskSalt: now?.taskSalt || newTaskSalt(),
      links: { ...now?.links, [id]: link },
    });
    await this._syncNow();
    await this._handOver();
    return token;
  }

  /** The keys that this assistant had open nothing that is written from now on. */
  async disconnect(id: string): Promise<void> {
    const now = this._texts.links();
    const { [id]: gone, ...links } = now?.links ?? {};
    if (!now || !gone) return;
    const taskSalt = Object.keys(links).length ? newTaskSalt() : '';
    this._change({ v: 1, n: now.n + 1, taskSalt, links });
    await this._syncNow();
    await this._post(gone, 'disconnect', { link: id });
    await this._handOver();
  }

  private _change(assistant: AssistantLinksConfig): void {
    this._take(assistant);
    this._config.updateSection('sync', { assistant }, true);
  }

  private _take(assistant: AssistantLinksConfig): void {
    // From a newer app: that one has to do it.
    if (assistant.v !== 1) return;
    localStorage.setItem(LAST_KEY, JSON.stringify(assistant));
    if (JSON.stringify(assistant) === JSON.stringify(this._texts.links())) return;
    this._texts.links.set(assistant);
    if (!assistant.taskSalt) this._texts.forget();
  }

  /** Runs after each sync, and sends only what a server doesn't have yet. */
  private _handOver(): Promise<void> {
    const run = this._busy.then(async () => {
      const config = this._texts.links();
      if (!config?.taskSalt) return;
      const { provider, key } = await this._superSync();
      const { tasks, closed, needsStartFrom, isOwnClosed } = this._texts.known();
      for (const [id, link] of Object.entries(config.links)) {
        const keys: Record<string, string> = {};
        for (const salt of [config.taskSalt, ...tasks]) {
          if (this._handed.has(`${id} ${salt} ${needsStartFrom}`)) continue;
          const text = await deriveKeyForSalt(key, salt);
          keys[salt] = await lockForLink(link.secret, id, `key ${salt}`, text);
        }
        // An older version has put a login behind a salt whose key is there already.
        const drop = closed.filter((salt) => !this._handed.has(`${id} -${salt}`));
        if (!Object.keys(keys).length && !drop.length && !isOwnClosed) continue;
        const { startSeq } = await this._post<{ startSeq: number | null }>(link, 'keys', {
          link: id,
          keys,
          drop,
          taskSalt: config.taskSalt,
        });
        if (startSeq === null || startSeq < needsStartFrom || isOwnClosed)
          await this._leaveStart(id, link, provider, startSeq === null);
        Object.keys(keys).forEach((s) =>
          this._handed.add(`${id} ${s} ${needsStartFrom}`),
        );
        drop.forEach((salt) => this._handed.add(`${id} -${salt}`));
      }
      if (isOwnClosed) this._texts.startIsLeft();
    });
    this._busy = run.catch(() => undefined);
    return run;
  }

  /** The state at one point of the server's log: with all of it up to there, and nothing more. */
  private async _leaveStart(
    id: string,
    link: Link,
    provider: SuperSyncProvider,
    isFirst: boolean,
  ): Promise<void> {
    for (let i = 0; i < 5; i++) {
      await this._syncNow();
      await this._flush.flushPendingWrites();
      const start = await this._lock.request(LOCK_NAMES.OPERATION_LOG, async () => {
        if ((await this._log.getUnsynced()).length) return undefined;
        const seq = await provider.getLastServerSeq();
        const config = this._config.cfg();
        if (!config) return undefined;
        const state = await this._state.getStateSnapshotForOperationLogAsync();
        return {
          seq,
          state: openPartOfState({ ...state, globalConfig: config }),
          clock: await this._clock.getCurrentVectorClock(),
          importAuthor: (await this._log.getLatestFullStateOp())?.clientId,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
      });
      if (!start) continue;
      const { seq } = start;
      const packed = await compressWithGzipToString(JSON.stringify(start));
      const locked = await lockForLink(link.secret, id, `start ${seq}`, packed);
      await this._post(link, 'start', {
        link: id,
        seq,
        start: locked,
        why: this._texts.known().why ?? (isFirst ? 'connected' : 'unknown'),
      });
      return;
    }
    throw new Error('Still busy');
  }

  private async _superSync(): Promise<{ provider: SuperSyncProvider; key: string }> {
    const provider = this._providers.getActiveProvider();
    if (provider?.id !== SyncProviderId.SuperSync) throw new Error('No SuperSync');
    const key = (await (provider as SuperSyncProvider).privateCfg.load())?.encryptKey;
    if (!key) throw new Error('No password');
    return { provider: provider as SuperSyncProvider, key };
  }

  private async _syncNow(): Promise<void> {
    for (let pause = 300; pause < 10_000; pause *= 2) {
      while (this._syncBusy.isBusy) await wait(50);
      await this._sync.sync();
      if (!(await this._log.getUnsynced()).length) return;
      await wait(pause);
    }
    throw new Error('Sync did not finish');
  }

  private async _post<T>({ url }: Link, what: string, body: object): Promise<T> {
    const { provider } = await this._superSync();
    const { accessToken } = (await provider.privateCfg.load()) ?? {};
    const response = await fetch(`${url}/link/${what}`, {
      method: 'POST',
      headers: {
        ['content-type']: 'application/json',
        authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`Assistant link: ${response.status}`);
    return (await response.json()) as T;
  }
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
