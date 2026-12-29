import { inject, Injectable } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { nanoid } from 'nanoid';
import { merge } from 'rxjs';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { getGithubBugReportUrl } from '../../core/error-handler/global-error-handler.util';
import { T } from '../../t.const';
import { BannerId } from '../../core/banner/banner.model';
import { BannerService } from '../../core/banner/banner.service';
import { ClientIdService } from '../../core/util/client-id.service';
import { Answer, LocalStore, Question, read, Row } from '../core/kernel';
import { askServer, FieldSyncProvider, refuseProduction } from '../field-sync-transport';
import { MovingFiles, movingFilesOf } from './moving-files.service';

/**
 * What the server says about this account, see `field-move.ts` there. Nobody can say it for
 * a folder: there, a person decides, and the files and one row in them show how far it is.
 * `left`: the folder has moved, and nobody has tapped on this device yet.
 */
export type MoveState = 'wait' | 'ready' | 'moved' | 'left' | 'back' | 'wasBrought';

/** SuperSync moves first. Until files follow, only the rehearsal sets this. */
const CAN_FILES_MOVE = !!localStorage.getItem('SUP_SYNC_FILES_CAN_MOVE');
const HOUR = 60 * 60 * 1000;
const FAILED_AT = 'SUP_FIELD_SYNC_MOVE_FAILED_AT';
const STAYS_AT = 'SUP_FIELD_SYNC_MOVE_STAYS_AT';
const ASKED_PERSON_AT = 'SUP_FIELD_SYNC_MOVE_ASKED_AT';
const isDue = (key: string, after: number): boolean =>
  Number(localStorage.getItem(key)) < Date.now() - after;
const note = (key: string): void => localStorage.setItem(key, String(Date.now()));

/** Which way the account goes. Both engines ask, at every start and then once an hour. */
@Injectable({ providedIn: 'root' })
export class MoveStateService {
  private readonly _device = inject(ClientIdService);
  private readonly _banners = inject(BannerService);
  private _state: MoveState = 'wait';
  private _askedAt = 0;
  /** Somebody tapped "move" on this device. Only needed for folders. */
  private _isWanted = false;

  constructor() {
    // Another account, or another provider: what was said about the last one is void.
    const manager = inject(SyncProviderManager);
    merge(manager.providerConfigChanged$, manager.activeProviderId$)
      .pipe(takeUntilDestroyed())
      .subscribe(() => this.forget());
  }

  async ask(provider: FieldSyncProvider, onTap?: () => void): Promise<MoveState> {
    if (!isDue(FAILED_AT, HOUR)) return 'wait';
    const files = movingFilesOf(provider);
    if (files) return onTap && CAN_FILES_MOVE ? this._askFiles(files, onTap) : 'wait';
    if (!provider.askFieldMove || !(await provider.getEncryptKey?.())) return 'wait';
    if (this._askedAt > Date.now() - HOUR) return this._state;
    try {
      this._state = await this.askServer(provider);
      this._askedAt = Date.now();
    } catch {
      // Offline, or a server that knows nothing of it.
      return 'wait';
    }
    return this._state;
  }

  /** Whether the place where this device syncs now has moved. Throws if it can't say. */
  async hasMoved(provider: FieldSyncProvider): Promise<boolean> {
    const files = movingFilesOf(provider);
    if (files) return files.hasNew();
    try {
      return !/^(wait|ready)$/.test(await this.askServer(provider));
    } catch (e) {
      // Somebody's own server, which knows nothing of it.
      if ((e as { status?: number }).status === 404) return false;
      throw e;
    }
  }

  async askServer(provider: FieldSyncProvider): Promise<MoveState> {
    const clientId = await this._device.getOrGenerateClientId();
    return ((await provider.askFieldMove!(clientId)) as { state: MoveState }).state;
  }

  private async _askFiles(files: MovingFiles, onTap: () => void): Promise<MoveState> {
    if (!this._isWanted && this._askedAt > Date.now() - HOUR) return this._state;
    const isThere = await files.hasNew();
    if (this._isWanted) return isThere ? 'moved' : 'ready';
    this._askedAt = Date.now();
    if (isThere || isDue(ASKED_PERSON_AT, 30 * 24 * HOUR))
      this._say(
        isThere
          ? 'Another device uses the new sync for this folder now. Changes only reach it once this device does, too.'
          : 'There is a new, more reliable sync for your files. All devices need the newest version of the app. The old files stay as they are.',
        isThere ? 'Use the new sync' : 'Move to the new sync',
        () => {
          this._isWanted = true;
          onTap();
        },
      );
    note(ASKED_PERSON_AT);
    return (this._state = isThere ? 'left' : 'wait');
  }

  /** Once a day: does an old version still write to the files that everybody left? */
  async lookAtOldFiles(provider: object, row: Row | undefined): Promise<Row | undefined> {
    const files = movingFilesOf(provider);
    if (!files || !row || !isDue(ASKED_PERSON_AT, 24 * HOUR)) return undefined;
    const old = await files.hashOfOld();
    note(ASKED_PERSON_AT);
    if (old === read(row, 'old')) return undefined;
    this._say(
      'A device still uses the old sync files, so its changes do not arrive here. Please update the app there and move it to the new sync.',
      'OK',
      () => undefined,
    );
    return { old: ['', old] };
  }

  /**
   * The rows of the new sync would not show the same as this app. Said once. The report
   * gets the names of the fields that differ, and nothing of what is in them.
   */
  sayItStays(kinds: string[]): void {
    if (localStorage.getItem(STAYS_AT)) return;
    note(STAYS_AT);
    const title = encodeURIComponent(`Can't move to the new sync: ${kinds.join(', ')}`);
    this._say(
      'This account can’t move to the new sync yet, so it stays on the one it has. Everything goes on as before. Please report it, so that it can be repaired.',
      T.MH.HM.REPORT_A_PROBLEM,
      () => void window.open(`${getGithubBugReportUrl()}&title=${title}`, '_blank'),
    );
  }

  private _say(msg: string, label: string, fn: () => void): void {
    this._banners.open({
      id: BannerId.FieldSyncMove,
      ico: 'sync',
      msg,
      action: { label, fn },
    });
  }

  /** A move that does not work must not restart the app again and again. */
  tryAgainLater(): void {
    note(FAILED_AT);
  }

  /** The next time, the server is asked again. */
  forget(): void {
    this._askedAt = 0;
  }

  async questionsTo(
    provider: FieldSyncProvider,
    store: LocalStore,
    endsLogAt?: number,
  ): Promise<(question: Question) => Promise<Answer>> {
    const files = movingFilesOf(provider)?.openNew(() => store.rows);
    if (files) return (question) => files.ask(question);
    await refuseProduction(provider);
    const clientId = await this._device.getOrGenerateClientId();
    const key = await provider.getEncryptKey?.();
    const nextLife = nanoid();
    return (question) =>
      askServer(question, { provider, clientId, key, nextLife, endsLogAt });
  }
}
