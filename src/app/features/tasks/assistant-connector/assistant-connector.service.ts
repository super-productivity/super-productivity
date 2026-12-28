import { computed, DestroyRef, inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  assistantKeyId,
  AssistantRequest,
  AssistantResult,
  isCryptoSubtleAvailable,
  lockForAssistant,
  newAssistantKey,
  unlockForAssistant,
} from '@sp/sync-core';
import type {
  SuperSyncAssistantAccess,
  SuperSyncAssistantClaim,
  SuperSyncAssistantGrant,
  SuperSyncProvider,
} from '@sp/sync-providers/super-sync';
import { nanoid } from 'nanoid';
import {
  asyncScheduler,
  debounceTime,
  filter,
  firstValueFrom,
  merge,
  pairwise,
  throttleTime,
} from 'rxjs';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { Log } from '../../../core/log';
import { SyncBusyService } from '../../../imex/sync/sync-busy.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { SyncWrapperService } from '../../../imex/sync/sync-wrapper.service';
import { isArchiveAffectingAction } from '../../../op-log/apply/archive-operation-handler.service';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { OperationLogStoreService } from '../../../op-log/persistence/operation-log-store.service';
import { SyncProviderId } from '../../../op-log/sync-providers/provider.const';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { ImmediateUploadService } from '../../../op-log/sync/immediate-upload.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { SuperSyncWebSocketService } from '../../../op-log/sync/super-sync-websocket.service';
import { waitUntilOutsideSyncWindow } from '../../../util/wait-until-outside-sync-window';
import { GlobalConfigService } from '../../config/global-config.service';
import { AssistantChangesService } from './assistant-changes.service';
import { AssistantCopyService, partOf, Sent } from './assistant-copy.service';

const DEVICE_KEY = 'sp-assistant-device';
/** What this device has carried out, but not reported yet: kept over a restart. */
const RECEIPTS_KEY = 'sp-assistant-receipts';
/** Which archives the server got from this device, and up to which change of its log. */
const ARCHIVES_KEY = 'sp-assistant-archives';
/** After a change here: soon enough for somebody who closes the app two seconds later. */
const SEND_AFTER_MS = 300;
const SEND_AT_LATEST_MS = 1000;
/** After news from elsewhere: the device they come from sends them itself, if it can. */
const LOOK_AFTER_MS = 4000;
const LOOK_AGAIN_MS = 60_000;
/** How long closing the app may wait for the last copy. */
const CLOSE_BUDGET_MS = 3000;
/** The server takes this many, then it wants a new full copy. */
const MAX_LATER_PARTS = 100;
/** A request is not begun when another device could take over before it is done. */
const LEASE_RESERVE_MS = 20_000;

type Waiting = SuperSyncAssistantClaim['requests'][number];
interface SentArchives {
  account: string;
  seq: number;
  prints: Record<string, string>;
}

/**
 * Lets assistants read and change tasks through SuperSync while no app is open. After changes it
 * leaves a locked copy on the server, and it carries out what assistants asked for meanwhile.
 */
@Injectable({ providedIn: 'root' })
export class AssistantConnectorService {
  private _config = inject(GlobalConfigService);
  private _providers = inject(SyncProviderManager);
  private _sync = inject(SyncWrapperService);
  private _syncBusy = inject(SyncBusyService);
  private _syncTrigger = inject(SyncTriggerService);
  private _dataInit = inject(DataInitStateService);
  private _hydration = inject(HydrationStateService);
  private _flush = inject(OperationWriteFlushService);
  private _log = inject(OperationLogStoreService);
  private _upload = inject(ImmediateUploadService);
  private _socket = inject(SuperSyncWebSocketService);
  private _changes = inject(AssistantChangesService);
  private _copies = inject(AssistantCopyService);
  private _destroyRef = inject(DestroyRef);

  private _key = computed(() => {
    const key = this._config.sync()?.assistantKey;
    // A key from a newer app: another device does it.
    return key?.v === 1 && isCryptoSubtleAvailable() ? key.copyKey : null;
  });
  private _busy: Promise<unknown> = Promise.resolve();
  /** Does the server have a connection that may read? Known after the first look. */
  private _isWanted = false;
  /** The last full copy and its later parts, as sent by this device since it was opened. */
  private _sent: { base: string; part: number; entries: Sent } | null = null;

  /** Something was changed here since the last copy. */
  private _isChanged = false;

  start(): void {
    void firstValueFrom(this._dataInit.isAllDataLoadedInitially$)
      .then(() => firstValueFrom(this._syncTrigger.afterInitialSyncDoneStrict$))
      .then(() => this._listen());
  }

  private _listen(): void {
    const soon = this._upload.change$.pipe(filter(() => this._isWanted));
    soon
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe(() => (this._isChanged = true));
    merge(
      soon.pipe(debounceTime(SEND_AFTER_MS)),
      // Somebody who types on and on must not hold it back.
      soon.pipe(
        throttleTime(SEND_AT_LATEST_MS, asyncScheduler, {
          leading: false,
          trailing: true,
        }),
      ),
    )
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe(() => this._try(() => this.sendCopy()));
    const syncDone = this._sync.isSyncInProgress$.pipe(
      pairwise(),
      filter(([was, is]) => was && !is),
    );
    const newsTaken = this._hydration.isInSyncWindow$.pipe(
      pairwise(),
      filter(([was, is]) => was && !is),
      debounceTime(LOOK_AFTER_MS),
    );
    merge(
      this._socket.assistantRequest$,
      newsTaken,
      syncDone.pipe(
        throttleTime(LOOK_AGAIN_MS, asyncScheduler, { leading: true, trailing: true }),
      ),
    )
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe(() => this._try(() => this.look()));
    this._try(() => this.look());
  }

  /** What a new connection gets so that it may read: made here, and stored open nowhere else. */
  async grant(access: SuperSyncAssistantAccess): Promise<SuperSyncAssistantGrant> {
    // Another device may have made the key just now.
    if (!this._key()) await this._syncNow();
    const key = this._key() ?? newAssistantKey();
    return { access, key, keyId: await assistantKeyId(key) };
  }

  /**
   * After a new connection was made: it can read at once. And the key goes to the other devices
   * right away, as only a device that has it can carry out what the assistant asks for.
   */
  async startLeavingCopies(copyKey: string): Promise<void> {
    // Only once the server has taken it, or two keys could push each other out.
    if (this._key() !== copyKey)
      this._config.updateSection('sync', { assistantKey: { v: 1, copyKey } }, true);
    this._isWanted = true;
    this._sent = null;
    await this.sendCopy();
    await this._alone(() => this._syncNow());
  }

  switchOff(): void {
    this._isWanted = false;
    this._sent = null;
    if (this._config.sync()?.assistantKey)
      this._config.updateSection('sync', { assistantKey: null }, true);
  }

  /** The app is about to be closed or put to sleep. Never throws, and never holds it for long. */
  async sendBeforeClosing(): Promise<void> {
    if (this._isChanged)
      await Promise.race([this.sendCopy().catch(() => undefined), wait(CLOSE_BUDGET_MS)]);
  }

  sendCopy(): Promise<void> {
    return this._alone(async (provider, key) => {
      if (this._isWanted) await this._send(provider, key, []);
    });
  }

  /** Fetches what assistants asked for, and leaves a new copy if the server's lacks something. */
  look(): Promise<void> {
    return this._alone(async (provider, key) => {
      const keyId = await assistantKeyId(key);
      for (;;) {
        const from = Date.now();
        const claim = await provider.claimAssistantRequests(deviceId(), keyId);
        this._isWanted = !!claim?.isWanted;
        if (!claim) return;
        if (!claim.requests.length) {
          if (claim.isWanted && claim.isBehind) {
            await this._syncNow();
            await this._send(provider, key, []);
          }
          return;
        }
        const until = from + claim.leaseMs - LEASE_RESERVE_MS;
        if (!(await this._carryOut(provider, key, claim.requests, until))) return;
      }
    });
  }

  /** In order, as they can build on each other. False: not all of it could be reported. */
  private async _carryOut(
    provider: SuperSyncProvider,
    key: string,
    requests: Waiting[],
    until: number,
  ): Promise<boolean> {
    // First what the others did, so that `was` is compared with the newest state.
    await this._syncNow();
    const receipts = readJson<Record<string, AssistantResult | null>>(RECEIPTS_KEY, {});
    const keep = (): void => localStorage.setItem(RECEIPTS_KEY, JSON.stringify(receipts));
    const done: { id: string; locked: string }[] = [];
    let isInTime = true;
    for (const request of requests) {
      const { id } = request;
      if (!receipts[id]) {
        await waitUntilOutsideSyncWindow(() => this._hydration.isInSyncWindow());
        // A phone can sleep in the middle; then another device has it by now.
        isInTime = Date.now() < until;
        if (!isInTime) break;
        const isAgain = request.isAgain || id in receipts;
        receipts[id] = null;
        keep();
        receipts[id] = await this._carryOutOne(key, { ...request, isAgain });
        keep();
      }
      done.push({
        id,
        locked: await lockForAssistant(key, `result ${id}`, receipts[id]),
      });
    }
    // Reported only once the changes themselves are safe on the server.
    await this._flush.flushPendingWrites();
    await this._syncNow();
    if (!done.length || !(await this._send(provider, key, done))) return false;
    localStorage.removeItem(RECEIPTS_KEY);
    return isInTime;
  }

  private async _carryOutOne(
    key: string,
    { id, locked, isAgain, isElsewhere }: Waiting,
  ): Promise<AssistantResult> {
    let request: AssistantRequest;
    try {
      request = await unlockForAssistant(key, `request ${id}`, locked);
    } catch {
      return { results: [{ error: 'The app could not open this' }] };
    }
    // Whatever goes wrong with one request, the ones behind it must not wait for ever.
    const result = await this._changes.run(request, isAgain, isElsewhere).catch(() => ({
      results: [{ error: 'The app could not do all of this. Look before trying again' }],
    }));
    // Changes that follow from it come a moment later, then all has to be on disk.
    await wait(0);
    await this._flush.flushPendingWrites();
    return result;
  }

  /** The copy travels with the results, so no answer has one without the other. */
  private async _send(
    provider: SuperSyncProvider,
    key: string,
    done: { id: string; locked: string }[],
  ): Promise<boolean> {
    this._isChanged = false;
    let isWithArchives = false;
    for (let i = 0; i < 4; i++) {
      // Read before the state, which therefore has at least these.
      const seq = await provider.getLastServerSeq();
      const pending = (await this._log.getUnsynced()).map((o) => o.op.id).slice(-1000);
      const { archives, sentArchives, included } = await this._getArchives(
        key,
        isWithArchives,
      );
      const isFull = !this._sent || this._sent.part >= MAX_LATER_PARTS;
      const { part, sent } = partOf(
        await this._copies.build(),
        isFull ? null : this._sent!.entries,
      );
      const next = isFull
        ? { base: nanoid(), part: 0, entries: sent }
        : { base: this._sent!.base, part: this._sent!.part + 1, entries: sent };
      const answer = await provider.sendAssistantCopy({
        keyId: await assistantKeyId(key),
        deviceId: deviceId(),
        base: next.base,
        part: next.part,
        seq,
        included: [...new Set([...included, ...pending])].slice(-1000),
        pending,
        live: await lockForAssistant(key, `live ${next.base} ${next.part}`, part),
        archives,
        prints: sentArchives.prints,
        done,
      });
      if (answer === 'saved') {
        this._sent = next;
        localStorage.setItem(ARCHIVES_KEY, JSON.stringify(sentArchives));
        return true;
      }
      if (answer === 'send_archives') isWithArchives = true;
      else if (answer === 'older') await this._syncNow();
      else if (answer !== 'send_full') {
        if (answer === 'no_copy_wanted') this._isWanted = false;
        Log.log('Assistant connector: the copy was refused', { reason: answer });
        return false;
      }
      this._sent = null;
    }
    this._isChanged = true;
    return false;
  }

  /** The archives are large and change rarely, so they only go up when they did. */
  private async _getArchives(
    key: string,
    isForced: boolean,
  ): Promise<{
    archives: Record<string, string>;
    sentArchives: SentArchives;
    included: string[];
  }> {
    const account = await assistantKeyId(key);
    const stored = readJson<SentArchives | null>(ARCHIVES_KEY, null);
    const before = !isForced && stored?.account === account ? stored : null;
    const last = await this._log.getLastSeq();
    const ops = await this._log.getOpsAfterSeq(before?.seq ?? Math.max(0, last - 500));
    // What this device did itself and the copy therefore has, sent already or not.
    const included = ops.filter((o) => o.source === 'local').map((o) => o.op.id);
    const isTouched =
      !before ||
      (ops.length > 0 && ops[0].seq !== before.seq + 1) ||
      ops.some(
        ({ op }) =>
          /^(SYNC_IMPORT|BACKUP_IMPORT|REPAIR)$/.test(op.opType) ||
          isArchiveAffectingAction({ type: op.actionType }) ||
          op.entityType === 'TASK_REPEAT_CFG',
      );
    if (!isTouched)
      return {
        archives: {},
        sentArchives: before,
        included: included.slice(-1000),
      };
    const archives: Record<string, string> = {};
    const prints: Record<string, string> = {};
    for (const [name, tasks] of Object.entries(await this._copies.archives())) {
      // Devices can disagree by a moment on when an archived task was done.
      prints[name] = await assistantKeyId(
        key + JSON.stringify(tasks.map((t) => ({ ...t, doneOn: 0 }))),
      );
      if (before?.prints[name] !== prints[name])
        archives[name] = await lockForAssistant(key, name, tasks);
    }
    return {
      archives,
      sentArchives: { account, seq: last, prints },
      included: included.slice(-1000),
    };
  }

  private async _syncNow(): Promise<void> {
    // The server has a limit: asking faster makes it worse.
    for (let pause = 500; pause < 20_000; pause *= 1.6) {
      while (this._syncBusy.isBusy) await wait(50);
      const result = await this._sync.sync();
      const isAllSent = !(await this._log.getUnsynced()).length;
      if (result !== 'HANDLED_ERROR' && isAllSent) return;
      await wait(pause);
    }
    throw new Error('Sync did not finish');
  }

  /** Whatever fails is tried again after the next change or sync. */
  private _try(work: () => Promise<void>): void {
    work().catch((e: unknown) =>
      Log.log('Assistant connector: will try again', {
        reason: e instanceof Error ? e.name : 'unknown',
      }),
    );
  }

  /** One at a time, also between the tabs of a browser. Nothing without a key and SuperSync. */
  private _alone(
    work: (provider: SuperSyncProvider, key: string) => Promise<void>,
  ): Promise<void> {
    const inner = async (): Promise<void> => {
      const provider = this._providers.getActiveProvider();
      const key = this._key();
      if (key && provider?.id === SyncProviderId.SuperSync)
        await work(provider as SuperSyncProvider, key);
    };
    const run = this._busy.then(() =>
      navigator.locks
        ? navigator.locks.request('sp-assistant-connector', inner)
        : inner(),
    );
    this._busy = run.catch(() => undefined);
    return run as Promise<void>;
  }
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const readJson = <T>(key: string, or: T): T =>
  (JSON.parse(localStorage.getItem(key) ?? 'null') as T | null) ?? or;
const deviceId = (): string => {
  const id = localStorage.getItem(DEVICE_KEY) ?? nanoid();
  localStorage.setItem(DEVICE_KEY, id);
  return id;
};
