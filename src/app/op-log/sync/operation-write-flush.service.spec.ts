import { TestBed } from '@angular/core/testing';
import { OperationWriteFlushService } from './operation-write-flush.service';
import { FieldSyncEngineService } from '../../field-sync/field-sync-engine.service';

describe('OperationWriteFlushService', () => {
  it('waits for the engine, and passes on that saving failed', async () => {
    const flush = jasmine.createSpy('flush').and.resolveTo();
    TestBed.configureTestingModule({
      providers: [{ provide: FieldSyncEngineService, useValue: { flush } }],
    });
    const service = TestBed.inject(OperationWriteFlushService);

    await expectAsync(service.flushPendingWrites()).toBeResolved();
    flush.and.rejectWith(new Error('disk full'));
    await expectAsync(service.flushPendingWrites()).toBeRejectedWithError('disk full');
  });
});
