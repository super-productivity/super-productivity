import { inject, Injectable, Injector } from '@angular/core';
import { nanoid } from 'nanoid';
import { TranslateService } from '@ngx-translate/core';
import type { SyncCredentialStorePort } from '@sp/sync-providers/credential-store';
import {
  SUPER_SYNC_DEFAULT_BASE_URL,
  type SuperSyncPrivateCfg,
} from '@sp/sync-providers/super-sync';
import { BannerId } from '../core/banner/banner.model';
import { BannerService } from '../core/banner/banner.service';
import { ClientIdService } from '../core/util/client-id.service';
import { countAllTasks } from '../imex/local-backup/backup-ring.util';
import { RecoveryPointBannerService } from '../imex/local-backup/recovery-point-banner.service';
import { BackupService } from '../op-log/backup/backup.service';
import { StateSnapshotService } from '../op-log/backup/state-snapshot.service';
import {
  EncryptNoPasswordError,
  LocalDataConflictError,
} from '../op-log/core/errors/sync-errors';
import { SyncLocalStateService } from '../op-log/sync/sync-local-state.service';
import type { ImportBackupMeta } from '../op-log/persistence/import-backup-ring.util';
import { T } from '../t.const';
import { escapeHtml } from '../util/escape-html';
import { lazyInject } from '../util/lazy-inject';
import { Answer, Question } from './core/kernel';
import { SuperSyncStatusService } from '../op-log/sync/super-sync-status.service';
import {
  FieldSyncEngineService,
  LostText,
  SyncResult,
} from './field-sync-engine.service';
import { askServer, FieldSyncProvider, MAX_ROWS } from './field-sync-transport';

export interface UploadResult {
  sent: number;
  received: number;
  /** Something waits, but there is no password to encrypt it with. */
  isKeyMissing: boolean;
}

/** A device moves to an account that is in use, and nothing on it would be lost. */
class TakesAccountError extends Error {}

/** Syncs the rows over SuperSync, and asks a person where that is needed. */
@Injectable({ providedIn: 'root' })
export class FieldSyncService {
  private readonly _engine = inject(FieldSyncEngineService);
  private readonly _clientId = inject(ClientIdService);
  private readonly _status = inject(SuperSyncStatusService);
  private readonly _localState = inject(SyncLocalStateService);
  private readonly _banners = inject(BannerService);
  private readonly _translate = inject(TranslateService);
  private readonly _snapshot = inject(StateSnapshotService);
  private readonly _recoveryBanner = inject(RecoveryPointBannerService);
  /** It asks for the sync itself, so it cannot be injected at the start. */
  private readonly _backup = lazyInject(inject(Injector), BackupService);

  /** One request does both ways; without a password only the way down. */
  async download(provider: FieldSyncProvider, isOtherAccount = false): Promise<number> {
    return (await this._exchange(provider, { isOtherAccount })).received;
  }

  async upload(provider: FieldSyncProvider): Promise<UploadResult> {
    const key = await provider.getEncryptKey?.();
    // What was sent on the way down is not sent again: usually nothing is left.
    const { sent, received } =
      key && this._engine.hasUnsent
        ? await this._exchange(provider)
        : { sent: this._sentBefore, received: 0 };
    this._sentBefore = 0;
    return { sent, received, isKeyMissing: !key && this._engine.hasUnsent };
  }

  private _sentBefore = 0;

  /** The trial is for test accounts on a server of one's own. */
  private async _refuseProduction(provider: FieldSyncProvider): Promise<void> {
    const { privateCfg } = provider as unknown as {
      privateCfg: SyncCredentialStorePort<string, SuperSyncPrivateCfg>;
    };
    const url = (await privateCfg.load())?.baseUrl || SUPER_SYNC_DEFAULT_BASE_URL;
    if (/(^|\.)super-productivity\.com$/i.test(new URL(url).hostname))
      throw new Error('The field sync trial does not talk to the production server');
  }

  /**
   * Empties the account and fills it with this device's rows under another password. Who
   * still has the old one can add nothing to them: the account has a new life.
   */
  async replaceRemote(syncProvider: FieldSyncProvider, newKey: string): Promise<void> {
    await this._exchange(syncProvider, { replaceWith: newKey });
  }

  private async _exchange(
    provider: FieldSyncProvider,
    {
      replaceWith,
      isTaking = false,
      isOtherAccount = false,
    }: { replaceWith?: string; isTaking?: boolean; isOtherAccount?: boolean } = {},
  ): Promise<SyncResult> {
    const [key, clientId] = await Promise.all([
      replaceWith ?? provider.getEncryptKey?.(),
      this._clientId.getOrGenerateClientId(),
    ]);
    await this._refuseProduction(provider);
    const nextLife = nanoid();
    let head = 0;
    const ask = (question: Question): Promise<Answer> =>
      askServer(question, {
        provider,
        clientId,
        key,
        nextLife,
        onUndecryptable: (count) => (this._engine.unreadableCount = count),
        onAnswer: (time, askedAt, answeredAt, newest) => {
          head = newest;
          this._engine.setServerTime(time, askedAt, answeredAt);
        },
      });
    const isMoving =
      !isTaking && !isOtherAccount && !!(await provider.isOtherAccount?.());
    // All of it is in the account it came from.
    const isSafeElsewhere = isMoving && !this._engine.hasUnsent;
    let copy: ImportBackupMeta | null = null;
    const keepCopy = async (): Promise<void> => {
      copy ??= await this._backup().captureRecoveryPointIfMeaningful('REMOTE_IMPORT');
    };
    if (isTaking) await this._engine.takeRemote(ask);
    const result = await this._engine
      .sync(ask, {
        isPullOnly: !key,
        maxRows: MAX_ROWS,
        isReplacing: !!replaceWith,
        isOtherAccount: isOtherAccount || isMoving,
        onMeeting: async (exampleTaskIds) => {
          if (isSafeElsewhere) throw new TakesAccountError();
          // As today: a person decides which side to keep.
          if (await this._localState.hasMeaningfulStoreData(exampleTaskIds))
            throw new LocalDataConflictError(this._engine.unsentCount);
        },
        // Another device replaced everything: a copy of what is here comes first (#8107).
        beforeReplacement: keepCopy,
      })
      .catch(async (error: unknown) => {
        if (!(error instanceof TakesAccountError)) throw error;
        await keepCopy();
        return this._exchange(provider, { isTaking: true });
      });
    this._engine.unreadableCount = 0;
    if (copy)
      this._recoveryBanner.showIfShrunk(
        (copy as ImportBackupMeta).taskCount,
        countAllTasks(await this._snapshot.getStateSnapshotAsync()),
      );
    if (result.lost.length) this._showLost(result.lost);
    this._sentBefore = result.sent;
    // The WebSocket compares it with what it announces.
    await provider.setLastServerSeq(head);
    this._status.updatePendingOpsStatus(this._engine.hasUnsent);
    if (key) this._status.markRemoteChecked();
    return result;
  }

  /** Two devices wrote a title or a note without knowing: one is gone, so say which (#8694). */
  private _showLost(lost: LostText[]): void {
    const nameOf = ({ title, discardedTitle }: LostText): string => {
      const kept = `"${escapeHtml(title || this._translate.instant(T.F.SYNC.B.CONTENT_CONFLICT_UNTITLED))}"`;
      return discardedTitle && discardedTitle !== title
        ? this._translate.instant(T.F.SYNC.B.CONTENT_CONFLICT_TITLE_CHANGE, {
            kept,
            discarded: `"${escapeHtml(discardedTitle)}"`,
          })
        : kept;
    };
    const named = lost.slice(0, 3).map(nameOf).join(', ');
    this._banners.open({
      id: BannerId.SyncConflictContentResolved,
      ico: 'sync_problem',
      msg: T.F.SYNC.B.CONTENT_CONFLICT_RESOLVED,
      translateParams: { taskList: lost.length > 3 ? `${named} …` : named },
      isHideDismissBtn: true,
      action: { label: T.G.OK, fn: () => undefined },
    });
  }

  /** "Use this device's data": it is written again as a whole and replaces the account. */
  async forceUpload(syncProvider: FieldSyncProvider): Promise<void> {
    const key = await syncProvider.getEncryptKey?.();
    if (!key) throw new EncryptNoPasswordError('Nothing is sent without encryption');
    await this._engine.claimAll();
    await this._exchange(syncProvider, { replaceWith: key });
  }

  /** "Use the server's data": what is here goes, after a copy of it was kept. */
  async forceDownload(syncProvider: FieldSyncProvider): Promise<void> {
    await this._backup().captureImportBackup('FORCE_DOWNLOAD');
    await this._exchange(syncProvider, { isTaking: true });
  }
}
