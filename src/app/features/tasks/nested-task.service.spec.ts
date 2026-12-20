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

  beforeEach(() => {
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

  it('indents under the level-2 row above and expands it', () => {
    service.indent('X', false);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.updateTask({
        task: { id: 'X', changes: { nestedUnderId: 'M' } },
      }),
    );
    expect(taskService.showSubTasks).toHaveBeenCalledOnceWith('M');
  });

  it('does not nest under a done row that "hide done" hides', () => {
    store.overrideSelector(selectTaskEntities, {
      R: task({
        id: 'R',
        subTaskIds: ['H', 'X'],
        _hideSubTasksMode: HideSubTasksMode.HideDone,
      }),
      H: task({ id: 'H', parentId: 'R', isDone: true }),
      X: task({ id: 'X', parentId: 'R' }),
    });
    store.refreshState();

    expect(service.canIndent('X')).toBe(false);
  });

  it('does not nest a tracked subtask under a row its collapsed family hides', () => {
    store.overrideSelector(selectTaskEntities, {
      R: task({
        id: 'R',
        subTaskIds: ['H', 'X'],
        _hideSubTasksMode: HideSubTasksMode.HideAll,
      }),
      H: task({ id: 'H', parentId: 'R' }),
      X: task({ id: 'X', parentId: 'R' }),
    });
    store.refreshState();

    expect(service.canIndent('X')).toBe(false);
  });

  it('refuses an indent with a snack that says why', () => {
    service.indent('M', false);
    expect(store.dispatch).not.toHaveBeenCalled();
    expect(snackService.open).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ msg: T.F.TASK.S.INDENT_DEPTH }),
    );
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
    service.outdent('G', false);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.updateTask({
        task: { id: 'G', changes: { nestedUnderId: null } },
      }),
    );
    service.outdent('X', false);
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
    expect(service.moveInDisplay('X', true, false)).toBe(true);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      moveSubTask({ taskId: 'X', srcTaskId: 'R', targetTaskId: 'R', afterTaskId: null }),
    );
  });

  it('moves the stored parent at the edge of the displayed rows', () => {
    expect(service.moveInDisplay('X', false, true)).toBe(true);
    expect(taskService.moveDown).toHaveBeenCalledOnceWith('R', undefined, true);
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  describe('at the edge of a nested group', () => {
    let list: HTMLElement;

    const showMiddleTaskIn = (className: string): void => {
      list.className = className;
      list.innerHTML = '<div id="t-M"><div class="sub-tasks"></div></div>';
    };

    beforeEach(() => {
      list = document.createElement('div');
      document.body.appendChild(list);
    });

    afterEach(() => list.remove());

    it('moves the middle task among its siblings inside its family', () => {
      showMiddleTaskIn('sub-tasks');
      expect(service.moveInDisplay('G', false, false)).toBe(true);
      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveSubTask({ taskId: 'M', srcTaskId: 'R', targetTaskId: 'R', afterTaskId: 'X' }),
      );
    });

    it('moves a middle task shown on its own in that list, not among hidden siblings', () => {
      showMiddleTaskIn('');
      expect(service.moveInDisplay('G', false, false)).toBe(true);
      expect(taskService.moveDown).toHaveBeenCalledOnceWith('M', undefined, false);
      expect(store.dispatch).not.toHaveBeenCalled();
    });
  });

  it('leaves top-level tasks to the stored-order move', () => {
    expect(service.moveInDisplay('R', true, false)).toBe(false);
    expect(store.dispatch).not.toHaveBeenCalled();
  });
});
