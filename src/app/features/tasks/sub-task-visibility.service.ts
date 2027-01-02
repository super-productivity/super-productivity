import { computed, inject, Injectable, signal } from '@angular/core';
import { Store } from '@ngrx/store';
import { GlobalConfigService } from '../config/global-config.service';
import { updateTaskUi } from './store/task.actions';
import { HideSubTasksMode, Task } from './task.model';

/**
 * Where a task's subtask visibility (`_hideSubTasksMode`) is read and written.
 *
 * Normally that is the task itself: the mode is persisted and synced, so a
 * collapsed task stays collapsed after a restart (#8781).
 *
 * With `tasks.isCollapseSubTasksOnStart` on, every task starts collapsed in
 * each app session. What the user expands or hides then lasts only until the
 * app restarts: it lives here, in memory, and writes no op. The persisted
 * modes stay untouched and apply again once the setting is turned off.
 */
@Injectable({ providedIn: 'root' })
export class SubTaskVisibilityService {
  private readonly _store = inject(Store);
  private readonly _configService = inject(GlobalConfigService);
  private readonly _sessionModes = signal<
    ReadonlyMap<string, HideSubTasksMode | undefined>
  >(new Map());

  readonly isCollapseOnStart = computed(
    () => !!this._configService.tasks()?.isCollapseSubTasksOnStart,
  );

  /** The mode the task's subtasks are shown with; undefined shows them all. */
  modeOf(task: Pick<Task, 'id' | '_hideSubTasksMode'>): HideSubTasksMode | undefined {
    // Reads the session modes only while the setting is on, so with it off a
    // change there does not re-run every task row's computed.
    if (!this.isCollapseOnStart()) {
      return task._hideSubTasksMode;
    }
    const modes = this._sessionModes();
    return modes.has(task.id) ? modes.get(task.id) : HideSubTasksMode.HideAll;
  }

  setMode(taskId: string, mode: HideSubTasksMode | undefined): void {
    if (this.isCollapseOnStart()) {
      this._sessionModes.update((modes) => new Map(modes).set(taskId, mode));
      return;
    }
    this._store.dispatch(
      updateTaskUi({ task: { id: taskId, changes: { _hideSubTasksMode: mode } } }),
    );
  }
}
