import { inject, Injectable, Injector } from '@angular/core';
import { FieldSyncEngineService } from '../../field-sync/field-sync-engine.service';
import { lazyInject } from '../../util/lazy-inject';

/** Waits until everything done so far is on disk. */
@Injectable({ providedIn: 'root' })
export class OperationWriteFlushService {
  private readonly _engine = lazyInject(inject(Injector), FieldSyncEngineService);

  async flushPendingWrites(): Promise<void> {
    // The effects of the command that was just dispatched come first.
    await this._engine().flush();
  }
}
