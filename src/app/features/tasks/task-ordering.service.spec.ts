import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';
import { TaskOrderingService } from './task-ordering.service';
import { TaskService } from './task.service';
import { WorkContextService } from '../work-context/work-context.service';
import { WorkContextType } from '../work-context/work-context.model';
import {
  moveSubTaskDown,
  moveSubTaskToBottom,
  moveSubTaskToTop,
  moveSubTaskUp,
} from './store/task.actions';
import {
  moveTaskDownInTodayList,
  moveTaskToBottomInTodayList,
  moveTaskToTopInTodayList,
  moveTaskUpInTodayList,
} from '../work-context/store/work-context-meta.actions';
import {
  moveProjectTaskDownInBacklogList,
  moveProjectTaskToBottomInBacklogList,
  moveProjectTaskToTopInBacklogList,
  moveProjectTaskUpInBacklogList,
} from '../project/store/project.actions';

describe('TaskOrderingService', () => {
  let service: TaskOrderingService;
  let store: MockStore;

  const WC_ID = 'project-1';
  const WC_TYPE = WorkContextType.PROJECT;
  const UNDONE_IDS = ['main-1', 'parent-1', 'main-2'];
  const UNDONE_BACKLOG_IDS = ['backlog-1', 'backlog-2'];
  const SUB_TASK_IDS = ['sub-1', 'sub-2', 'sub-3'];

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        TaskOrderingService,
        provideMockStore({ initialState: {} }),
        {
          provide: TaskService,
          useValue: {
            getByIdOnce$: () => of({ id: 'parent-1', subTaskIds: SUB_TASK_IDS }),
          },
        },
        {
          provide: WorkContextService,
          useValue: {
            mainListTaskIds$: of(UNDONE_IDS),
            backlogTaskIds$: of(UNDONE_BACKLOG_IDS),
            undoneTaskIds$: of(UNDONE_IDS),
            undoneBacklogTaskIds$: of(UNDONE_BACKLOG_IDS),
            activeWorkContextId: WC_ID,
            activeWorkContextType: WC_TYPE,
          },
        },
      ],
    });

    service = TestBed.inject(TaskOrderingService);
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
  });

  describe('moveUp', () => {
    it('should dispatch moveSubTaskUp for a middle subtask', async () => {
      await service.moveUp('sub-2', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveSubTaskUp({ id: 'sub-2', parentId: 'parent-1' }),
      );
    });

    it('should move the parent up in the today list for the first subtask', async () => {
      await service.moveUp('sub-1', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveTaskUpInTodayList({
          taskId: 'parent-1',
          workContextType: WC_TYPE,
          workContextId: WC_ID,
          doneTaskIds: UNDONE_IDS,
        }),
      );
    });

    it('should dispatch moveTaskUpInTodayList for a main task', async () => {
      await service.moveUp('main-2', null, false);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveTaskUpInTodayList({
          taskId: 'main-2',
          workContextType: WC_TYPE,
          workContextId: WC_ID,
          doneTaskIds: UNDONE_IDS,
        }),
      );
    });

    it('should dispatch moveProjectTaskUpInBacklogList for a backlog task', async () => {
      await service.moveUp('backlog-2', null, true);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveProjectTaskUpInBacklogList({
          taskId: 'backlog-2',
          workContextId: WC_ID,
          doneBacklogTaskIds: UNDONE_BACKLOG_IDS,
        }),
      );
    });
  });

  describe('moveDown', () => {
    it('should dispatch moveSubTaskDown for a middle subtask', async () => {
      await service.moveDown('sub-2', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveSubTaskDown({ id: 'sub-2', parentId: 'parent-1' }),
      );
    });

    it('should move the parent down in the today list for the last subtask', async () => {
      await service.moveDown('sub-3', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveTaskDownInTodayList({
          taskId: 'parent-1',
          workContextType: WC_TYPE,
          workContextId: WC_ID,
          doneTaskIds: UNDONE_IDS,
        }),
      );
    });

    it('should dispatch moveTaskDownInTodayList for a main task', async () => {
      await service.moveDown('main-1', null, false);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveTaskDownInTodayList({
          taskId: 'main-1',
          workContextType: WC_TYPE,
          workContextId: WC_ID,
          doneTaskIds: UNDONE_IDS,
        }),
      );
    });

    it('should dispatch moveProjectTaskDownInBacklogList for a backlog task', async () => {
      await service.moveDown('backlog-1', null, true);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveProjectTaskDownInBacklogList({
          taskId: 'backlog-1',
          workContextId: WC_ID,
          doneBacklogTaskIds: UNDONE_BACKLOG_IDS,
        }),
      );
    });
  });

  describe('moveToTop', () => {
    it('should dispatch moveSubTaskToTop for subtask', () => {
      service.moveToTop('subtask-1', 'parent-1', false);

      expect(store.dispatch).toHaveBeenCalledWith(
        moveSubTaskToTop({ id: 'subtask-1', parentId: 'parent-1' }),
      );
    });

    it('should dispatch moveTaskToTopInTodayList for a main task', () => {
      service.moveToTop('main-2', null, false);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveTaskToTopInTodayList({
          taskId: 'main-2',
          workContextType: WC_TYPE,
          workContextId: WC_ID,
          doneTaskIds: UNDONE_IDS,
        }),
      );
    });

    it('should dispatch moveProjectTaskToTopInBacklogList for a backlog task', () => {
      service.moveToTop('backlog-2', null, true);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveProjectTaskToTopInBacklogList({
          taskId: 'backlog-2',
          workContextId: WC_ID,
          doneBacklogTaskIds: UNDONE_BACKLOG_IDS,
        }),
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

    it('should dispatch moveTaskToBottomInTodayList for a main task', () => {
      service.moveToBottom('main-1', null, false);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveTaskToBottomInTodayList({
          taskId: 'main-1',
          workContextType: WC_TYPE,
          workContextId: WC_ID,
          doneTaskIds: UNDONE_IDS,
        }),
      );
    });

    it('should dispatch moveProjectTaskToBottomInBacklogList for a backlog task', () => {
      service.moveToBottom('backlog-1', null, true);

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveProjectTaskToBottomInBacklogList({
          taskId: 'backlog-1',
          workContextId: WC_ID,
          doneBacklogTaskIds: UNDONE_BACKLOG_IDS,
        }),
      );
    });
  });
});
