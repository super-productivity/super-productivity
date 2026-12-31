import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { DialogScheduleTaskComponent } from '../../../planner/dialog-schedule-task/dialog-schedule-task.component';
import { TASK_REMINDER_OPTIONS_WITHOUT_LONG_LEAD } from '../../../planner/dialog-schedule-task/task-reminder-options.const';
import { DialogDeadlineComponent } from '../../dialog-deadline/dialog-deadline.component';
import { AddTaskBarStateService } from '../add-task-bar-state.service';
import { AddTaskBarParserService } from '../add-task-bar-parser.service';
import { AddTaskBarChoicesService } from '../add-task-bar-choices.service';
import { AddTaskBarPanelService } from '../add-task-bar-panel.service';
import { ADD_TASK_BAR_FIELDS, AddTaskBarField } from '../add-task-bar.const';
import { TYPED_FIELD_SYMBOL } from '../typed-value';
import { msToString } from '../../../../ui/duration/ms-to-string.pipe';
import { T } from '../../../../t.const';
import { getDbDateStr } from '../../../../util/get-db-date-str';
import { TaskPriorityIndicatorComponent } from '../../task-priority-indicator/task-priority-indicator.component';
import { TASK_PRIORITY_LABEL_KEY } from '../../task-priority.const';
import { TaskPriority } from '../../task.model';

/** A value the new task has. */
interface Chip {
  id: string;
  field: AddTaskBarField;
  label: string;
  icon?: string;
  isEmoji?: boolean;
  color?: string;
  priority?: TaskPriority | null;
  isNewTag?: boolean;
  clear?: () => void;
}

const ALL_FIELDS = Object.keys(ADD_TASK_BAR_FIELDS) as AddTaskBarField[];

/**
 * The row below the title: what the new task has set, then what else can be set.
 * Values always show. A button without room for it goes to "More".
 */
@Component({
  selector: 'add-task-bar-actions',
  templateUrl: './add-task-bar-actions.component.html',
  styleUrl: './add-task-bar-actions.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatIcon, MatTooltip, TranslatePipe, TaskPriorityIndicatorComponent],
})
export class AddTaskBarActionsComponent {
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _matDialog = inject(MatDialog);
  private readonly _parserService = inject(AddTaskBarParserService);
  private readonly _choicesService = inject(AddTaskBarChoicesService);
  private readonly _translateService = inject(TranslateService);
  readonly stateService = inject(AddTaskBarStateService);
  readonly panel = inject(AddTaskBarPanelService);

  readonly isHideDueBtn = input<boolean>(false);
  readonly isHideTagBtn = input<boolean>(false);
  readonly isHideDeadlineBtn = input<boolean>(false);

  readonly refocus = output<void>();
  readonly panelFocus = output<void>();
  readonly noteClick = output<void>();
  readonly scheduleDialogOpenChange = output<boolean>();

  readonly T = T;
  readonly FIELDS = ADD_TASK_BAR_FIELDS;

  readonly chips = computed<Chip[]>(() =>
    this._choicesService
      .setFields()
      .filter((field) => field !== 'due' || !this.isHideDueBtn())
      .flatMap((field) =>
        this._getValues(field).map((value) => ({
          id: field,
          field,
          icon: ADD_TASK_BAR_FIELDS[field].icon,
          ...value,
        })),
      ),
  );
  readonly unsetFields = computed(() => {
    const isHidden: Partial<Record<AddTaskBarField, boolean>> = {
      due: this.isHideDueBtn(),
      tags: this.isHideTagBtn() || !this._choicesService.allTags().length,
      deadline: this.isHideDeadlineBtn(),
    };
    return ALL_FIELDS.filter(
      (field) => !isHidden[field] && !this._choicesService.setFields().includes(field),
    ).map((field) => ({
      field,
      // The symbol to type, where there is one
      symbol:
        (field === 'due' || field === 'tags') && this.panel.isTypeable(field)
          ? TYPED_FIELD_SYMBOL[field]
          : null,
    }));
  });

  private readonly _unsetEl = viewChild.required<ElementRef<HTMLElement>>('unsetEl');

  private readonly _fitEffect = afterRenderEffect({
    read: (onCleanup) => {
      this.unsetFields();
      this._updateHiddenFields();
      const observer = new ResizeObserver(() => this._updateHiddenFields());
      observer.observe(this._unsetEl().nativeElement);
      onCleanup(() => observer.disconnect());
    },
  });

  toggle(field: AddTaskBarField | 'more', event: MouseEvent): void {
    this.panel.toggle(field);
    // Pressed with a key, so the choices are next
    if (event.detail === 0 && this.panel.isOpened()) {
      this.panelFocus.emit();
    }
  }

  clear(chip: Chip): void {
    chip.clear?.();
    this.refocus.emit();
  }

  openScheduleDialog(): void {
    const state = this.stateService.state();
    this.scheduleDialogOpenChange.emit(true);
    let dialogRef!: MatDialogRef<DialogScheduleTaskComponent>;
    try {
      dialogRef = this._matDialog.open(DialogScheduleTaskComponent, {
        data: {
          targetDay: state.date || undefined,
          targetTime: state.time || undefined,
          isSelectDueOnly: true,
          // a repeat config holds at most a 1h lead (#11816)
          ...(state.repeat
            ? { reminderOptions: TASK_REMINDER_OPTIONS_WITHOUT_LONG_LEAD }
            : {}),
        },
      });
    } catch (err) {
      this.scheduleDialogOpenChange.emit(false);
      throw err;
    }

    dialogRef.afterClosed().subscribe((result) => {
      if (result && typeof result === 'object' && result.date) {
        this.panel.removeUnfinishedValue('due');
        this._parserService.applyUserDatePick(
          getDbDateStr(result.date),
          result.time ?? null,
          result.remindOption ?? null,
        );
      }
      this._onDialogClosed();
    });
  }

  openDeadlineDialog(): void {
    const state = this.stateService.state();
    this.scheduleDialogOpenChange.emit(true);
    let dialogRef!: MatDialogRef<DialogDeadlineComponent>;
    try {
      dialogRef = this._matDialog.open(DialogDeadlineComponent, {
        data: {
          targetDeadlineDay: state.deadlineDate || undefined,
          targetDeadlineTime: state.deadlineTime || undefined,
          targetDeadlineRemindOption: state.deadlineRemindOption ?? undefined,
          isSelectDeadlineOnly: true,
        },
      });
    } catch (err) {
      this.scheduleDialogOpenChange.emit(false);
      throw err;
    }

    dialogRef.afterClosed().subscribe((result) => {
      if (result && typeof result === 'object') {
        this.panel.removeUnfinishedValue('deadline');
        if (result.date) {
          this._parserService.applyUserDeadlinePick(
            getDbDateStr(result.date),
            result.time ?? null,
            result.remindOption ?? null,
          );
        } else if (result.date === null) {
          this.stateService.clearDeadline();
        }
      }
      this._onDialogClosed();
    });
  }

  private _onDialogClosed(): void {
    this.refocus.emit();
    window.setTimeout(() => {
      if (!this._destroyRef.destroyed) {
        this.scheduleDialogOpenChange.emit(false);
      }
    });
  }

  /** Buttons without room wrap to a second line, which is cut off. */
  private _updateHiddenFields(): void {
    const { children, clientWidth } = this._unsetEl().nativeElement;
    const isHidden = Array.from(children as HTMLCollectionOf<HTMLElement>).map(
      ({ offsetTop, offsetLeft, offsetWidth }) =>
        offsetTop > 0 || offsetLeft < 0 || offsetLeft + offsetWidth > clientWidth,
    );
    this.panel.hiddenFields.set(
      this.unsetFields()
        .map(({ field }) => field)
        .filter((_, i) => isHidden[i]),
    );
  }

  private _getValues(field: AddTaskBarField): (Pick<Chip, 'label'> & Partial<Chip>)[] {
    const state = this.stateService.state();
    const choices = this._choicesService;
    switch (field) {
      case 'project': {
        const project = choices.selectedProject()!;
        const label = choices.getProjectLabel(project);
        return [{ label, ...choices.getProjectIcon(project) }];
      }
      case 'due': {
        const label = choices.getDateLabel(state.date!, state.time);
        const clear = (): void => choices.clear('due');
        return [state.time ? { label, clear, icon: 'schedule' } : { label, clear }];
      }
      case 'tags':
        return [
          ...choices.selectedTags().map((tag) => ({
            id: tag.id,
            label: tag.title,
            ...choices.getTagIcon(tag),
            clear: () => choices.removeTag(tag),
          })),
          ...state.newTagTitles.map((title) => ({
            id: `NEW_${title}`,
            label: title,
            icon: 'new_releases',
            isNewTag: true,
            clear: () => choices.removeTag({ title }),
          })),
        ];
      case 'estimate':
        return [
          { label: msToString(state.estimate), clear: () => choices.clear('estimate') },
        ];
      case 'priority':
        return [
          {
            label: this._translateService.instant(
              TASK_PRIORITY_LABEL_KEY[state.priority!],
            ),
            priority: state.priority,
            clear: () => choices.clear('priority'),
          },
        ];
      case 'deadline': {
        const label = choices.getDateLabel(state.deadlineDate!, state.deadlineTime);
        const clear = (): void => choices.clear('deadline');
        return [state.deadlineTime ? { label, clear, icon: 'alarm' } : { label, clear }];
      }
      case 'repeat':
        return [
          { label: choices.repeatLabel() ?? '', clear: () => choices.clear('repeat') },
        ];
    }
  }
}
