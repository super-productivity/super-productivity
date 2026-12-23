import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { TaskRepeatCfg } from '../../task-repeat-cfg/task-repeat-cfg.model';
import { MatDialog } from '@angular/material/dialog';
import { DialogEditTaskRepeatCfgComponent } from '../../task-repeat-cfg/dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component';
import { T } from 'src/app/t.const';
import { TranslatePipe } from '@ngx-translate/core';
import { MatIcon } from '@angular/material/icon';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { TagListComponent } from '../../tag/tag-list/tag-list.component';
import type { TagListTask } from '../../tag/tag-list/tag-list.component';
import { RepeatCfgContextMenuComponent } from '../../task-repeat-cfg/repeat-cfg-context-menu/repeat-cfg-context-menu.component';
import { DoneToggleComponent } from '../../../ui/done-toggle/done-toggle.component';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';

@Component({
  selector: 'planner-repeat-projection',
  templateUrl: './planner-repeat-projection.component.html',
  styleUrl: './planner-repeat-projection.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatIcon,
    MsToStringPipe,
    TranslatePipe,
    TagListComponent,
    RepeatCfgContextMenuComponent,
    DoneToggleComponent,
  ],
})
export class PlannerRepeatProjectionComponent {
  private _matDialog = inject(MatDialog);
  private _taskRepeatCfgService = inject(TaskRepeatCfgService);

  repeatCfg = input.required<TaskRepeatCfg>();
  overWriteTimeEstimate = input(0);
  dayDate = input<string | undefined>();

  tagListTask = computed<TagListTask>(() => ({
    ...this.repeatCfg(),
    repeatCfgId: this.repeatCfg().id,
  }));

  canCompleteOccurrence = computed(() =>
    this._taskRepeatCfgService.isInstanceCompletable(this.repeatCfg(), this.dayDate()),
  );

  T = T;

  editTaskRepeatCfg(): void {
    this._matDialog.open(DialogEditTaskRepeatCfgComponent, {
      restoreFocus: false,
      data: {
        repeatCfg: this.repeatCfg(),
        targetDate: this.dayDate(),
      },
    });
  }

  async completeOccurrence(): Promise<void> {
    const day = this.dayDate();
    if (!day || !this.canCompleteOccurrence()) {
      return;
    }
    await this._taskRepeatCfgService.completeTaskRepeatCfgInstance(
      this.repeatCfg().id,
      day,
    );
  }
}
