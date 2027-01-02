import { PLAINSPACE_PROJECT_ROWS } from '../../plainspace/plainspace-shared-task.model';
import { TaskMultiDragService } from '../task-multi-drag.service';
import { TaskGroupDragPreviewComponent } from '../task-group-drag-preview/task-group-drag-preview.component';
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  NgZone,
  OnDestroy,
  viewChild,
} from '@angular/core';
import { DropListModelSource, Task, TaskCopy, TaskWithSubTasks } from '../task.model';
import { TaskPromotionService } from '../task-promotion.service';
import { TaskService } from '../task.service';
import { isWontDoTask } from '../util/is-wont-do-task';
import { expandFadeFastAnimation } from '../../../ui/animations/expand.ani';
import { filterDoneTasks } from '../filter-done-tasks.pipe';
import { NestedTaskService } from '../nested-task.service';
import { filterOutNestedRows, isHiddenAsDone } from '../../../util/nested-task';
import { T } from '../../../t.const';
import { taskListAnimation } from './task-list-ani';
import { toSignal } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import {
  CdkDrag,
  CdkDragDrop,
  CdkDragStart,
  CdkDragRelease,
  CdkDragPreview,
  CdkDropList,
} from '@angular/cdk/drag-drop';
import { WorkContextType } from '../../work-context/work-context.model';
import { moveTaskInTodayList } from '../../work-context/store/work-context-meta.actions';
import { getAnchorFromDragDrop } from '../../work-context/store/work-context-meta.helper';
import {
  moveProjectTaskInBacklogList,
  moveProjectTaskToBacklogList,
  moveProjectTaskToRegularList,
} from '../../project/store/project.actions';
import { SectionService } from '../../section/section.service';
import { moveSubTask } from '../store/task.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { WorkContextService } from '../../work-context/work-context.service';
import { Store } from '@ngrx/store';
import {
  DragPointer,
  DropListService,
  FirstSubtaskDragSession,
  FirstSubtaskHover,
  PointerSubTaskList,
} from '../../../core-ui/drop-list/drop-list.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { IssueService } from '../../issue/issue.service';
import { SearchResultItem } from '../../issue/issue.model';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { TaskComponent } from '../task/task.component';
import { AsyncPipe } from '@angular/common';
import { TranslatePipe } from '@ngx-translate/core';
import { TaskViewCustomizerService } from '../../task-view-customizer/task-view-customizer.service';
import { TaskLog } from '../../../core/log';
import { ScheduleExternalDragService } from '../../schedule/schedule-week/schedule-external-drag.service';
import { DEFAULT_OPTIONS, NO_TAG_GROUP_ID } from '../../task-view-customizer/types';
import { dragDelayForTouch, isTouchActive } from '../../../util/input-intent';
import { performHapticFeedback } from '../../../util/haptic-feedback';
import { DateService } from '../../../core/date/date.service';
import { canDropTaskIntoSubTaskList } from '../util/can-convert-task-to-sub-task';
import { TaskMultiSelectService } from '../task-multi-select.service';
import { BodyClass } from '../../../app.constants';
import { VIEW_TASK_LIST } from '../view-task-list.token';

export type TaskListId = 'PARENT' | 'SUB';
export type ListModelId = DropListModelSource | string;

// Reserved list ids — anything else in a PARENT-level list is treated as a
// section id. Subtask drop-lists (listId === 'SUB') use parent task ids as
// their listModelId, so the section check must additionally key on listId.
//
// RESERVED_LIST_IDS includes LATER_TODAY because section detection runs in
// _move() AFTER the LATER_TODAY short-circuit; treating LATER_TODAY as a
// section would otherwise create one if the short-circuit ever moves.
// PARENT_ALLOWED_LISTS deliberately omits LATER_TODAY — enterPredicate must
// reject parent drops onto LATER_TODAY at the drag layer (see line ~190).
//
// `satisfies DropListModelSource[]` validates each entry against the union
// (catches typos / removed variants) without narrowing the Set's value
// type, which would force a cast at every `.has(target as string)` call.
const RESERVED_LIST_IDS = new Set<string>([
  'DONE',
  'UNDONE',
  'OVERDUE',
  'BACKLOG',
  'LATER_TODAY',
  'ADD_TASK_PANEL',
  'VIEW',
  'VIEW_DONE',
] satisfies DropListModelSource[]);
const PARENT_ALLOWED_LISTS = ['DONE', 'UNDONE', 'OVERDUE', 'BACKLOG', 'ADD_TASK_PANEL'];

export interface DropModelDataForList {
  listId: TaskListId;
  listModelId: ListModelId;
  filteredTasks: TaskWithSubTasks[];
  isNestedList: boolean;
  // Set only for lists rendered inside the grouped work view: the tagId of a
  // tag group, `null` for a no-single-tag bucket and for every non-tag group,
  // `undefined` everywhere else (multi-drag `canDrop` relies on that split). A
  // drop across two different tag ids reassigns tags.
  groupTagId?: string | null;
}

@Component({
  selector: 'task-list',
  templateUrl: './task-list.component.html',
  styleUrls: ['./task-list.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [taskListAnimation, expandFadeFastAnimation],
  imports: [
    MatButton,
    MatIcon,
    CdkDropList,
    CdkDrag,
    CdkDragPreview,
    AsyncPipe,
    TranslatePipe,
    TaskGroupDragPreviewComponent,
    forwardRef(() => TaskComponent),
  ],
})
export class TaskListComponent implements OnDestroy {
  private readonly _projectRows = inject(PLAINSPACE_PROJECT_ROWS, { optional: true });
  readonly multiDrag = inject(TaskMultiDragService);
  private _taskService = inject(TaskService);
  private _taskPromotionService = inject(TaskPromotionService);
  private _workContextService = inject(WorkContextService);
  private _store = inject(Store);
  private _sectionService = inject(SectionService);
  private _issueService = inject(IssueService);
  private _taskViewCustomizerService = inject(TaskViewCustomizerService);
  private _scheduleExternalDragService = inject(ScheduleExternalDragService);
  private _dateService = inject(DateService);
  private _ngZone = inject(NgZone);
  private readonly _appRef = inject(ApplicationRef);
  dropListService = inject(DropListService);
  private readonly _nestedTaskService = inject(NestedTaskService);
  private _layoutService = inject(LayoutService);
  protected readonly dragDelayForTouch = dragDelayForTouch;
  private readonly _taskMultiSelectService = inject(TaskMultiSelectService);
  // Set inside a view's column: its lists order the view, not the open context.
  private readonly _viewTaskList = inject(VIEW_TASK_LIST, { optional: true });
  // Group drags place a selection in the open project's or tag's lists. A view's rows
  // move one at a time, whatever context was open before (it's stale there).
  protected readonly isInView = !!this._viewTaskList;
  protected readonly isTouchSelectionMode =
    this._taskMultiSelectService.isTouchSelectionMode;
  // Lock Y-axis on small screens only — on wider screens the task list may sit
  // beside a side-nav or other drop targets that require horizontal dragging.
  protected readonly isXs = this._layoutService.isXs;

  tasks = input<TaskWithSubTasks[]>([]);
  isHideDone = input(false);
  isHideAll = input(false);
  isSortingDisabled = input(false);

  listId = input.required<TaskListId>();
  listModelId = input.required<ListModelId>();
  parentId = input<string | undefined>(undefined);
  // Tag id of the group this list renders in the grouped work view.
  // `undefined` (default) = not inside the grouped view; `null` = a non-tag
  // group or a no-single-tag bucket ('Unknown tag' / a title shared by multiple
  // tags). A real id enables drag-to-retag across groups.
  groupTagId = input<string | null | undefined>(undefined);

  noTasksMsg = input<string | undefined>(undefined);
  isBacklog = input(false);
  isSubTaskList = input(false);
  // A middle task's display-only group (`nestedUnderId`). `listModelId` is then the
  // middle task, not a stored parent: a drop moves the task within the stored parent
  // and links it (see _moveIntoSubTaskList), so the stored tree stays at two levels.
  isNestedList = input(false);
  // Collapsed section headers render no rows, so a drop has no predecessor
  // and would insert at the start. When set, that drop is anchored after this
  // task instead (the section's last task id — the drop appends).
  appendAfterTaskId = input<string>();

  currentTaskId = toSignal(this._taskService.currentTaskId$);
  dropModelDataForList = computed<DropModelDataForList>(() => {
    return {
      listId: this.listId(),
      listModelId: this.listModelId(),
      filteredTasks: this.filteredTasks(),
      isNestedList: this.isNestedList(),
      groupTagId: this.groupTagId(),
    };
  });

  private readonly _tasksInScope = computed(() => {
    const tasks = this.tasks() ?? [];
    const rows = this._projectRows;
    return rows && this.listId() !== 'PARENT'
      ? tasks.filter((task) => !rows.hideNativeTask(task))
      : tasks;
  });

  filteredTasks = computed<TaskWithSubTasks[]>(() => {
    const tasks = this._tasksInScope();
    // Nested children render inside their middle task's row, not as rows here.
    // Flat panels (overdue, later today) can list a middle task and its child both.
    const targetById = this._nestedTaskService.targetById();
    if (this.listId() === 'PARENT') {
      // A view counts and moves every row it passes in, so it stays flat.
      return this.isInView ? tasks : filterOutNestedRows(tasks, targetById);
    }
    const isHideDone = this.isHideDone();
    const isHideAll = this.isHideAll();
    const currentId = this.currentTaskId() || null;
    const visible = isHideDone
      ? tasks.filter((task) => !this._isHiddenAsDone(task))
      : filterDoneTasks(tasks, currentId, false, isHideAll);
    return filterOutNestedRows(visible, targetById);
  });

  doneTasksLength = computed(() => {
    const rows = filterOutNestedRows(
      this._tasksInScope(),
      this._nestedTaskService.targetById(),
    );
    return rows.filter((task) => this._isHiddenAsDone(task)).length;
  });
  allTasksLength = computed(() => this._tasksInScope().length);

  readonly acceptsFirstSubtaskTarget = computed(
    () => this.listId() === 'PARENT' && this._supportsFirstSubtaskDrop(),
  );
  private _firstSubtaskSession: FirstSubtaskDragSession | null = null;
  private _firstSubtaskStartX = 0;
  private _firstSubtaskMoves?: Subscription;

  private _supportsFirstSubtaskDrop(): boolean {
    return !this.isInView && !['OVERDUE', 'LATER_TODAY'].includes(this.listModelId());
  }

  readonly dropList = viewChild(CdkDropList);
  protected isDraggingMiddleTask = false;
  // The detail panel and the main list can show the same parent's subtasks.
  protected readonly isDragParent = computed(
    () =>
      this.listId() === 'SUB' &&
      this._scheduleExternalDragService.activeTask()?.parentId === this.listModelId(),
  );
  private _clearDragPointerTracking: (() => void) | undefined;

  T: typeof T = T;

  private readonly _dropListRegistration = effect((onCleanup) => {
    const dropList = this.dropList();
    if (!dropList) {
      return;
    }
    this.dropListService.registerDropList(dropList, this.listId() === 'SUB');
    onCleanup(() => this.dropListService.unregisterDropList(dropList));
  });

  ngOnDestroy(): void {
    this._finishFirstSubtaskDrag();
    this._clearFirstSubtaskHit();
    // A list that goes away mid-drag gets no drag end.
    if (this.isDraggingMiddleTask) {
      this._setDraggingMiddleTask(false);
    }
    this._clearDragPointerTracking?.();
    this._scheduleExternalDragService.setActiveTask(null);
    this.dropListService.setActiveDragPointer(null);
  }

  trackByFn(i: number, task: Task): string {
    return task.id;
  }

  onDragPointerDown(task: TaskWithSubTasks, event: PointerEvent): void {
    this._firstSubtaskStartX = event.clientX;
    // Seed the pointer position so subtask -> parent-list drags can hit-test
    // the source subtask list before the first pointermove (see
    // _pointerSubTaskList). A plain tap that never becomes a drag leaves this
    // value stale, but it's inert: it's only read inside the subtask branch of
    // enterPredicate during an active drag, and the next real subtask drag
    // reseeds it here on its own pointerdown.
    if (task.parentId) {
      this.dropListService.setActiveDragPointer({ x: event.clientX, y: event.clientY });
    }
  }

  onDragStarted(task: TaskWithSubTasks, event: CdkDragStart): void {
    this._setDraggingMiddleTask(!!task.parentId && this._hasNestedChildren(task.id));
    // On touch, drag starts after a long-press delay; confirm the pickup.
    if (isTouchActive()) {
      performHapticFeedback('longPress');
    }
    this.multiDrag.start(task);
    this.dropListService.firstSubtaskHit = null;
    this.dropListService.firstSubtaskHover.set(null);
    this._firstSubtaskSession =
      this._supportsFirstSubtaskDrop() &&
      !this.isXs() &&
      !isTouchActive() &&
      this.multiDrag.ids().length <= 1 &&
      (task.parentId ? this.listId() === 'SUB' : canDropTaskIntoSubTaskList(task))
        ? {
            sourceId: task.id,
            startX: this._firstSubtaskStartX,
          }
        : null;
    this.dropListService.firstSubtaskDrag.set(this._firstSubtaskSession);
    if (this._firstSubtaskSession) {
      this._firstSubtaskMoves = event.source.moved.subscribe((move) => {
        const target = this._firstSubtaskTargetAtSlot(move.source, move.event);
        this.dropListService.firstSubtaskHover.set(target);
      });
    }
    // External schedule/tag drops remain single-task paths.
    this._scheduleExternalDragService.setActiveTask(
      this.multiDrag.ids().length > 1 ? null : task,
      event.source._dragRef,
    );
    if (task.parentId) {
      // Runs synchronously before CDK's `_startReceiving` pass, so the
      // top-level lists show as drop targets even though the pointer is still
      // over the source subtask list (see isMarkingDropTargets).
      this.dropListService.startMarkingDropTargets();
    }
    if (task.parentId) {
      this._startDragPointerTracking();
    }
  }

  onDragReleased({ source, event }: CdkDragRelease): void {
    const session = this._firstSubtaskSession;
    if (!session || event.type === 'touchcancel' || this.multiDrag.isCancelled()) {
      return;
    }
    const hover = this._firstSubtaskTargetAtSlot(source, event);
    if (hover) {
      this.dropListService.firstSubtaskHit = { session, event, parentId: hover.parentId };
    }
  }

  private _firstSubtaskTargetAtSlot(
    source: CdkDrag,
    event: MouseEvent | TouchEvent,
  ): FirstSubtaskHover | null {
    const session = this._firstSubtaskSession;
    if (!session || 'changedTouches' in event || event.clientX - session.startX < 36) {
      return null;
    }
    const { clientX: x, clientY: y } = event;
    // CDK moves the placeholder into the current list and updates its sorted
    // index before emitting moved. Read that order since DOM siblings keep
    // their original order even after a visual swap.
    const container = source.getPlaceholderElement().parentElement;
    if (!container || !container.contains(document.elementFromPoint(x, y))) return null;
    const list = this.dropListService.dropLists.value.find(
      (candidate) => candidate.element.nativeElement === container,
    );
    if (!list) return null;
    const listRef = list._dropListRef;
    const index = listRef.getItemIndex(source._dragRef);
    if (index <= 0) return null;
    const row = listRef.getItemAtIndex(index - 1)?.getRootElement();
    const parentId = row?.dataset['firstSubtaskCandidate'];
    if (!row || !parentId || parentId === session.sourceId) {
      return null;
    }
    const bounds = row.getBoundingClientRect();

    return {
      row,
      parentId,
      parentTitle: row.querySelector('task-title')?.textContent?.trim() ?? '',
      x,
      y,
      rowX: bounds.x,
      rowY: bounds.y,
      rowWidth: bounds.width,
      rowHeight: bounds.height,
      targetListId: list.id,
    };
  }

  private _finishFirstSubtaskDrag(): void {
    this._firstSubtaskMoves?.unsubscribe();
    this._firstSubtaskMoves = undefined;
    if (this.dropListService.firstSubtaskDrag() === this._firstSubtaskSession) {
      this.dropListService.firstSubtaskDrag.set(null);
      this.dropListService.firstSubtaskHover.set(null);
    }
  }

  private _clearFirstSubtaskHit(): void {
    if (this.dropListService.firstSubtaskHit?.session === this._firstSubtaskSession) {
      this.dropListService.firstSubtaskHit = null;
    }
  }

  onDragEnded(): void {
    this._finishFirstSubtaskDrag();
    // CDK emits ended before dropped in the same stack. Keep the release hit until then.
    const session = this._firstSubtaskSession;
    queueMicrotask(() => {
      if (this._firstSubtaskSession === session) {
        this._clearFirstSubtaskHit();
        this._firstSubtaskSession = null;
      }
    });
    this._setDraggingMiddleTask(false);
    this.multiDrag.finish();
    this._clearDragPointerTracking?.();
    this._scheduleExternalDragService.setActiveTask(null);
    this.dropListService.setActiveDragPointer(null);
  }

  private _setDraggingMiddleTask(isDragging: boolean): void {
    this.isDraggingMiddleTask = isDragging;
    document.body.classList.toggle(BodyClass.isDraggingMiddleTask, isDragging);
  }

  private _startDragPointerTracking(): void {
    this._clearDragPointerTracking?.();
    this._ngZone.runOutsideAngular(() => {
      const updatePointer = (event: PointerEvent): void => {
        this.dropListService.setActiveDragPointer({
          x: event.clientX,
          y: event.clientY,
        });
      };
      window.addEventListener('pointermove', updatePointer, { passive: true });
      this._clearDragPointerTracking = (): void => {
        window.removeEventListener('pointermove', updatePointer);
        this.dropListService.setActiveDragPointer(null);
        this._clearDragPointerTracking = undefined;
      };
    });
  }

  enterPredicate = (drag: CdkDrag, drop: CdkDropList): boolean => {
    // TODO this gets called very often for nested lists. Maybe there are possibilities to optimize
    // A section dragged by its header (see the work view's acceptSectionDragOnly)
    // is not a task: no task list takes it, so it snaps back (#10866).
    if (drag.data && 'contextType' in drag.data) return false;
    // A view's lists come first: whatever list was open before must not
    // matter. Rows move only between a view's lists, one task at a time (a
    // multi-selection is moved by keyboard); the done rows take no drops.
    if (drop.data.listModelId === 'VIEW_DONE') return false;
    if (drop.data.listModelId === 'VIEW') {
      const selected = this._taskMultiSelectService.selectedIds();
      const isFromOtherSection = drag.dropContainer !== drop;
      return (
        drag.dropContainer?.data?.listModelId === 'VIEW' &&
        !(selected.size > 1 && selected.has(drag.data?.id)) &&
        // Another section's row only where its rules can make it match.
        (!isFromOtherSection || !drag.data || !!this._viewTaskList?.canEnter(drag.data))
      );
    }
    if (this._isListGroupDrag())
      return this.multiDrag.canDrop(
        drop.data.listId,
        drop.data.listModelId,
        drop.data.groupTagId,
      );
    const task = drag.data;
    const targetModelId = drop.data.listModelId;
    const targetListId = drop.data.listId;
    const isSubtask = !!task.parentId;

    if (targetModelId === 'OVERDUE' || targetModelId === 'LATER_TODAY') {
      return false;
    }

    if (isSubtask) {
      // Dragged out of its parent, a subtask becomes a main task, so a section
      // (a 'PARENT' list with a non-reserved id) takes it like the main list
      // does. One shown as its own row in Today stays a subtask: no section
      // takes it, because section.taskIds is parent-only.
      const isToSection =
        targetListId === 'PARENT' &&
        !RESERVED_LIST_IDS.has(targetModelId) &&
        drag.dropContainer?.data?.listId === 'SUB';
      const isToTopLevelList =
        targetModelId === 'DONE' || targetModelId === 'UNDONE' || isToSection;

      if (isToTopLevelList) {
        // Accept while CDK marks the drop targets, so that this list is one
        // (see isMarkingDropTargets).
        if (
          drag.dropContainer?.data?.listId === 'SUB' &&
          !this.dropListService.isMarkingDropTargets()
        ) {
          const sourceModelId = drag.dropContainer?.data?.listModelId;
          const overList = this._subTaskListFor(task.id, sourceModelId);
          // Keep the drag inside a subtask list (reject this top-level list)
          // while the pointer is over the SOURCE list — anywhere, so in-list
          // sorting keeps routing to the subtask list — or over an actual row
          // of a foreign list (the user is re-parenting). Over a foreign list's
          // trailing padding (the dead-band just above the next parent task),
          // fall through so the subtask converts to a main task there.
          if (
            overList &&
            (overList.listModelId === sourceModelId || overList.isOverRow)
          ) {
            return false;
          }
        }
        return true;
      }

      // Subtasks may drop into another subtask list (listId === 'SUB' with a
      // task id as listModelId).
      if (targetListId === 'SUB' && !PARENT_ALLOWED_LISTS.includes(targetModelId)) {
        // A fourth level isn't supported.
        if (drop.data.isNestedList && this._hasNestedChildren(task.id)) {
          return false;
        }
        if (this.dropListService.isMarkingDropTargets()) {
          return true;
        }
        // Only claim the drop while the pointer is over an actual row of THIS
        // list. Over its trailing padding, fall through so the enclosing
        // top-level list can convert the subtask to a main task instead of this
        // list greedily re-parenting it (see _pointerSubTaskList). Over a nested
        // list, the stored list around it leaves the drop to that one.
        const overList = this._subTaskListFor(
          task.id,
          drag.dropContainer?.data?.listModelId,
        );
        return (
          !overList || (overList.listModelId === targetModelId && overList.isOverRow)
        );
      }
      return false;
    }

    // Parent tasks: allow drops to PARENT_ALLOWED_LISTS, to sections (parent-level
    // lists with a non-reserved id), or to a task's subtask list if the dragged
    // task is not itself already a parent.
    const srcModelId = drag.dropContainer?.data?.listModelId;
    const srcListIdRaw = drag.dropContainer?.data?.listId;
    const isSrcSection = srcListIdRaw === 'PARENT' && !RESERVED_LIST_IDS.has(srcModelId);

    if (targetListId === 'SUB') {
      return targetModelId !== task.id && canDropTaskIntoSubTaskList(task);
    }

    if (PARENT_ALLOWED_LISTS.includes(targetModelId)) {
      // Reject section → BACKLOG: _move() dispatches `removeTaskFromSection`
      // and returns without dispatching `moveProjectTaskToBacklogList`, so
      // the task disappears from the section but is never added to backlog.
      // Force users to first move section → today, then today → backlog.
      if (targetModelId === 'BACKLOG' && isSrcSection) return false;
      return true;
    }
    if (targetListId !== 'PARENT') return false;

    // Target is a section. Reject drops from BACKLOG: _move() treats this as
    // a pure section-add and never removes the task from project.backlogTaskIds,
    // leaving it in both lists. Force users to first move backlog → today.
    if (srcModelId === 'BACKLOG') return false;

    return true;
  };

  /**
   * Resolves which subtask list (if any) the drag pointer is currently over,
   * and whether it sits over an actual subtask *row* rather than the list's
   * empty leading/trailing padding.
   *
   * CDK excludes the source list from normal sibling enter-resolution, so we
   * hit-test the live pointer ourselves to keep the enclosing top-level list
   * from stealing in-list sorting. The row distinction matters for the
   * dead-band just above a parent task: an expanded neighbour's subtask-list
   * box (and its padding) overshoots below its last row, and because subtask
   * lists are resolved before the top-level list (sibling order), a pointer
   * aimed at "the slot above the next parent" would be greedily claimed by
   * that neighbour and re-parent the subtask. Treating only a real row (or the
   * leading pad, below) as "inside" lets that TRAILING padding convert to a
   * main task instead.
   *
   * The strip BETWEEN a parent's header and its first subtask row is split in
   * two by the drag-drop padding (see task-list.component.scss): the inner
   * part lives *inside* `.task-list-inner` (the SUB list's own top padding) and
   * the outer part is the `.sub-tasks` wrapper margin *outside* it. Both should
   * claim the drop as a first-child re-parent rather than fall through to the
   * top-level list — so the first branch reports the leading pad as
   * `isOverRow: true` (pointer above the first row), and the `.sub-tasks`
   * wrapper fallback covers the outer margin. The source SUB then blocks the
   * top-level list, keeping in-list sort intact.
   */
  private _pointerSubTaskList(): PointerSubTaskList | null {
    const pointer = this.dropListService.activeDragPointer();
    if (!pointer) {
      return null;
    }
    // Memoised per pointer position: CDK consults several connected lists'
    // enterPredicates per pointer move, each hit-testing the same coords (see
    // DropListService.hitTestPointerSubTaskList).
    return this.dropListService.hitTestPointerSubTaskList(pointer.x, pointer.y, () =>
      this._computePointerSubTaskList(pointer),
    );
  }

  /**
   * The subtask list a dragged subtask would join at the pointer. A nested list
   * sits in the middle task's row of a stored list, so where it doesn't take the
   * task, that row does: over its trailing pad (the slot right after the middle
   * task), and for a task with nested children of its own.
   */
  private _subTaskListFor(
    taskId: string,
    sourceModelId: string | undefined,
  ): PointerSubTaskList | null {
    const over = this._pointerSubTaskList();
    if (!over?.enclosingListModelId) {
      return over;
    }
    // The group's only row left its list when it was picked up; let it go back.
    const isEmptiedSource = over.isEmpty && over.listModelId === sourceModelId;
    const isNestable =
      (over.isOverRow || isEmptiedSource) && !this._hasNestedChildren(taskId);
    return {
      listModelId: isNestable ? over.listModelId : over.enclosingListModelId,
      isOverRow: true,
    };
  }

  private _hasNestedChildren(taskId: string): boolean {
    return !!this._nestedTaskService.childrenById()[taskId];
  }

  private _computePointerSubTaskList(pointer: DragPointer): PointerSubTaskList | null {
    const element = document.elementFromPoint(pointer.x, pointer.y);
    if (!element) {
      return null;
    }
    const listEl = element.closest<HTMLElement>('.task-list-inner');
    if (listEl?.dataset['listId'] === 'SUB') {
      const listModelId = listEl.dataset['id'] ?? '';
      // Set for a middle task's nested list inside its stored parent's list.
      const enclosingListModelId = listEl.parentElement?.closest<HTMLElement>(
        '.task-list-inner[data-list-id="SUB"]',
      )?.dataset['id'];
      // A `task` ancestor only counts as a row of *this* list — the enclosing
      // parent task is also a `task`, but its nearest list is the top-level one.
      const rowEl = element.closest('task');
      if (!!rowEl && rowEl.closest('.task-list-inner') === listEl) {
        return { listModelId, isOverRow: true, enclosingListModelId };
      }
      // Not over a row → the pointer is in this SUB list's own drag-drop
      // padding (inside the cdkDropList rect), or over the placeholder, which CDK
      // hides from hit-tests. The LEADING pad (above the first row) is the same
      // first-child re-parent strip the `.sub-tasks` fallback claims and the
      // placeholder is where the drop lands, so both count as a row; only the
      // TRAILING pad is a convert-to-main dead-band (see method doc).
      // The last row and the placeholder slide past one another. Their
      // animated bounds can briefly leave a gap that is still inside the list.
      const isEmpty = !listEl.querySelector(':scope > task');
      const contentBottom =
        listEl.getBoundingClientRect().bottom -
        parseFloat(getComputedStyle(listEl).paddingBottom);
      return {
        listModelId,
        isOverRow: !isEmpty && pointer.y < contentBottom,
        isEmpty,
        enclosingListModelId,
      };
    }
    // Leading-strip fallback: the `.sub-tasks` wrapper extends visually above
    // the cdkDropList element. Each wrapper's own SUB list comes first in
    // document order (a middle task's nested list sits inside one of its rows;
    // the stored two-level cap is enforced by `canApplyConvertToSubTask`), so
    // the first descendant match is the wrapper's own list.
    const wrapper = element.closest<HTMLElement>('.sub-tasks');
    if (wrapper) {
      const subListEl = wrapper.querySelector<HTMLElement>(
        '.task-list-inner[data-list-id="SUB"]',
      );
      if (subListEl) {
        return { listModelId: subListEl.dataset['id'] ?? '', isOverRow: true };
      }
    }
    return null;
  }

  /**
   * CDK clears the rows' drag offsets right before it reports a drop, but the class
   * that animates those offsets goes with the next render. If the browser updates
   * styles in between (a slow device), a neighbor of the dropped row slides back
   * into place from its old offset. So render in the same step: every move path
   * dispatches before its first await, so don't wait for `drop()` to finish.
   */
  async onDropListDropped(ev: Parameters<TaskListComponent['drop']>[0]): Promise<void> {
    const done = this.drop(ev);
    this._appRef.tick();
    await done;
  }

  async drop(
    ev: CdkDragDrop<
      DropModelDataForList,
      DropModelDataForList | string,
      TaskWithSubTasks | SearchResultItem
    >,
  ): Promise<void> {
    const srcListData = ev.previousContainer.data;
    const targetListData = ev.container.data;
    const draggedTask = ev.item.data;
    TaskLog.log('drop', {
      listId: this.listId(),
      listModelId: this.listModelId(),
      taskCount: this.filteredTasks()?.length,
    });

    if (this._scheduleExternalDragService.isCancelNextDrop()) {
      this._scheduleExternalDragService.setCancelNextDrop(false);
      return;
    }

    // CDK also drops when the system takes the touch over (a call, a gesture).
    if (this.multiDrag.isCancelled() || ev.event?.type === 'touchcancel') {
      return;
    }

    const hit = this.dropListService.firstSubtaskHit;
    if (
      hit &&
      hit.event === ev.event &&
      'id' in draggedTask &&
      hit.session.sourceId === draggedTask.id
    ) {
      this.dropListService.firstSubtaskHit = null;
      if (typeof srcListData !== 'string') {
        this._dropFirstSubtask(srcListData, hit.session.sourceId, hit.parentId);
      }
      return;
    }

    const isGroupLeaderAtSamePosition =
      this._isListGroupDrag() &&
      ev.previousContainer === ev.container &&
      ev.previousIndex === ev.currentIndex;
    const targetTask = targetListData.filteredTasks[ev.currentIndex] as TaskCopy;

    if ('issueData' in draggedTask) {
      return this._addFromIssuePanel(draggedTask, srcListData as string);
    } else if (typeof srcListData === 'string') {
      throw new Error('Should not happen 2');
    }

    if (!this._isListGroupDrag() && targetTask && targetTask.id === draggedTask.id) {
      return;
    }

    if (targetListData.listModelId === 'VIEW') {
      this._dropIntoView(
        draggedTask.id,
        ev.currentIndex,
        targetListData,
        ev.previousContainer === ev.container,
      );
      return;
    }

    const newIds = isGroupLeaderAtSamePosition
      ? [...targetListData.filteredTasks]
      : targetTask && targetTask.id !== draggedTask.id
        ? (() => {
            const result = targetListData.filteredTasks.filter(
              (t) => t.id !== draggedTask.id,
            );
            const targetIndex = result.findIndex((t) => t.id === targetTask.id);
            // Dragged down within its list, a task lands after the target. From
            // another list it lands before it, also from another copy of this list
            // (the details panel repeats it).
            const isDraggingDown =
              srcListData === targetListData && targetIndex < ev.currentIndex;
            result.splice(isDraggingDown ? targetIndex + 1 : targetIndex, 0, draggedTask);
            return result;
          })()
        : [
            ...targetListData.filteredTasks.filter((t) => t.id !== draggedTask.id),
            draggedTask,
          ];
    // Log ids only — task objects carry user titles/notes and the log history
    // is exportable (see core/log rule: never log user content).
    TaskLog.log(srcListData.listModelId, '=>', targetListData.listModelId, {
      targetTaskId: targetTask?.id,
      draggedTaskId: draggedTask.id,
      newIds: newIds.map((t) => t.id),
    });

    // Grouped-by-tag view: dropping a task into a *different* tag group
    // reassigns its tags and places it at the drop slot. `groupTagId` is defined
    // only for lists inside that view; a string is a retag target (a real tagId
    // → move: drop the source tag, add the target; the NO_TAG_GROUP_ID sentinel
    // → clear all tags), `null` an un-retaggable bucket ('Unknown tag'/ambiguous).
    // A `null` target or reordering within one group takes the plain move below.
    //
    // A group lists its tasks in the work context's order, so the drop slot is
    // kept by moving the task after its new neighbour in that order (#11921).
    // Retag and move stay two existing ops on different entities (task, work
    // context), as Overdue → Today does, so released clients replay both; if
    // only the retag lands, the task just takes the group's natural position.
    //
    // NOTE: a subtask dragged from a SUB list has groupTagId === undefined, so it
    // falls through to convertToMainTask without acquiring the target tag.
    const srcTagGroup = srcListData.groupTagId;
    const targetTagGroup = targetListData.groupTagId;
    if (
      typeof targetTagGroup === 'string' &&
      srcTagGroup !== undefined &&
      targetTagGroup !== srcTagGroup
    ) {
      this.dropListService.blockAniTrigger$.next();
      this._retagAcrossGroups(
        srcTagGroup,
        targetTagGroup,
        draggedTask as TaskWithSubTasks,
      );
      this._move(
        draggedTask.id,
        srcListData.listModelId,
        targetListData.listModelId,
        srcListData.listId,
        targetListData.listId,
        newIds.map((p) => p.id),
        draggedTask as TaskWithSubTasks,
      );
      this._taskViewCustomizerService.setSort(DEFAULT_OPTIONS.sort);
      return;
    }

    const orderedIds = newIds.map((task) => task.id);
    const groupOrderedIds = this._isListGroupDrag()
      ? this._idsWithAppendAnchor(draggedTask.id, orderedIds)
      : null;
    if (
      groupOrderedIds &&
      isGroupLeaderAtSamePosition &&
      this.multiDrag.isPlacementUnchanged(draggedTask.id, groupOrderedIds)
    ) {
      return;
    }

    this.dropListService.blockAniTrigger$.next();
    if (groupOrderedIds) {
      if (
        // CDK caches the target bounds before its placeholder moves the source row.
        // At drop time the original layout is restored, so check its live bounds
        // as well. Releasing outside both bounds must still cancel the group move.
        (ev.isPointerOverContainer ||
          (() => {
            const bounds = ev.container.element.nativeElement.getBoundingClientRect();
            return (
              ev.dropPoint.x >= bounds.left &&
              ev.dropPoint.x <= bounds.right &&
              ev.dropPoint.y >= bounds.top &&
              ev.dropPoint.y <= bounds.bottom
            );
          })()) &&
        this.multiDrag.canDrop(
          targetListData.listId,
          targetListData.listModelId,
          targetListData.groupTagId,
        )
      ) {
        await this.multiDrag.drop(
          targetListData.listModelId,
          draggedTask.id,
          groupOrderedIds,
        );
        this._taskViewCustomizerService.setSort(DEFAULT_OPTIONS.sort);
      }
      return;
    }
    if (targetListData.listId === 'SUB') {
      this._moveIntoSubTaskList(
        draggedTask as TaskWithSubTasks,
        srcListData,
        targetListData,
        orderedIds,
      );
    } else {
      this._move(
        draggedTask.id,
        srcListData.listModelId,
        targetListData.listModelId,
        srcListData.listId,
        targetListData.listId,
        orderedIds,
        draggedTask as TaskWithSubTasks,
      );
    }

    this._taskViewCustomizerService.setSort(DEFAULT_OPTIONS.sort);
  }

  /**
   * Drops a task among the rows of a stored parent or of a middle task's group.
   * Position and level are separate facts, so a drop that changes both emits a
   * move and a link, the ops the shortcuts emit for the same steps. Released
   * clients replay both; if only one lands, the task keeps its old level or place.
   */
  private _moveIntoSubTaskList(
    task: TaskWithSubTasks,
    srcListData: DropModelDataForList,
    targetListData: DropModelDataForList,
    orderedIds: string[],
  ): void {
    const { childrenById, targetById } = this._nestedTaskService;
    const nestedUnderId = targetListData.isNestedList ? targetListData.listModelId : null;
    // Read before the move, which can bring an old link back to life.
    const isReorderInGroup = !!nestedUnderId && targetById()[task.id] === nestedUnderId;
    const targetParentId = nestedUnderId
      ? childrenById()[nestedUnderId]?.[0].parentId
      : targetListData.listModelId;
    if (!targetParentId) {
      return;
    }
    // Not the source list: a subtask can also be a row of its own (Today).
    const srcParentId = task.parentId;
    if (!srcParentId) {
      this._move(
        task.id,
        srcListData.listModelId,
        targetParentId,
        srcListData.listId,
        'SUB',
        orderedIds,
        task,
      );
    } else if (
      srcParentId !== targetParentId ||
      !this._nestedTaskService.isStoredOrder(targetParentId, orderedIds)
    ) {
      // Only move the dragged row. Moving its siblings one op at a time can
      // empty the parent while another device is adding or deleting a child.
      this._move(task.id, srcParentId, targetParentId, 'SUB', 'SUB', orderedIds, task);
    }
    // A deeper task (see getNestTarget) keeps its link when it only changes places.
    if (!isReorderInGroup) {
      this._nestedTaskService.setNestTarget(task.id, nestedUnderId);
    }
  }

  private _isListGroupDrag(): boolean {
    return !this.isInView && this.multiDrag.isListGroupDrag();
  }

  /**
   * A drop into a view's list: placed by the row before it, in the view's own
   * order (or moved in through the column's rules from another column).
   */
  private _dropIntoView(
    taskId: string,
    currentIndex: number,
    targetListData: DropModelDataForList,
    isSameList: boolean,
  ): void {
    const host = this._viewTaskList;
    // A sorted column's own rows keep the sort.
    if (!host || (isSameList && !host.isManualOrder())) {
      return;
    }
    const others = targetListData.filteredTasks.filter((task) => task.id !== taskId);
    const afterTaskId = currentIndex > 0 ? (others[currentIndex - 1]?.id ?? null) : null;
    this.dropListService.blockAniTrigger$.next();
    host.placeRow(taskId, afterTaskId);
  }

  async _addFromIssuePanel(
    item: SearchResultItem,
    issueProviderId: string,
  ): Promise<void> {
    if (!item.issueType || !item.issueData || !issueProviderId) {
      throw new Error('No issueData');
    }

    await this._issueService.addTaskFromIssue({
      issueDataReduced: item.issueData,
      issueProviderId: issueProviderId,
      issueProviderKey: item.issueType,
    });
  }

  /**
   * Splice {@link appendAfterTaskId} in front of `movedId` so
   * {@link getAnchorFromDragDrop} returns it. No-op when the input is unset,
   * or when that id is already the moved item or already in the list.
   */
  private _idsWithAppendAnchor(movedId: string, ids: string[]): string[] {
    const anchorId = this.appendAfterTaskId();
    if (!anchorId || anchorId === movedId || ids.includes(anchorId)) {
      return ids;
    }
    const index = ids.indexOf(movedId);
    if (index < 0) {
      return [anchorId, ...ids];
    }
    const next = [...ids];
    next.splice(index, 0, anchorId);
    return next;
  }

  private _dropFirstSubtask(
    source: DropModelDataForList,
    sourceId: string,
    parentId: string,
  ): void {
    const task = source.filteredTasks.find((row) => row.id === sourceId);
    const parent = this.dropListService.dropLists.value
      .map((list) => list.data as DropModelDataForList | undefined)
      .filter((data) => data?.listId === 'PARENT' && data.filteredTasks)
      .flatMap((data) => data?.filteredTasks ?? [])
      .find((row) => row.id === parentId);
    if (
      !task ||
      !parent ||
      parent.parentId ||
      parent.subTaskIds?.length ||
      task.id === parent.id
    ) {
      return;
    }
    if (source.listId === 'SUB') {
      const displayParentId = source.isNestedList
        ? this._nestedTaskService.targetById()[task.id]
        : task.parentId;
      if (!task.parentId || displayParentId !== source.listModelId) {
        return;
      }
    } else if (!canDropTaskIntoSubTaskList(task)) {
      return;
    }
    this.dropListService.blockAniTrigger$.next();
    this._moveIntoSubTaskList(
      task,
      source,
      {
        listId: 'SUB',
        listModelId: parent.id,
        filteredTasks: [],
        isNestedList: false,
      },
      [task.id],
    );
    this._taskViewCustomizerService.setSort(DEFAULT_OPTIONS.sort);
  }

  // Dispatches a drag-drop to the right list-type action (regular/backlog/
  // section/subtask/overdue). Grouped-by-tag cross-group drops retag in drop()
  // first and then place the task here (see the groupTagId branch).
  private _move(
    taskId: string,
    src: DropListModelSource | string,
    target: DropListModelSource | string,
    srcListId: TaskListId,
    targetListId: TaskListId,
    newOrderedIds: string[],
    draggedTask?: TaskWithSubTasks,
  ): void {
    const isSrcRegularList = src === 'DONE' || src === 'UNDONE';
    const isTargetRegularList = target === 'DONE' || target === 'UNDONE';
    const workContextId = this._workContextService.activeWorkContextId as string;

    // Handle LATER_TODAY - prevent any moves to or from this list
    if (src === 'LATER_TODAY' || target === 'LATER_TODAY') {
      return;
    }

    // The Done list is always ordered by completion date, so reordering within
    // it can't take effect (the view re-sorts on the next emission). Skip the
    // move to avoid emitting a spurious taskIds-reorder op that would sync to
    // other devices. Dragging a task OUT of Done (DONE -> UNDONE) still falls
    // through below.
    if (src === 'DONE' && target === 'DONE') {
      return;
    }

    // Section drop-lists are PARENT-level lists whose listModelId is a
    // section id (anything that isn't one of the reserved keywords).
    // Subtask drop-lists (listId === 'SUB') also use non-reserved
    // listModelIds (parent task ids) — those must NOT be treated as
    // sections, otherwise a subtask drag would dispatch addTaskToSection
    // instead of moveSubTask.
    const targetIsSection = targetListId === 'PARENT' && !RESERVED_LIST_IDS.has(target);

    if (
      srcListId === 'SUB' &&
      targetListId === 'PARENT' &&
      (isTargetRegularList || targetIsSection)
    ) {
      const afterTaskId = getAnchorFromDragDrop(
        taskId,
        this._idsWithAppendAnchor(taskId, newOrderedIds),
      );
      const now = Date.now();
      const isDone = target === 'DONE';
      const parentTagIds =
        draggedTask && this._taskPromotionService.getPromotionTagIds(draggedTask);
      // A won't-do subtask keeps the stamp that marks it, so it stays won't do.
      const doneOn = draggedTask && isWontDoTask(draggedTask) ? draggedTask.doneOn : now;
      this._store.dispatch(
        TaskSharedActions.convertToMainTask({
          task: draggedTask ?? ({ id: taskId, parentId: src } as TaskWithSubTasks),
          isPlanForToday: this._taskPromotionService.isTodayListOpen(),
          ...(parentTagIds ? { parentTagIds } : {}),
          afterTaskId,
          isDone,
          today: this._dateService.todayStr(),
          modified: now,
          ...(isDone ? { doneOn } : {}),
        }),
      );
      // Its own op after the convert, so released clients replay both. A section
      // holds main tasks only, so the convert has to come first.
      if (targetIsSection) {
        this._sectionService.addTaskToSection(
          target as string,
          taskId,
          afterTaskId,
          null,
        );
      }
      return;
    }

    if (srcListId === 'PARENT' && targetListId === 'SUB') {
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      // #11027: a subtask doesn't keep the schedule it had as a main task (the
      // convert already drops dueDay), so clear the time and reminder first —
      // as its own op, so released clients' convertToSubTask guard accepts the
      // follow-up (see canDropTaskIntoSubTaskList).
      if (draggedTask?.dueWithTime || draggedTask?.remindAt) {
        this._store.dispatch(
          TaskSharedActions.unscheduleTask({
            id: taskId,
            isSkipToast: !draggedTask.remindAt,
            isIndirectDateChange: true,
          }),
        );
      }
      this._store.dispatch(
        TaskSharedActions.convertToSubTask({
          taskId,
          targetParentId: target as string,
          afterTaskId,
        }),
      );
      return;
    }

    if (workContextId) {
      const srcIsSection = srcListId === 'PARENT' && !RESERVED_LIST_IDS.has(src);

      if (targetIsSection) {
        const afterTaskId = getAnchorFromDragDrop(
          taskId,
          this._idsWithAppendAnchor(taskId, newOrderedIds),
        );
        // Pass the source section explicitly so replay is deterministic.
        // `null` means the task wasn't in a section before the drag.
        const sourceSectionId = srcIsSection ? (src as string) : null;
        this._sectionService.addTaskToSection(
          target as string,
          taskId,
          afterTaskId,
          sourceSectionId,
        );
        return;
      }
      if (srcIsSection) {
        // Dragged out of a section into the no-section area. Single op:
        // section-shared meta-reducer strips section membership AND
        // repositions in workContext.taskIds so the task lands at the
        // dropped slot atomically (no partial-replay window).
        //
        // `afterTaskId` is computed from `newOrderedIds` (the visible
        // no-section bucket) but is then applied against the FULL
        // workContext.taskIds list — `moveItemAfterAnchor` preserves the
        // relative order of all unmoved items, so any sectioned tasks
        // interleaved before the anchor stay where they are and the
        // displayed no-section order is correct.
        const workContextType = this._workContextService
          .activeWorkContextType as WorkContextType;
        const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
        this._sectionService.removeTaskFromSection(
          src as string,
          taskId,
          workContextId,
          workContextType,
          afterTaskId,
        );
        return;
      }
    }

    if (isSrcRegularList && isTargetRegularList) {
      // move inside today
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveTaskInTodayList({
          taskId,
          afterTaskId,
          src,
          target,
          workContextId,
          workContextType,
        }),
      );
    } else if (target === 'OVERDUE') {
      // Cannot drop into OVERDUE list
      return;
    } else if (src === 'OVERDUE' && !isTargetRegularList) {
      // OVERDUE tasks can only be moved to UNDONE or DONE, not BACKLOG or subtask lists
      return;
    } else if (src === 'OVERDUE' && isTargetRegularList) {
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        TaskSharedActions.planTasksForToday({
          taskIds: [taskId],
          today: this._dateService.todayStr(),
          startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
        }),
      );
      this._store.dispatch(
        moveTaskInTodayList({
          taskId,
          afterTaskId,
          src,
          target,
          workContextId,
          workContextType,
        }),
      );
      if (target === 'DONE') {
        this._store.dispatch(
          TaskSharedActions.updateTask({
            task: { id: taskId, changes: { isDone: true } },
          }),
        );
      }
    } else if (src === 'BACKLOG' && target === 'BACKLOG') {
      // move inside backlog
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveProjectTaskInBacklogList({ taskId, afterTaskId, workContextId }),
      );
    } else if (src === 'BACKLOG' && isTargetRegularList) {
      // move from backlog to today
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveProjectTaskToRegularList({
          taskId,
          afterTaskId,
          src,
          target,
          workContextId,
        }),
      );
    } else if (isSrcRegularList && target === 'BACKLOG') {
      // move from today to backlog
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveProjectTaskToBacklogList({ taskId, afterTaskId, workContextId }),
      );
    } else {
      // move sub task
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveSubTask({ taskId, srcTaskId: src, targetTaskId: target, afterTaskId }),
      );
    }
  }

  /**
   * Reassign tags when a task is dragged across tag-group boundaries in the
   * grouped-by-tag work view:
   * - target is the {@link NO_TAG_GROUP_ID} bucket → clear all tags (except
   *   the active context tag in a tag view);
   * - otherwise move semantics: drop the source group's tag (when the drag
   *   started from a real tag group) and add the target group's tag.
   * `updateTags` de-dupes, so a task that already carries the target tag is fine.
   *
   * NOTE: deliberately a plain filter + append rather than reusing boards'
   * `rewriteTagIdsForPanel` — that helper lives in the boards feature, and
   * importing it here would invert the dependency direction (boards depends on
   * tasks). For a single tag the rewrite is trivial; promote a shared tag util
   * if a group ever needs to represent multiple tags.
   */
  private _retagAcrossGroups(
    srcTagId: string | null,
    targetTagId: string,
    task: TaskWithSubTasks,
  ): void {
    if (targetTagId === NO_TAG_GROUP_ID) {
      // In a tag view, "No tag" means "no tag besides this one" (#9630);
      // clearing it too would drop the task out of the current view.
      const { activeWorkContextId, activeWorkContextType } = this._workContextService;
      const keptTagIds = (task.tagIds ?? []).filter(
        (id) =>
          activeWorkContextType === WorkContextType.TAG && id === activeWorkContextId,
      );
      this._taskService.updateTags(task, keptTagIds);
      return;
    }
    const nextTagIds = [
      ...(task.tagIds ?? []).filter((id) => id !== srcTagId),
      targetTagId,
    ];
    this._taskService.updateTags(task, nextTagIds);
  }

  private _isHiddenAsDone(task: TaskWithSubTasks): boolean {
    return isHiddenAsDone(task, this._nestedTaskService.childrenById()[task.id]);
  }

  expandDoneTasks(): void {
    const pid = this.parentId();
    if (!pid) {
      throw new Error('Parent ID is undefined');
    }

    this._taskService.showSubTasks(pid);
    // note this might be executed from the task detail panel, where this is not possible
    this._taskService.focusTaskIfPossible(pid);
  }
}
