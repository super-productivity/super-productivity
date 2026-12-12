import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  model,
  viewChild,
} from '@angular/core';
import { CdkDrag, CdkDragStart, CdkDropList } from '@angular/cdk/drag-drop';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatFormField } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { Store } from '@ngrx/store';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { dragDelayForTouch } from '../../../util/input-intent';
import { PlannerTaskComponent } from '../../planner/planner-task/planner-task.component';
import { selectAllTasksInActiveProjects } from '../../tasks/store/task.selectors';
import { TaskCopy } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { ScheduleExternalDragService } from '../schedule-week/schedule-external-drag.service';
import { getTasksToSchedule } from './get-tasks-to-schedule.util';

// Cards are full components; a long backlog is narrowed with the filter instead.
const SHOWN_LIMIT = 100;

/**
 * The right panel on the Schedule page: open tasks without a time, to drag
 * onto a day and time of the schedule beside it (ScheduleExternalDropDirective).
 * Elsewhere the same panel shows the schedule day panel.
 */
@Component({
  selector: 'schedule-task-panel',
  templateUrl: './schedule-task-panel.component.html',
  styleUrl: './schedule-task-panel.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CdkDropList,
    CdkDrag,
    MatFormField,
    MatInput,
    PlannerTaskComponent,
    TranslatePipe,
  ],
})
export class ScheduleTaskPanelComponent {
  private readonly _taskService = inject(TaskService);
  private readonly _externalDragService = inject(ScheduleExternalDragService);
  private readonly _allTasks = toSignal(
    inject(Store).select(selectAllTasksInActiveProjects),
    { initialValue: [] },
  );

  protected readonly T = T;
  protected readonly dragDelayForTouch = dragDelayForTouch;
  // A task's details replace the list in the panel. The panel keeps the search
  // and the scroll position, so that going back returns to where the user was.
  readonly filterText = model('');
  readonly scrollTop = model(0);
  private readonly _tasksEl = viewChild<ElementRef<HTMLElement>>('tasks');

  private readonly _tasks = computed(() =>
    getTasksToSchedule(this._allTasks(), this.filterText()),
  );
  protected readonly shownTasks = computed(() => this._tasks().slice(0, SHOWN_LIMIT));
  protected readonly hiddenCount = computed(
    () => this._tasks().length - this.shownTasks().length,
  );

  // The list only hands cards out; nothing can be dropped into or sorted in it.
  protected readonly rejectDrop = (): boolean => false;

  constructor() {
    afterNextRender(() => {
      const tasksEl = this._tasksEl()?.nativeElement;
      if (tasksEl) {
        tasksEl.scrollTop = this.scrollTop();
      }
    });
  }

  onFilterInput(ev: Event): void {
    this.filterText.set((ev.target as HTMLInputElement).value);
  }

  onTasksScroll(): void {
    this.scrollTop.set(this._tasksEl()?.nativeElement.scrollTop ?? 0);
  }

  onDragStarted(task: TaskCopy, ev: CdkDragStart): void {
    this._taskService
      .getByIdWithSubTaskData$(task.id)
      .subscribe((taskWithSubTasks) =>
        this._externalDragService.setActiveTask(
          taskWithSubTasks ?? null,
          ev.source._dragRef,
        ),
      );
  }

  onDragEnded(): void {
    this._externalDragService.setActiveTask(null);
  }

  // The schedule flags a drop it handled so that the source list skips its own
  // reorder. This list has none, but the flag must not outlive the drag: the
  // next drop in a task list would be skipped instead.
  onDropped(): void {
    this._externalDragService.setCancelNextDrop(false);
  }
}
