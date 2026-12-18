import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuContent, MatMenuItem } from '@angular/material/menu';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { Log } from '../../../core/log';
import { DateService } from '../../../core/date/date.service';
import { ContextMenuComponent } from '../../../ui/context-menu/context-menu.component';
import { TaskRepeatCfg } from '../task-repeat-cfg.model';
import { TaskRepeatCfgService } from '../task-repeat-cfg.service';
import { TaskRepeatCfgWriteService } from '../task-repeat-cfg-write.service';
import { isRepeatCfgPaused } from '../is-repeat-cfg-paused.util';
import { DialogEditTaskRepeatCfgComponent } from '../dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component';

/**
 * Right-click / long-press menu for a recurring series: edit, pause or
 * resume, delete. Renders nothing visible; `triggerEl` is the row it opens on.
 */
@Component({
  selector: 'repeat-cfg-context-menu',
  templateUrl: './repeat-cfg-context-menu.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ContextMenuComponent,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatIcon,
    TranslatePipe,
  ],
})
export class RepeatCfgContextMenuComponent {
  private readonly _matDialog = inject(MatDialog);
  private readonly _dateService = inject(DateService);
  private readonly _taskRepeatCfgService = inject(TaskRepeatCfgService);
  private readonly _taskRepeatCfgWriteService = inject(TaskRepeatCfgWriteService);

  readonly repeatCfg = input.required<TaskRepeatCfg>();
  readonly triggerEl = input.required<HTMLElement>();
  // The day the row stands for, so the dialog can offer to separate it.
  readonly targetDate = input<string | undefined>();

  readonly T = T;

  // Read when the lazy menu content renders, i.e. on open: no per-row cost.
  isPausedToday(): boolean {
    return isRepeatCfgPaused(this.repeatCfg(), this._dateService.todayStr());
  }

  edit(): void {
    this._matDialog.open(DialogEditTaskRepeatCfgComponent, {
      // as the rows' own click: the menu item that had focus is gone by close
      restoreFocus: false,
      data: { repeatCfg: this.repeatCfg(), targetDate: this.targetDate() },
    });
  }

  /**
   * Through the write service, as the plugin API and REST API do: pausing
   * clears a resume day (pause until resumed by hand), and resuming skips
   * the dates missed while paused, both in one op.
   */
  async setPaused(isPaused: boolean): Promise<void> {
    const id = this.repeatCfg().id;
    const result = await this._taskRepeatCfgWriteService.update(id, { isPaused });
    if (!result.ok) {
      Log.err('Could not pause/resume repeat cfg', { id, code: result.error.code });
    }
  }

  remove(): void {
    this._taskRepeatCfgService.deleteTaskRepeatCfgWithDialog(this.repeatCfg().id);
  }
}
