import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { TaskOrderingService } from './task-ordering.service';
import { TaskService } from './task.service';
import { WorkContextService } from '../work-context/work-context.service';
import { moveSubTaskToBottom, moveSubTaskToTop } from './store/task.actions';

describe('TaskOrderingService', () => {
  let service: TaskOrderingService;
  let store: MockStore;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        TaskOrderingService,
        provideMockStore({ initialState: {} }),
        { provide: TaskService, useValue: {} },
        { provide: WorkContextService, useValue: {} },
      ],
    });

    service = TestBed.inject(TaskOrderingService);
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
  });

  describe('moveToTop', () => {
    it('should dispatch moveSubTaskToTop for subtask', () => {
      service.moveToTop('subtask-1', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledWith(
        moveSubTaskToTop({ id: 'subtask-1', parentId: 'parent-1' }),
      );
    });
  });

  describe('moveToBottom', () => {
    it('should dispatch moveSubTaskToBottom for subtask', () => {
      service.moveToBottom('subtask-1', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledWith(
        moveSubTaskToBottom({ id: 'subtask-1', parentId: 'parent-1' }),
      );
    });
  });
});
