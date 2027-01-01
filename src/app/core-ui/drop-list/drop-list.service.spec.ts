import { CdkDropList } from '@angular/cdk/drag-drop';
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

  describe('hit-test of the list under the pointer', () => {
    interface ListRef {
      _getSiblingContainerFromPosition: (item: unknown, x: number, y: number) => unknown;
    }

    const registerList = (): ListRef => {
      class Ref implements ListRef {
        _container = document.createElement('div');
        _siblings = [];
        isDragging = (): boolean => false;
        _getSiblingContainerFromPosition(): unknown {
          return undefined;
        }
      }
      const ref = new Ref();
      service.registerDropList({ _dropListRef: ref } as unknown as CdkDropList);
      return ref;
    };
    const hitTest = (listModelId: string): string | undefined =>
      service.hitTestPointerSubTaskList(10, 20, () => ({ listModelId, isOverRow: true }))
        ?.listModelId;

    it('runs once for all the lists CDK asks about one pointer position', () => {
      registerList();

      expect(hitTest('M')).toBe('M');
      expect(hitTest('not computed')).toBe('M');
    });

    it('runs again when the list scrolled under a pointer that stays put', () => {
      const ref = registerList();
      hitTest('M');

      // CDK looks for the list under the pointer again after it scrolled.
      ref._getSiblingContainerFromPosition({}, 10, 20);

      expect(hitTest('R')).toBe('R');
    });
  });
});
