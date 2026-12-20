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

  let list: HTMLElement;
  const showRows = (...ids: string[]): void => {
    list.innerHTML = ids.map((id) => `<task id="t-${id}"></task>`).join('');
  };
  const rowIn = (container: HTMLElement, id: string): HTMLElement =>
    container.querySelector<HTMLElement>('#t-' + id)!;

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

  it('refuses a subtask under a flattened chain, where its link would not show', () => {
    // Nested on two devices at once: G under M, M under X. G shows flat.
    const chain = {
      ...entities,
      M: task({ id: 'M', parentId: 'R', nestedUnderId: 'X' }),
    };
    store.overrideSelector(selectTaskEntities, chain);
    store.overrideSelector(selectNestIndex, createNestIndexBuilder<Task>()(chain));
    store.refreshState();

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
    const showMiddleTaskIn = (className: string): void => {
      list.className = className;
      list.innerHTML = '<div id="t-M"><div class="sub-tasks"></div></div>';
    };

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
