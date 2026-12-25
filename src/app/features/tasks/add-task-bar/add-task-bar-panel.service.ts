import { computed, inject, Injectable, signal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { CapacitorNativeTagPickerService } from '../../../core/platform/capacitor-native-tag-picker.service';
import { CapacitorPlatformService } from '../../../core/platform/capacitor-platform.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { AddTaskBarChoicesService } from './add-task-bar-choices.service';
import { AddTaskBarParserService } from './add-task-bar-parser.service';
import { AddTaskBarStateService } from './add-task-bar-state.service';
import {
  ADD_TASK_BAR_FIELDS,
  AddTaskBarChoice,
  AddTaskBarField,
} from './add-task-bar.const';
import {
  DateField,
  getReadLength,
  getTypedValueAt,
  readTypedDate,
  TYPED_FIELD_SYMBOL,
  TypedValue,
} from './typed-value';

export interface AddTaskBarPanelView {
  field: AddTaskBarField | 'more';
  /** Days and times, whose columns line up. */
  grid: AddTaskBarChoice[];
  list: AddTaskBarChoice[];
}

interface TypedView extends AddTaskBarPanelView {
  /** What the typed text can become, in the order arrow keys go through it. */
  matches: AddTaskBarChoice[];
  /** The text is a value as it is, so Enter adds the task. */
  isComplete: boolean;
}

const REPEAT_PHRASE_REG_EX = /^(?:every|daily|weekly|monthly|yearly|annually)\b/i;

const getTexts = ({ label, typedAs }: AddTaskBarChoice): string[] =>
  [label, typedAs ?? ''].map((text) => text.toLowerCase());

const startsWith = (choice: AddTaskBarChoice, query: string): boolean =>
  getTexts(choice).some((text) => text.startsWith(query));

/**
 * The panel of choices inside the add task bar. A field's button opens it, and so
 * does typing `@ ! # +`: both ways offer the same choices.
 */
@Injectable()
export class AddTaskBarPanelService {
  private readonly _stateService = inject(AddTaskBarStateService);
  private readonly _parserService = inject(AddTaskBarParserService);
  private readonly _choicesService = inject(AddTaskBarChoicesService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);
  private readonly _translateService = inject(TranslateService);
  private readonly _platformService = inject(CapacitorPlatformService);
  private readonly _nativeTagPicker = inject(CapacitorNativeTagPickerService);

  private readonly _openedField = signal<AddTaskBarField | 'more' | null>(null);
  private readonly _typedValue = signal<(TypedValue & { forText: string }) | null>(null);
  // The value whose panel the user closed. It stays closed for that one.
  private readonly _dismissedStart = signal<number | null>(null);
  // Null until an arrow key moves the mark
  private readonly _markedIndex = signal<number | null>(null);

  /** The fields whose button has no room in the row. */
  readonly hiddenFields = signal<AddTaskBarField[]>([], {
    equal: (a, b) => a.join() === b.join(),
  });

  private readonly _typedView = computed<TypedView | null>(() => {
    const typed = this._typedValue();
    if (!typed || typed.forText !== this._stateService.inputTxt()) {
      return null;
    }
    return typed.field === 'due' || typed.field === 'deadline'
      ? this._getTypedDateView(typed, typed.field)
      : this._getTypedTitleView(typed, typed.field);
  });
  private readonly _shownTypedView = computed(() =>
    this._openedField() || this._typedValue()?.start === this._dismissedStart()
      ? null
      : this._typedView(),
  );

  /** What the panel shows, null while it is closed. */
  readonly view = computed<AddTaskBarPanelView | null>(() => {
    const field = this._openedField();
    return field ? this._getOpenedView(field) : this._shownTypedView();
  });

  /** Opened with a button or shortcut, not by typing. */
  readonly isOpened = computed(() => this._openedField() !== null);

  /** The choice that Enter takes while a value is typed. */
  readonly markedChoice = computed<AddTaskBarChoice | null>(() => {
    const typed = this._shownTypedView();
    return typed?.matches[this._markedIndex() ?? (typed.isComplete ? -1 : 0)] ?? null;
  });

  /** Takes the value of the opened field off again. */
  readonly clearChoice = computed<AddTaskBarChoice | null>(() => {
    const field = this._openedField();
    return field &&
      field !== 'more' &&
      field !== 'project' &&
      this._choicesService.setFields().includes(field)
      ? {
          id: 'CLEAR',
          label: this._translateService.instant(T.G.CLEAR),
          pick: () => this._choicesService.clear(field),
        }
      : null;
  });

  /** What to type to get the same without the panel. */
  readonly example = computed<string | null>(() => {
    const field = this._openedField();
    return field && field !== 'more' && this.isTypeable(field)
      ? this._choicesService.getExample(field)
      : null;
  });

  isTypeable(field: AddTaskBarField): boolean {
    const cfg = this._globalConfigService.shortSyntax();
    switch (field) {
      case 'project':
        return !!cfg?.isEnableProject;
      case 'tags':
        return !!cfg?.isEnableTag;
      case 'priority':
        return !!cfg && cfg.isEnablePriority !== false;
      case 'deadline':
        return !!cfg?.isEnableDeadline;
      default:
        return !!cfg?.isEnableDue;
    }
  }

  toggle(field: AddTaskBarField | 'more'): void {
    if (
      field === 'tags' &&
      this._platformService.isAndroid() &&
      this._platformService.isNative &&
      !this._platformService.isLegacyAndroidWebView &&
      this._choicesService.allTags().length
    ) {
      this.close();
      void this._openNativeTagPicker().catch(() => this._openedField.set('tags'));
      return;
    }
    const isShown = this.view()?.field === field;
    this.close();
    this._openedField.set(isShown ? null : field);
  }

  private async _openNativeTagPicker(): Promise<void> {
    const choices = this._choicesService.getTags();
    const selectedTagIds = this._choicesService.selectedTags().map(({ id }) => id);
    const selection = await this._nativeTagPicker.show({
      title: this._translateService.instant(ADD_TASK_BAR_FIELDS.tags.labelKey),
      applyText: this._translateService.instant(T.G.APPLY),
      cancelText: this._translateService.instant(T.G.CANCEL),
      tags: choices.map(({ id, label, folder }) => ({
        id,
        label: folder ? `${folder} / ${label}` : label,
      })),
      selectedTagIds,
    });
    if (selection === null) {
      return;
    }

    const selectedIds = new Set(selection);
    for (const choice of choices) {
      if (!!choice.isSet !== selectedIds.has(choice.id)) {
        choice.pick?.();
      }
    }
  }

  close(): void {
    this._openedField.set(null);
    this._dismissedStart.set(this._typedView() ? this._typedValue()!.start : null);
  }

  /** Follows the typing: opens the panel for a value, closes it after. */
  onTextInput(text: string, caret: number): void {
    const cfg = this._globalConfigService.shortSyntax();
    const typed = cfg ? getTypedValueAt(text, caret, cfg) : null;
    this._openedField.set(null);
    this._markedIndex.set(null);
    this._typedValue.set(typed && { ...typed, forText: text });
    if (typed?.start !== this._dismissedStart()) {
      this._dismissedStart.set(null);
    }
  }

  /** Marks the next or previous match of the typed text. */
  moveMark(delta: 1 | -1): void {
    const typed = this._shownTypedView();
    if (!typed?.matches.length) {
      return;
    }
    const { length } = typed.matches;
    const index = this._markedIndex() ?? (typed.isComplete ? -1 : 0);
    const isAtStart = index < 0 && delta < 0;
    this._markedIndex.set(isAtStart ? length - 1 : (index + delta + length) % length);
  }

  isDimmed(choice: AddTaskBarChoice): boolean {
    const typed = this._shownTypedView();
    return (
      !!typed &&
      !typed.isComplete &&
      !!this._typedValue()?.query &&
      !choice.isSet &&
      !typed.matches.includes(choice)
    );
  }

  /**
   * Applies a choice. While its value is typed, that means to complete the text,
   * which is returned with the new position of the caret.
   */
  pick(choice: AddTaskBarChoice): { text: string; caret: number } | null {
    const typed = this._shownTypedView() && this._typedValue();
    if (typed && choice.typedAs) {
      const { field, start, query, forText } = typed;
      const symbol = TYPED_FIELD_SYMBOL[field];
      const before = `${forText.slice(0, start)}${symbol}${choice.typedAs} `;
      const after = forText.slice(start + 1 + query.length).trimStart();
      return { text: before + after, caret: before.length };
    }
    const field = this.view()?.field;
    if (field) {
      this.removeUnfinishedValue(field);
    }
    choice.pick?.();
    if (!choice.isKeepOpen) {
      this.close();
    }
    return null;
  }

  /** Takes a half-typed "@tom" out of the title once its field got another value. */
  removeUnfinishedValue(field: AddTaskBarField | 'more'): void {
    const typed = this._typedValue();
    if (typed?.field === field && this._typedView()?.isComplete === false) {
      this._parserService.removeFromInput(
        typed.start,
        typed.start + 1 + typed.query.length,
      );
    }
  }

  private _getOpenedView(field: AddTaskBarField | 'more'): AddTaskBarPanelView {
    switch (field) {
      case 'due':
      case 'deadline':
        return {
          field,
          grid: [
            ...this._choicesService.getDays(field),
            ...this._choicesService.getTimes(field),
          ],
          list: [],
        };
      case 'project':
        return { field, grid: [], list: this._choicesService.getProjects() };
      case 'tags':
        return { field, grid: [], list: this._choicesService.getTags() };
      case 'estimate':
        return { field, grid: [], list: this._choicesService.getEstimates() };
      case 'priority':
        return { field, grid: [], list: this._choicesService.getPriorities() };
      case 'repeat':
        return { field, grid: [], list: this._choicesService.getRepeats() };
      case 'more':
        return { field, grid: [], list: this._getHiddenFieldChoices() };
    }
  }

  private _getHiddenFieldChoices(): AddTaskBarChoice[] {
    return this.hiddenFields().map((field) => {
      const { labelKey, icon, shortcut } = ADD_TASK_BAR_FIELDS[field];
      return {
        id: field,
        label: this._translateService.instant(labelKey),
        icon,
        shortcut,
        isKeepOpen: true,
        pick: () => this.toggle(field),
      };
    });
  }

  private _getTypedTitleView(
    { query }: TypedValue,
    field: 'project' | 'tags',
  ): TypedView | null {
    const q = query.toLowerCase();
    const choices =
      field === 'project'
        ? this._choicesService.getProjects()
        : this._choicesService.getTags();
    const starting = choices.filter((choice) => startsWith(choice, q));
    // With a space it is more likely the rest of the title: "#calls to"
    const containing = /\s/.test(q)
      ? []
      : choices.filter(
          (choice) =>
            !starting.includes(choice) &&
            getTexts(choice).some((text) => text.includes(q)),
        );
    const matches = [...starting, ...containing];
    const isNewTag =
      field === 'tags' && this._stateService.state().newTagTitles.includes(query);
    const list = isNewTag ? [...matches, this._getNewTagChoice(query)] : matches;
    return list.length
      ? {
          field,
          grid: [],
          list,
          matches: list,
          // Not for a label alone: the Inbox is not typed by its translated name
          isComplete:
            !matches.length ||
            choices.some(({ typedAs }) => typedAs?.toLowerCase() === q.trim()),
        }
      : null;
  }

  private _getNewTagChoice(title: string): AddTaskBarChoice {
    return {
      id: 'NEW_TAG',
      label: this._translateService.instant(T.F.TASK.ADD_TASK_BAR.NEW_TAG, { title }),
      icon: 'add',
      typedAs: title,
    };
  }

  private _getTypedDateView(
    typed: TypedValue & { forText: string },
    field: DateField,
  ): TypedView | null {
    const { time: dueTime, deadlineTime } = this._stateService.state();
    const time = (field === 'due' ? dueTime : deadlineTime) ?? null;
    const highlight = this._stateService.syntaxHighlight();
    const ranges = highlight?.forText === typed.forText ? highlight.ranges : [];
    const typedDate = readTypedDate(
      typed.query,
      getReadLength(typed.forText, typed, ranges),
      time,
      this._dateTimeFormatService.is24HourFormat(),
    );
    const { isComplete, dayPart, times: typedTimes } = typedDate;
    if (isComplete && time && /\s$/.test(typed.query)) {
      return null;
    }

    const q = typedDate.rest.toLowerCase();
    // Another day would replace "every friday", a time adds to it
    const days = REPEAT_PHRASE_REG_EX.test(dayPart ?? '')
      ? []
      : this._choicesService.getDays(field, typedDate);
    const times = this._choicesService.getTimes(field, typedDate);
    const isTimeNext = !!dayPart && !time && 'at'.startsWith(q);
    let matches: AddTaskBarChoice[] = [];
    if (typedTimes.length) {
      matches = typedTimes.flatMap((t) => times.filter(({ id }) => id === t));
    } else if (isTimeNext) {
      matches = times;
    } else if (!q) {
      matches = [...days, ...times];
    } else if (!dayPart) {
      matches = days.filter((choice) => startsWith(choice, q));
    }
    const isGridShown = !q || !!matches.length || /^[\d.:/-]+$/.test(q);
    const phrases = q && !dayPart ? this._choicesService.getPhrases(field, q, days) : [];
    matches = [...matches, ...phrases].filter(({ typedAs }) => typedAs);
    return isGridShown || phrases.length
      ? {
          field,
          grid: isGridShown ? [...days, ...times] : [],
          list: phrases,
          matches,
          // Dates are not read at all if their parser failed to load. Enter would
          // complete "@tomorrow" again and again.
          isComplete: isComplete || matches.some(({ typedAs }) => typedAs === q),
        }
      : null;
  }
}
