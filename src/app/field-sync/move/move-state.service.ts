import { inject, Injectable } from '@angular/core';
import { nanoid } from 'nanoid';
import { ClientIdService } from '../../core/util/client-id.service';
import { Answer, Question } from '../core/kernel';
import { askServer, FieldSyncProvider, refuseProduction } from '../field-sync-transport';

/** What the server says about this account, see `field-move.ts` there. */
export type MoveState = 'wait' | 'ready' | 'moved' | 'back' | 'wasBrought';
const ASK_AGAIN_AFTER_MS = 60 * 60 * 1000;
const FAILED_AT = 'SUP_FIELD_SYNC_MOVE_FAILED_AT';

/** Which way the account goes. Both engines ask, at every start and then once an hour. */
@Injectable({ providedIn: 'root' })
export class MoveStateService {
  private readonly _device = inject(ClientIdService);
  private _state: MoveState = 'wait';
  private _askedAt = 0;

  async ask(provider: FieldSyncProvider): Promise<MoveState> {
    if (!provider.askFieldMove || !(await provider.getEncryptKey?.())) return 'wait';
    const failedAt = Number(localStorage.getItem(FAILED_AT));
    if (Math.max(this._askedAt, failedAt) > Date.now() - ASK_AGAIN_AFTER_MS)
      return this._state;
    try {
      const clientId = await this._device.getOrGenerateClientId();
      const answer = await provider.askFieldMove(clientId);
      this._state = (answer as { state: MoveState }).state;
      this._askedAt = Date.now();
    } catch {
      // Offline, or a server that knows nothing of it.
      return 'wait';
    }
    return this._state;
  }

  /** A move that does not work must not restart the app again and again. */
  tryAgainLater(): void {
    localStorage.setItem(FAILED_AT, String(Date.now()));
  }

  /** The next time, the server is asked again. */
  forget(): void {
    this._askedAt = 0;
  }

  async questionsTo(
    provider: FieldSyncProvider,
    endsLogAt?: number,
  ): Promise<(question: Question) => Promise<Answer>> {
    await refuseProduction(provider);
    const clientId = await this._device.getOrGenerateClientId();
    const key = await provider.getEncryptKey?.();
    const nextLife = nanoid();
    return (question) =>
      askServer(question, { provider, clientId, key, nextLife, endsLogAt });
  }
}
