import { fakeAsync, flushMicrotasks, TestBed } from '@angular/core/testing';
import { DropListService } from './drop-list.service';

describe('DropListService', () => {
  let service: DropListService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [DropListService] });
    service = TestBed.inject(DropListService);
  });

  describe('marking drop targets', () => {
    it('is closed by default', () => {
      expect(service.isMarkingDropTargets()).toBe(false);
    });

    it('opens synchronously and closes on the next microtask', fakeAsync(() => {
      service.startMarkingDropTargets();
      // Must stay open through CDK's synchronous `_startReceiving` pass so all
      // valid lists get their outline.
      expect(service.isMarkingDropTargets()).toBe(true);

      flushMicrotasks();
      // Closed again before the next pointer move so the pointer guard resumes.
      expect(service.isMarkingDropTargets()).toBe(false);
    }));
  });
});
