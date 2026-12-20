import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { WorkContextService } from '../../features/work-context/work-context.service';
import { toSignal } from '@angular/core/rxjs-interop';
import { WorkViewComponent } from '../../features/work-view/work-view.component';
import { NestedTaskService } from '../../features/tasks/nested-task.service';
import { filterOutNestedRows } from '../../util/nested-task';
import { Store } from '@ngrx/store';
import { selectLaterTodayTasksWithSubTasks } from '../../features/tasks/store/task.selectors';

@Component({
  selector: 'tag-task-page',
  templateUrl: './tag-task-page.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WorkViewComponent],
})
export class TagTaskPageComponent {
  private _workContextService = inject(WorkContextService);
  private _nestedTaskService = inject(NestedTaskService);
  private _laterTodayRows = inject(Store).selectSignal(selectLaterTodayTasksWithSubTasks);

  private _doneTasks = toSignal(this._workContextService.doneTasks$, {
    initialValue: [],
  });
  private _undoneTasks = toSignal(this._workContextService.undoneTasks$, {
    initialValue: [],
  });
  // A sub-subtask renders inside its middle task's row, which may sit in the
  // other list or, on Today, in the Later today panel. An open one whose middle
  // task is done also keeps its own row, so open work never sits only under Done.
  // The selector may hold a panel row whose start just passed; that row is
  // back in the main list then, so the scope stays the same.
  private _openRows = computed(() => [
    ...this._undoneTasks(),
    ...(this._workContextService.isTodayListSignal() ? this._laterTodayRows() : []),
  ]);

  backlogTasks = toSignal(this._workContextService.backlogTasks$, { initialValue: [] });
  doneTasks = computed(() =>
    filterOutNestedRows(this._doneTasks(), this._nestedTaskService.targetById(), [
      ...this._openRows(),
      ...this._doneTasks(),
    ]),
  );
  // A completed tagged child can render under an open task and still be
  // eligible for "Move completed tasks to archive".
  hasNestedDoneTasks = computed(() => this._doneTasks().length > this.doneTasks().length);
  undoneTasks = computed(() =>
    filterOutNestedRows(
      this._undoneTasks(),
      this._nestedTaskService.targetById(),
      this._openRows(),
    ),
  );
}
