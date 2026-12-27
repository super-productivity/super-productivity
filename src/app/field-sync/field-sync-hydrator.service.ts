import { inject, Injectable } from '@angular/core';
import { OperationLogHydratorService } from '../op-log/persistence/operation-log-hydrator.service';
import { FieldSyncEngineService } from './field-sync-engine.service';

/** The trial build starts from its rows and their saved state, not from the operation log. */
@Injectable({ providedIn: 'root' })
export class FieldSyncHydratorService extends OperationLogHydratorService {
  private readonly _engine = inject(FieldSyncEngineService);

  override async hydrateStore(): Promise<void> {
    await this._engine.start();
  }

  override async retryFailedRemoteOps(): Promise<void> {
    // There are none.
  }
}
