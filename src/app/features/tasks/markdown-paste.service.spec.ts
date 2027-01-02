import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { of } from 'rxjs';
import { MarkdownPasteService } from './markdown-paste.service';
import { TaskService } from './task.service';
import { GlobalConfigService } from '../config/global-config.service';
import { DEFAULT_TASK, Task } from './task.model';
import { DateService } from '../../core/date/date.service';
import { getDbDateStr } from '../../util/get-db-date-str';

import { addSubTask } from './store/task.actions';

describe('MarkdownPasteService', () => {
  let service: MarkdownPasteService;
  let taskService: jasmine.SpyObj<TaskService>;
  let store: jasmine.SpyObj<Store>;

  const PASTED_LIST = '- First\n  - Child\n- Second';

  const addedParents = (): unknown[][] =>
    taskService.add.calls
      .allArgs()
      .map(([title, isAddToBacklog, , isAddToBottom]) => [
        title,
        isAddToBacklog,
        isAddToBottom,
      ]);

  beforeEach(() => {
    taskService = jasmine.createSpyObj<TaskService>('TaskService', [
      'add',
      'createNewTaskWithDefaults',
      'update',
    ]);
    taskService.add.and.callFake((title) => `id-${title}`);
    taskService.createNewTaskWithDefaults.and.callFake(({ title, additional }) => ({
      ...DEFAULT_TASK,
      ...additional,
      id: `id-${title}`,
      title: title as string,
      projectId: 'project-1',
    }));

    store = jasmine.createSpyObj<Store>('Store', ['dispatch', 'selectSignal']);
    store.selectSignal.and.returnValue(
      signal({ ['parent-1']: { subTaskIds: ['existing'] } }),
    );

    TestBed.configureTestingModule({
      providers: [
        MarkdownPasteService,
        { provide: TaskService, useValue: taskService },
        { provide: Store, useValue: store },
        {
          provide: MatDialog,
          useValue: { open: () => ({ afterClosed: () => of(true) }) },
        },
        { provide: GlobalConfigService, useValue: { cfg: () => undefined } },
      ],
    });
    service = TestBed.inject(MarkdownPasteService);
    store = TestBed.inject(Store) as jasmine.SpyObj<Store>;
  });

  it('appends pasted parent tasks to the active list by default', async () => {
    await service.handleMarkdownPaste(PASTED_LIST, null);

    expect(addedParents()).toEqual([
      ['First', false, true],
      ['Second', false, true],
    ]);
  });

  it('prepends pasted parent tasks to the backlog in their pasted order', async () => {
    await service.handleMarkdownPaste(PASTED_LIST, null, undefined, undefined, {
      isAddToBacklog: true,
      isAddToBottom: false,
    });

    // Each prepend lands above the previous one, so the last task is added first.
    expect(addedParents()).toEqual([
      ['Second', true, false],
      ['First', true, false],
    ]);
    expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith(
      jasmine.objectContaining({
        title: 'Child',
        additional: jasmine.objectContaining({ parentId: 'id-First' }),
      }),
    );
  });

  // #12206: a pasted subtask with time spent must carry a matching total, or
  // its total stays 0 until something else recalculates it.
  it('sets total time spent on a pasted subtask that has a time spent', async () => {
    await service.handleMarkdownPaste('- Child 10m/1h', 'parent-1', 'Parent');

    const action = store.dispatch.calls.mostRecent().args[0] as unknown as {
      task: Task;
      isIgnoreParentTimes?: boolean;
    };
    expect(action.task.title).toBe('Child');
    expect(action.task.timeSpentOnDay).toEqual({ [getDbDateStr()]: 600000 });
    expect(action.task.timeSpent).toBe(600000);
    expect(action.isIgnoreParentTimes).toBe(true);
  });

  it('books pasted time on the logical day, not on the calendar day', async () => {
    spyOn(TestBed.inject(DateService), 'todayStr').and.returnValue('2026-03-14');

    await service.handleMarkdownPaste('- Child 10m/1h', 'parent-1', 'Parent');

    const { task } = store.dispatch.calls.mostRecent().args[0] as unknown as {
      task: Task;
    };
    expect(task.timeSpentOnDay).toEqual({ ['2026-03-14']: 600000 });
  });

  describe('convertChecklistToSubTasks', () => {
    it('creates sub-tasks preserving title and completion state and clears checklist lines from notes', () => {
      const notes = 'Notes:\n\n- [ ] First item\n- [x] Second item\n\nMore text';
      const result = service.convertChecklistToSubTasks('parent-1', notes);

      expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith({
        title: 'First item',
        additional: jasmine.objectContaining({
          isDone: false,
          parentId: 'parent-1',
        }),
      });
      expect(taskService.createNewTaskWithDefaults).toHaveBeenCalledWith({
        title: 'Second item',
        additional: jasmine.objectContaining({
          isDone: true,
          parentId: 'parent-1',
        }),
      });

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: addSubTask.type,
          parentId: 'parent-1',
          task: jasmine.objectContaining({
            title: 'First item',
            isDone: false,
            parentId: 'parent-1',
          }),
        }),
      );
      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: addSubTask.type,
          parentId: 'parent-1',
          task: jasmine.objectContaining({
            title: 'Second item',
            isDone: true,
            parentId: 'parent-1',
          }),
        }),
      );

      expect(result).toBe('Notes:\n\nMore text');
      expect(taskService.update).toHaveBeenCalledWith('parent-1', {
        notes: 'Notes:\n\nMore text',
      });
    });

    it('returns empty string when notes consist entirely of checklist items', () => {
      const notes = '- [ ] Item 1\n- [x] Item 2';
      const result = service.convertChecklistToSubTasks('parent-1', notes);

      expect(result).toBe('');
      expect(taskService.update).toHaveBeenCalledWith('parent-1', { notes: '' });
      expect(store.dispatch).toHaveBeenCalledTimes(2);
    });

    it('does nothing and returns original notes if no checklist items exist', () => {
      const notes = 'Just plain notes without checklists.';
      const result = service.convertChecklistToSubTasks('parent-1', notes);

      expect(result).toBe(notes);
      expect(store.dispatch).not.toHaveBeenCalled();
      expect(taskService.update).not.toHaveBeenCalled();
    });
  });
});
