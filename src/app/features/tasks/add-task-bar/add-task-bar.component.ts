import {
  afterNextRender,
  afterRenderEffect,
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  HostListener,
  inject,
  Injector,
  input,
  OnDestroy,
  OnInit,
  output,
  OutputEmitterRef,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { FormsModule, NgModel } from '@angular/forms';
import { OverlayContainer } from '@angular/cdk/overlay';
import { CdkTextareaAutosize } from '@angular/cdk/text-field';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { LS } from '../../../core/persistence/storage-keys.const';
import { blendInOutAnimation } from 'src/app/ui/animations/blend-in-out.ani';
import { expandFadeAnimation } from '../../../ui/animations/expand.ani';
import { TaskCopy, TaskReminderOptionId } from '../task.model';
import { TaskService } from '../task.service';
import { TaskSchedulingService } from '../task-scheduling.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { WorkContext, WorkContextType } from '../../work-context/work-context.model';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { AddTaskBarIssueSearchService } from './add-task-bar-issue-search.service';
import { T } from '../../../t.const';
import {
  distinctUntilChanged,
  filter,
  first,
  map,
  switchMap,
  timeout,
} from 'rxjs/operators';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../../util/is-android-web-view';
import { IosKeyboardService } from '../../../core/theme/ios-keyboard.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import {
  BehaviorSubject,
  combineLatest,
  firstValueFrom,
  from,
  merge,
  Subject,
} from 'rxjs';
import { MatDialog } from '@angular/material/dialog';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import {
  MatAutocomplete,
  MatAutocompleteTrigger,
  MatOption,
} from '@angular/material/autocomplete';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { AddTaskSuggestion } from './add-task-suggestions.model';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { IssueIconPipe } from '../../issue/issue-icon/issue-icon.pipe';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { TagComponent } from '../../tag/tag/tag.component';
import { truncate } from '../../../util/truncate';
import { SnackService } from '../../../core/snack/snack.service';
import type { ViewTaskPrefill } from '../view-task-list.token';
import { AddTaskBarStateService } from './add-task-bar-state.service';
import { AddTaskBarChoice, AddTaskBarField, AddTaskBarState } from './add-task-bar.const';
import { AddTaskBarChoicesService } from './add-task-bar-choices.service';
import { AddTaskBarPanelService } from './add-task-bar-panel.service';
import { AddTaskBarPanelComponent } from './add-task-bar-panel/add-task-bar-panel.component';
import { AddTaskBarParserService } from './add-task-bar-parser.service';
import { rollWeekendDateForRepeat } from './roll-weekend-date-for-repeat';
import { ShortSyntaxSegment, splitTextByRanges } from '../short-syntax-ranges';
import { AddTaskBarActionsComponent } from './add-task-bar-actions/add-task-bar-actions.component';
import { MarkdownPasteService } from '../markdown-paste.service';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getDbDateStrWithOffset } from '../../../util/get-db-date-str';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import { getRepeatDueWithTime } from '../../task-repeat-cfg/store/get-repeat-due-with-time.util';
import { getRemindAtForPickedTime } from '../util/remind-option-to-milliseconds';
import { getNewTagsConfirmData } from '../util/get-new-tags-confirm';
import { unique } from '../../../util/unique';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { DEFAULT_TASK_REPEAT_CFG } from '../../task-repeat-cfg/task-repeat-cfg.model';
import { getQuickSettingUpdates } from '../../task-repeat-cfg/dialog-edit-task-repeat-cfg/get-quick-setting-updates';
import { getIntervalRepeatUpdates } from '../../task-repeat-cfg/dialog-edit-task-repeat-cfg/get-interval-repeat-updates';
import { getDefaultSkipOverdue } from '../../task-repeat-cfg/dialog-edit-task-repeat-cfg/get-default-skip-overdue';
import { TranslateService, TranslatePipe } from '@ngx-translate/core';
import { Log } from '../../../core/log';
import { TODAY_TAG } from '../../tag/tag.const';
import { BodyClass } from '../../../app.constants';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { Store } from '@ngrx/store';
import { PlannerActions } from '../../planner/store/planner.actions';
import { DateService } from '../../../core/date/date.service';
import { toPersistableRemindOption } from '../../planner/dialog-schedule-task/task-reminder-options.const';
import { AddTaskBarImagesService } from './add-task-bar-images.service';
import { EnlargeImgDirective } from '../../../ui/enlarge-img/enlarge-img.directive';
import { isImeKeyEvent } from '../../../util/is-ime-key-event';

export interface TaskAddEvent {
  taskId: string;
  isAddToBottom: boolean;
  isNewTask: boolean;
}

@Component({
  selector: 'add-task-bar',
  templateUrl: './add-task-bar.component.html',
  styleUrls: ['./add-task-bar.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [blendInOutAnimation, expandFadeAnimation],
  standalone: true,
  /* eslint-disable @typescript-eslint/naming-convention*/
  host: {
    // The global bar is fixed and outside the CDK overlay layer, so it gets its
    // iOS keyboard offset here rather than from <html> (see IosKeyboardService
    // for why nothing is written there). Null leaves the `:root` default.
    '[style.--keyboard-overlay-offset]':
      'isGlobalBarVariant() ? iosKeyboardService.keyboardOverlayOffset() : null',
  },
  /* eslint-enable @typescript-eslint/naming-convention*/
  imports: [
    FormsModule,
    CdkTextareaAutosize,
    MatIconButton,
    MatButton,
    MatIcon,
    MatTooltip,
    MatAutocomplete,
    MatAutocompleteTrigger,
    MatOption,
    MatProgressSpinner,
    IssueIconPipe,
    TagComponent,
    AddTaskBarActionsComponent,
    AddTaskBarPanelComponent,
    TranslatePipe,
    EnlargeImgDirective,
  ],
  providers: [
    AddTaskBarStateService,
    AddTaskBarParserService,
    AddTaskBarChoicesService,
    AddTaskBarPanelService,
  ],
})
export class AddTaskBarComponent implements AfterViewInit, OnInit, OnDestroy {
  readonly draftImages = inject(AddTaskBarImagesService);
  private readonly _taskService = inject(TaskService);
  private readonly _taskSchedulingService = inject(TaskSchedulingService);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _projectService = inject(ProjectService);
  private readonly _tagService = inject(TagService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _addTaskBarIssueSearchService = inject(AddTaskBarIssueSearchService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _snackService = inject(SnackService);
  private readonly _parserService = inject(AddTaskBarParserService);
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly _overlayContainer = inject(OverlayContainer);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _injector = inject(Injector);
  private readonly _translateService = inject(TranslateService);
  private readonly _store = inject(Store);
  private readonly _taskRepeatCfgService = inject(TaskRepeatCfgService);
  private readonly _markdownPasteService = inject(MarkdownPasteService);
  private readonly _dateService = inject(DateService);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);
  readonly stateService = inject(AddTaskBarStateService);
  readonly panel = inject(AddTaskBarPanelService);
  readonly iosKeyboardService = inject(IosKeyboardService);

  T = T;

  // Inputs
  tabindex = input<number>(0);
  isGlobalBarVariant = input<boolean>(false);
  isDisableAutoFocus = input<boolean>(false);
  isNoDefaults = input<boolean>(false);
  additionalFields = input<Partial<TaskCopy>>();
  taskIdsToExclude = input<string[]>();
  isHideTagTitles = input<boolean>(false);
  tagsToRemove = input<string[]>([]);
  planForDay = input<string>();
  /** A view's values, shown as chips the user can remove. */
  viewPrefill = input<ViewTaskPrefill>();

  // Outputs
  afterTaskAdd = output<TaskAddEvent>();
  closed = output<void>();
  done = output<void>();

  // Local UI state
  isAddToBottom = signal(
    JSON.parse(localStorage.getItem(LS.IS_ADD_TO_BOTTOM) || 'false'),
  );
  isAddToBacklog = signal(false);
  isSearchMode = signal(false);
  isSearchLoading = signal(false);
  // The term the last search came back empty for; compared to the live input so
  // the "no matches" row hides while typing instead of flashing per keystroke.
  private readonly _noMatchesForTerm = signal<string | null>(null);
  isShowNoSearchMatches = computed(
    () =>
      this.isSearchMode() &&
      !this.isSearchLoading() &&
      !!this.stateService.inputTxt() &&
      this._noMatchesForTerm() === this.stateService.inputTxt(),
  );
  activatedSuggestion$ = new BehaviorSubject<AddTaskSuggestion | null>(null);
  isScheduleDialogOpen = signal(false);

  // Computed signals for projects and tags
  projects = this._projectService.listInTreeOrder;
  // Observable version for compatibility with existing code
  projects$ = toObservable(this.projects);
  tags$ = this._tagService.tags$;
  // one subscription feeds both the list and the "no matches" row, so the two
  // can never show results of different searches
  suggestions = signal<AddTaskSuggestion[]>([]);
  activatedIssueTask = toSignal(this.activatedSuggestion$, { initialValue: null });

  // Computed values
  hasNewTags = computed(() => this.stateService.state().newTagTitles.length > 0);
  /** The user's choices leave the new task outside the view it's added in. */
  isHiddenInView = computed(() => {
    const prefill = this.viewPrefill();
    if (!prefill) {
      return false;
    }
    const state = this.stateService.state();
    return prefill.isHidden({
      projectId: state.projectId ?? undefined,
      tagIds: this._newTaskTagIds(state),
      dueDay: state.date ?? undefined,
      // A view that supplies a priority owns the chip: a cleared priority is an
      // intentional none, not "use the view's default". Without one, only an
      // explicit choice (typed token or picked button) counts, so the task
      // takes the view's priority from additionalFields (#11976).
      ...(prefill.fields.priority !== undefined
        ? { priority: state.priority ?? null }
        : state.priority
          ? { priority: state.priority }
          : {}),
    });
  });

  /**
   * The new task's tags: the chips, the title's #tags and `extraTagIds`, each
   * once (a view's tag can be both a chip and a #tag), minus `tagsToRemove`.
   */
  private _newTaskTagIds(
    { tagIds, tagIdsFromTxt }: Pick<AddTaskBarState, 'tagIds' | 'tagIdsFromTxt'>,
    extraTagIds: readonly string[] = [],
  ): string[] {
    const tagsToRemove = this.tagsToRemove();
    return unique([...tagIds, ...tagIdsFromTxt, ...extraTagIds]).filter(
      (id) => !tagsToRemove.includes(id),
    );
  }
  currentProject = computed(() =>
    this.projects().find((p) => p.id === this.stateService.state().projectId),
  );
  // The submit button shares its place with the search toggle, so the input width
  // never jumps
  isSubmitVisible = computed(
    () => !this.isSearchMode() && this.stateService.inputTxt().length > 0,
  );

  /** The day is the one the bar plans for, which goes without saying. */
  isPlannedDay = computed(() => {
    const { date, time } = this.stateService.state();
    return !!this.planForDay() && date === this.planForDay() && !time;
  });

  // With touch, the floating bar is at the bottom. Messages show above it, however
  // tall it is (see mat-snack-bar-container in _overwrite-material.scss).
  private readonly _floatingBarEffect = effect((onCleanup) => {
    if (!this.isGlobalBarVariant()) {
      return;
    }
    const { style } = this._overlayContainer.getContainerElement();
    const observer = new ResizeObserver(() =>
      style.setProperty('--add-task-bar-height', `${this._host.offsetHeight}px`),
    );
    observer.observe(this._host);
    document.body.classList.add(BodyClass.isAddTaskBarOpen);
    onCleanup(() => {
      observer.disconnect();
      document.body.classList.remove(BodyClass.isAddTaskBarOpen);
    });
  });

  // Taking another date off again brings the day back, not a task without one
  private readonly _plannedDayEffect = effect(() => {
    const day = this.planForDay();
    if (day && !this.isNoDefaults() && !this.stateService.state().date) {
      this.stateService.updateDate(day);
    }
  });

  moreChoices = computed<AddTaskBarChoice[]>(() => {
    const isAddToBottom = this.isAddToBottom();
    return [
      {
        id: 'NOTE',
        label: this._translateService.instant(T.F.TASK.ADDITIONAL_INFO.NOTES),
        icon: 'chat_bubble_outline',
        shortcut: 'Ctrl+2',
        isSet: this.stateService.isNoteExpanded(),
        pick: () => this.toggleNote(),
      },
      {
        id: 'ADD_TO',
        label: this._translateService.instant(
          isAddToBottom
            ? T.F.TASK.ADD_TASK_BAR.ADDS_TO_BOTTOM
            : T.F.TASK.ADD_TASK_BAR.ADDS_TO_TOP,
        ),
        icon: isAddToBottom ? 'vertical_align_bottom' : 'vertical_align_top',
        shortcut: 'Ctrl+3',
        isKeepOpen: true,
        pick: () => this.toggleIsAddToBottom(),
      },
      {
        id: 'SEARCH',
        label: this._translateService.instant(T.F.TASK.ADD_TASK_BAR.PLACEHOLDER_SEARCH),
        icon: 'search',
        shortcut: 'Ctrl+1',
        pick: () => this.toggleSearchMode(),
      },
    ];
  });

  defaultProject$ = combineLatest([
    this.projects$,
    this._workContextService.activeWorkContext$,
    this._globalConfigService.tasks$,
  ]).pipe(
    map(([projects, workContext, tasksConfig]) => {
      // Priority order:
      // 1. If current work context is a project → use that project
      // 2. If tasks.defaultProjectId is configured → use that project
      // 3. Otherwise → fall back to INBOX_PROJECT
      const defaultProject =
        (workContext?.type === WorkContextType.PROJECT
          ? projects.find((p) => p.id === workContext.id)
          : null) ||
        (tasksConfig.defaultProjectId
          ? projects.find((p) => p.id === tasksConfig.defaultProjectId)
          : null) ||
        projects.find((p) => p.id === 'INBOX_PROJECT');
      return defaultProject;
    }),
  );

  defaultDateAndTime$ = this._workContextService.activeWorkContext$.pipe(
    map((workContext) => {
      if (!this.isNoDefaults()) {
        if (this.planForDay()) {
          return {
            date: this.planForDay()!,
            time: undefined as string | undefined,
          };
        } else if (
          workContext?.type === WorkContextType.TAG &&
          workContext?.id === 'TODAY'
        ) {
          return {
            date: this._dateService.todayStr(),
            time: undefined as string | undefined,
          };
        }
      }
      return {
        date: undefined as string | undefined,
        time: undefined as string | undefined,
      };
    }),
  );

  // Create observable from signal in injection context
  private readonly _isSearchIssueProviders$ = toObservable(this.isSearchMode);

  // View children
  inputEl = viewChild<ElementRef<HTMLTextAreaElement>>('inputEl');
  private readonly _inputModel = viewChild('inputEl', { read: NgModel });
  noteEl = viewChild<ElementRef<HTMLTextAreaElement>>('noteEl');
  highlightEl = viewChild<ElementRef<HTMLElement>>('highlightEl');
  taskAutoCompleteEl = viewChild<MatAutocomplete>('taskAutoCompleteEl');
  actionsComponent = viewChild(AddTaskBarActionsComponent);
  private readonly _panelEl = viewChild<unknown, ElementRef<HTMLElement>>(
    AddTaskBarPanelComponent,
    { read: ElementRef },
  );
  private readonly _panelComponent = viewChild(AddTaskBarPanelComponent);

  // Segments of the raw input for the highlight overlay behind the textarea.
  // Ranges are pinned to the text they were parsed from (the parse is async),
  // so they are only ever applied to that exact text or to the part of a newer
  // text they cannot have moved in.
  highlightSegments = computed<ShortSyntaxSegment[]>(() => {
    const txt = this.stateService.inputTxt();
    if (!txt || this.isSearchMode()) {
      return [];
    }
    const highlight = this.stateService.syntaxHighlight();
    if (!highlight || highlight.ranges.length === 0) {
      return [{ text: txt, type: null }];
    }
    if (highlight.forText === txt) {
      return splitTextByRanges(txt, highlight.ranges);
    }
    // The parse is async, so every keystroke renders once with ranges from the
    // previous text. Dropping them all blanks the highlights for a frame
    // (visible flicker), so keep the ones the edit cannot have moved: those
    // that end inside the unchanged common prefix. A highlight is then never
    // mispositioned, only at most one keystroke stale.
    let common = 0;
    const max = Math.min(highlight.forText.length, txt.length);
    while (common < max && highlight.forText[common] === txt[common]) {
      common++;
    }
    const stillValid = highlight.ranges.filter((r) => r.end <= common);
    return stillValid.length
      ? splitTextByRanges(txt, stillValid)
      : [{ text: txt, type: null }];
  });

  // The overlay must track the textarea's scroll position (cdkTextareaAutosize
  // caps growth at 4 rows, after which the field scrolls)
  syncHighlightScroll(): void {
    const inputElement = this.inputEl()?.nativeElement;
    const overlay = this.highlightEl()?.nativeElement;
    if (inputElement && overlay) {
      overlay.scrollTop = inputElement.scrollTop;
    }
  }

  // Once the field scrolls, the textarea's caret-scroll happens before the
  // overlay re-renders, so the (scroll)-listener alone would clamp against
  // still-short overlay content — re-sync after each segments render.
  private readonly _overlayScrollSyncEffect = afterRenderEffect(() => {
    this.highlightSegments();
    this.syncHighlightScroll();
  });

  // Injected rather than read from the constant so the two focus paths below
  // are reachable from tests (see IS_ANDROID_WEB_VIEW_TOKEN).
  private readonly _isAndroidWebView = inject(IS_ANDROID_WEB_VIEW_TOKEN);

  private _focusTimeout?: number;
  private _autocompleteTimeout?: number;
  private _processingAutocompleteSelection = false;
  private _activeSubmission?: { inputText: string };
  private _closeAfterSubmit?: OutputEmitterRef<void>;
  private _defaultTagIds: string[] = [];

  // `inputTxt$` waits for the next render. Enter can come before it, and the
  // task would miss the last letters. So typed text goes to the parser at once.
  private readonly _typedTxt$ = new Subject<string>();

  ngOnInit(): void {
    this._setProjectInitially();
    this._setTagInitially();
    this._setupDefaultDate();
    this.applyViewPrefill(true);
    this._setupTextParsing();
    this._setupSuggestions();
  }

  ngAfterViewInit(): void {
    if (!this.isDisableAutoFocus()) {
      this.focusInput(true);
    }
  }

  ngOnDestroy(): void {
    window.clearTimeout(this._focusTimeout);
    window.clearTimeout(this._autocompleteTimeout);
    this._closeAfterSubmit = undefined;
  }

  // Setup methods
  private _setProjectInitially(): void {
    const additionalProjectId = this.additionalFields()?.projectId;
    if (additionalProjectId) {
      this.stateService.updateProjectId(additionalProjectId);
      return;
    }
    this.defaultProject$
      .pipe(first(), takeUntilDestroyed(this._destroyRef))
      .subscribe((defaultProject) => {
        if (defaultProject) {
          this.stateService.updateProjectId(defaultProject.id);
        }
      });
  }

  private _setTagInitially(): void {
    if (this.isNoDefaults()) {
      return;
    }

    this._workContextService.activeWorkContext$
      .pipe(first(), takeUntilDestroyed(this._destroyRef))
      .subscribe((workContext) => {
        this._defaultTagIds = this._getDefaultTagIdsForWorkContext(workContext);
        if (this._defaultTagIds.length > 0) {
          this.stateService.updateTagIds(this._defaultTagIds);
        }
      });
  }

  /**
   * Fills in the view's chips again (also the "Add back" of a hidden task).
   * The initialization call only sets the chips: a restored draft's own
   * syntax (a typed priority token) must win over the view's default, so it
   * is parsed after this instead of being stripped here. An explicit
   * "Add back" click goes through the parser pick further down, which
   * replaces the conflicting token.
   */
  applyViewPrefill(isInitialization = false): void {
    const fields = this.viewPrefill()?.fields;
    if (!fields) {
      return;
    }
    if (fields.projectId) {
      this.stateService.updateProjectId(fields.projectId);
    }
    if (fields.tagIds?.length) {
      this._defaultTagIds = fields.tagIds;
      this.stateService.updateTagIds(
        unique([...this.stateService.state().tagIds, ...fields.tagIds]),
      );
    }
    if (fields.dueDay) {
      this.stateService.updateDate(fields.dueDay);
    }
    if (fields.deadlineDay) {
      this.stateService.updateDeadline(fields.deadlineDay);
    }
    if (fields.priority !== undefined) {
      if (isInitialization) {
        this.stateService.updatePriority(fields.priority);
      } else {
        // Through the parser pick, so a typed token this replaces is stripped
        // from the input and the queued re-parse cannot undo the restore.
        this._parserService.applyUserPriorityPick(fields.priority);
      }
    }
  }

  private _setupDefaultDate(): void {
    this.defaultDateAndTime$
      .pipe(first(), takeUntilDestroyed(this._destroyRef))
      .subscribe(({ date, time }) => {
        if (date) {
          this.stateService.updateDate(date, time);
        }
      });
  }

  private _setupTextParsing(): void {
    combineLatest([
      merge(this.stateService.inputTxt$, this._typedTxt$).pipe(
        // A picked search result is in the field itself, as an object, until the
        // field is emptied
        filter((txt) => typeof txt === 'string'),
        distinctUntilChanged(),
      ),
      this._globalConfigService.shortSyntax$,
      this.tags$,
      this.projects$,
      this.defaultProject$,
      this.defaultDateAndTime$,
    ])
      .pipe(
        switchMap(
          ([title, config, allTags, allProjects, defaultProject, defaultDateInfo]) => {
            const { date, time } = defaultDateInfo;
            return from(
              this._parserService.parseAndUpdateText(
                title || '',
                config,
                allProjects,
                allTags,
                defaultProject!,
                date,
                time,
                this._dateTimeFormatService.dateInputLocale(),
              ),
            );
          },
        ),
        takeUntilDestroyed(this._destroyRef),
      )
      .subscribe();
  }

  private _setupSuggestions(): void {
    this._addTaskBarIssueSearchService
      .getFilteredIssueSuggestions$(
        this.stateService.inputTxt$,
        this._isSearchIssueProviders$,
        this.isSearchLoading,
      )
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((suggestions) => {
        this.suggestions.set(suggestions ?? []);
        // Auto-activate first suggestion when autoActiveFirstOption is true
        if (suggestions && suggestions.length > 0) {
          this.onTaskSuggestionActivated(suggestions[0]);
        } else {
          this.onTaskSuggestionActivated(null);
        }
        this._noMatchesForTerm.set(
          suggestions?.length ? null : this.stateService.inputTxt(),
        );
      });
  }

  // Public methods
  /** With `isEnter`, a half-typed value like "@tom" is completed first. */
  async addTask(isEnter = false): Promise<void> {
    const inputText = this.stateService.inputTxt();
    // A second Enter on the same draft is a duplicate. One on an edited draft
    // takes over from a submission still waiting for the earlier draft's parse.
    if (
      this._processingAutocompleteSelection ||
      this._activeSubmission?.inputText === inputText ||
      this.draftImages.isLoading()
    ) {
      return;
    }

    const autocomplete = this.taskAutoCompleteEl();
    if (
      autocomplete &&
      autocomplete.isOpen &&
      autocomplete.options &&
      autocomplete.options.length > 0
    ) {
      return;
    }

    if (!inputText.trim()) return;

    const submission = { inputText };
    const draftAttachments = this.draftImages.attachments();
    this._activeSubmission = submission;
    try {
      // Create the task from the parse of exactly this text, so the title and
      // the parsed fields land in the one addTask op. Until it lands the state
      // holds an earlier draft's result: Enter can beat inputTxt$ to the
      // parser, and the first date waits for the date-parser chunk.
      while (!this._parserService.isParsed(inputText)) {
        // Editing the draft meanwhile drops this submit.
        if (
          !(await this._parserService.nextParseLanded()) ||
          this._activeSubmission !== submission ||
          this.stateService.inputTxt() !== inputText
        ) {
          return;
        }
      }
      // The parse also tells whether a value is complete
      const choice = isEnter && this.panel.markedChoice();
      if (choice) {
        this.onChoicePick(choice);
        return;
      }
      const state = this.stateService.state();
      const title = (state.cleanText || inputText).trim();
      if (!title) return;
      let newTagIds: string[] = [];
      if (this.hasNewTags()) {
        // Cancel keeps the input as typed so a mistyped tag can be fixed;
        // saving anyway applied the rest, such as a schedule, and moved the
        // task out of view (#11917).
        if (!(await this._confirmNewTags())) {
          return;
        }
        newTagIds = await this._createNewTags(state.newTagTitles);
      }

      const additionalFields = this.additionalFields();
      const taskData: Partial<TaskCopy> = {
        ...additionalFields,
        projectId: state.projectId,
        // The caller's tags are added after `tagsToRemove`, so they always stay.
        tagIds: unique([
          ...this._newTaskTagIds(state, newTagIds),
          ...(additionalFields?.tagIds ?? []),
        ]),
        // needs to be 0
        timeEstimate: state.estimate || 0,
        attachments: [
          ...(state.attachments.length > 0
            ? state.attachments
            : additionalFields?.attachments || []),
          ...draftAttachments,
        ],
      };

      const note = this.stateService.noteTxt().trim();
      if (note) {
        taskData.notes = note;
      }

      if (state.spent) {
        taskData.timeSpentOnDay = state.spent;
      }

      // A view that supplies a priority owns the chip, so an intentional clear
      // (`null`) overrides the view's priority in additionalFields. Without
      // one, null means "no choice" and additionalFields stands (#11976).
      if (this.viewPrefill()?.fields.priority !== undefined) {
        taskData.priority = state.priority ?? null;
      } else if (state.priority) {
        taskData.priority = state.priority;
      }

      if (state.deadlineDate) {
        if (state.deadlineTime && isValidSplitTime(state.deadlineTime)) {
          const deadlineTimestamp = getRepeatDueWithTime(
            state.deadlineTime,
            dateStrToUtcDate(state.deadlineDate),
            this._dateService.getStartOfNextDayDiffMs(),
          );
          taskData.deadlineWithTime = deadlineTimestamp;
          if (
            state.deadlineRemindOption &&
            state.deadlineRemindOption !== TaskReminderOptionId.DoNotRemind
          ) {
            taskData.deadlineRemindAt = getRemindAtForPickedTime(
              deadlineTimestamp,
              state.deadlineRemindOption,
            );
          }
        } else {
          taskData.deadlineDay = state.deadlineDate;
        }
      }

      // One day for the whole submit. A Monday-to-Friday schedule has no
      // weekend occurrence, so a weekend day is one the task never starts on:
      // the occurrence engine moves it to the following Monday off the config's
      // weekday flags (getFirstRepeatOccurrence), while the weekend day stays
      // behind in the config's `startDate` — where the repeat dialog re-derives
      // every later quick setting from it, turning "weekly on current weekday"
      // into a Saturday recurrence.
      //
      // Rolled here rather than on the date chip, so the day the user picked
      // stays the day the bar shows and the repeat menu's labels are built
      // from. Computed once, so the task's due day and the config's start date
      // cannot disagree across a logical-day rollover between two `todayStr()`
      // calls. The effects would correct the due day anyway; writing it here
      // just spares the user a task that first appears on the Saturday.
      const startDay = rollWeekendDateForRepeat(
        state.date || this._dateService.todayStr(),
        state.repeat,
      );

      if (state.date) {
        if (state.time && isValidSplitTime(state.time)) {
          // state.date is a logical day: a time before a custom day start is
          // that day's late night, on the next calendar date (#12012)
          taskData.dueWithTime = getRepeatDueWithTime(
            state.time,
            dateStrToUtcDate(startDay),
            this._dateService.getStartOfNextDayDiffMs(),
          );
          taskData.hasPlannedTime = true;
        } else {
          taskData.dueDay = startDay;
        }
      } else if (state.repeat && state.repeat.type !== 'DIALOG') {
        // When a recurrence is set without an explicit date, set dueDay to today
        // so the first task instance appears as today's occurrence instead of staying in inbox
        taskData.dueDay = startDay;
      } else {
        // Explicitly set dueDay to undefined when no date is selected
        // This prevents automatic assignment of today's date in TODAY context
        taskData.dueDay = undefined;
      }

      const taskId = this._taskService.add(
        title,
        this.isAddToBacklog(),
        taskData,
        this.isAddToBottom(),
      );

      // Resolve remind option once for both scheduleTask and repeat config paths
      const resolvedRemindOption =
        state.remindOption ??
        this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
        DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!;

      // Skip scheduleTask for timed repeat tasks — the addRepeatCfgToTaskUpdateTask$
      // effect already handles scheduling via scheduleTaskWithTime, so calling both
      // would cause double-scheduling.
      const isTimedRepeatTask =
        !!state.repeat && state.repeat.type !== 'DIALOG' && !!state.time;
      if (taskData.dueWithTime && !isTimedRepeatTask) {
        this._taskService
          .getByIdOnce$(taskId)
          .pipe(timeout(1000))
          .subscribe((task) => {
            this._taskSchedulingService.scheduleTask(
              task,
              taskData.dueWithTime!,
              resolvedRemindOption,
              this.isAddToBacklog(),
            );
          });
      }

      // Create repeat config if a repeat setting was selected
      if (state.repeat) {
        const repeat = state.repeat;
        if (repeat.type === 'DIALOG') {
          this._openRepeatDialogForTask(
            taskId,
            toPersistableRemindOption(resolvedRemindOption),
          );
        } else {
          const referenceDate = dateStrToUtcDate(startDay);
          // An interval ("@every 2 days") has no preset to expand — it maps to a
          // CUSTOM config carrying the cycle and interval directly.
          const repeatUpdates =
            repeat.type === 'INTERVAL'
              ? getIntervalRepeatUpdates(
                  repeat.repeatCycle,
                  repeat.repeatEvery,
                  referenceDate,
                )
              : {
                  quickSetting: repeat.quickSetting,
                  ...getQuickSettingUpdates(repeat.quickSetting, referenceDate),
                };
          const newRepeatCfg = {
            ...DEFAULT_TASK_REPEAT_CFG,
            startDate: startDay,
            ...repeatUpdates,
            title,
            notes: taskData.notes,
            // Later occurrences take their priority from the config, so a
            // "p1 @daily" must land here too, not only on the first instance
            priority: taskData.priority,
            tagIds: taskData.tagIds ?? [],
            defaultEstimate: state.estimate || 0,
            startTime: state.time || undefined,
            // the schedule pick offers day/week lead times, a repeat cfg must not persist them
            remindAt: state.time
              ? toPersistableRemindOption(resolvedRemindOption)
              : undefined,
          };
          // Seed the skipOverdue default from the chosen schedule, same as the
          // repeat dialog (there is no advanced toggle in the inline add-bar).
          this._taskRepeatCfgService.addTaskRepeatCfgToTask(taskId, state.projectId, {
            ...newRepeatCfg,
            skipOverdue: getDefaultSkipOverdue(newRepeatCfg),
          });
        }
      }

      for (const attachment of draftAttachments) {
        this.draftImages.remove(attachment.id!);
      }
      this.afterTaskAdd.emit({
        taskId,
        isAddToBottom: this.isAddToBottom(),
        isNewTask: true,
      });
      this._resetAfterAdd();
    } finally {
      // A dropped submit must not unlock the one that took over from it.
      if (this._activeSubmission === submission) {
        this._activeSubmission = undefined;
        this._closeAfterSubmit?.emit();
        this._closeAfterSubmit = undefined;
      }
    }
  }

  /**
   * Closing the bar right after Enter must not lose the task: a submit that still
   * waits for its parse goes first. Asked again, the bar closes without it and
   * keeps the draft, so a parser that takes long to load can't hold it open.
   */
  private _close(emitter: OutputEmitterRef<void>): void {
    if (this._activeSubmission && !this._closeAfterSubmit) {
      this._closeAfterSubmit = emitter;
    } else {
      emitter.emit();
    }
  }

  onSubmitBtnClick(): void {
    // Clicking the + button moves focus onto the button, which then vanishes
    // once the input clears — refocus the input so the next task can be typed
    // right away. (The Enter-key submit path never loses input focus.)
    // Skip the refocus for the custom-config entry: addTask() opens the
    // repeat-config dialog asynchronously, and refocusing would steal focus
    // from it.
    const willOpenRepeatDialog = this.stateService.state().repeat?.type === 'DIALOG';
    void this.addTask().finally(() => {
      if (!willOpenRepeatDialog) {
        this.focusInput();
      }
    });
  }

  onTaskSuggestionActivated(suggestion: AddTaskSuggestion | null): void {
    this.activatedSuggestion$.next(suggestion);
  }

  async onTaskSuggestionSelected(suggestion: AddTaskSuggestion): Promise<void> {
    if (!suggestion) return;

    this._processingAutocompleteSelection = true;

    if (this._autocompleteTimeout) {
      window.clearTimeout(this._autocompleteTimeout);
    }

    this._autocompleteTimeout = window.setTimeout(() => {
      this._processingAutocompleteSelection = false;
    }, 100);

    let taskId: string | undefined;
    let isNewTask = false;

    const planForDay = this.planForDay();
    let didPlanForDay = false;

    if (suggestion.taskId && this.isNoDefaults()) {
      taskId = suggestion.taskId;
    } else if (suggestion.taskId && suggestion.isFromOtherContextAndTagOnlySearch) {
      let isTaskFound = true;
      if (planForDay) {
        await this._planTaskForCurrentDay(suggestion.taskId);
        didPlanForDay = true;
      } else if (this._workContextService.activeWorkContextType === WorkContextType.TAG) {
        const task = await this._taskService.getByIdOnce$(suggestion.taskId).toPromise();
        this._taskService.moveToCurrentWorkContext(task);
      } else {
        // moving to another project carries the sub tasks along, so it needs them
        const task = await firstValueFrom(
          this._taskService.getByIdWithSubTaskData$(suggestion.taskId),
        );
        // deleted (e.g. by sync) since the search ran: nothing to move or report
        isTaskFound = !!task;
        if (task) {
          this._taskService.moveToCurrentWorkContext(task);
        }
      }
      if (isTaskFound) {
        this._snackService.open({
          ico: 'playlist_add',
          msg: T.F.TASK.S.FOUND_MOVE_FROM_OTHER_LIST,
          translateParams: {
            title: truncate(suggestion.title),
            contextTitle: suggestion.ctx?.title
              ? truncate(suggestion.ctx.title)
              : '~the void~',
          },
        });
        taskId = suggestion.taskId;
      }
    } else if (suggestion.taskId) {
      if (planForDay) {
        await this._planTaskForCurrentDay(suggestion.taskId);
        didPlanForDay = true;
      } else if (suggestion.projectId) {
        // Only the project's own backlog tasks get here (other projects' tasks
        // take the branch above), so this is a move from the backlog, like the
        // issue search's one.
        this._projectService.moveTaskToTodayList(suggestion.taskId, suggestion.projectId);
      }

      if (suggestion.projectId) {
        this._snackService.open({
          ico: 'arrow_upward',
          msg: T.F.TASK.S.FOUND_MOVE_FROM_BACKLOG,
          translateParams: { title: suggestion.title },
        });
      }

      taskId = suggestion.taskId;
    } else if (suggestion.issueType && suggestion.issueData) {
      const added =
        await this._addTaskBarIssueSearchService.addTaskFromExistingTaskOrIssue(
          suggestion,
          this.isAddToBacklog(),
        );
      taskId = added?.taskId;
      isNewTask = !!added?.isNewTask;
    }

    if (taskId && planForDay && !didPlanForDay) {
      await this._planTaskForCurrentDay(taskId);
      didPlanForDay = true;
    }

    if (taskId) {
      this.afterTaskAdd.emit({
        taskId,
        isAddToBottom: false,
        isNewTask,
      });
    }

    window.setTimeout(() => {
      this.stateService.updateInputTxt('');
      this.activatedSuggestion$.next(null);
    });
  }

  // UI event handlers
  onInputChange(event: Event): void {
    const target = event.target as HTMLTextAreaElement;
    // The title is single-line even though the field is now an auto-growing
    // textarea (so long titles wrap). Enter submits, but a paste can still carry
    // newlines — collapse them to spaces before they reach the parsed state.
    const value = target.value.replace(/[\r\n]+/g, ' ');
    if (value !== target.value) {
      target.value = value;
    }
    this.stateService.updateInputTxt(value);
    this._typedTxt$.next(value);
    if (!this.isSearchMode()) {
      this.panel.onTextInput(value, target.selectionStart);
    }
  }

  onChoicePick(choice: AddTaskBarChoice): void {
    if (choice.dialog) {
      const actions = this.actionsComponent();
      this.panel.close();
      return choice.dialog === 'due'
        ? actions?.openScheduleDialog()
        : actions?.openDeadlineDialog();
    }
    const isFocusInPanel = this._isFocusInPanel();
    if (isFocusInPanel && !choice.isKeepOpen) {
      this.focusInput();
    }
    const typed = this.panel.pick(choice);
    if (typed) {
      this._setTypedText(typed.text, typed.caret);
    } else if (isFocusInPanel && choice.isKeepOpen) {
      this.focusPanel();
    }
  }

  /** Moves the focus into the panel, unless it is there already. */
  focusPanel(): void {
    window.clearTimeout(this._focusTimeout);
    // The panel may still have to render, or to replace the focused choice
    afterNextRender(
      () => {
        if (!this._isFocusInPanel()) {
          this._panelComponent()?.focusChoice();
        }
      },
      { injector: this._injector },
    );
  }

  private _isFocusInPanel(): boolean {
    return !!this._panelEl()?.nativeElement.contains(document.activeElement);
  }

  private _setTypedText(text: string, caret: number): void {
    this.stateService.updateInputTxt(text);
    // The binding fills the field with the next render, too late for the caret
    this._inputModel()?.control.setValue(text);
    this.inputEl()?.nativeElement.setSelectionRange(caret, caret);
    this._typedTxt$.next(text);
    this.panel.onTextInput(text, caret);
  }

  onPaste(event: ClipboardEvent): void {
    if (!this.isSearchMode() && this.draftImages.paste(event)) return;
    const pastedText = event.clipboardData?.getData('text/plain');
    if (!pastedText) return;

    // Only intercept multi-line pastes to avoid disrupting normal single-line task entry
    const lines = pastedText.split('\n').filter((line) => line.trim().length > 0);
    if (lines.length < 2) return;

    if (!this._markdownPasteService.isMarkdownTaskList(pastedText)) return;

    event.preventDefault();
    this._markdownPasteService
      .handleMarkdownPaste(pastedText, null, undefined, undefined, {
        isAddToBacklog: this.isAddToBacklog(),
        isAddToBottom: this.isAddToBottom(),
      })
      .then(() => {
        this.stateService.updateInputTxt('');
      });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (
      target.closest('.cdk-overlay-container, .enlarged-image-wrapper') ||
      this.isScheduleDialogOpen()
    ) {
      return;
    }
    if (target.closest('add-task-bar')) {
      if (!target.closest('add-task-bar-panel, add-task-bar-actions')) {
        this._closeOpenedPanel();
      }
    } else if (!this._closeOpenedPanel()) {
      // Outside, or on a search result, whose list is gone by now
      this._close(this.done);
    } else if (this.isGlobalBarVariant()) {
      // The backdrop took the focus, and nothing else can want it
      this.focusInput();
    }
  }

  /** Closes the panel if a button opened it. One for a typed value stays. */
  private _closeOpenedPanel(): boolean {
    const isOpened = this.panel.isOpened();
    if (isOpened) {
      this.panel.close();
    }
    return isOpened;
  }

  toggleIsAddToBottom(): void {
    this.isAddToBottom.update((v) => !v);
    localStorage.setItem(LS.IS_ADD_TO_BOTTOM, JSON.stringify(this.isAddToBottom()));
  }

  toggleIsAddToBacklog(): void {
    this.isAddToBacklog.update((v) => !v);
    this.focusInput();
  }

  toggleSearchMode(): void {
    this.isSearchMode.update((mode) => !mode);
    this.panel.close();
    this._noMatchesForTerm.set(null);
    this.focusInput();
  }

  onInputKeydown(event: KeyboardEvent): void {
    if (this._handlePanelKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    // Handle Escape key
    if (event.key === 'Escape') {
      // Progressive dismissal: if the task-suggestion panel is open, let Material
      // close it first instead of tearing down the whole bar.
      if (this.taskAutoCompleteEl()?.isOpen) {
        return;
      }
      event.preventDefault();
      this._close(this.closed);
      return;
    }

    // Ctrl/Cmd+Enter reveals the note field instead of submitting, so a note
    // can be added without leaving the keyboard.
    if (
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey) &&
      !isImeKeyEvent(event)
    ) {
      event.preventDefault();
      this.expandNote();
      return;
    }

    // Handle Enter key
    if (event.key === 'Enter' && !isImeKeyEvent(event)) {
      event.preventDefault();
      if (!this.isSearchMode() && !event.repeat) {
        void this.addTask(true);
      }
      return;
    }

    // Handle Ctrl+Number shortcuts
    if (event.ctrlKey) {
      this._handleCtrlShortcut(event);
    }
  }

  onPanelKeydown(event: KeyboardEvent): void {
    if (event.ctrlKey) {
      this._handleCtrlShortcut(event);
    }
  }

  onPanelClosed(): void {
    this.panel.close();
    this.focusInput();
  }

  /** The keys, next to Enter, that work the panel while the focus is in the text. */
  private _handlePanelKey(event: KeyboardEvent): boolean {
    if (
      !this.panel.view() ||
      isImeKeyEvent(event) ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return false;
    }
    switch (event.key) {
      case 'Escape':
        this.panel.close();
        return true;
      case 'ArrowDown':
      case 'ArrowUp':
        if (this.panel.isOpened()) {
          this.focusPanel();
        } else {
          this.panel.moveMark(event.key === 'ArrowDown' ? 1 : -1);
        }
        return true;
      case 'Tab': {
        const choice = this.panel.markedChoice();
        if (choice) {
          this.onChoicePick(choice);
        }
        return !!choice;
      }
      default:
        return false;
    }
  }

  private _handleCtrlShortcut(event: KeyboardEvent): void {
    // Local and harmless to let bubble
    const localToggles: Record<string, () => void> = {
      ['1']: () => this.toggleSearchMode(),
      ['2']: () => this.toggleNote(),
      ['3']: () => this.toggleIsAddToBottom(),
    };
    const fields: Record<string, AddTaskBarField> = {
      ['4']: 'project',
      ['5']: 'due',
      ['6']: 'tags',
      ['7']: 'estimate',
      ['8']: 'repeat',
      ['9']: 'deadline',
    };

    const localToggle = localToggles[event.key];
    const field = fields[event.key];
    if (localToggle) {
      event.preventDefault();
      localToggle();
    } else if (field && !this.isSearchMode()) {
      event.preventDefault();
      // so the keystroke doesn't also reach a global handler
      event.stopPropagation();
      this.panel.toggle(field);
      if (this.panel.isOpened()) {
        this.focusPanel();
      } else {
        this.focusInput();
      }
    }
  }

  // Private helper methods
  private async _planTaskForCurrentDay(taskId: string): Promise<void> {
    const planForDay = this.planForDay();
    if (!planForDay) {
      return;
    }

    const task = await this._taskService.getByIdOnce$(taskId).toPromise();
    if (!task) {
      Log.error('Unable to load task for planning', taskId);
      return;
    }
    // Planning a task for the day would take the time it already has there.
    if (
      task.dueWithTime &&
      getDbDateStrWithOffset(
        task.dueWithTime,
        this._dateService.getStartOfNextDayDiffMs(),
      ) === planForDay
    ) {
      return;
    }

    this._store.dispatch(
      PlannerActions.planTaskForDay({
        task,
        day: planForDay,
        isAddToTop: !this.isAddToBottom(),
        // the day this bar belongs to, like a move there
        isIndirectDateChange: true,
      }),
    );
  }

  private async _confirmNewTags(): Promise<boolean> {
    const dialogRef = this._matDialog.open(DialogConfirmComponent, {
      data: getNewTagsConfirmData(this.stateService.state().newTagTitles),
    });
    return await dialogRef.afterClosed().toPromise();
  }

  private async _createNewTags(tagTitles: string[]): Promise<string[]> {
    const newTagIds: string[] = [];
    for (const title of tagTitles) {
      const tagId = this._tagService.addTag({ title });
      newTagIds.push(tagId);
    }
    return newTagIds;
  }

  private _openRepeatDialogForTask(
    taskId: string,
    remindOption: TaskReminderOptionId,
  ): void {
    this._taskService
      .getByIdOnce$(taskId)
      .pipe(timeout(1000), takeUntilDestroyed(this._destroyRef))
      .subscribe({
        next: async (task) => {
          const { DialogEditTaskRepeatCfgComponent } =
            // eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
            await import('../../task-repeat-cfg/dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component');
          this._matDialog.open(DialogEditTaskRepeatCfgComponent, {
            data: { task, defaultRemindOption: remindOption },
          });
        },
        error: (err) => {
          Log.error('Failed to open repeat dialog', err);
          this._snackService.open({
            type: 'ERROR',
            msg: T.F.TASK_REPEAT.SNACK_REPEAT_DIALOG_FAIL,
          });
        },
      });
  }

  private _resetAfterAdd(): void {
    this.stateService.resetAfterAdd();
    this.panel.close();
    // The binding empties the field with the next render. It is too late for the
    // next letter, and does nothing if this text was never rendered.
    this._inputModel()?.control.setValue('');
    if (this._defaultTagIds.length > 0) {
      this.stateService.updateTagIds(this._defaultTagIds);
    }
    const viewPriority = this.viewPrefill()?.fields.priority;
    if (viewPriority !== undefined) {
      this.stateService.updatePriority(viewPriority);
    }
    // Reset parser state but don't reset project/date
    this._parserService.resetPreviousResult();
  }

  private _getDefaultTagIdsForWorkContext(
    workContext: WorkContext | null | undefined,
  ): string[] {
    return !this.isNoDefaults() &&
      workContext?.type === WorkContextType.TAG &&
      workContext.id !== TODAY_TAG.id
      ? [workContext.id]
      : [];
  }

  focusInput(selectAll: boolean = false): void {
    // Cancel any existing timeout
    if (this._focusTimeout !== undefined) {
      window.clearTimeout(this._focusTimeout);
    }

    const focus = (): void => {
      const inputElement = this.inputEl()?.nativeElement;
      if (!inputElement) {
        return;
      }
      inputElement.focus();
      if (selectAll) {
        inputElement.select();
      }
    };

    document.body.focus();
    this.inputEl()?.nativeElement.focus();

    if (this._isAndroidWebView) {
      // Unchanged: this web view needs the repeated blur → focus cycle to raise
      // the IME reliably, and it has no iOS focusin scroll handler to disturb.
      window.setTimeout(() => this.inputEl()?.nativeElement.focus());
      this._focusTimeout = window.setTimeout(() => {
        document.body.focus();
        focus();
        this._focusTimeout = undefined;
      }, 200);
      return;
    }

    if (selectAll) {
      this.inputEl()?.nativeElement.select();
    }
    // A web view can drop a focus() issued while the bar is still animating in,
    // so retry once — but only when the field really did not take focus:
    // re-focusing an already-focused input re-fires the global focusin handler,
    // which re-runs its scroll-into-view in the middle of the iOS keyboard
    // animation, one of the sources of the jumping in #9779.
    this._focusTimeout = window.setTimeout(() => {
      this._focusTimeout = undefined;
      if (document.activeElement !== this.inputEl()?.nativeElement) {
        focus();
      }
    }, 50);
  }

  toggleNote(): void {
    // The note field only renders in create mode, so the toggle (incl. its
    // Ctrl+2 shortcut) is a no-op while searching.
    if (this.isSearchMode()) {
      return;
    }
    const willExpand = !this.stateService.isNoteExpanded();
    this.stateService.isNoteExpanded.set(willExpand);
    if (willExpand) {
      this._focusNote();
    } else {
      this.focusInput();
    }
  }

  expandNote(): void {
    // The note field only renders in create mode; guard like toggleNote() so
    // Ctrl+Enter while searching cannot leave isNoteExpanded stuck on.
    if (this.isSearchMode()) {
      return;
    }
    this.stateService.isNoteExpanded.set(true);
    this._focusNote();
  }

  onNoteKeydown(event: KeyboardEvent): void {
    // Ctrl/Cmd+Enter submits from the note field; plain Enter inserts a newline.
    if (
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey) &&
      !isImeKeyEvent(event)
    ) {
      event.preventDefault();
      void this.addTask();
      return;
    }

    // Escape collapses the note and returns focus to the title without
    // closing the whole bar (a second Escape on the title closes it).
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.stateService.isNoteExpanded.set(false);
      this.focusInput();
    }
  }

  private _focusNote(): void {
    window.clearTimeout(this._focusTimeout);
    // Defer so the textarea has been rendered by the `@if` before focusing.
    window.setTimeout(() => this.noteEl()?.nativeElement.focus());
  }

  onScheduleDialogOpenChange(isOpen: boolean): void {
    this.isScheduleDialogOpen.set(isOpen);
  }
}
