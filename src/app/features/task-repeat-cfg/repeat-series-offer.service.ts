import { inject, Injectable, Injector, Signal } from '@angular/core';
import { Store } from '@ngrx/store';
import { SnackService } from '../../core/snack/snack.service';
import { DEFAULT_SNACK_CFG } from '../../core/snack/snack.const';
import { TaskMultiSelectService } from '../tasks/task-multi-select.service';
import { Task, TaskReminderOptionId } from '../tasks/task.model';
import { TaskRepeatCfg, TaskRepeatCfgState } from './task-repeat-cfg.model';
import { selectTaskRepeatCfgFeatureState } from './store/task-repeat-cfg.selectors';
import { updateTaskRepeatCfg } from './store/task-repeat-cfg.actions';
import {
  applySeriesTagDelta,
  getTagChange,
  mergeSeriesTagDelta,
  SeriesTagDelta,
  toSeriesTagDelta,
} from './repeat-series-tag-delta.util';
import { toPersistableRemindOption } from '../planner/dialog-schedule-task/task-reminder-options.const';
import { T } from '../../t.const';

type OccurrenceRef = Pick<Task, 'id' | 'repeatCfgId' | 'parentId' | 'tagIds'>;

// Clock strings come as "9:05" (picker) or "09:05" (repeat form).
const toMinutes = (clock: string | undefined): number | null => {
  if (!clock) {
    return null;
  }
  const [hours, minutes] = clock.split(':').map(Number);
  const hourMinutes = hours * 60;
  return hourMinutes + minutes;
};

/**
 * Edits on one repeating occurrence don't reach later ones, which users read as
 * data loss (#12135, #12089). This offers to carry such an edit over to the
 * series. The offer itself writes nothing; only the click does, as one op.
 */
@Injectable({ providedIn: 'root' })
export class RepeatSeriesOfferService {
  // Resolved on use: injected into hot, widely rendered components (task,
  // context menu), whose construction should not pull in the snack stack.
  private readonly _injector = inject(Injector);
  private _cfgState?: Signal<TaskRepeatCfgState>;
  // Tag changes on the occurrence whose offer is still on screen: a new snack
  // replaces it, so the new offer must carry those changes too. Changes whose
  // offer expired unanswered stay one-offs.
  private _tagChanges?: { taskId: string; change: SeriesTagDelta; at: number };

  /** Call before dispatching a tag change on `task`. */
  offerTagChange(task: OccurrenceRef, newTagIds: string[]): void {
    const cfg = this._getCfgFor(task);
    if (!cfg) {
      return;
    }
    const now = Date.now();
    const last = this._tagChanges;
    const prev =
      last?.taskId === task.id && now - last.at < DEFAULT_SNACK_CFG.duration
        ? last.change
        : null;
    const next = getTagChange(task.tagIds, newTagIds);
    const change = prev ? mergeSeriesTagDelta(prev, next) : next;
    this._tagChanges = { taskId: task.id, change, at: now };
    const delta = toSeriesTagDelta(change, cfg.tagIds);
    if (!delta) {
      return;
    }
    this._offer(T.F.TASK_REPEAT.SNACK_TAGS_THIS_OCCURRENCE, cfg.id, (fresh) => ({
      // fresh, not offer-time, tags: a stale full array would overwrite
      // a series tag edit synced in meanwhile
      tagIds: applySeriesTagDelta(fresh.tagIds, delta),
    }));
  }

  /** Call after scheduling `task` with a clock time from the schedule dialog. */
  offerTimeChange(
    task: OccurrenceRef,
    startTime: string,
    remindOption: TaskReminderOptionId,
  ): void {
    const cfg = this._getCfgFor(task);
    // "No reminder" is also what the dialog preselects once an occurrence's
    // reminder was dismissed; it must not switch off the series reminder (#12089).
    // Turning that off stays in the repeat dialog.
    const isKeepSeriesReminder =
      remindOption === TaskReminderOptionId.DoNotRemind &&
      !!cfg?.startTime &&
      !!cfg.remindAt &&
      cfg.remindAt !== TaskReminderOptionId.DoNotRemind;
    // the series holds at most a 1h lead (#11816)
    const remindAt = isKeepSeriesReminder
      ? cfg.remindAt
      : toPersistableRemindOption(remindOption);
    if (
      !cfg ||
      (toMinutes(cfg.startTime) === toMinutes(startTime) && cfg.remindAt === remindAt)
    ) {
      return;
    }
    // Always write both: a series time without remindAt schedules nothing.
    this._offer(T.F.TASK_REPEAT.SNACK_TIME_THIS_OCCURRENCE, cfg.id, () => ({
      startTime,
      remindAt,
    }));
  }

  private _getCfgFor(task: OccurrenceRef): TaskRepeatCfg | undefined {
    // a bulk action shows one summary instead of a snack per task
    if (
      !task.repeatCfgId ||
      task.parentId ||
      this._injector.get(TaskMultiSelectService).isBulkFeedbackSuppressed()
    ) {
      return undefined;
    }
    return this._getCfg(task.repeatCfgId);
  }

  private _getCfg(id: string): TaskRepeatCfg | undefined {
    // lazy, so constructing the service touches no store state
    this._cfgState ??= this._injector
      .get(Store)
      .selectSignal(selectTaskRepeatCfgFeatureState);
    return this._cfgState().entities[id];
  }

  private _offer(
    msg: string,
    cfgId: string,
    getChanges: (fresh: TaskRepeatCfg) => Partial<TaskRepeatCfg>,
  ): void {
    this._injector.get(SnackService).open({
      type: 'CUSTOM',
      ico: 'repeat',
      msg,
      actionStr: T.F.TASK_REPEAT.SNACK_APPLY_TO_ALL,
      actionFn: () => {
        // the series may have been deleted (e.g. via sync) since the offer
        const fresh = this._getCfg(cfgId);
        if (!fresh) {
          return;
        }
        this._injector.get(Store).dispatch(
          updateTaskRepeatCfg({
            taskRepeatCfg: { id: cfgId, changes: getChanges(fresh) },
            isAskToUpdateAllTaskInstances: false,
          }),
        );
      },
    });
  }
}
