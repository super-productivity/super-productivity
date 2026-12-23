import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';
import { DateService } from '../../core/date/date.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { TODAY_TAG } from '../tag/tag.const';
import { WorkContextService } from '../work-context/work-context.service';
import { selectTaskEntities } from './store/task.selectors';
import { DEFAULT_TASK, Task } from './task.model';
import { TaskPromotionService } from './task-promotion.service';
import { TaskService } from './task.service';

describe('TaskPromotionService', () => {
  const task = (id: string, overrides: Partial<Task> = {}): Task =>
    ({ ...DEFAULT_TASK, id, title: id, ...overrides }) as Task;
  // R holds M (tagged red) and C, which is untagged and nested under M.
  const root = task('R', { subTaskIds: ['M', 'C'], tagIds: ['blue'] });
  const middle = task('M', { parentId: 'R', tagIds: ['red'] });
  const child = task('C', { parentId: 'R', nestedUnderId: 'M' });

  let service: TaskPromotionService;
  let store: MockStore;
  let router: { url: string };
  let activeWorkContextId: string;

  // Boards keep the previous work context active; only the URL says which list is open.
  const openList = (contextId: string, url: string): void => {
    activeWorkContextId = contextId;
    router.url = url;
  };

  beforeEach(() => {
    router = { url: '/' };
    TestBed.configureTestingModule({
      providers: [
        provideMockStore(),
        { provide: Router, useValue: router },
        {
          provide: WorkContextService,
          useValue: {
            get activeWorkContextId(): string {
              return activeWorkContextId;
            },
          },
        },
        { provide: DateService, useValue: { todayStr: () => '2026-12-21' } },
        {
          provide: TaskService,
          useValue: { getByIdOnce$: (id: string) => of({ R: root }[id]) },
        },
      ],
    });
    store = TestBed.inject(MockStore);
    store.overrideSelector(selectTaskEntities, { R: root, M: middle, C: child });
    spyOn(store, 'dispatch');
    service = TestBed.inject(TaskPromotionService);
  });

  it('plans a promoted subtask for today only on the Today list', () => {
    openList(TODAY_TAG.id, '/tag/TODAY/tasks');
    expect(service.isTodayListOpen()).toBe(true);
    openList(TODAY_TAG.id, '/boards/board-1');
    expect(service.isTodayListOpen()).toBe(false);
    openList('red', '/tag/red/tasks');
    expect(service.isTodayListOpen()).toBe(false);
    openList(TODAY_TAG.id, '/tag/TODAY/tasks?focus=1');
    expect(service.isTodayListOpen()).toBe(true);
  });

  it('ignores the active tag while another tag starting with its id is open', () => {
    openList('red', '/tag/red-2/tasks');
    expect(service.getPromotionTagIds(child)).toEqual(['blue']);
  });

  it('adds the middle task’s tag only on that tag’s own list', () => {
    openList('red', '/tag/red/tasks');
    expect(service.getPromotionTagIds(child)).toEqual(['blue', 'red']);
    openList('red', '/boards/board-1');
    expect(service.getPromotionTagIds(child)).toEqual(['blue']);
    openList(TODAY_TAG.id, '/tag/TODAY/tasks');
    expect(service.getPromotionTagIds(child)).toEqual(['blue']);
  });

  it('promotes on a board after visiting Today without planning or the tag', async () => {
    openList(TODAY_TAG.id, '/boards/board-1');

    await service.convertToMainTask(child);

    const action = (store.dispatch as jasmine.Spy).calls.mostRecent()
      .args[0] as ReturnType<typeof TaskSharedActions.convertToMainTask>;
    expect(action.type).toBe(TaskSharedActions.convertToMainTask.type);
    expect(action.isPlanForToday).toBe(false);
    expect(action.parentTagIds).toEqual(['blue']);
  });

  it('plans a subtask promoted on the Today list for today', async () => {
    openList(TODAY_TAG.id, '/tag/TODAY/tasks');

    await service.convertToMainTask(child);

    const action = (store.dispatch as jasmine.Spy).calls.mostRecent()
      .args[0] as ReturnType<typeof TaskSharedActions.convertToMainTask>;
    expect(action.isPlanForToday).toBe(true);
    expect(action.today).toBe('2026-12-21');
  });
});
