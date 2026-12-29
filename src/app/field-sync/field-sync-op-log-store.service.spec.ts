import { TestBed } from '@angular/core/testing';
import { FieldSyncEngineService } from './field-sync-engine.service';
import { FieldSyncOpLogStoreService } from './field-sync-op-log-store.service';

describe('field sync in place of the operation log', () => {
  const lastSeq = (isNew: boolean): Promise<number> => {
    TestBed.configureTestingModule({
      providers: [
        FieldSyncOpLogStoreService,
        {
          provide: FieldSyncEngineService,
          useValue: { isNew: Promise.resolve(isNew) },
        },
      ],
    });
    return TestBed.inject(FieldSyncOpLogStoreService).getLastSeq();
  };

  // The app then offers its latest backup, and on a phone it restores that without a word.
  it('is only empty if nothing was here at the start', async () => {
    expect(await lastSeq(true)).toBe(0);
  });
  it('is not empty once there are rows', async () => {
    expect(await lastSeq(false)).toBeGreaterThan(0);
  });
});
