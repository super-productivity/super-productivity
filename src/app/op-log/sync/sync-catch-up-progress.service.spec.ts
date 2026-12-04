import { TestBed } from '@angular/core/testing';
import { SyncCatchUpProgressService } from './sync-catch-up-progress.service';

describe('SyncCatchUpProgressService', () => {
  let service: SyncCatchUpProgressService;

  beforeEach(() => {
    service = TestBed.inject(SyncCatchUpProgressService);
  });

  it('reports a download of 5000 changes or more until it ends', () => {
    service.begin(5000);
    expect(service.changeCount()).toBe(5000);

    service.end();
    expect(service.changeCount()).toBeNull();
  });

  it('stays quiet for a smaller download', () => {
    service.begin(4999);
    expect(service.changeCount()).toBeNull();
  });
});
