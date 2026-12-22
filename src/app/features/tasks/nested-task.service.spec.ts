import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { createNestIndexBuilder } from '../../util/nested-task';
import { SnackService } from '../../core/snack/snack.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { T } from '../../t.const';
import { NestedTaskService } from './nested-task.service';
import { selectNestIndex } from './store/nested-task.selectors';
import { moveSubTask } from './store/task.actions';
import { selectTaskEntities } from './store/task.selectors';
import { HideSubTasksMode, Task } from './task.model';
import { TaskService } from './task.service';
import { ViewTaskListRegistry } from './view-task-list-registry.service';
import { ViewTaskListHost } from './view-task-list.token';

const task = (partial: Partial<Task> & { id: string }): Task =>
  ({ subTaskIds: [], ...partial }) as Task;

describe('NestedTaskService', () => {
  let service: NestedTaskService;
  let store: MockStore;
  let taskService: jasmine.SpyObj<TaskService>;
  let snackService: jasmine.SpyObj<SnackService>;

  // stored [M, X, G] shows M > G, X; M is collapsed. F's link is inert: it moved to Q.
  const entities: Record<string, Task> = {
    R: task({ id: 'R', subTaskIds: ['M', 'X', 'G'] }),
    M: task({ id: 'M', parentId: 'R', _hideSubTasksMode: HideSubTasksMode.HideAll }),
    X: task({ id: 'X', parentId: 'R' }),
    G: task({ id: 'G', parentId: 'R', nestedUnderId: 'M' }),
    Q: task({ id: 'Q', subTaskIds: ['F'] }),
    F: task({ id: 'F', parentId: 'Q', nestedUnderId: 'M' }),
  };

  let list: HTMLElement;
  const showRows = (...ids: string[]): void => {
    list.innerHTML = ids.map((id) => `<task id="t-${id}"></task>`).join('');
  };
  const rowIn = (container: HTMLElement, id: string): HTMLElement =>
    container.querySelector<HTMLElement>('#t-' + id)!;
  const useEntities = (changed: Record<string, Task>): void => {
    const all = { ...entities, ...changed };
    store.overrideSelector(selectTaskEntities, all);
    store.overrideSelector(selectNestIndex, createNestIndexBuilder<Task>()(all));
    store.refreshState();
  };

  beforeEach(() => {
    list = document.createElement('task-list');
    document.body.appendChild(list);
    taskService = jasmine.createSpyObj('TaskService', [
      'moveUp',
      'moveDown',
      'showSubTasks',
    ]);
    snackService = jasmine.createSpyObj('SnackService', ['open']);
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({
          selectors: [
            { selector: selectTaskEntities, value: entities },
            {
              selector: selectNestIndex,
              value: createNestIndexBuilder<Task>()(entities),
            },
          ],
        }),
        { provide: TaskService, useValue: taskService },
        { provide: SnackService, useValue: snackService },
      ],
    });
    service = TestBed.inject(NestedTaskService);
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
  });

  afterEach(() => list.remove());

  const move = (
    taskId: string,
    direction: 'up' | 'down',
    where: { isBacklog?: boolean; view?: ViewTaskListHost } = {},
  ): ReturnType<NestedTaskService['moveInDisplay']> =>
    service.moveInDisplay(taskId, direction, {
      origin: rowIn(list, taskId) ?? list,
      isBacklog: false,
      view: null,
      ...where,
    });

  it('indents under the level-2 row above and expands it', () => {
    showRows('M', 'X', 'G');
    service.indent('X', rowIn(list, 'X'));
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.updateTask({
        task: { id: 'X', changes: { nestedUnderId: 'M' } },
      }),
    );
    expect(taskService.showSubTasks).toHaveBeenCalledOnceWith('M');
  });

  it('expands a group only if it is collapsed', () => {
    service.expandGroup('X');
    expect(taskService.showSubTasks).not.toHaveBeenCalled();
    service.expandGroup('M');
    expect(taskService.showSubTasks).toHaveBeenCalledOnceWith('M');
  });

  it('nests only under a row above it in the same list', () => {
    // E.g. X alone on Today, or M hidden by "hide done" or a collapsed family.
    showRows('X');
    expect(service.canIndent('X', rowIn(list, 'X'))).toBe(false);

    // Today has an order of its own.
    showRows('X', 'M');
    expect(service.canIndent('X', rowIn(list, 'X'))).toBe(false);

    showRows('M', 'X');
    expect(service.canIndent('X', rowIn(list, 'X'))).toBe(true);
  });

  it('looks above the row the action comes from, also if the task is listed twice', () => {
    showRows('X');
    const panel = document.createElement('task-detail-panel');
    panel.innerHTML =
      '<task-list><task id="t-M"></task><task id="t-X"></task></task-list>';
    list.after(panel);

    expect(service.canIndent('X', rowIn(list, 'X'))).toBe(false);
    expect(service.canIndent('X', rowIn(panel, 'X'))).toBe(true);
    panel.remove();

    // The menu of the detail panel itself has no row: the listed one counts.
    showRows('M', 'X');
    expect(service.canIndent('X', panel)).toBe(true);
  });

  it('refuses an indent with a snack that says why', () => {
    service.indent('M', list);
    expect(store.dispatch).not.toHaveBeenCalled();
    expect(snackService.open).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ msg: T.F.TASK.S.INDENT_DEPTH }),
    );
  });

  it('refuses a subtask under a task in a chain, which shows in a group itself', () => {
    // Nested on two devices at once: G under M, M under X. Both show under X.
    useEntities({ M: task({ id: 'M', parentId: 'R', nestedUnderId: 'X' }) });

    expect(service.childrenById()['X'].map((t) => t.id)).toEqual(['M', 'G']);
    expect(service.checkCanAddUnder('G')).toBe(false);
    expect(service.checkCanAddUnder('X')).toBe(true);
  });

  it('allows a subtask under every task but a nested one, and says why', () => {
    expect(service.checkCanAddUnder('R')).toBe(true);
    expect(service.checkCanAddUnder('M')).toBe(true);
    expect(snackService.open).not.toHaveBeenCalled();

    expect(service.checkCanAddUnder('G')).toBe(false);
    expect(snackService.open).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ msg: T.F.TASK.S.INDENT_DEPTH }),
    );
  });

  it('outdents a nested child and refuses a task that is not nested', () => {
    service.outdent('G', list);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.updateTask({
        task: { id: 'G', changes: { nestedUnderId: null } },
      }),
    );
    service.outdent('X', list);
    expect(store.dispatch).toHaveBeenCalledTimes(1);
    expect(snackService.open).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ msg: T.F.TASK.S.OUTDENT_NOT_NESTED }),
    );
  });

  it('compares an order with the stored one, ignoring unlisted subtasks', () => {
    expect(service.isStoredOrder('R', ['M', 'G'])).toBe(true);
    expect(service.isStoredOrder('R', ['M', 'X', 'G'])).toBe(true);
    expect(service.isStoredOrder('R', ['G', 'M'])).toBe(false);
    // N isn't a subtask of R yet.
    expect(service.isStoredOrder('R', ['M', 'N'])).toBe(false);
  });

  it('links a dropped task only if its stored link differs', () => {
    service.setNestTarget('G', 'M');
    service.setNestTarget('X', null);
    expect(store.dispatch).not.toHaveBeenCalled();

    service.setNestTarget('G', null);
    service.setNestTarget('X', 'M');
    expect((store.dispatch as jasmine.Spy).calls.allArgs()).toEqual([
      [
        TaskSharedActions.updateTask({
          task: { id: 'G', changes: { nestedUnderId: null } },
        }),
      ],
      [
        TaskSharedActions.updateTask({
          task: { id: 'X', changes: { nestedUnderId: 'M' } },
        }),
      ],
    ]);
  });

  it('keeps the link of a deeper task dropped inside the group it shows in', () => {
    // D sits under G for a version that shows a fourth level. Here both show under M.
    useEntities({
      R: task({ id: 'R', subTaskIds: ['M', 'X', 'G', 'D'] }),
      D: task({ id: 'D', parentId: 'R', nestedUnderId: 'G' }),
    });

    service.setNestTarget('D', 'M');
    expect(store.dispatch).not.toHaveBeenCalled();

    service.setNestTarget('D', 'X');
    service.setNestTarget('D', null);
    expect((store.dispatch as jasmine.Spy).calls.allArgs()).toEqual(
      ['X', null].map((nestedUnderId) => [
        TaskSharedActions.updateTask({ task: { id: 'D', changes: { nestedUnderId } } }),
      ]),
    );
  });

  it('clears the inert link of a task dropped flat, so it cannot count again', () => {
    service.setNestTarget('F', null);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.updateTask({
        task: { id: 'F', changes: { nestedUnderId: null } },
      }),
    );
  });

  it('reorders among displayed neighbours', () => {
    // level-2 rows [M, X]: X up goes before M.
    expect(move('X', 'up')).toBe('MOVED');
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      moveSubTask({ taskId: 'X', srcTaskId: 'R', targetTaskId: 'R', afterTaskId: null }),
    );
  });

  it('moves the stored parent at the edge of the displayed rows', () => {
    expect(move('X', 'down', { isBacklog: true })).toBe('MOVED');
    expect(taskService.moveDown).toHaveBeenCalledOnceWith('R', undefined, true);
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  describe('at the edge of a nested group', () => {
    const showMiddleTaskIn = (className: string): void => {
      list.className = className;
      list.innerHTML =
        '<task id="t-M"><div class="sub-tasks"><task id="t-G"></task></div></task>';
    };

    it('moves the collapsed middle task past X, skipping a hidden nested sibling', () => {
      store.overrideSelector(selectTaskEntities, {
        ...entities,
        R: task({ id: 'R', subTaskIds: ['M', 'X', 'G', 'H'] }),
        H: task({ id: 'H', parentId: 'R', nestedUnderId: 'M' }),
      });
      store.refreshState();
      showMiddleTaskIn('sub-tasks');
      expect(move('G', 'down')).toBe('MOVED');
      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveSubTask({ taskId: 'M', srcTaskId: 'R', targetTaskId: 'R', afterTaskId: 'X' }),
      );
    });

    it('moves the collapsed main task when only its tracked middle task shows', () => {
      store.overrideSelector(selectTaskEntities, {
        ...entities,
        R: { ...entities.R!, _hideSubTasksMode: HideSubTasksMode.HideAll },
      });
      store.refreshState();
      list.innerHTML =
        '<task id="t-R"><div class="sub-tasks"><task id="t-M"></task></div></task>';
      expect(move('M', 'down')).toBe('MOVED');
      expect(taskService.moveDown).toHaveBeenCalledOnceWith('R', undefined, false);
      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('moves a middle task shown on its own in that list, not among hidden siblings', () => {
      showMiddleTaskIn('');
      expect(move('G', 'down')).toBe('MOVED');
      expect(taskService.moveDown).toHaveBeenCalledOnceWith('M', undefined, false);
      expect(store.dispatch).not.toHaveBeenCalled();
    });
  });

  describe('with "hide done" on', () => {
    // R lists [M, N, X, Y]; the done N is hidden.
    const withDone = {
      ...entities,
      R: task({
        id: 'R',
        subTaskIds: ['M', 'N', 'X', 'Y'],
        _hideSubTasksMode: HideSubTasksMode.HideDone,
      }),
      N: task({ id: 'N', parentId: 'R', isDone: true }),
      Y: task({ id: 'Y', parentId: 'R', isDone: true }),
    };
    beforeEach(() => {
      store.overrideSelector(selectTaskEntities, withDone);
      store.refreshState();
    });

    it('moves past the hidden rows, not among them', () => {
      expect(move('X', 'up')).toBe('MOVED');
      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveSubTask({
          taskId: 'X',
          srcTaskId: 'R',
          targetTaskId: 'R',
          afterTaskId: null,
        }),
      );
      // Only the hidden Y is below X.
      expect(move('X', 'down')).toBe('MOVED');
      expect(taskService.moveDown).toHaveBeenCalledOnceWith('R', undefined, false);
    });

    it('still counts a done middle task that holds an open one', () => {
      store.overrideSelector(selectTaskEntities, {
        ...withDone,
        M: { ...entities.M!, isDone: true },
      });
      store.refreshState();
      expect(move('X', 'up')).toBe('MOVED');
      expect(taskService.moveUp).not.toHaveBeenCalled();
      expect(store.dispatch).toHaveBeenCalledTimes(1);
    });

    it('does not nest under a row that is still fading out', () => {
      list.className = 'sub-tasks';
      list.innerHTML = ['M', 'N', 'X'].map((id) => `<task id="t-${id}"></task>`).join('');
      service.indent('X', rowIn(list, 'X'));
      expect(store.dispatch).toHaveBeenCalledOnceWith(
        TaskSharedActions.updateTask({
          task: { id: 'X', changes: { nestedUnderId: 'M' } },
        }),
      );
    });

    it('nests under a done row that a list shows on its own', () => {
      showRows('N', 'Y');
      expect(service.canIndent('Y', rowIn(list, 'Y'))).toBe(true);
    });
  });

  describe('at the edge of a family in a view', () => {
    const viewShowing = (
      id: string,
      isLeaving = false,
    ): jasmine.SpyObj<ViewTaskListHost> => {
      const host = jasmine.createSpyObj<ViewTaskListHost>('host', ['isRow', 'moveRow']);
      host.isRow.and.callFake((rowId) => rowId === id);
      host.moveRow.and.returnValue(isLeaving);
      return host;
    };
    const expectNoListMoved = (): void => {
      expect(taskService.moveDown).not.toHaveBeenCalled();
      expect(store.dispatch).not.toHaveBeenCalled();
    };

    it('moves the main task in the view, not in the list open before', () => {
      const view = viewShowing('R');
      expect(move('X', 'down', { view })).toBe('MOVED');
      expect(view.moveRow).toHaveBeenCalledOnceWith('R', 'down');
      expectNoListMoved();
    });

    it('does so for a family without nesting too', () => {
      const view = viewShowing('Q');
      expect(move('F', 'down', { view })).toBe('MOVED');
      expect(view.moveRow).toHaveBeenCalledOnceWith('Q', 'down');
      expectNoListMoved();
    });

    it('says when the main task left for another section', () => {
      expect(move('X', 'down', { view: viewShowing('R', true) })).toBe('LEFT_SECTION');
    });

    it('finds the open view from the details panel', () => {
      const view = viewShowing('R');
      TestBed.inject(ViewTaskListRegistry).set(view, [view]);
      expect(move('X', 'down')).toBe('MOVED');
      expect(view.moveRow).toHaveBeenCalledOnceWith('R', 'down');
      expectNoListMoved();
    });
  });

  it('leaves top-level tasks to the stored-order move', () => {
    expect(move('R', 'up')).toBeNull();
    expect(store.dispatch).not.toHaveBeenCalled();
  });
});
