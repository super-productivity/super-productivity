import { effect, Injectable, signal, WritableSignal } from '@angular/core';
import { Tag } from '../../tag/tag.model';
import {
  AddTaskBarRepeat,
  AddTaskBarState,
  INITIAL_ADD_TASK_BAR_STATE,
} from './add-task-bar.const';
import { toObservable } from '@angular/core/rxjs-interop';
import { SS } from '../../../core/persistence/storage-keys.const';
import { TimeSpentOnDay, TaskPriority, TaskReminderOptionId } from '../task.model';
import { TaskAttachment } from '../task-attachment/task-attachment.model';
import { ShortSyntaxRange } from '../short-syntax';
import { normalizeClockStr } from '../../../util/normalize-clock-str';

@Injectable()
export class AddTaskBarStateService {
  private readonly _taskInputState: WritableSignal<AddTaskBarState> = signal({
    ...INITIAL_ADD_TASK_BAR_STATE,
  });

  readonly inputTxt = signal(sessionStorage.getItem(SS.ADD_TASK_BAR_TXT) || '');
  readonly inputTxt$ = toObservable(this.inputTxt);
  readonly state = this._taskInputState.asReadonly();
  readonly isAutoDetected = signal(false);

  // Free-form note/description entered alongside the task. Kept separate from
  // the parsed `inputTxt` state since it is prose, not short-syntax tokens.
  // Persisted like `inputTxt` so a draft note survives closing/reopening the
  // bar (e.g. an Escape in the title input) and a reload, instead of being lost.
  readonly noteTxt = signal(sessionStorage.getItem(SS.ADD_TASK_BAR_NOTE) || '');
  // Start expanded when reopening with a persisted draft note, so it is visible
  // rather than hidden behind the collapsed toggle.
  readonly isNoteExpanded = signal(!!this.noteTxt());

  // Positions of detected short syntax in the current input, for the inline
  // highlight overlay. `forText` pins the ranges to the exact input string they
  // were computed for — the parse is async, so the overlay must not apply
  // stale ranges to newer text.
  readonly syntaxHighlight = signal<{
    forText: string;
    ranges: ShortSyntaxRange[];
  } | null>(null);

  updateSyntaxHighlight(
    syntaxHighlight: { forText: string; ranges: ShortSyntaxRange[] } | null,
  ): void {
    this.syntaxHighlight.set(syntaxHighlight);
  }

  constructor() {
    effect(() => {
      sessionStorage.setItem(SS.ADD_TASK_BAR_TXT, this.inputTxt());
    });
    effect(() => {
      sessionStorage.setItem(SS.ADD_TASK_BAR_NOTE, this.noteTxt());
    });
  }

  updateProjectId(projectId: string): void {
    this._taskInputState.update((state) => ({
      ...state,
      projectId,
      // A section only makes sense within its project
      sectionId: null,
    }));
    // Clear auto-detected flag when manually changing project
    this.isAutoDetected.set(false);
  }

  updateSectionId(sectionId: string | null): void {
    this._taskInputState.update((state) => ({ ...state, sectionId }));
  }

  updateDate(date: string | null, time?: string | null, cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({
      ...state,
      date,
      time: time !== undefined ? this._normTime(time) : state.time,
      isDateExplicitlyCleared: date ? false : state.isDateExplicitlyCleared,
    }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  updateTime(time: string | null): void {
    this._taskInputState.update((state) => ({ ...state, time: this._normTime(time) }));
  }

  updateSpent(spent: TimeSpentOnDay | null): void {
    this._taskInputState.update((state) => ({ ...state, spent }));
  }

  updateRemindOption(remindOption: TaskReminderOptionId | null): void {
    this._taskInputState.update((state) => ({ ...state, remindOption }));
  }

  updateEstimate(estimate: number | null, cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({ ...state, estimate }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  toggleTag(tag: Tag, cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => {
      const isSelected = state.tagIds.includes(tag.id);
      return {
        ...state,
        tagIds: isSelected
          ? state.tagIds.filter((id) => id !== tag.id)
          : [...state.tagIds, tag.id],
      };
    });
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  updateTagIds(tagIds: string[]): void {
    this._taskInputState.update((state) => ({ ...state, tagIds }));
  }

  updateTagIdsFromTxt(tagIdsFromTxt: string[]): void {
    this._taskInputState.update((state) => ({ ...state, tagIdsFromTxt }));
  }

  updateNewTagTitles(newTagTitles: string[]): void {
    this._taskInputState.update((state) => ({ ...state, newTagTitles }));
  }

  updateCleanText(cleanText: string | null): void {
    this._taskInputState.update((state) => ({ ...state, cleanText }));
  }

  updateInputTxt(inputTxt: string): void {
    this.inputTxt.set(inputTxt);
    // Saved here too: when the bar closes in the same tick, as after a clicked search
    // result, the effect above can't run and the next task would start with the old text.
    sessionStorage.setItem(SS.ADD_TASK_BAR_TXT, inputTxt);
  }

  clearTags(cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({
      ...state,
      tagIds: [],
      tagIdsFromTxt: [],
      newTagTitles: [],
    }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  clearDate(cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({
      ...state,
      date: null,
      time: null,
      isDateExplicitlyCleared: true,
    }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  clearEstimate(cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({ ...state, estimate: null }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  updateAttachments(attachments: TaskAttachment[]): void {
    this._taskInputState.update((state) => ({ ...state, attachments }));
  }

  clearAttachments(cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({ ...state, attachments: [] }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  updateRepeatSetting(repeat: AddTaskBarRepeat, cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({ ...state, repeat }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  clearRepeatSetting(cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({ ...state, repeat: null }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  updateDeadline(
    deadlineDate: string | null,
    deadlineTime?: string | null,
    cleanedInputTxt?: string,
  ): void {
    this._taskInputState.update((state) => ({
      ...state,
      deadlineDate,
      deadlineTime:
        deadlineTime !== undefined ? this._normTime(deadlineTime) : state.deadlineTime,
    }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  // Recover a stray seconds component (e.g. a pasted `13:30:00`) so a time the
  // user intended survives validation at task creation instead of being dropped
  // to a date-only due/deadline (#7802). Empty/null values pass through.
  private _normTime(time: string | null): string | null {
    return time ? normalizeClockStr(time) : time;
  }

  updatePriority(priority: TaskPriority | null, cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({ ...state, priority }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  updateDeadlineRemindOption(deadlineRemindOption: TaskReminderOptionId | null): void {
    this._taskInputState.update((state) => ({ ...state, deadlineRemindOption }));
  }

  clearDeadline(cleanedInputTxt?: string): void {
    this._taskInputState.update((state) => ({
      ...state,
      deadlineDate: null,
      deadlineTime: null,
      deadlineRemindOption: null,
    }));
    if (cleanedInputTxt !== undefined) {
      this.inputTxt.set(cleanedInputTxt);
    }
  }

  resetAfterAdd(): void {
    // The project and the day stay, for several tasks in a row. The rest belongs to
    // one task: a time would put the next one into the same slot (#8046).
    this._taskInputState.update((state) => ({
      ...state,
      time: null,
      remindOption: null,
      estimate: null,
      // The section came from the text that is now cleared, and nothing else shows it.
      sectionId: null,
      tagIds: [],
      tagIdsFromTxt: [],
      newTagTitles: [],
      cleanText: null,
      attachments: [],
      repeat: null,
      deadlineDate: null,
      deadlineTime: null,
      deadlineRemindOption: null,
      priority: null,
    }));
    this.inputTxt.set('');
    this.syntaxHighlight.set(null);
    // Clear the note text but keep the panel expanded so consecutive
    // note-tasks stay convenient (mirrors how project/date are preserved).
    this.noteTxt.set('');
    // The first task closes the bar in the same tick, before the effects above
    // could run, and the next one would start with this text.
    sessionStorage.setItem(SS.ADD_TASK_BAR_TXT, '');
    sessionStorage.setItem(SS.ADD_TASK_BAR_NOTE, '');
    // Keep isAutoDetected as is to preserve project selection
  }

  setAutoDetectedProjectId(projectId: string): void {
    this.updateProjectId(projectId);
    this.isAutoDetected.set(true);
  }
}
