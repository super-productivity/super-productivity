import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { WorkContextService } from '../../features/work-context/work-context.service';
import { toSignal } from '@angular/core/rxjs-interop';
import { WorkViewComponent } from '../../features/work-view/work-view.component';
import { NestedTaskService } from '../../features/tasks/nested-task.service';
import { filterOutNestedRows } from '../../util/nested-task';

@Component({
  selector: 'tag-task-page',
  templateUrl: './tag-task-page.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WorkViewComponent],
})
export class TagTaskPageComponent {
  private _workContextService = inject(WorkContextService);
  private _nestedTaskService = inject(NestedTaskService);

  private _doneTasks = toSignal(this._workContextService.doneTasks$, {
    initialValue: [],
  });
  private _undoneTasks = toSignal(this._workContextService.undoneTasks$, {
    initialValue: [],
  });
  // A sub-subtask renders inside its middle task's row, which may sit in the
  // other list (e.g. an undone middle task with a done child), so both lists
  // drop rows whose middle task is in either one.
  private _allRows = computed(() => [...this._undoneTasks(), ...this._doneTasks()]);

  backlogTasks = toSignal(this._workContextService.backlogTasks$, { initialValue: [] });
  doneTasks = computed(() =>
    filterOutNestedRows(
      this._doneTasks(),
      this._nestedTaskService.targetById(),
      this._allRows(),
    ),
  );
  undoneTasks = computed(() =>
    filterOutNestedRows(
      this._undoneTasks(),
      this._nestedTaskService.targetById(),
      this._allRows(),
    ),
  );
}
