import {
  ChangeDetectionStrategy,
  Component,
  HostListener,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { TaskCopy } from '../../tasks/task.model';
import { TaskService } from '../../tasks/task.service';
import { MatIcon } from '@angular/material/icon';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { TaskContextMenuComponent } from '../../tasks/task-context-menu/task-context-menu.component';
import { isTouchActive } from '../../../util/input-intent';

@Component({
  selector: 'planner-deadline-task',
  templateUrl: './planner-deadline-task.component.html',
  styleUrl: './planner-deadline-task.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, MsToStringPipe, TaskContextMenuComponent],
})
export class PlannerDeadlineTaskComponent {
  private _taskService = inject(TaskService);

  task = input.required<TaskCopy>();
  isContextMenuLoaded = signal(false);

  readonly taskContextMenu = viewChild('taskContextMenu', {
    read: TaskContextMenuComponent,
  });

  @HostListener('contextmenu', ['$event'])
  onContextMenu(event: MouseEvent): void {
    if (isTouchActive()) {
      event.preventDefault();
      return;
    }
    this.openContextMenu(event);
  }

  // Same as planner-task: open the task (detail panel, or bottom panel on
  // mobile); the deadline is edited from there.
  openTask(): void {
    this._taskService.setSelectedId(this.task().id);
  }

  openContextMenu(event?: TouchEvent | MouseEvent): void {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (!this.isContextMenuLoaded()) {
      this.isContextMenuLoaded.set(true);
      setTimeout(() => {
        this.taskContextMenu()?.open(event);
      });
      return;
    }
    this.taskContextMenu()?.open(event);
  }
}
