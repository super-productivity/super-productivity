import { PLAINSPACE_PROJECT_ROWS } from '../../plainspace/plainspace-shared-task.model';
import { TaskMultiDragService } from '../task-multi-drag.service';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TaskListComponent } from './task-list.component';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { CdkDrag, CdkDropList } from '@angular/cdk/drag-drop';
import { TaskPromotionService } from '../task-promotion.service';
import { TaskService } from '../task.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { IssueService } from '../../issue/issue.service';
import { TaskViewCustomizerService } from '../../task-view-customizer/task-view-customizer.service';
import { NO_TAG_GROUP_ID } from '../../task-view-customizer/types';
import { ScheduleExternalDragService } from '../../schedule/schedule-week/schedule-external-drag.service';
import { DropListService } from '../../../core-ui/drop-list/drop-list.service';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { of } from 'rxjs';
import { SectionService } from '../../section/section.service';
import { moveSubTask } from '../store/task.actions';
import { moveTaskInTodayList } from '../../work-context/store/work-context-meta.actions';
import { WorkContextType } from '../../work-context/work-context.model';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { Task, TaskPriority, TaskWithSubTasks } from '../task.model';
import { Section } from '../../section/section.model';
import { ApplicationRef, signal } from '@angular/core';
import { NestedTaskService } from '../nested-task.service';
import { BodyClass } from '../../../app.constants';

describe('TaskListComponent', () => {
  let component: TaskListComponent;
  let fixture: ComponentFixture<TaskListComponent>;
  let sectionServiceMock: jasmine.SpyObj<SectionService>;
  let dropListServiceMock: {
    registerDropList: jasmine.Spy;
    unregisterDropList: jasmine.Spy;
    activeDragPointer: jasmine.Spy;
    setActiveDragPointer: jasmine.Spy;
    isMarkingDropTargets: jasmine.Spy;
    startMarkingDropTargets: jasmine.Spy;
    hitTestPointerSubTaskList: jasmine.Spy;
    blockAniTrigger$: { next: jasmine.Spy };
  };
  let store: MockStore;
  // Display-only nesting, set per test.
  const nest = {
    childrenById: signal<Record<string, Task[]>>({}),
    targetById: signal<Record<string, string>>({}),
    isStoredOrder: jasmine.createSpy('isStoredOrder'),
    setNestTarget: jasmine.createSpy('setNestTarget'),
  };

  type MockDragTask = Omit<Partial<Task>, 'parentId'> & {
    id: string;
    parentId?: string | null;
  };

  // Helper to create mock CdkDrag
  const createMockDrag = (task: MockDragTask): CdkDrag =>
    ({
      data: task,
    }) as unknown as CdkDrag;

  // Helper to create mock CdkDropList. listId defaults to 'PARENT' to
  // mirror top-level task lists; pass 'SUB' for subtask lists.
  const createMockDrop = (
    listModelId: string,
    listId: 'PARENT' | 'SUB' = 'PARENT',
    isNestedList = false,
  ): CdkDropList =>
    ({
      data: { listId, listModelId, filteredTasks: [], isNestedList },
    }) as unknown as CdkDropList;

  beforeEach(async () => {
    sectionServiceMock = jasmine.createSpyObj<SectionService>('SectionService', [
      'addTaskToSection',
      'removeTaskFromSection',
    ]);
    dropListServiceMock = {
      registerDropList: jasmine.createSpy('registerDropList'),
      unregisterDropList: jasmine.createSpy('unregisterDropList'),
      activeDragPointer: jasmine.createSpy('activeDragPointer').and.returnValue(null),
      setActiveDragPointer: jasmine.createSpy('setActiveDragPointer'),
      isMarkingDropTargets: jasmine
        .createSpy('isMarkingDropTargets')
        .and.returnValue(false),
      startMarkingDropTargets: jasmine.createSpy('startMarkingDropTargets'),
      // Pass-through: tests exercise the real _computePointerSubTaskList; the
      // per-pointer memo only matters at runtime (not under mocked hit-tests).
      hitTestPointerSubTaskList: jasmine
        .createSpy('hitTestPointerSubTaskList')
        .and.callFake((_x: number, _y: number, compute: () => unknown) => compute()),
      blockAniTrigger$: { next: jasmine.createSpy('next') },
    };

    await TestBed.configureTestingModule({
      imports: [TaskListComponent, NoopAnimationsModule],
      providers: [
        {
          provide: PLAINSPACE_PROJECT_ROWS,
          useValue: {
            ownerLabel: () => undefined,
            hideNativeTask: (task: Task) => task.id === 'foreign-child',
          },
        },
        {
          provide: TaskMultiDragService,
          useValue: {
            ids: () => [],
            selectedIds: () => new Set(),
            draggedIds: () => new Set(),
            previewTasks: () => [],
            selectionSize: () => 0,
            isListGroupDrag: () => false,
            isCancelled: () => false,
            start: () => {},
            clear: () => {},
            finish: () => {},
            canDrop: () => false,
            isPlacementUnchanged: () => false,
            drop: () => Promise.resolve(),
          },
        },
        provideMockStore({ initialState: {} }),
        {
          provide: TaskPromotionService,
          useValue: {
            getPromotionTagIds: jasmine.createSpy('getPromotionTagIds'),
            isTodayListOpen: jasmine.createSpy('isTodayListOpen').and.returnValue(false),
          },
        },
        {
          provide: TaskService,
          useValue: {
            currentTaskId$: of(null),
            updateTags: jasmine.createSpy('updateTags'),
            update: jasmine.createSpy('update'),
            addToToday: jasmine.createSpy('addToToday'),
          },
        },
        {
          provide: WorkContextService,
          useValue: {
            activeWorkContextId: 'test-context',
            activeWorkContextType: 'TAG',
          },
        },
        { provide: IssueService, useValue: {} },
        { provide: TaskViewCustomizerService, useValue: { setSort: () => {} } },
        {
          provide: ScheduleExternalDragService,
          useValue: {
            activeTask: () => null,
            setActiveTask: () => {},
            isCancelNextDrop: () => false,
            setCancelNextDrop: () => {},
          },
        },
        {
          provide: DropListService,
          useValue: dropListServiceMock,
        },
        { provide: SectionService, useValue: sectionServiceMock },
        {
          provide: NestedTaskService,
          useValue: nest,
        },
      ],
    }).compileComponents();

    nest.childrenById.set({});
    nest.targetById.set({});
    nest.isStoredOrder.calls.reset();
    nest.isStoredOrder.and.returnValue(false);
    nest.setNestTarget.calls.reset();
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch').and.callThrough();

    fixture = TestBed.createComponent(TaskListComponent);
    component = fixture.componentInstance;
    // Set required inputs
    fixture.componentRef.setInput('listId', 'PARENT');
    fixture.componentRef.setInput('listModelId', 'UNDONE');
    fixture.detectChanges();
  });

  it('filters shared subtask rows without changing the full tree used by native actions', () => {
    const own = { id: 'own-child' } as TaskWithSubTasks;
    const foreign = { id: 'foreign-child', isDone: true } as TaskWithSubTasks;
    const children = [own, foreign];
    fixture.componentRef.setInput('listId', 'SUB');
    fixture.componentRef.setInput('listModelId', 'parent');
    fixture.componentRef.setInput('tasks', children);
    expect(component.filteredTasks()).toEqual([own]);
    expect(component.allTasksLength()).toBe(1);
    expect(component.doneTasksLength()).toBe(0);
    expect(component.tasks()).toBe(children);
    expect(component.tasks()).toEqual([own, foreign]);
    fixture.componentRef.setInput('tasks', []);
  });

  describe("a view's lists (VIEW / VIEW_DONE)", () => {
    const dragFrom = (task: MockDragTask, sourceModelId: unknown): CdkDrag =>
      ({
        data: task,
        dropContainer: { data: { listId: 'PARENT', listModelId: sourceModelId } },
      }) as unknown as CdkDrag;

    // A drag within one list: its own drop container.
    const dragWithin = (task: MockDragTask, drop: CdkDropList): CdkDrag =>
      ({ data: task, dropContainer: drop }) as unknown as CdkDrag;

    it('accepts rows of its own list, subtasks shown on their own included', () => {
      const drop = createMockDrop('VIEW');
      expect(component.enterPredicate(dragWithin({ id: 'a' }, drop), drop)).toBe(true);
      expect(
        component.enterPredicate(dragWithin({ id: 'sub', parentId: 'p' }, drop), drop),
      ).toBe(true);
    });

    it("accepts another section's row only where the section's rules can make it match", () => {
      const canEnter = jasmine
        .createSpy('canEnter')
        .and.callFake((task: { id: string }) => task.id === 'fits');
      (component as unknown as { _viewTaskList: unknown })._viewTaskList = { canEnter };
      expect(
        component.enterPredicate(
          dragFrom({ id: 'fits' }, 'VIEW'),
          createMockDrop('VIEW'),
        ),
      ).toBe(true);
      expect(
        component.enterPredicate(
          dragFrom({ id: 'overdue-only' }, 'VIEW'),
          createMockDrop('VIEW'),
        ),
      ).toBe(false);
    });

    it('rejects drags from other lists, issue items and anything into done rows', () => {
      expect(
        component.enterPredicate(dragFrom({ id: 'a' }, 'UNDONE'), createMockDrop('VIEW')),
      ).toBe(false);
      expect(
        component.enterPredicate(
          dragFrom({ id: 'issue' }, 'issue-provider-id'),
          createMockDrop('VIEW'),
        ),
      ).toBe(false);
      expect(
        component.enterPredicate(
          dragFrom({ id: 'a' }, 'VIEW'),
          createMockDrop('VIEW_DONE'),
        ),
      ).toBe(false);
    });

    it('places a dropped row after the row before it, through the view', async () => {
      const placeRow = jasmine.createSpy('placeRow');
      (component as unknown as { _viewTaskList: unknown })._viewTaskList = {
        placeRow,
        isManualOrder: () => true,
      };
      const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as TaskWithSubTasks[];
      const container = {
        data: { listId: 'PARENT', listModelId: 'VIEW', filteredTasks: rows },
      };
      await component.drop({
        previousContainer: container,
        container,
        item: { data: rows[0] },
        previousIndex: 0,
        currentIndex: 2,
      } as never);

      expect(placeRow).toHaveBeenCalledOnceWith('a', 'c');
      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('moves a selected row alone, even when a project was open before', async () => {
      const placeRow = jasmine.createSpy('placeRow');
      const internals = component as unknown as {
        _viewTaskList: unknown;
        isInView: boolean;
      };
      internals._viewTaskList = { placeRow, isManualOrder: () => true };
      internals.isInView = true;
      // A stale project context turns a selection drag into a group drag
      // elsewhere; a view must not depend on it.
      spyOn(component.multiDrag, 'isListGroupDrag').and.returnValue(true);
      const groupDrop = spyOn(component.multiDrag, 'drop').and.resolveTo();
      const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as TaskWithSubTasks[];
      const container = {
        data: { listId: 'PARENT', listModelId: 'VIEW', filteredTasks: rows },
      };
      const dropAt = (currentIndex: number): Promise<void> =>
        component.drop({
          previousContainer: container,
          container,
          item: { data: rows[1] },
          previousIndex: 1,
          currentIndex,
        } as never);

      // Released where it was picked up: nothing to write.
      await dropAt(1);
      expect(placeRow).not.toHaveBeenCalled();

      await dropAt(0);
      expect(placeRow).toHaveBeenCalledOnceWith('b', null);
      expect(groupDrop).not.toHaveBeenCalled();
      expect(store.dispatch).not.toHaveBeenCalled();
    });
  });

  describe('enterPredicate', () => {
    describe('a dragged section', () => {
      // Sections are dragged by their header from the sections wrapper, whose
      // drop list carries no list data; letting one into a task list made
      // drop() read `groupTagId` of undefined (#10866).
      const section: Section = {
        id: 'section1',
        contextId: 'project1',
        contextType: WorkContextType.PROJECT,
        title: 'Section',
        taskIds: [],
      };
      const sectionDrag = { data: section } as unknown as CdkDrag;

      for (const [listModelId, listId] of [
        ['DONE', 'PARENT'],
        ['UNDONE', 'PARENT'],
        ['BACKLOG', 'PARENT'],
        ['ADD_TASK_PANEL', 'PARENT'],
        ['other-section', 'PARENT'],
        ['parent-task', 'SUB'],
      ] as const) {
        it(`is rejected by the ${listModelId} ${listId} list`, () => {
          expect(
            component.enterPredicate(sectionDrag, createMockDrop(listModelId, listId)),
          ).toBe(false);
        });
      }
    });

    describe('subtasks in parent-level DONE/UNDONE lists', () => {
      it('should allow subtask to reorder within UNDONE', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        const drop = createMockDrop('UNDONE');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      it('should allow subtask to move from UNDONE to DONE', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        const drop = createMockDrop('DONE');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });
    });

    describe('subtasks dragged from nested lists', () => {
      // Mounts a detached `.task-list-inner[data-list-id=SUB]` and points
      // `elementFromPoint` at either a real subtask row or the list's empty
      // padding, so enterPredicate exercises the live pointer hit-test.
      const withPointerOverSubList = (
        opts: { listModelId: string; overRow: boolean; enclosingParentTask?: boolean },
        run: () => void,
      ): void => {
        const hit = opts.overRow ? '<task id="hit"></task>' : '<div id="hit"></div>';
        const subList = `<div class="task-list-inner" data-list-id="SUB" data-id="${opts.listModelId}">${hit}</div>`;
        const wrapper = document.createElement('div');
        wrapper.innerHTML = opts.enclosingParentTask
          ? `<div class="task-list-inner" data-list-id="PARENT" data-id="UNDONE"><task>${subList}</task></div>`
          : subList;
        document.body.appendChild(wrapper);
        const hitEl = wrapper.querySelector('#hit') as Element;
        spyOn(document, 'elementFromPoint').and.returnValue(hitEl);
        dropListServiceMock.activeDragPointer.and.returnValue({ x: 10, y: 20 });
        try {
          run();
        } finally {
          wrapper.remove();
        }
      };

      // Mounts a parent <task> with a `.sub-tasks` wrapper around the SUB
      // list, and points `elementFromPoint` at the wrapper itself — i.e.,
      // inside the leading strip that lives BETWEEN the parent header and
      // the first subtask row. That strip is the `.sub-tasks` margin plus
      // the inner `task-list` host padding (see task-list.component.scss /
      // _task-base.scss), outside `.task-list-inner`'s clientRect.
      const withPointerOverSubListWrapper = (
        opts: { listModelId: string; sourceModelId?: string },
        run: () => void,
      ): void => {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = `
          <div class="task-list-inner" data-list-id="PARENT" data-id="UNDONE">
            <task>
              <div class="sub-tasks">
                <div id="hit"></div>
                <div class="task-list-inner" data-list-id="SUB" data-id="${opts.listModelId}">
                  <task></task>
                </div>
              </div>
            </task>
          </div>
        `;
        document.body.appendChild(wrapper);
        const hitEl = wrapper.querySelector('#hit') as Element;
        spyOn(document, 'elementFromPoint').and.returnValue(hitEl);
        dropListServiceMock.activeDragPointer.and.returnValue({ x: 10, y: 20 });
        try {
          run();
        } finally {
          wrapper.remove();
        }
      };

      const subtaskDragFrom = (sourceModelId: string): CdkDrag => {
        const drag = createMockDrag({ id: 'sub1', parentId: 'parent1' });
        Object.assign(drag, {
          dropContainer: { data: { listId: 'SUB', listModelId: sourceModelId } },
        });
        return drag;
      };

      it('should block the top-level list while the pointer is over the SOURCE subtask list (even its padding) so in-list sorting keeps working', () => {
        withPointerOverSubList({ listModelId: 'parent1', overRow: false }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('UNDONE');
          expect(component.enterPredicate(drag, drop)).toBe(false);
        });
      });

      it('should block the top-level list while the pointer is over a foreign subtask ROW (re-parent intent)', () => {
        withPointerOverSubList({ listModelId: 'parent2', overRow: true }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('UNDONE');
          expect(component.enterPredicate(drag, drop)).toBe(false);
        });
      });

      it('should accept the top-level list over a foreign subtask list trailing padding — the dead-band above the next parent (regression: #7905)', () => {
        withPointerOverSubList({ listModelId: 'parent2', overRow: false }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('UNDONE');
          expect(component.enterPredicate(drag, drop)).toBe(true);
        });
      });

      it('should not mistake the enclosing parent task for a row when over a foreign subtask list padding', () => {
        withPointerOverSubList(
          { listModelId: 'parent2', overRow: false, enclosingParentTask: true },
          () => {
            const drag = subtaskDragFrom('parent1');
            const drop = createMockDrop('UNDONE');
            expect(component.enterPredicate(drag, drop)).toBe(true);
          },
        );
      });

      it('should reject a foreign subtask list as drop target over its trailing padding (so the drag converts instead of re-parenting)', () => {
        withPointerOverSubList({ listModelId: 'parent2', overRow: false }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('parent2', 'SUB');
          expect(component.enterPredicate(drag, drop)).toBe(false);
        });
      });

      it('should accept a foreign subtask list as drop target over one of its rows (re-parent)', () => {
        withPointerOverSubList({ listModelId: 'parent2', overRow: true }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('parent2', 'SUB');
          expect(component.enterPredicate(drag, drop)).toBe(true);
        });
      });

      // A middle task's nested list sits inside its row of the stored list. The
      // hit element is the list itself, as it is over the padding and over the
      // placeholder of the dragged row (CDK hides that from hit-tests).
      const withPointerInNestedList = (
        where: 'row' | 'trailingPad' | 'emptied' | 'sliding',
        run: () => void,
      ): void => {
        const wrapper = document.createElement('div');
        wrapper.innerHTML = `
          <div class="task-list-inner" data-list-id="SUB" data-id="parent2">
            <task>
              <div class="task-list-inner" data-list-id="SUB" data-id="middle">
                ${where === 'emptied' ? '' : '<task style="display: block; height: 40px"></task>'}
              </div>
            </task>
          </div>
        `;
        document.body.appendChild(wrapper);
        const nestedEl = wrapper.querySelector('[data-id="middle"]') as HTMLElement;
        const row = nestedEl.querySelector<HTMLElement>('task') ?? nestedEl;
        const bottom = row.getBoundingClientRect().bottom;
        if (where === 'sliding') {
          row.style.transform = 'translateY(-20px)';
        }
        spyOn(document, 'elementFromPoint').and.returnValue(nestedEl);
        dropListServiceMock.activeDragPointer.and.returnValue({
          x: 10,
          y: where === 'row' || where === 'sliding' ? bottom - 10 : bottom + 4,
        });
        try {
          run();
        } finally {
          wrapper.remove();
        }
      };
      const acceptingLists = (drag: CdkDrag): string[] =>
        [
          createMockDrop('UNDONE'),
          createMockDrop('parent2', 'SUB'),
          createMockDrop('middle', 'SUB', true),
        ]
          .filter((drop) => component.enterPredicate(drag, drop))
          .map((drop) => drop.data.listModelId);

      it('should offer only the nested list over its rows', () => {
        withPointerInNestedList('row', () => {
          expect(acceptingLists(subtaskDragFrom('parent1'))).toEqual(['middle']);
          expect(acceptingLists(subtaskDragFrom('parent2'))).toEqual(['middle']);
          expect(acceptingLists(subtaskDragFrom('middle'))).toEqual(['middle']);
        });
      });

      it('keeps the last slot while the row slides past the placeholder', () => {
        withPointerInNestedList('sliding', () => {
          expect(acceptingLists(subtaskDragFrom('parent1'))).toEqual(['middle']);
        });
      });

      it('should offer only the stored list over the nested list trailing padding (the slot after the middle task)', () => {
        withPointerInNestedList('trailingPad', () => {
          expect(acceptingLists(subtaskDragFrom('parent1'))).toEqual(['parent2']);
          expect(acceptingLists(subtaskDragFrom('parent2'))).toEqual(['parent2']);
          expect(acceptingLists(subtaskDragFrom('middle'))).toEqual(['parent2']);
        });
      });

      it('should let the only row of a nested list go back into it', () => {
        withPointerInNestedList('emptied', () => {
          expect(acceptingLists(subtaskDragFrom('middle'))).toEqual(['middle']);
          expect(acceptingLists(subtaskDragFrom('parent2'))).toEqual(['parent2']);
        });
      });

      it('should keep a subtask with nested children out of a nested list (no fourth level)', () => {
        nest.childrenById.set({ sub1: [{ id: 'child' } as Task] });
        withPointerInNestedList('row', () => {
          expect(acceptingLists(subtaskDragFrom('parent1'))).toEqual(['parent2']);
        });
      });

      it('should accept a foreign subtask list when the pointer is in the LEADING `.sub-tasks` wrapper strip (drop as first child instead of converting at parent slot)', () => {
        // The strip between the parent header and the first subtask sits
        // OUTSIDE `.task-list-inner` but inside `.sub-tasks`. Without the
        // wrapper fallback, hit-test falls through to the top-level list
        // and the drag converts to a main task at the parent's slot.
        withPointerOverSubListWrapper({ listModelId: 'parent2' }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('parent2', 'SUB');
          expect(component.enterPredicate(drag, drop)).toBe(true);
        });
      });

      it('should block the top-level list when the pointer is in a foreign sublist LEADING wrapper strip (let the foreign SUB claim it for re-parent)', () => {
        withPointerOverSubListWrapper({ listModelId: 'parent2' }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('UNDONE', 'PARENT');
          expect(component.enterPredicate(drag, drop)).toBe(false);
        });
      });

      it('should block the top-level list when the pointer is in the SOURCE sublist leading wrapper strip (keep in-list sorting)', () => {
        withPointerOverSubListWrapper({ listModelId: 'parent1' }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('UNDONE', 'PARENT');
          expect(component.enterPredicate(drag, drop)).toBe(false);
        });
      });

      it('should accept the enclosing parent list while drop targets are marked even while the pointer is over a subtask list', () => {
        // At drag start the pointer is always over the source subtask list, so
        // the pointer guard alone would keep CDK from ever marking the parent
        // list as a drop target (regression: #7905).
        const wrapper = document.createElement('div');
        wrapper.innerHTML =
          '<div class="task-list-inner" data-list-id="SUB"><div id="hit"></div></div>';
        document.body.appendChild(wrapper);
        const hitEl = wrapper.querySelector('#hit') as Element;
        spyOn(document, 'elementFromPoint').and.returnValue(hitEl);
        dropListServiceMock.activeDragPointer.and.returnValue({ x: 10, y: 20 });
        dropListServiceMock.isMarkingDropTargets.and.returnValue(true);
        const drag = createMockDrag({ id: 'sub1', parentId: 'parent1' });
        Object.assign(drag, {
          dropContainer: { data: { listId: 'SUB', listModelId: 'parent1' } },
        });
        const drop = createMockDrop('UNDONE');

        try {
          expect(component.enterPredicate(drag, drop)).toBe(true);
        } finally {
          wrapper.remove();
        }
      });

      it('should accept other subtask lists only while drop targets are marked while the pointer is over the source subtask list', () => {
        withPointerOverSubListWrapper({ listModelId: 'parent1' }, () => {
          const drag = subtaskDragFrom('parent1');
          const drop = createMockDrop('parent2', 'SUB');
          expect(component.enterPredicate(drag, drop)).toBe(false);
          dropListServiceMock.isMarkingDropTargets.and.returnValue(true);
          expect(component.enterPredicate(drag, drop)).toBe(true);
        });
      });

      it('should allow subtask to reorder within same parent subtask list', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        // listModelId is the parent task ID (subtask list)
        const drop = createMockDrop('parent1', 'SUB');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      it('should allow subtask to move between different parent subtask lists', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        // Another task ID (not in PARENT_ALLOWED_LISTS)
        const drop = createMockDrop('parent2', 'SUB');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      // Section drop-lists render with listId='PARENT' and a section id.
      it('should let a subtask leave its parent into a section', () => {
        const drop = createMockDrop('section-abc');
        expect(component.enterPredicate(subtaskDragFrom('parent1'), drop)).toBe(true);
      });

      it('should block a subtask shown as its own row from dropping into a section', () => {
        const drag = createMockDrag({ id: 'sub1', parentId: 'parent1' });
        Object.assign(drag, {
          dropContainer: { data: { listId: 'PARENT', listModelId: 'UNDONE' } },
        });
        const drop = createMockDrop('section-abc');
        expect(component.enterPredicate(drag, drop)).toBe(false);
      });

      it('should block a section while the pointer is over the source subtask list', () => {
        withPointerOverSubListWrapper({ listModelId: 'parent1' }, () => {
          const drop = createMockDrop('section-abc');
          expect(component.enterPredicate(subtaskDragFrom('parent1'), drop)).toBe(false);
        });
      });

      it('should still block a dragged-out subtask from reserved lists other than the main ones', () => {
        const drag = subtaskDragFrom('parent1');
        for (const id of ['BACKLOG', 'OVERDUE', 'LATER_TODAY', 'ADD_TASK_PANEL']) {
          expect(component.enterPredicate(drag, createMockDrop(id)))
            .withContext(id)
            .toBe(false);
        }
      });
    });

    describe('parent tasks', () => {
      it('should allow parent task to move from UNDONE to DONE', () => {
        const task = { id: 'task1', parentId: null };
        const drag = createMockDrag(task);
        const drop = createMockDrop('DONE');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      it('should allow parent task to reorder within UNDONE', () => {
        const task = { id: 'task1', parentId: null };
        const drag = createMockDrag(task);
        const drop = createMockDrop('UNDONE');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      it('should allow parent task to move to BACKLOG', () => {
        const task = { id: 'task1', parentId: null };
        const drag = createMockDrag(task);
        const drop = createMockDrop('BACKLOG');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      it('should allow parent task without subtasks to drop to subtask list', () => {
        const task = { id: 'task1', parentId: null, subTaskIds: [] };
        const drag = createMockDrag(task);
        // Task ID listed as a subtask drop-list (listId='SUB').
        const drop = createMockDrop('some-task-id', 'SUB');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      it('should block parent task with subtasks from dropping to subtask list', () => {
        const task = { id: 'task1', parentId: null, subTaskIds: ['sub1'] };
        const drag = createMockDrag(task);
        const drop = createMockDrop('some-task-id', 'SUB');
        expect(component.enterPredicate(drag, drop)).toBe(false);
      });

      it('should allow parent task with a plain due day to drop to subtask list', () => {
        const task = {
          id: 'task1',
          parentId: null,
          subTaskIds: [],
          dueDay: '2099-12-25',
        };
        const drag = createMockDrag(task);
        const drop = createMockDrop('some-task-id', 'SUB');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      // #11027: the drop unschedules the task first (see _move), so a timed
      // task or one with a reminder must be accepted as a drop target.
      it('should allow timed and reminder parent tasks to drop to subtask list', () => {
        const drop = createMockDrop('some-task-id', 'SUB');

        expect(
          component.enterPredicate(
            createMockDrag({
              id: 'timed-task',
              parentId: null,
              subTaskIds: [],
              dueWithTime: 4070908800000,
              remindAt: 4070908800000,
            }),
            drop,
          ),
        ).toBe(true);
      });

      it('should block repeating and issue-linked parent tasks from dropping to subtask list', () => {
        const drop = createMockDrop('some-task-id', 'SUB');

        expect(
          component.enterPredicate(
            createMockDrag({
              id: 'repeat-task',
              parentId: null,
              subTaskIds: [],
              repeatCfgId: 'repeat1',
            }),
            drop,
          ),
        ).toBe(false);

        expect(
          component.enterPredicate(
            createMockDrag({
              id: 'issue-task',
              parentId: null,
              subTaskIds: [],
              issueId: 'ISSUE-1',
            }),
            drop,
          ),
        ).toBe(false);
      });

      it('should allow parent task to drop into a section drop-list', () => {
        const task = { id: 'task1', parentId: null };
        const drag = createMockDrag(task);
        // Section drop-lists are listId='PARENT' with an arbitrary section id.
        const drop = createMockDrop('section-xyz');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });
    });

    describe('blocked lists', () => {
      it('should block any task from dropping to OVERDUE', () => {
        const task = { id: 'task1', parentId: null };
        const drag = createMockDrag(task);
        const drop = createMockDrop('OVERDUE');
        expect(component.enterPredicate(drag, drop)).toBe(false);
      });

      it('should block subtask from dropping to OVERDUE', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        const drop = createMockDrop('OVERDUE');
        expect(component.enterPredicate(drag, drop)).toBe(false);
      });

      it('should block any task from dropping to LATER_TODAY', () => {
        const task = { id: 'task1', parentId: null };
        const drag = createMockDrag(task);
        const drop = createMockDrop('LATER_TODAY');
        expect(component.enterPredicate(drag, drop)).toBe(false);
      });

      it('should block subtask from dropping to LATER_TODAY', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        const drop = createMockDrop('LATER_TODAY');
        expect(component.enterPredicate(drag, drop)).toBe(false);
      });
    });

    describe('ADD_TASK_PANEL interactions', () => {
      it('should allow parent task to drop into ADD_TASK_PANEL', () => {
        const task = { id: 'task1', parentId: null };
        const drag = createMockDrag(task);
        const drop = createMockDrop('ADD_TASK_PANEL');
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      it('should block subtask from dropping to ADD_TASK_PANEL', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        const drop = createMockDrop('ADD_TASK_PANEL');
        expect(component.enterPredicate(drag, drop)).toBe(false);
      });
    });

    describe('BACKLOG interactions', () => {
      it('should block subtask from dropping to BACKLOG', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        const drop = createMockDrop('BACKLOG');
        expect(component.enterPredicate(drag, drop)).toBe(false);
      });
    });

    describe('edge cases', () => {
      it('should not require filtered task data for subtask top-level drops', () => {
        const subtask = { id: 'sub1', parentId: 'parent1' };
        const drag = createMockDrag(subtask);
        const drop = { data: { listModelId: 'UNDONE' } } as unknown as CdkDropList;
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });

      it('should handle task with empty string parentId as parent task', () => {
        const task = { id: 'task1', parentId: '' as unknown as null };
        const drag = createMockDrag(task);
        const drop = createMockDrop('UNDONE');
        // Empty string is falsy, so treated as parent task
        expect(component.enterPredicate(drag, drop)).toBe(true);
      });
    });
  });

  describe('onDragStarted', () => {
    const createStartEvent = (): { source: { _dragRef: unknown } } => ({
      source: { _dragRef: {} },
    });

    afterEach(() => {
      // Tear down the window pointermove listener registered for subtask drags.
      component.onDragEnded();
    });

    it('marks the drop targets for a subtask drag', () => {
      component.onDragStarted(
        { id: 'sub1', parentId: 'parent1' } as TaskWithSubTasks,
        createStartEvent() as never,
      );
      expect(dropListServiceMock.startMarkingDropTargets).toHaveBeenCalledTimes(1);
    });

    it('does NOT mark drop targets for a top-level task drag', () => {
      component.onDragStarted(
        { id: 'top1' } as TaskWithSubTasks,
        createStartEvent() as never,
      );
      expect(dropListServiceMock.startMarkingDropTargets).not.toHaveBeenCalled();
    });

    // Without it, the styles for such a drag would search the page in every drag.
    describe('the class on the body', () => {
      const isSet = (): boolean =>
        document.body.classList.contains(BodyClass.isDraggingMiddleTask);
      const startDragOf = (id: string): void =>
        component.onDragStarted(
          { id, parentId: 'R' } as TaskWithSubTasks,
          createStartEvent() as never,
        );

      beforeEach(() => nest.childrenById.set({ M: [{ id: 'G' } as Task] }));

      it('is there only while a subtask with nested children is dragged', () => {
        startDragOf('X');
        expect(isSet()).toBe(false);
        component.onDragEnded();

        startDragOf('M');
        expect(isSet()).toBe(true);
        component.onDragEnded();
        expect(isSet()).toBe(false);
      });

      it('goes with a list that goes away during the drag', () => {
        startDragOf('M');

        fixture.destroy();

        expect(isSet()).toBe(false);
      });
    });
  });

  // _move() routes drag drops to the correct dispatch path. The crux of the
  // section feature: a non-reserved listModelId must only be treated as a
  // section when listId === 'PARENT'; subtask drop-lists ('SUB') also use
  // non-reserved ids (parent task ids) and must fall through to moveSubTask.
  describe('_move dispatch routing', () => {
    // Cast to any to call the private method directly.
    const callMove = (
      taskId: string,
      src: string,
      target: string,
      srcListId: 'PARENT' | 'SUB',
      targetListId: 'PARENT' | 'SUB',
      newOrderedIds: string[] = [taskId],
      taskOverrides: Partial<TaskWithSubTasks> = {},
    ): void => {
      (
        component as unknown as {
          _move: (
            t: string,
            s: string,
            tg: string,
            sl: 'PARENT' | 'SUB',
            tl: 'PARENT' | 'SUB',
            ids: string[],
            draggedTask?: TaskWithSubTasks,
          ) => void;
        }
      )._move(taskId, src, target, srcListId, targetListId, newOrderedIds, {
        id: taskId,
        parentId: srcListId === 'SUB' ? src : undefined,
        ...taskOverrides,
      } as TaskWithSubTasks);
    };

    it('routes a subtask drop into another subtask list to moveSubTask (not addTaskToSection)', () => {
      // Both src and target are subtask lists with parent task ids as listModelId.
      callMove('sub1', 'parentA', 'parentB', 'SUB', 'SUB');

      expect(sectionServiceMock.addTaskToSection).not.toHaveBeenCalled();
      const dispatchedAction = (store.dispatch as jasmine.Spy).calls.mostRecent()
        .args[0] as ReturnType<typeof moveSubTask>;
      expect(dispatchedAction.type).toBe(moveSubTask.type);
      expect(dispatchedAction.taskId).toBe('sub1');
      expect(dispatchedAction.srcTaskId).toBe('parentA');
      expect(dispatchedAction.targetTaskId).toBe('parentB');
    });

    it('routes a parent drop into a subtask list to convertToSubTask', () => {
      callMove('task1', 'UNDONE', 'parentB', 'PARENT', 'SUB', ['before', 'task1']);

      expect(sectionServiceMock.addTaskToSection).not.toHaveBeenCalled();
      const dispatchedAction = (store.dispatch as jasmine.Spy).calls.mostRecent()
        .args[0] as ReturnType<typeof TaskSharedActions.convertToSubTask>;
      expect(dispatchedAction.type).toBe(TaskSharedActions.convertToSubTask.type);
      expect(dispatchedAction.taskId).toBe('task1');
      expect(dispatchedAction.targetParentId).toBe('parentB');
      expect(dispatchedAction.afterTaskId).toBe('before');
    });

    it('unschedules a timed task before converting it to a subtask (#11027)', () => {
      callMove('task1', 'UNDONE', 'parentB', 'PARENT', 'SUB', ['before', 'task1'], {
        dueWithTime: 4070908800000,
        remindAt: 4070908800000,
      });

      const dispatched = (store.dispatch as jasmine.Spy).calls
        .allArgs()
        .map((args) => args[0] as { type: string });
      expect(dispatched).toEqual([
        TaskSharedActions.unscheduleTask({
          id: 'task1',
          isSkipToast: false,
          isIndirectDateChange: true,
        }),
        TaskSharedActions.convertToSubTask({
          taskId: 'task1',
          targetParentId: 'parentB',
          afterTaskId: 'before',
        }),
      ]);
    });

    it('skips the reminder toast when unscheduling a timed task without a reminder', () => {
      callMove('task1', 'UNDONE', 'parentB', 'PARENT', 'SUB', ['task1'], {
        dueWithTime: 4070908800000,
      });

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.unscheduleTask({
          id: 'task1',
          isSkipToast: true,
          isIndirectDateChange: true,
        }),
      );
    });

    it('does not unschedule an unscheduled task converted to a subtask', () => {
      callMove('task1', 'UNDONE', 'parentB', 'PARENT', 'SUB');

      expect(store.dispatch).toHaveBeenCalledTimes(1);
    });

    it('routes a subtask drop into a parent list to convertToMainTask', () => {
      callMove('sub1', 'parentA', 'UNDONE', 'SUB', 'PARENT', ['before', 'sub1']);

      expect(sectionServiceMock.addTaskToSection).not.toHaveBeenCalled();
      const dispatchedAction = (store.dispatch as jasmine.Spy).calls.mostRecent()
        .args[0] as ReturnType<typeof TaskSharedActions.convertToMainTask>;
      expect(dispatchedAction.type).toBe(TaskSharedActions.convertToMainTask.type);
      expect(dispatchedAction.task.id).toBe('sub1');
      expect(dispatchedAction.task.parentId).toBe('parentA');
      expect(dispatchedAction.afterTaskId).toBe('before');
      expect(dispatchedAction.isDone).toBe(false);
      expect(dispatchedAction.isPlanForToday).toBe(false);
    });

    it('converts a subtask dropped into a section, then adds it there', () => {
      const calls: string[] = [];
      (store.dispatch as jasmine.Spy).and.callFake((action: { type: string }) => {
        calls.push(action.type);
      });
      sectionServiceMock.addTaskToSection.and.callFake(() => {
        calls.push('addTaskToSection');
      });

      callMove('sub1', 'parentA', 'section-abc', 'SUB', 'PARENT', ['before', 'sub1']);

      expect(calls).toEqual([
        TaskSharedActions.convertToMainTask.type,
        'addTaskToSection',
      ]);
      const dispatchedAction = (store.dispatch as jasmine.Spy).calls.mostRecent()
        .args[0] as ReturnType<typeof TaskSharedActions.convertToMainTask>;
      expect(dispatchedAction.task.id).toBe('sub1');
      expect(dispatchedAction.afterTaskId).toBe('before');
      expect(dispatchedAction.isDone).toBe(false);
      expect(sectionServiceMock.addTaskToSection.calls.mostRecent().args).toEqual([
        'section-abc',
        'sub1',
        'before',
        null,
      ]);
    });

    it('appends a subtask dropped on a collapsed section', () => {
      fixture.componentRef.setInput('appendAfterTaskId', 'already-there');
      callMove('sub1', 'parentA', 'section-abc', 'SUB', 'PARENT', ['sub1']);

      expect(sectionServiceMock.addTaskToSection.calls.mostRecent().args).toEqual([
        'section-abc',
        'sub1',
        'already-there',
        null,
      ]);
      fixture.componentRef.setInput('appendAfterTaskId', undefined);
    });

    it('plans a subtask dropped into a parent list for today only on the Today list', () => {
      (
        TestBed.inject(TaskPromotionService).isTodayListOpen as jasmine.Spy
      ).and.returnValue(true);

      callMove('sub1', 'parentA', 'UNDONE', 'SUB', 'PARENT', ['before', 'sub1']);

      const dispatchedAction = (store.dispatch as jasmine.Spy).calls.mostRecent()
        .args[0] as ReturnType<typeof TaskSharedActions.convertToMainTask>;
      expect(dispatchedAction.isPlanForToday).toBe(true);
    });

    // A won't-do task is one whose `wontDoOn` equals its `doneOn`: a new stamp
    // would turn it into a completion.
    it("keeps the done stamp of a won't-do subtask dropped on DONE", () => {
      callMove('sub1', 'parentA', 'DONE', 'SUB', 'PARENT', ['sub1'], {
        isDone: true,
        doneOn: 5,
        wontDoOn: 5,
      });

      const dispatchedAction = (store.dispatch as jasmine.Spy).calls.mostRecent()
        .args[0] as ReturnType<typeof TaskSharedActions.convertToMainTask>;
      expect(dispatchedAction.isDone).toBe(true);
      expect(dispatchedAction.doneOn).toBe(5);
    });

    it('stamps a completed subtask dropped on DONE as done now', () => {
      callMove('sub1', 'parentA', 'DONE', 'SUB', 'PARENT', ['sub1'], {
        isDone: true,
        doneOn: 5,
      });

      const dispatchedAction = (store.dispatch as jasmine.Spy).calls.mostRecent()
        .args[0] as ReturnType<typeof TaskSharedActions.convertToMainTask>;
      expect(dispatchedAction.doneOn).toBeGreaterThan(5);
    });

    it('routes a parent drop into a section drop-list (PARENT + non-reserved id) to addTaskToSection', () => {
      callMove('task1', 'UNDONE', 'section-abc', 'PARENT', 'PARENT');

      const args = sectionServiceMock.addTaskToSection.calls.mostRecent().args;
      expect(args[0]).toBe('section-abc');
      expect(args[1]).toBe('task1');
      // Source was a reserved list (UNDONE), so sourceSectionId is null.
      expect(args[3]).toBeNull();
    });

    it('passes the explicit sourceSectionId when dragging between sections', () => {
      callMove('task1', 'section-from', 'section-to', 'PARENT', 'PARENT');

      const args = sectionServiceMock.addTaskToSection.calls.mostRecent().args;
      expect(args[0]).toBe('section-to');
      expect(args[1]).toBe('task1');
      expect(args[3]).toBe('section-from');
    });

    it('computes afterTaskId from newOrderedIds (anchor: previous sibling)', () => {
      // newOrderedIds is the post-drop order of the destination list.
      // getAnchorFromDragDrop returns the id immediately preceding `taskId`,
      // which is what placeTaskAfterAnchor uses to position the move.
      callMove('task1', 'UNDONE', 'section-x', 'PARENT', 'PARENT', [
        'before',
        'task1',
        'after',
      ]);

      const args = sectionServiceMock.addTaskToSection.calls.mostRecent().args;
      expect(args[0]).toBe('section-x');
      expect(args[1]).toBe('task1');
      expect(args[2]).toBe('before');
      expect(args[3]).toBeNull();
    });

    it('passes null afterTaskId when dropped at the start of a section', () => {
      callMove('task1', 'UNDONE', 'section-x', 'PARENT', 'PARENT', ['task1', 'after']);

      const args = sectionServiceMock.addTaskToSection.calls.mostRecent().args;
      expect(args[2]).toBeNull();
    });

    it('anchors a section drop after appendAfterTaskId when the rendered list has no predecessor', () => {
      fixture.componentRef.setInput('appendAfterTaskId', 'already-there');
      callMove('task1', 'UNDONE', 'section-x', 'PARENT', 'PARENT', ['task1']);

      const args = sectionServiceMock.addTaskToSection.calls.mostRecent().args;
      expect(args[0]).toBe('section-x');
      expect(args[1]).toBe('task1');
      expect(args[2]).toBe('already-there');
      expect(args[3]).toBeNull();
      fixture.componentRef.setInput('appendAfterTaskId', undefined);
    });

    it('routes a section -> no-section drag to removeTaskFromSection with workContext anchor', () => {
      callMove('task1', 'section-from', 'UNDONE', 'PARENT', 'PARENT', [
        'before-anchor',
        'task1',
      ]);

      expect(sectionServiceMock.removeTaskFromSection).toHaveBeenCalledWith(
        'section-from',
        'task1',
        'test-context',
        WorkContextType.TAG,
        'before-anchor',
      );
      expect(sectionServiceMock.addTaskToSection).not.toHaveBeenCalled();
    });

    it('does NOT route reserved-list drops (DONE/UNDONE/BACKLOG) as section moves', () => {
      callMove('task1', 'UNDONE', 'DONE', 'PARENT', 'PARENT');

      expect(sectionServiceMock.addTaskToSection).not.toHaveBeenCalled();
      expect(sectionServiceMock.removeTaskFromSection).not.toHaveBeenCalled();
    });

    it('skips a reorder WITHIN the Done list (auto-sorted) so no moveTaskInTodayList op is emitted', () => {
      callMove('task1', 'DONE', 'DONE', 'PARENT', 'PARENT');

      const dispatched = (store.dispatch as jasmine.Spy).calls
        .allArgs()
        .map((args) => args[0]);
      expect(dispatched.some((a) => a.type === moveTaskInTodayList.type)).toBe(false);
    });

    it('still moves a task OUT of Done (DONE -> UNDONE) via moveTaskInTodayList', () => {
      callMove('task1', 'DONE', 'UNDONE', 'PARENT', 'PARENT');

      const dispatched = (store.dispatch as jasmine.Spy).calls
        .allArgs()
        .map((args) => args[0]);
      expect(dispatched.some((a) => a.type === moveTaskInTodayList.type)).toBe(true);
    });
  });

  // The public drop() handler turns a CdkDragDrop event into the right action,
  // including the placement math (newIds order -> anchor). Covers the
  // event->action translation the reducer specs assume.
  describe('group drop bounds', () => {
    let moveGroup: jasmine.Spy;
    const groupEvent = (point: {
      x: number;
      y: number;
    }): Parameters<TaskListComponent['drop']>[0] =>
      ({
        previousContainer: { data: { listId: 'PARENT', listModelId: 'UNDONE' } },
        container: {
          data: { listId: 'PARENT', listModelId: 'section', filteredTasks: [] },
          element: {
            nativeElement: {
              getBoundingClientRect: () => ({
                left: 100,
                right: 500,
                top: 300,
                bottom: 350,
              }),
            },
          },
        },
        item: { data: { id: 't1' } },
        previousIndex: 0,
        currentIndex: 0,
        isPointerOverContainer: false,
        dropPoint: point,
      }) as unknown as Parameters<TaskListComponent['drop']>[0];

    beforeEach(() => {
      fixture.componentRef.setInput('appendAfterTaskId', undefined);
      spyOn(component.multiDrag, 'ids').and.returnValue(['t1', 't2', 't3']);
      spyOn(component.multiDrag, 'isListGroupDrag').and.returnValue(true);
      spyOn(component.multiDrag, 'canDrop').and.returnValue(true);
      spyOn(component.multiDrag, 'isPlacementUnchanged').and.returnValue(false);
      moveGroup = spyOn(component.multiDrag, 'drop').and.resolveTo();
    });

    it('moves the group when the pointer is inside the live section but outside cached bounds', async () => {
      await component.drop(groupEvent({ x: 300, y: 325 }));
      expect(moveGroup).toHaveBeenCalledOnceWith('section', 't1', ['t1']);
      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('appends a group drop after appendAfterTaskId when the rendered list is empty', async () => {
      fixture.componentRef.setInput('appendAfterTaskId', 'already-there');
      await component.drop(groupEvent({ x: 300, y: 325 }));
      expect(moveGroup).toHaveBeenCalledOnceWith('section', 't1', [
        'already-there',
        't1',
      ]);
    });

    it('keeps the actual destination order when the group leader stays at the same index', async () => {
      const data = {
        listId: 'PARENT',
        listModelId: 'section',
        filteredTasks: [{ id: 'before' }, { id: 't1' }, { id: 'after' }],
      };
      const container = {
        data,
        element: {
          nativeElement: {
            getBoundingClientRect: () => ({
              left: 100,
              right: 500,
              top: 300,
              bottom: 350,
            }),
          },
        },
      };
      await component.drop({
        previousContainer: container,
        container,
        item: { data: { id: 't1' } },
        previousIndex: 1,
        currentIndex: 1,
        isPointerOverContainer: true,
        dropPoint: { x: 300, y: 325 },
      } as unknown as Parameters<TaskListComponent['drop']>[0]);

      expect(component.multiDrag.isPlacementUnchanged).toHaveBeenCalledOnceWith('t1', [
        'before',
        't1',
        'after',
      ]);
      expect(moveGroup).toHaveBeenCalledOnceWith('section', 't1', [
        'before',
        't1',
        'after',
      ]);
    });

    it('skips a same-index group drop only when the complete placement is unchanged', async () => {
      (component.multiDrag.isPlacementUnchanged as jasmine.Spy).and.returnValue(true);
      const data = {
        listId: 'PARENT',
        listModelId: 'section',
        filteredTasks: [{ id: 't1' }],
      };
      const container = {
        data,
        element: {
          nativeElement: {
            getBoundingClientRect: () => ({
              left: 100,
              right: 500,
              top: 300,
              bottom: 350,
            }),
          },
        },
      };
      await component.drop({
        previousContainer: container,
        container,
        item: { data: { id: 't1' } },
        previousIndex: 0,
        currentIndex: 0,
        isPointerOverContainer: true,
        dropPoint: { x: 300, y: 325 },
      } as unknown as Parameters<TaskListComponent['drop']>[0]);

      expect(moveGroup).not.toHaveBeenCalled();
    });

    it('cancels the group move when released outside cached and live bounds', async () => {
      await component.drop(groupEvent({ x: 300, y: 400 }));
      expect(moveGroup).not.toHaveBeenCalled();
      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('still rejects an unsupported target inside its live bounds', async () => {
      (component.multiDrag.canDrop as jasmine.Spy).and.returnValue(false);
      await component.drop(groupEvent({ x: 300, y: 325 }));
      expect(moveGroup).not.toHaveBeenCalled();
    });
  });

  describe('drop() conversion dispatch', () => {
    type ListData = {
      listId: 'PARENT' | 'SUB';
      listModelId: string;
      filteredTasks: { id: string }[];
    };
    const dropEvent = (opts: {
      previous: ListData;
      target: ListData;
      dragged: MockDragTask;
      currentIndex: number;
    }): Parameters<TaskListComponent['drop']>[0] =>
      ({
        previousContainer: { data: opts.previous },
        container: { data: opts.target },
        item: { data: opts.dragged },
        previousIndex: 0,
        currentIndex: opts.currentIndex,
      }) as unknown as Parameters<TaskListComponent['drop']>[0];

    it('changes nothing when the system cancels the touch', async () => {
      const list: ListData = {
        listId: 'SUB',
        listModelId: 'p1',
        filteredTasks: [{ id: 's1' }, { id: 's2' }],
      };
      await component.drop({
        ...dropEvent({
          previous: list,
          target: list,
          dragged: { id: 's1', parentId: 'p1' },
          currentIndex: 1,
        }),
        event: new Event('touchcancel'),
      } as unknown as Parameters<TaskListComponent['drop']>[0]);

      expect(store.dispatch).not.toHaveBeenCalled();
    });

    it('renders right after the moves, before the drop is reported back', () => {
      const tick = spyOn(TestBed.inject(ApplicationRef), 'tick').and.callFake(() => {
        expect(store.dispatch).toHaveBeenCalled();
      });
      const list: ListData = {
        listId: 'SUB',
        listModelId: 'p1',
        filteredTasks: [{ id: 's1' }, { id: 's2' }],
      };
      void component.onDropListDropped(
        dropEvent({
          previous: list,
          target: list,
          dragged: { id: 's1', parentId: 'p1' },
          currentIndex: 1,
        }),
      );

      expect(tick).toHaveBeenCalledTimes(1);
    });

    it('drops in front of the row below when the same list is shown twice', async () => {
      // The details panel repeats the list: its copy of s1 goes between s2 and s3.
      const listOfP1 = (): ListData => ({
        listId: 'SUB',
        listModelId: 'p1',
        filteredTasks: [{ id: 's1' }, { id: 's2' }, { id: 's3' }],
      });
      await component.drop(
        dropEvent({
          previous: listOfP1(),
          target: listOfP1(),
          dragged: { id: 's1', parentId: 'p1' },
          currentIndex: 2,
        }),
      );

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        moveSubTask({
          taskId: 's1',
          srcTaskId: 'p1',
          targetTaskId: 'p1',
          afterTaskId: 's2',
        }),
      );
    });

    it('dispatches convertToSubTask when a top-level task is dropped into a subtask list', async () => {
      await component.drop(
        dropEvent({
          previous: {
            listId: 'PARENT',
            listModelId: 'UNDONE',
            filteredTasks: [{ id: 't1' }],
          },
          target: {
            listId: 'SUB',
            listModelId: 'p1',
            filteredTasks: [{ id: 's1' }, { id: 's2' }],
          },
          dragged: { id: 't1', parentId: null },
          currentIndex: 1, // onto s2 -> lands before s2 (after s1)
        }),
      );

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.convertToSubTask({
          taskId: 't1',
          targetParentId: 'p1',
          afterTaskId: 's1',
        }),
      );
    });

    it('passes afterTaskId null when dropped at the first subtask slot', async () => {
      await component.drop(
        dropEvent({
          previous: {
            listId: 'PARENT',
            listModelId: 'UNDONE',
            filteredTasks: [{ id: 't1' }],
          },
          target: {
            listId: 'SUB',
            listModelId: 'p1',
            filteredTasks: [{ id: 's1' }, { id: 's2' }],
          },
          dragged: { id: 't1', parentId: null },
          currentIndex: 0, // onto s1 -> lands before s1 (first child)
        }),
      );

      expect(store.dispatch).toHaveBeenCalledWith(
        TaskSharedActions.convertToSubTask({
          taskId: 't1',
          targetParentId: 'p1',
          afterTaskId: null,
        }),
      );
    });

    it('dispatches convertToMainTask when a subtask is dropped into the top-level list', async () => {
      const dragged: MockDragTask = { id: 's1', parentId: 'p1' };
      await component.drop(
        dropEvent({
          previous: {
            listId: 'SUB',
            listModelId: 'p1',
            filteredTasks: [{ id: 's1' }, { id: 's2' }],
          },
          target: {
            listId: 'PARENT',
            listModelId: 'UNDONE',
            filteredTasks: [{ id: 't1' }, { id: 't2' }],
          },
          dragged,
          currentIndex: 1, // onto t2 -> lands before t2 (after t1)
        }),
      );

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: TaskSharedActions.convertToMainTask.type,
          task: dragged as unknown as TaskWithSubTasks,
          isPlanForToday: false,
          afterTaskId: 't1',
          isDone: false,
          today: jasmine.any(String),
          modified: jasmine.any(Number),
        }),
      );
    });

    it('marks the converted task done when dropped into the DONE list', async () => {
      const dragged: MockDragTask = { id: 's1', parentId: 'p1' };
      await component.drop(
        dropEvent({
          previous: { listId: 'SUB', listModelId: 'p1', filteredTasks: [{ id: 's1' }] },
          target: { listId: 'PARENT', listModelId: 'DONE', filteredTasks: [] },
          dragged,
          currentIndex: 0,
        }),
      );

      expect(store.dispatch).toHaveBeenCalledWith(
        jasmine.objectContaining({
          type: TaskSharedActions.convertToMainTask.type,
          task: dragged as unknown as TaskWithSubTasks,
          isPlanForToday: false,
          afterTaskId: null,
          isDone: true,
          today: jasmine.any(String),
          doneOn: jasmine.any(Number),
          modified: jasmine.any(Number),
        }),
      );
    });
  });

  // Grouped-by-tag view: a task dragged into a DIFFERENT tag group has its tags
  // reassigned (move: drop the source group's tag, add the target's) and is
  // placed at the drop slot (#11921). groupTagId is undefined outside that view, null for a
  // no-single-tag bucket ('No tag' / 'Unknown tag' / duplicate-titled).
  describe('drop() tag-group retag', () => {
    type GroupListData = {
      listId: 'PARENT' | 'SUB';
      listModelId: string;
      filteredTasks: { id: string }[];
      groupTagId?: string | null;
    };
    const dropEvent = (opts: {
      previous: GroupListData;
      target: GroupListData;
      dragged: MockDragTask;
      currentIndex?: number;
    }): Parameters<TaskListComponent['drop']>[0] =>
      ({
        previousContainer: { data: opts.previous },
        container: { data: opts.target },
        item: { data: opts.dragged },
        previousIndex: 0,
        currentIndex: opts.currentIndex ?? 0,
      }) as unknown as Parameters<TaskListComponent['drop']>[0];

    const undoneGroup = (
      groupTagId: string | null | undefined,
      filteredTasks: { id: string }[] = [],
    ): GroupListData => ({
      listId: 'PARENT',
      listModelId: 'UNDONE',
      filteredTasks,
      groupTagId,
    });

    let taskService: { updateTags: jasmine.Spy };

    beforeEach(() => {
      taskService = TestBed.inject(TaskService) as unknown as typeof taskService;
      (store.dispatch as jasmine.Spy).calls.reset();
    });

    // The reorder fall-through (no retag) dispatches a moveTaskInTodayList.
    const expectReorderDispatched = (): void => {
      const dispatched = (store.dispatch as jasmine.Spy).calls
        .allArgs()
        .map((args) => args[0]);
      expect(dispatched.some((a) => a.type === moveTaskInTodayList.type)).toBe(true);
    };

    it('drops the source tag and adds the target tag, preserving other tags', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup('tagB', [{ id: 'keep' }]),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA', 'tagC'] },
        }),
      );

      expect(taskService.updateTags).toHaveBeenCalledTimes(1);
      const [task, newTags] = taskService.updateTags.calls.mostRecent().args;
      expect(task.id).toBe('t1');
      expect(newTags).toEqual(['tagC', 'tagB']);
    });

    // #11921: the retagged task lands at the drop slot, not at the group's end.
    const movedAfter = (): (string | null)[] =>
      (store.dispatch as jasmine.Spy).calls
        .allArgs()
        .map((args) => args[0])
        .filter((a) => a.type === moveTaskInTodayList.type)
        .map((a) => a.afterTaskId);

    it('places the retagged task before the row it was dropped on', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup(NO_TAG_GROUP_ID),
          target: undoneGroup('tagB', [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }]),
          dragged: { id: 't1', parentId: null, tagIds: [] },
          currentIndex: 2,
        }),
      );

      expect(taskService.updateTags).toHaveBeenCalledTimes(1);
      expect(movedAfter()).toEqual(['b2']);
    });

    it('places the retagged task first when dropped on the first row', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup('tagB', [{ id: 'b1' }, { id: 'b2' }]),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA'] },
          currentIndex: 0,
        }),
      );

      expect(movedAfter()).toEqual([null]);
    });

    it('places the retagged task last when dropped below the last row', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup('tagB', [{ id: 'b1' }, { id: 'b2' }]),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA'] },
          currentIndex: 2,
        }),
      );

      expect(movedAfter()).toEqual(['b2']);
    });

    it('moves within the active tag context, keeping the context tag', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup(NO_TAG_GROUP_ID),
          target: undoneGroup('tagB', [{ id: 'b1' }, { id: 'b2' }]),
          dragged: { id: 't1', parentId: null, tagIds: ['test-context'] },
          currentIndex: 1,
        }),
      );

      const [, newTags] = taskService.updateTags.calls.mostRecent().args;
      expect(newTags).toEqual(['test-context', 'tagB']);
      const move = (store.dispatch as jasmine.Spy).calls
        .allArgs()
        .map((args) => args[0])
        .find((a) => a.type === moveTaskInTodayList.type);
      expect(move).toEqual(
        jasmine.objectContaining({
          taskId: 't1',
          afterTaskId: 'b1',
          workContextId: 'test-context',
          workContextType: 'TAG',
        }),
      );
    });

    it('retags before it moves', async () => {
      const order: string[] = [];
      taskService.updateTags.and.callFake(() => order.push('retag'));
      (store.dispatch as jasmine.Spy).and.callFake(() => order.push('move'));
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup('tagB', [{ id: 'b1' }]),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA'] },
        }),
      );

      expect(order).toEqual(['retag', 'move']);
    });

    it('adds the target tag when dragging out of the "No tag" bucket (no removal)', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup(NO_TAG_GROUP_ID),
          target: undoneGroup('tagB'),
          dragged: { id: 't1', parentId: null, tagIds: [] },
        }),
      );

      expect(taskService.updateTags).toHaveBeenCalledTimes(1);
      const [, newTags] = taskService.updateTags.calls.mostRecent().args;
      expect(newTags).toEqual(['tagB']);
    });

    it('clears all tags when dropping onto the "No tag" bucket', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup(NO_TAG_GROUP_ID),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA', 'tagB'] },
        }),
      );

      expect(taskService.updateTags).toHaveBeenCalledTimes(1);
      const [task, newTags] = taskService.updateTags.calls.mostRecent().args;
      expect(task.id).toBe('t1');
      expect(newTags).toEqual([]);
      expect(movedAfter()).toEqual([null]);
    });

    it('keeps the active tag when dropping onto "No tag" inside that tag view (#9630)', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup(NO_TAG_GROUP_ID),
          dragged: { id: 't1', parentId: null, tagIds: ['test-context', 'tagA'] },
        }),
      );

      const [, newTags] = taskService.updateTags.calls.mostRecent().args;
      expect(newTags).toEqual(['test-context']);
    });

    it('appends the target tag even if the task already has it (relies on updateTags de-dupe)', async () => {
      // _retagAcrossGroups does not de-dupe itself — it trusts updateTags' unique().
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup('tagB'),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA', 'tagB'] },
        }),
      );

      const [, newTags] = taskService.updateTags.calls.mostRecent().args;
      // Source 'tagA' dropped, 'tagB' appended → duplicate left for updateTags to collapse.
      expect(newTags).toEqual(['tagB', 'tagB']);
      expect(movedAfter()).toEqual([null]);
    });

    it('adds the target tag (no removal) when dragging from an ambiguous/unknown source bucket (src null)', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup(null),
          target: undoneGroup('tagB'),
          dragged: { id: 't1', parentId: null, tagIds: ['tagX'] },
        }),
      );

      expect(taskService.updateTags).toHaveBeenCalledTimes(1);
      const [, newTags] = taskService.updateTags.calls.mostRecent().args;
      // Source bucket has no single tag to drop → only the target is appended.
      expect(newTags).toEqual(['tagX', 'tagB']);
    });

    it('does NOT retag when dropping into a no-single-tag bucket (target null)', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup(null),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA'] },
        }),
      );

      expect(taskService.updateTags).not.toHaveBeenCalled();
      // Falls through to a normal reorder within the today list.
      expectReorderDispatched();
    });

    it('does NOT retag when reordering within the same tag group', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup('tagA'),
          target: undoneGroup('tagA', [{ id: 'other' }]),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA'] },
        }),
      );

      expect(taskService.updateTags).not.toHaveBeenCalled();
      expectReorderDispatched();
    });

    it('does NOT retag outside the grouped-by-tag view (groupTagId undefined)', async () => {
      await component.drop(
        dropEvent({
          previous: undoneGroup(undefined),
          target: undoneGroup(undefined),
          dragged: { id: 't1', parentId: null, tagIds: ['tagA'] },
        }),
      );

      expect(taskService.updateTags).not.toHaveBeenCalled();
      expectReorderDispatched();
    });
  });

  describe('nested subtasks (display-only third level)', () => {
    const row = (id: string, extra: Partial<Task> = {}): TaskWithSubTasks =>
      ({ id, parentId: 'R', isDone: false, subTasks: [], ...extra }) as TaskWithSubTasks;

    const setSubList = (tasks: TaskWithSubTasks[], isNestedList = false): void => {
      fixture.componentRef.setInput('listId', 'SUB');
      fixture.componentRef.setInput('listModelId', isNestedList ? 'M' : 'R');
      fixture.componentRef.setInput('isNestedList', isNestedList);
      fixture.componentRef.setInput('tasks', tasks);
    };

    it('drops nested children from the stored parent list; they render under M', () => {
      nest.targetById.set({ G: 'M' });
      setSubList([row('M'), row('G'), row('X')]);

      expect(component.filteredTasks().map((t) => t.id)).toEqual(['M', 'X']);
    });

    it('folds a nested child under its middle task in a flat panel (overdue, later today)', () => {
      // Both M and G are overdue while R isn't, so the panel lists both on their own.
      nest.targetById.set({ G: 'M' });
      fixture.componentRef.setInput('listId', 'PARENT');
      fixture.componentRef.setInput('listModelId', 'OVERDUE');
      fixture.componentRef.setInput('tasks', [row('M'), row('G'), row('Y')]);

      expect(component.filteredTasks().map((t) => t.id)).toEqual(['M', 'Y']);
    });

    it('keeps the rows of a view flat, as the view counts and moves them', () => {
      (component as unknown as { isInView: boolean }).isInView = true;
      nest.targetById.set({ G: 'M' });
      fixture.componentRef.setInput('listId', 'PARENT');
      fixture.componentRef.setInput('listModelId', 'VIEW');
      fixture.componentRef.setInput('tasks', [row('M'), row('G')]);

      expect(component.filteredTasks().map((t) => t.id)).toEqual(['M', 'G']);
    });

    it("keeps all rows of a middle task's nested list", () => {
      nest.targetById.set({ G1: 'M', G2: 'M' });
      setSubList([row('G1'), row('G2')], true);

      expect(component.filteredTasks().map((t) => t.id)).toEqual(['G1', 'G2']);
    });

    it('hide done keeps a done middle task while a nested child is open', () => {
      const g = row('G');
      nest.targetById.set({ G: 'M' });
      nest.childrenById.set({ M: [g] });
      setSubList([row('M', { isDone: true }), g, row('D', { isDone: true })]);
      fixture.componentRef.setInput('isHideDone', true);

      expect(component.filteredTasks().map((t) => t.id)).toEqual(['M']);
      expect(component.doneTasksLength()).toBe(1);
    });

    it('hide done hides a done middle task whose nested children are all done', () => {
      const g = row('G', { isDone: true });
      nest.targetById.set({ G: 'M' });
      nest.childrenById.set({ M: [g] });
      setSubList([row('M', { isDone: true }), g, row('X')]);
      fixture.componentRef.setInput('isHideDone', true);

      expect(component.filteredTasks().map((t) => t.id)).toEqual(['X']);
      // M is counted; G sits under M, so it isn't a row of this list.
      expect(component.doneTasksLength()).toBe(1);
    });

    it('a reorder inside a nested list moves the task within the stored parent', async () => {
      // Stored R: [M, G1, X, G2]; M's nested list shows [G1, G2]. G2 dragged above G1.
      nest.targetById.set({ G1: 'M', G2: 'M' });
      setSubList([row('G1'), row('G2')], true);
      nest.childrenById.set({ M: [row('G1'), row('G2')] });
      const list = {
        listId: 'SUB',
        listModelId: 'M',
        filteredTasks: [{ id: 'G1' }, { id: 'G2' }],
        isNestedList: true,
      };

      await component.drop({
        previousContainer: { data: list },
        container: { data: list },
        item: { data: { id: 'G2', parentId: 'R' } },
        previousIndex: 1,
        currentIndex: 0,
      } as unknown as Parameters<TaskListComponent['drop']>[0]);

      // Expected stored order [G2, M, G1, X]: first of its group, so first of all.
      expect(store.dispatch).toHaveBeenCalledWith(
        moveSubTask({
          taskId: 'G2',
          srcTaskId: 'R',
          targetTaskId: 'R',
          afterTaskId: null,
        }),
      );
    });

    describe('drops across levels', () => {
      // R shows W, M (G1, G2), X.
      const rows = (...ids: string[]): { id: string }[] => ids.map((id) => ({ id }));
      const listOfR = {
        listId: 'SUB',
        listModelId: 'R',
        filteredTasks: rows('W', 'M', 'X'),
        isNestedList: false,
      };
      const listOfM = {
        listId: 'SUB',
        listModelId: 'M',
        filteredTasks: rows('G1', 'G2'),
        isNestedList: true,
      };
      const dropTask = (
        item: object,
        src: object,
        target: object,
        currentIndex: number,
      ): Promise<void> =>
        component.drop({
          previousContainer: { data: src },
          container: { data: target },
          item: { data: item },
          previousIndex: 0,
          currentIndex,
          isPointerOverContainer: true,
        } as unknown as Parameters<TaskListComponent['drop']>[0]);
      const move = (
        taskId: string,
        srcTaskId: string,
        targetTaskId: string,
        afterTaskId: string | null,
      ): ReturnType<typeof moveSubTask> =>
        moveSubTask({ taskId, srcTaskId, targetTaskId, afterTaskId });
      const dispatched = (): unknown[] =>
        (store.dispatch as jasmine.Spy).calls.allArgs().map(([action]) => action);

      beforeEach(() => {
        nest.targetById.set({ G1: 'M', G2: 'M' });
        nest.childrenById.set({ M: [row('G1'), row('G2')] });
        (store.dispatch as jasmine.Spy).calls.reset();
      });

      it('moves a subtask into a group and links it there', async () => {
        await dropTask(row('X'), listOfR, listOfM, 1);

        expect(dispatched()).toEqual([move('X', 'R', 'R', 'G1')]);
        expect(nest.setNestTarget).toHaveBeenCalledOnceWith('X', 'M');
      });

      it('keeps the link on a reorder inside the group, where a chain can lead', async () => {
        await dropTask(row('G2'), listOfM, listOfM, 0);

        expect(dispatched()).toEqual([move('G2', 'R', 'R', null)]);
        expect(nest.setNestTarget).not.toHaveBeenCalled();
      });

      it('moves a nested child out of its group and unlinks it', async () => {
        await dropTask(row('G2'), listOfM, listOfR, 1);

        expect(dispatched()).toEqual([move('G2', 'R', 'R', 'W')]);
        expect(nest.setNestTarget).toHaveBeenCalledOnceWith('G2', null);
      });

      it('changes only the level when the stored order fits already', async () => {
        nest.isStoredOrder.and.returnValue(true);

        await dropTask(row('G2'), listOfM, listOfR, 2);

        expect(nest.isStoredOrder).toHaveBeenCalledOnceWith('R', ['W', 'M', 'G2', 'X']);
        expect(dispatched()).toEqual([]);
        expect(nest.setNestTarget).toHaveBeenCalledOnceWith('G2', null);
      });

      it('moves a subtask of another parent into the stored parent of the group', async () => {
        const listOfQ = {
          ...listOfR,
          listModelId: 'Q',
          filteredTasks: rows('S'),
        };

        await dropTask(row('S', { parentId: 'Q' }), listOfQ, listOfM, 0);

        expect(dispatched()).toEqual([move('S', 'Q', 'R', null)]);
        expect(nest.setNestTarget).toHaveBeenCalledOnceWith('S', 'M');
      });

      it('moves only the middle task when it changes parents', async () => {
        const listOfQ = { ...listOfR, listModelId: 'Q', filteredTasks: rows('S', 'U') };

        await dropTask(row('M'), listOfR, listOfQ, 1);

        expect(dispatched()).toEqual([move('M', 'R', 'Q', 'S')]);
        expect(nest.setNestTarget).toHaveBeenCalledOnceWith('M', null);
      });

      it('includes the active tag in the fallback tags on promotion out of a nested list', async () => {
        const getTags = TestBed.inject(TaskPromotionService)
          .getPromotionTagIds as jasmine.Spy;
        getTags.and.returnValue(['other', 'test-context']);
        const topLevel = {
          listId: 'PARENT',
          listModelId: 'UNDONE',
          filteredTasks: rows('M'),
        };

        const child = row('G1', { tagIds: [], nestedUnderId: 'M' });
        await dropTask(child, listOfM, topLevel, 0);

        expect(getTags).toHaveBeenCalledOnceWith(child);
        expect(dispatched()).toEqual([
          jasmine.objectContaining({
            type: TaskSharedActions.convertToMainTask.type,
            parentTagIds: ['other', 'test-context'],
          }),
        ]);
      });

      it('turns a top-level task into a subtask of the stored parent, linked to the group', async () => {
        const topLevel = {
          listId: 'PARENT',
          listModelId: 'UNDONE',
          filteredTasks: rows('T', 'R'),
          isNestedList: false,
        };

        await dropTask({ id: 'T', parentId: null }, topLevel, listOfM, 1);

        expect(dispatched()).toEqual([
          TaskSharedActions.convertToSubTask({
            taskId: 'T',
            targetParentId: 'R',
            afterTaskId: 'G1',
          }),
        ]);
        expect(nest.setNestTarget).toHaveBeenCalledOnceWith('T', 'M');
      });

      it('moves a subtask that a top-level list shows as a row of its own', async () => {
        const today = {
          listId: 'PARENT',
          listModelId: 'UNDONE',
          filteredTasks: rows('S', 'R'),
          isNestedList: false,
        };

        await dropTask(row('S', { parentId: 'Q' }), today, listOfR, 1);

        expect(dispatched()).toEqual([move('S', 'Q', 'R', 'W')]);
        expect(nest.setNestTarget).toHaveBeenCalledOnceWith('S', null);
      });

      it('ignores a multi-row drag', async () => {
        spyOn(component.multiDrag, 'isListGroupDrag').and.returnValue(true);
        const groupDrop = spyOn(component.multiDrag, 'drop').and.resolveTo();

        await dropTask(row('X'), listOfR, listOfM, 1);

        expect(dispatched()).toEqual([]);
        expect(nest.setNestTarget).not.toHaveBeenCalled();
        expect(groupDrop).not.toHaveBeenCalled();
      });
    });

    it('registers and connects a nested list like a stored subtask list', () => {
      Object.assign(dropListServiceMock, { dropLists: of(['other-list']) });
      dropListServiceMock.registerDropList.calls.reset();
      const nestedFixture = TestBed.createComponent(TaskListComponent);
      nestedFixture.componentRef.setInput('listId', 'SUB');
      nestedFixture.componentRef.setInput('listModelId', 'M');
      nestedFixture.componentRef.setInput('isNestedList', true);
      nestedFixture.detectChanges();

      const dropList = nestedFixture.componentInstance.dropList();
      expect(dropList!.connectedTo).toEqual(['other-list']);
      expect(dropListServiceMock.registerDropList).toHaveBeenCalledOnceWith(
        dropList,
        true,
      );
      nestedFixture.destroy();
      expect(dropListServiceMock.unregisterDropList).toHaveBeenCalledWith(dropList);
    });
  });

  // Grouped-by-priority view: a task dragged into a DIFFERENT priority group
  // gets that group's priority and is placed at the drop slot, as tag groups
  // do (#12310). groupPriority is undefined outside that view, null for the
  // "No priority" bucket.
  describe('drop() priority-group reprioritize', () => {
    type PriorityListData = {
      listId: 'PARENT' | 'SUB';
      listModelId: string;
      filteredTasks: { id: string }[];
      groupTagId?: string | null;
      groupPriority?: TaskPriority | null;
    };
    const dropEvent = (opts: {
      previous: PriorityListData;
      target: PriorityListData;
      dragged: MockDragTask;
      currentIndex?: number;
    }): Parameters<TaskListComponent['drop']>[0] =>
      ({
        previousContainer: { data: opts.previous },
        container: { data: opts.target },
        item: { data: opts.dragged },
        previousIndex: 0,
        currentIndex: opts.currentIndex ?? 0,
      }) as unknown as Parameters<TaskListComponent['drop']>[0];

    // A priority group's list is rendered with groupTagId null, like every
    // group that is not a tag group.
    const priorityGroup = (
      groupPriority: TaskPriority | null | undefined,
      filteredTasks: { id: string }[] = [],
    ): PriorityListData => ({
      listId: 'PARENT',
      listModelId: 'UNDONE',
      filteredTasks,
      groupTagId: groupPriority === undefined ? undefined : null,
      groupPriority,
    });

    let taskService: { update: jasmine.Spy; updateTags: jasmine.Spy };

    beforeEach(() => {
      taskService = TestBed.inject(TaskService) as unknown as typeof taskService;
      taskService.update.calls.reset();
      taskService.updateTags.calls.reset();
      (store.dispatch as jasmine.Spy).calls.reset();
    });

    const moves = (): { taskId: string; afterTaskId: string | null }[] =>
      (store.dispatch as jasmine.Spy).calls
        .allArgs()
        .map((args) => args[0])
        .filter((a) => a.type === moveTaskInTodayList.type);

    it('sets the target group priority and places the task before the row it was dropped on', async () => {
      await component.drop(
        dropEvent({
          previous: priorityGroup(1),
          target: priorityGroup(3, [{ id: 'h1' }, { id: 'h2' }, { id: 'h3' }]),
          dragged: { id: 't1', parentId: null, priority: 1 },
          currentIndex: 2,
        }),
      );

      expect(taskService.update).toHaveBeenCalledOnceWith('t1', { priority: 3 });
      expect(taskService.updateTags).not.toHaveBeenCalled();
      expect(moves().map((m) => m.afterTaskId)).toEqual(['h2']);
    });

    it('clears the priority when dropping onto the "No priority" bucket', async () => {
      await component.drop(
        dropEvent({
          previous: priorityGroup(2),
          target: priorityGroup(null, [{ id: 'n1' }]),
          dragged: { id: 't1', parentId: null, priority: 2 },
        }),
      );

      expect(taskService.update).toHaveBeenCalledOnceWith('t1', { priority: null });
      expect(moves().map((m) => m.afterTaskId)).toEqual([null]);
    });

    it('sets the priority when dragging out of the "No priority" bucket', async () => {
      await component.drop(
        dropEvent({
          previous: priorityGroup(null),
          target: priorityGroup(2, [{ id: 'm1' }]),
          dragged: { id: 't1', parentId: null, priority: null },
          currentIndex: 1,
        }),
      );

      expect(taskService.update).toHaveBeenCalledOnceWith('t1', { priority: 2 });
      expect(moves().map((m) => m.afterTaskId)).toEqual(['m1']);
    });

    it('sets the priority before it moves', async () => {
      const order: string[] = [];
      taskService.update.and.callFake(() => order.push('priority'));
      (store.dispatch as jasmine.Spy).and.callFake(() => order.push('move'));
      await component.drop(
        dropEvent({
          previous: priorityGroup(1),
          target: priorityGroup(3, [{ id: 'h1' }]),
          dragged: { id: 't1', parentId: null, priority: 1 },
        }),
      );

      expect(order).toEqual(['priority', 'move']);
    });

    it('does NOT change the priority when reordering within the same priority group', async () => {
      await component.drop(
        dropEvent({
          previous: priorityGroup(3),
          target: priorityGroup(3, [{ id: 'other' }]),
          dragged: { id: 't1', parentId: null, priority: 3 },
        }),
      );

      expect(taskService.update).not.toHaveBeenCalled();
      expect(moves().length).toBe(1);
    });

    it('does NOT change the priority of a subtask dragged out of a subtask list', async () => {
      await component.drop(
        dropEvent({
          previous: {
            listId: 'SUB',
            listModelId: 'parent-1',
            filteredTasks: [{ id: 'sub-1' }],
          },
          target: priorityGroup(3, [{ id: 'h1' }]),
          dragged: { id: 'sub-1', parentId: 'parent-1', priority: 1 },
        }),
      );

      expect(taskService.update).not.toHaveBeenCalled();
    });

    it('does NOT change the priority outside the grouped-by-priority view', async () => {
      await component.drop(
        dropEvent({
          previous: priorityGroup(undefined),
          target: priorityGroup(undefined, [{ id: 'other' }]),
          dragged: { id: 't1', parentId: null, priority: 1 },
        }),
      );

      expect(taskService.update).not.toHaveBeenCalled();
      expect(moves().length).toBe(1);
    });
  });
});
