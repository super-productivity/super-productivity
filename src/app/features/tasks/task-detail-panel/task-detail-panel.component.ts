import {
  AfterViewInit,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  HostListener,
  inject,
  input,
  linkedSignal,
  OnDestroy,
  OnInit,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import {
  HideSubTasksMode,
  Task,
  TaskDetailTargetPanel,
  TaskPriority,
  TaskWithSubTasks,
} from '../task.model';
import { NestedTaskService } from '../nested-task.service';
import { TaskFocusService } from '../task-focus.service';
import { IssueService } from '../../issue/issue.service';
import { TaskAttachmentService } from '../task-attachment/task-attachment.service';
import { of } from 'rxjs';
import {
  catchError,
  delay,
  distinctUntilChanged,
  map,
  shareReplay,
  skip,
  startWith,
  switchMap,
} from 'rxjs/operators';
import { T } from '../../../t.const';
import { TaskService } from '../task.service';
import { MarkdownPasteService } from '../markdown-paste.service';
import {
  expandFadeAnimation,
  expandFadeInOnlyAnimation,
} from '../../../ui/animations/expand.ani';
import { fadeAnimation } from '../../../ui/animations/fade.ani';
import { DialogTimeEstimateComponent } from '../dialog-time-estimate/dialog-time-estimate.component';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { DialogEditTaskAttachmentComponent } from '../task-attachment/dialog-edit-attachment/dialog-edit-task-attachment.component';
import { TaskDetailItemComponent } from './task-additional-info-item/task-detail-item.component';
import { IssueData, IssueProviderJira } from '../../issue/issue.model';
import { GITHUB_TYPE, ICAL_TYPE, JIRA_TYPE } from '../../issue/issue.const';
import { HISTORY_STATE, IS_ELECTRON } from '../../../app.constants';
import {
  findTaskFocusTarget,
  LayoutService,
} from '../../../core-ui/layout/layout.service';
import { devError } from '../../../util/dev-error';
import { GlobalConfigService } from '../../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { getTaskRepeatInfoText } from './get-task-repeat-info-text.util';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { IS_TOUCH_PRIMARY } from '../../../util/is-mouse-primary';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { DialogScheduleTaskComponent } from '../../planner/dialog-schedule-task/dialog-schedule-task.component';
import { DialogDeadlineComponent } from '../dialog-deadline/dialog-deadline.component';
import { MatIconButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { Store } from '@ngrx/store';
import { selectIssueProviderById } from '../../issue/store/issue-provider.selectors';
import { IssueLog } from '../../../core/log';
import { TaskTitleComponent } from '../../../ui/task-title/task-title.component';
import { MatIcon } from '@angular/material/icon';
import { TaskListComponent } from '../task-list/task-list.component';
import { ProgressBarComponent } from '../../../ui/progress-bar/progress-bar.component';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { IssueHeaderComponent } from '../../issue/issue-header/issue-header.component';
import { MatProgressBar } from '@angular/material/progress-bar';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { IssueContentComponent } from '../../issue/issue-content/issue-content.component';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { IssueSyncStateComponent } from '../../issue/issue-sync-state/issue-sync-state.component';
import { InlineMarkdownComponent } from '../../../ui/inline-markdown/inline-markdown.component';
import { TaskAttachmentListComponent } from '../task-attachment/task-attachment-list/task-attachment-list.component';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { TagEditComponent } from '../../tag/tag-edit/tag-edit.component';
import { DialogSelectDateTimeComponent } from '../dialog-select-date-time/dialog-select-date-time.component';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { LocalDateStrPipe } from 'src/app/ui/pipes/local-date-str.pipe';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { IssueIconPipe } from '../../issue/issue-icon/issue-icon.pipe';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { isDeadlineOverdue as isDeadlineOverdueFn } from '../util/is-deadline-overdue';
import {
  getScheduledDateColor,
  readClockUntilDue,
} from '../util/get-scheduled-date-color';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { DateService } from '../../../core/date/date.service';
import { isMarkdownChecklist } from '../../markdown-checklist/is-markdown-checklist';
import { Log } from '../../../core/log';
import { isInputElement } from '../../../util/dom-element';
import { clipboardHasText } from '../../../util/clipboard-has-text';
import { checkKeyCombo } from '../../../util/check-key-combo';
import { IS_MAC } from '../../../util/is-mac';
import { ClipboardImageService } from '../../../core/clipboard-image/clipboard-image.service';
import { JiraElectronBridgeService } from '../../issue/providers/jira/jira-electron-bridge.service';
import { DropPasteIcons } from '../../../core/drop-paste-input/drop-paste.model';
import {
  AddSubtaskInputComponent,
  AddSubtaskInputCloseReason,
} from '../add-subtask-input/add-subtask-input.component';
import { findNextTaskAfterSubtree } from '../../../util/find-adjacent-focusable';
import { TaskContextMenuComponent } from '../task-context-menu/task-context-menu.component';
import { isWontDoTask } from '../util/is-wont-do-task';
import { PluginTaskDetailBlockRegistryService } from '../../../plugins/plugin-task-detail-block-registry.service';
import { PluginIndexComponent } from '../../../plugins/ui/plugin-index/plugin-index.component';
import { hasModifierKey } from '@angular/cdk/keycodes';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { ProjectService } from '../../project/project.service';
import { DEFAULT_PROJECT_ICON } from '../../project/project.const';
import { isSingleEmoji } from '../../../util/extract-first-emoji';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { TaskMoveToProjectService } from '../task-move-to-project.service';
import { SelectOptionRowComponent } from '../../../ui/select-option-row/select-option-row.component';
import { TaskPriorityIndicatorComponent } from '../task-priority-indicator/task-priority-indicator.component';
import {
  getTaskPriority,
  TASK_PRIORITY_LABEL_KEY,
  TASK_PRIORITY_LEVELS,
} from '../task-priority.const';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { ProjectTitlePipe } from '../../../ui/pipes/project-title.pipe';

@Component({
  selector: 'task-detail-panel',
  templateUrl: './task-detail-panel.component.html',
  styleUrls: ['./task-detail-panel.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [expandFadeAnimation, expandFadeInOnlyAnimation, fadeAnimation],
  imports: [
    ProjectTitlePipe,
    PluginIndexComponent,
    TaskTitleComponent,
    TaskDetailItemComponent,
    MatIcon,
    MatIconButton,
    MatTooltip,
    TaskListComponent,
    ProgressBarComponent,
    IssueHeaderComponent,
    MatProgressBar,
    IssueContentComponent,
    IssueSyncStateComponent,
    InlineMarkdownComponent,
    TaskAttachmentListComponent,
    TagEditComponent,
    LocaleDatePipe,
    LocalDateStrPipe,
    MsToStringPipe,
    TranslatePipe,
    IssueIconPipe,
    AddSubtaskInputComponent,
    TaskContextMenuComponent,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatMenuTrigger,
    SelectOptionRowComponent,
    TaskPriorityIndicatorComponent,
  ],
})
export class TaskDetailPanelComponent implements OnInit, AfterViewInit, OnDestroy {
  private readonly _elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  // Services
  attachmentService = inject(TaskAttachmentService);
  taskService = inject(TaskService);
  private readonly _pluginTaskDetailBlocks = inject(PluginTaskDetailBlockRegistryService)
    .blocks;
  readonly pluginTaskDetailBlocks = computed(() => {
    const taskId = this.task().id;
    return this._pluginTaskDetailBlocks().map((block) => ({
      ...block,
      taskId,
      key: `${taskId}:${block.pluginId}:${block.id}`,
    }));
  });
  layoutService = inject(LayoutService);

  private _clipboardImageService = inject(ClipboardImageService);
  private _globalConfigService = inject(GlobalConfigService);
  private _issueService = inject(IssueService);
  private _jiraElectronBridge = inject(JiraElectronBridgeService);
  private _taskRepeatCfgService = inject(TaskRepeatCfgService);
  private _markdownPasteService = inject(MarkdownPasteService);
  private _matDialog = inject(MatDialog);
  private _store = inject(Store);
  private _translateService = inject(TranslateService);
  private _destroyRef = inject(DestroyRef);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _router = inject(Router);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private _dateService = inject(DateService);
  private _projectService = inject(ProjectService);
  private _taskMoveToProjectService = inject(TaskMoveToProjectService);
  private _nestedTaskService = inject(NestedTaskService);
  private _taskFocusService = inject(TaskFocusService);
  readonly projectFolderMap = inject(MenuTreeService).projectFolderMap;

  // Exposed so the template can pass the reactive locale to the now-pure
  // `localeDate` pipe, preserving re-render on a locale change.
  readonly locale = this._dateTimeFormatService.currentLocale;

  // Inputs
  task = input.required<TaskWithSubTasks>();
  isOver = input<boolean>(false);
  isDialogMode = input<boolean>(false);

  // View children
  itemEls = viewChildren(TaskDetailItemComponent);
  attachmentPanelElRef = viewChild<TaskDetailItemComponent>('attachmentPanelElRef');
  noteWrapperElRef = viewChild<TaskDetailItemComponent>('noteWrapperElRef');
  tagEdit = viewChild(TagEditComponent);
  addSubtaskInput = viewChild(AddSubtaskInputComponent);
  addSubTaskBtn = viewChild<ElementRef<HTMLButtonElement>>('addSubTaskBtn');
  taskContextMenu = viewChild(TaskContextMenuComponent);
  projectMenuTrigger = viewChild<MatMenuTrigger>('projectMenuTrigger');
  priorityMenuTrigger = viewChild<MatMenuTrigger>('priorityMenuTrigger');

  // The detail panel hosts its own inline subtask draft input rather than
  // delegating to the <task> row that renders the parent: in the Planner (and
  // other non-list views) that row does not exist, so the delegated request was
  // silently dropped (#8617).
  readonly isAddSubtaskInputVisible = signal(false);

  // Constants
  IS_TOUCH_PRIMARY = IS_TOUCH_PRIMARY;
  ShowSubTasksMode = HideSubTasksMode;
  T = T;
  ICAL_TYPE = ICAL_TYPE;
  DEFAULT_PROJECT_ICON = DEFAULT_PROJECT_ICON;
  PRIORITY_LEVELS = TASK_PRIORITY_LEVELS;
  PRIORITY_LABEL_KEY = TASK_PRIORITY_LABEL_KEY;
  pasteImageHintKey = IS_MAC
    ? T.F.TASK.ADDITIONAL_INFO.PASTE_IMAGE_HINT_MAC
    : T.F.TASK.ADDITIONAL_INFO.PASTE_IMAGE_HINT;

  // Panel state signals grouped together
  panelState = {
    selectedItemIndex: signal(0),
    isFocusNotes: signal(false),
    isDragOver: signal(false),
  };

  // Observable conversions
  private _task$ = toObservable(this.task);
  private _taskDetailTargetPanel = toSignal(
    this.taskService.taskDetailPanelTargetPanel$,
    {
      initialValue: null,
    },
  );

  @HostListener('keydown', ['$event'])
  onKeydown(ev: KeyboardEvent): void {
    // Skip handling inside input elements
    const target = ev.target as HTMLElement;
    if (isInputElement(target)) return;

    const cfg = this._globalConfigService.cfg();
    if (!cfg) throw new Error('No config service available');

    const keys = cfg.keyboard;
    if (checkKeyCombo(ev, keys.taskToggleDetailPanelOpen)) {
      this.collapseParent();
    } else if (checkKeyCombo(ev, keys.taskAddSubTask)) {
      // Opening the panel auto-focuses a detail item, so focus is inside the
      // panel rather than on a <task> row. The global task-shortcut handler
      // can't resolve a focused task in that state and drops the shortcut, so
      // handle add-subtask here. stopPropagation prevents the document-level
      // handler from adding a second subtask when focus is on an in-panel row.
      ev.preventDefault();
      ev.stopPropagation();
      if (!target.closest('task')) {
        this.addSubTask();
      } else if (
        // On a listed row it adds next to that one: in its nested group, or here.
        !this._taskFocusService.lastFocusedTaskComponent()?.openNestedGroupDraft()
      ) {
        this.openSubtaskInput();
      }
    } else if (checkKeyCombo(ev, keys.taskAddSubTaskUnder) && !target.closest('task')) {
      // A focused row takes the shortcut itself, to add under that row.
      ev.preventDefault();
      ev.stopPropagation();
      if (this._nestedTaskService.checkCanAddUnder(this.task().id)) {
        this.openSubtaskInput();
      }
    }
  }

  // A sub-subtask shows its middle task as parent, matching where its row sits.
  readonly displayParentId = computed(
    () => this._nestedTaskService.targetById()[this.task().id] ?? this.task().parentId,
  );

  // Parent task data
  parentTaskData = toSignal(
    toObservable(this.displayParentId).pipe(
      distinctUntilChanged(),
      switchMap((parentId) =>
        parentId ? this.taskService.getByIdWithSubTaskData$(parentId) : of(null),
      ),
    ),
    { initialValue: null },
  );

  // Repeat config label
  private _repeatCfg$ = this._task$.pipe(
    map((task) => task.repeatCfgId),
    distinctUntilChanged(),
    switchMap((repeatCfgId) =>
      repeatCfgId
        ? this._taskRepeatCfgService.getTaskRepeatCfgByIdAllowUndefined$(repeatCfgId)
        : of(null),
    ),
  );

  repeatCfgLabel = toSignal(
    this._repeatCfg$.pipe(
      map((repeatCfg) => {
        if (!repeatCfg) {
          return null;
        }
        const [key, params] = getTaskRepeatInfoText(
          repeatCfg,
          this._dateTimeFormatService.currentLocale(),
          this._dateTimeFormatService,
          this._translateService,
        );
        return this._translateService.instant(key, params);
      }),
    ),
    { initialValue: null },
  );

  // Issue data reactive loading (replacing async effect)
  private _issueData$ = this._task$.pipe(
    takeUntilDestroyed(this._destroyRef),
    // Only react to changes in issue-related properties
    map((task) => ({
      issueId: task.issueId,
      issueType: task.issueType,
      issueProviderId: task.issueProviderId,
    })),
    distinctUntilChanged(
      (prev, curr) =>
        prev.issueId === curr.issueId &&
        prev.issueType === curr.issueType &&
        prev.issueProviderId === curr.issueProviderId,
    ),
    switchMap(({ issueId, issueType, issueProviderId }) => {
      if (!issueId || !issueType || !issueProviderId) {
        return of(null);
      }

      if (issueType === ICAL_TYPE) {
        return of(null);
      }

      return this._issueService.getById$(issueType, issueId, issueProviderId).pipe(
        startWith(null),
        takeUntilDestroyed(this._destroyRef),
        catchError((err) => {
          Log.warn(`Failed to load issue data for ${issueType}#${issueId}`, err);
          return of(null);
        }),
      );
    }),
    shareReplay(1),
  );

  issueData = toSignal(this._issueData$, {
    initialValue: null as IssueData | null,
  });

  // Issue attachments
  issueAttachments = computed(() => {
    const data = this.issueData();
    const task = this.task();
    if (data && task.issueType) {
      return this._issueService.getMappedAttachments(task.issueType, data);
    }
    return [];
  });

  // Default task notes computed signal
  defaultTaskNotes = computed(() => {
    const tasks = this._globalConfigService.tasks();
    return tasks?.notesTemplate || '';
  });

  // True only for the app's generic stock template (not a user-customized one).
  // Used to let the checklist button replace the shown default text with a fresh
  // checklist; customized templates are treated as real content and preserved.
  isStockNotesTemplate = computed(
    () => this.defaultTaskNotes() === DEFAULT_GLOBAL_CONFIG.tasks.notesTemplate,
  );

  // Local attachments computed signal
  localAttachments = computed(() => {
    return this.task().attachments || [];
  });

  readonly issueKey = computed(() => {
    const { issueType, issueId } = this.task();
    if (issueType === GITHUB_TYPE && issueId) return '#' + issueId;
    const issue = this.issueData();
    return issueType === JIRA_TYPE &&
      issue &&
      'key' in issue &&
      typeof issue.key === 'string'
      ? issue.key
      : '';
  });

  readonly displayTitle = computed(() => {
    const { title } = this.task();
    const key = this.issueKey();
    return key && title.startsWith(key + ' ') ? title.slice(key.length + 1) : undefined;
  });

  readonly subtasksExpanded = signal(false);

  // A middle task (a subtask other subtasks show under) lists its display-only
  // nested children here. Never dispatched: actions keep using `task()`.
  readonly isNestedParent = computed(
    () =>
      !!this.task().parentId && !!this._nestedTaskService.childrenById()[this.task().id],
  );
  readonly childTasks = computed<readonly Task[]>(() =>
    this.isNestedParent()
      ? this._nestedTaskService.childrenById()[this.task().id]
      : this.task().subTasks || [],
  );
  readonly isSubtaskListCollapsed = computed(
    () => !!this.childTasks().length && !this.subtasksExpanded(),
  );

  // Task-based computed signals
  isMarkdownChecklist = computed(() => {
    const notes = this.task().notes;
    return isMarkdownChecklist(notes || '');
  });

  // Logical day from the shared clock, so "Today" follows a day change while
  // the panel stays open. #9393
  isPlannedForTodayDay = computed(() => {
    const task = this.task();
    return (
      !!task.dueDay && task.dueDay === this._globalTrackingIntervalService.todayDateStr()
    );
  });

  progress = computed(() => {
    const task = this.task();
    return (task && task.timeEstimate && (task.timeSpent / task.timeEstimate) * 100) || 0;
  });

  // Reads the shared clock signals rather than Date.now(), so the colour flips
  // while the panel stays open on an untouched task; same rule as the task row. #9393
  isOverdue = computed(() => {
    const t = this.task();
    return (
      getScheduledDateColor(
        t,
        this._globalTrackingIntervalService.todayDateStr(),
        this._dateService.getStartOfNextDayDiffMs(),
        t.dueWithTime
          ? readClockUntilDue(
              this._globalTrackingIntervalService.clockTimestamp,
              this._globalTrackingIntervalService.clockMinute,
              t.dueWithTime,
            )
          : 0,
      ) === 'overdue'
    );
  });

  // Template helper computed signals
  // Every level but the third can take children: a level-2 task's draft adds
  // a sub-subtask under it.
  isShowSubTasksPanel = computed(() => {
    const task = this.task();
    return task && (!task.parentId || this._nestedTaskService.canAddUnder(task.id));
  });

  // A middle task keeps its own estimate editable here: it stays trackable.
  showTimeEstimate = computed(() => !this.task().subTasks?.length);

  hasTimeData = computed(() => !!(this.task().timeSpent || this.task().timeEstimate));

  hasAttachments = computed(() => {
    return this.issueAttachments().length > 0 || this.localAttachments().length > 0;
  });

  totalAttachments = computed(() => {
    return this.issueAttachments().length + this.localAttachments().length;
  });

  // Recurrence has its own row, so an unplanned repeating task shows the
  // plain planned icon here.
  showScheduleIcon = computed(() => {
    const task = this.task();
    if (task.dueWithTime) return task.remindAt ? 'alarm' : 'schedule';
    return 'today';
  });

  priority = computed(() => getTaskPriority(this.task().priority));

  project = computed(() => {
    const projectId = this.task().projectId;
    return projectId
      ? (this._projectService.list().find((p) => p.id === projectId) ?? null)
      : null;
  });

  // The icon the side nav and the "Move to project" menu show for it.
  projectIcon = computed(() => this.project()?.icon || DEFAULT_PROJECT_ICON);
  isProjectEmojiIcon = computed(() => isSingleEmoji(this.projectIcon()));

  // Same list as the context menu's "Move to project": every other project.
  moveToProjectList = computed(() => {
    const projectId = this.task().projectId;
    return this._projectService.listInTreeOrder().filter((p) => p.id !== projectId);
  });

  // Recurrence only applies to top-level, non-issue tasks (the schedule
  // dialog's repeat field uses the same rule).
  canRepeat = computed(() => !this.task().parentId && !this.task().issueId);

  // Same rule as the board cards: timed deadlines read the minute clock until
  // they pass, day deadlines the logical day, so the row turns warn-coloured
  // while the panel stays open. #9393
  isDeadlineOverdue = computed(() => {
    const t = this.task();
    if (t.isDone) return false;
    return t.deadlineWithTime
      ? t.deadlineWithTime <=
          readClockUntilDue(
            this._globalTrackingIntervalService.clockTimestamp,
            this._globalTrackingIntervalService.clockMinute,
            t.deadlineWithTime,
          )
      : isDeadlineOverdueFn(t, this._globalTrackingIntervalService.todayDateStr());
  });

  // The tag row replaces its chip once the task has a tag or the user opens it
  // from the chip. It then stays for this task: removing the last tag must not
  // pull the input out from under the user.
  isTagRowShown = linkedSignal<{ taskId: string; hasTags: boolean }, boolean>({
    source: () => ({ taskId: this.task().id, hasTags: !!this.task().tagIds?.length }),
    computation: (src, prev) =>
      src.hasTags || (prev?.source.taskId === src.taskId && prev.value),
  });

  deadlineLabelKey = computed(() => {
    const t = this.task();
    if (t.deadlineWithTime || t.deadlineDay) {
      return this.isDeadlineOverdue()
        ? this.T.F.TASK.ADDITIONAL_INFO.DEADLINE_OVERDUE
        : this.T.F.TASK.ADDITIONAL_INFO.DEADLINE_DUE_BY;
    }
    return this.T.F.TASK.CMP.SET_DEADLINE;
  });

  // EFFECTS
  // -------
  private _jiraImageHeaders = IS_ELECTRON
    ? this._task$
        .pipe(
          map((task) => ({
            issueType: task.issueType,
            issueProviderId: task.issueProviderId,
          })),
          distinctUntilChanged(
            (prev, curr) =>
              prev.issueType === curr.issueType &&
              prev.issueProviderId === curr.issueProviderId,
          ),
          map(({ issueType, issueProviderId }) =>
            issueType === JIRA_TYPE && issueProviderId ? issueProviderId : null,
          ),
          distinctUntilChanged(),
          switchMap((issueProviderId) =>
            issueProviderId
              ? this._store
                  .select(
                    selectIssueProviderById<IssueProviderJira>(issueProviderId, 'JIRA'),
                  )
                  .pipe(
                    // Orphan issueProviderId — see #7135.
                    catchError(() => {
                      IssueLog.warn('Jira header setup skipped');
                      return of(null);
                    }),
                  )
              : of(null),
          ),
          takeUntilDestroyed(this._destroyRef),
        )
        .subscribe((jiraCfg) => {
          if (jiraCfg?.isEnabled) {
            void this._jiraElectronBridge
              .setupImgHeaders({
                host: jiraCfg.host,
                userName: jiraCfg.userName,
                password: jiraCfg.password,
                usePAT: jiraCfg.usePAT === true,
              })
              .catch(() => IssueLog.err('Jira image authentication setup failed'));
          } else {
            void this._jiraElectronBridge
              .clearImgHeaders()
              .catch(() => IssueLog.err('Jira image authentication cleanup failed'));
          }
        })
    : null;

  private _focusOnTaskIdChange = this._task$
    .pipe(
      map((task) => task.id),
      distinctUntilChanged(),
      skip(1), // Skip initial emission
      takeUntilDestroyed(this._destroyRef),
    )
    .subscribe(() => {
      // Don't carry a half-open subtask draft over to the next task (the panel
      // component is reused across tasks, unlike per-row <task> components).
      this.isAddSubtaskInputVisible.set(false);
      this.subtasksExpanded.set(false);
      // Only auto-focus panel content when focus is already inside the panel,
      // to avoid stealing focus from the main task list during navigation (#6578)
      if (document.activeElement?.closest('task-detail-panel')) {
        this._focusFirst();
      }
    });
  // -------

  private _focusTimeout?: number;
  private _dragEnterTarget?: HTMLElement;

  @HostListener('dragenter', ['$event']) onDragEnter(ev: DragEvent): void {
    this._dragEnterTarget = ev.target as HTMLElement;
    ev.preventDefault();
    ev.stopPropagation();
    this.panelState.isDragOver.set(true);
  }

  @HostListener('dragleave', ['$event']) onDragLeave(ev: DragEvent): void {
    if (this._dragEnterTarget === (ev.target as HTMLElement)) {
      ev.preventDefault();
      ev.stopPropagation();
      this.panelState.isDragOver.set(false);
    }
  }

  @HostListener('drop', ['$event']) onDrop(ev: DragEvent): void {
    this.attachmentService.createFromDrop(ev, this.task().id);
    ev.stopPropagation();
    this.panelState.isDragOver.set(false);
  }

  @HostListener('paste', ['$event']) async onPaste(ev: ClipboardEvent): Promise<void> {
    // Let existing textarea/input/contenteditable paste handlers work normally
    const target = ev.target as HTMLElement;
    if (isInputElement(target)) {
      return;
    }

    // Prioritize text over images (e.g. OneNote puts both on the clipboard).
    // Otherwise a text paste would be silently turned into an image attachment.
    if (clipboardHasText(ev.clipboardData)) {
      return;
    }

    const progress = this._clipboardImageService.handlePasteWithProgress(ev);
    if (!progress) return;

    ev.preventDefault();
    try {
      const result = await progress.resultPromise;
      if (result.success && result.imageUrl) {
        this.attachmentService.addAttachment(this.task().id, {
          id: null,
          type: 'IMG',
          path: result.imageUrl,
          title: this._translateService.instant(
            T.F.TASK.ADDITIONAL_INFO.PASTED_IMAGE_TITLE,
          ),
          icon: DropPasteIcons.IMG,
        });
      }
    } catch (err) {
      Log.err('[CLIPBOARD] Paste attachment failed:', err);
    }
  }

  @HostListener('window:popstate') onBack(): void {
    this.collapseParent();
  }

  ngOnInit(): void {
    window.history.pushState({ [HISTORY_STATE.TASK_DETAIL_PANEL]: true }, '');
  }

  ngAfterViewInit(): void {
    this.taskService.taskDetailPanelTargetPanel$
      .pipe(takeUntilDestroyed(this._destroyRef), delay(50))
      .subscribe((v) => {
        if (this.taskService.selectedTaskId()) {
          if (v === TaskDetailTargetPanel.Attachments) {
            const attachmentPanelElRef = this.attachmentPanelElRef();
            if (!attachmentPanelElRef) {
              devError('this.attachmentPanelElRef not ready');
              this._focusFirst();
            } else {
              this.focusItem(attachmentPanelElRef);
            }
          } else if (v === TaskDetailTargetPanel.Notes) {
            const noteWrapperElRef = this.noteWrapperElRef();
            // Focus the notes section in its rendered (preview) state — do NOT
            // also enter edit mode. This target opens via a checklist progress
            // badge or the "open notes" (N) shortcut; both should land on the
            // rendered notes, not the raw editor. Setting isFocusNotes opened
            // the textarea that focusItem() below immediately blurred back to
            // preview — a flash of raw "- [ ] " source (only visible for
            // checklists). Preview was always the settled state; explicit edits
            // still work via click/Enter (editActionTriggered).
            if (!noteWrapperElRef) {
              devError('this.noteWrapperElRef not ready');
              this._focusFirst();
            } else {
              this.focusItem(noteWrapperElRef);
            }
          } else {
            this._focusFirst();
          }
        }
      });
    Log.verbose('Task Detail Panel', this.task());
  }

  ngOnDestroy(): void {
    if (IS_ELECTRON) {
      void this._jiraElectronBridge
        .clearImgHeaders()
        .catch(() => IssueLog.err('Jira image authentication cleanup failed'));
    }
    // Skip while navigating: the navigation closed the panel, and the popstate
    // from back() would cancel it, swallowing the user's side-nav click.
    if (
      window.history.state?.[HISTORY_STATE.TASK_DETAIL_PANEL] &&
      !this._router.currentNavigation()
    ) {
      window.history.back();
    }
    window.clearTimeout(this._focusTimeout);
  }

  changeTaskNotes($event: string): void {
    const defaultNotes = this.defaultTaskNotes();
    if (!defaultNotes || !$event || $event.trim() !== defaultNotes.trim()) {
      this.taskService.update(this.task().id, { notes: $event });
    }
  }

  convertChecklistToSubTasks(notes: string): void {
    const task = this.task();
    if (!task || !task.id || task.parentId) {
      return;
    }
    this._markdownPasteService.convertChecklistToSubTasks(task.id, notes);
    this.subtasksExpanded.set(true);
    if (task._hideSubTasksMode === HideSubTasksMode.HideAll) {
      this.taskService.showSubTasks(task.id);
    }
  }

  openTaskMenu(event: MouseEvent): void {
    const trigger = event.currentTarget;
    this.taskContextMenu()?.open(
      event,
      event.detail === 0,
      trigger instanceof HTMLElement ? trigger : undefined,
    );
  }

  estimateTime(): void {
    this._matDialog.open(DialogTimeEstimateComponent, {
      data: { task: this.task() },
      delayFocusTrap: false,
    });
  }

  scheduleTask(): void {
    this._matDialog.open(DialogScheduleTaskComponent, {
      autoFocus: false,
      restoreFocus: true,
      data: { task: this.task() },
    });
  }

  openDeadlineDialog(): void {
    this._matDialog.open(DialogDeadlineComponent, {
      autoFocus: false,
      restoreFocus: true,
      data: { task: this.task() },
    });
  }

  openProjectMenu(): void {
    if (this.moveToProjectList().length) {
      this.projectMenuTrigger()?.openMenu();
    }
  }

  async moveToProject(projectId: string): Promise<void> {
    await this._taskMoveToProjectService.moveToProject(this.task(), projectId);
  }

  openPriorityMenu(): void {
    this.priorityMenuTrigger()?.openMenu();
  }

  setPriority(priority: TaskPriority | null): void {
    if (priority !== this.priority()) {
      this.taskService.update(this.task().id, { priority });
    }
  }

  async editRepeatCfg(): Promise<void> {
    // Lazy, like task.component and the schedule dialog: a static import would
    // close a module cycle with the repeat dialog.
    const { DialogEditTaskRepeatCfgComponent } =
      // eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
      await import('../../task-repeat-cfg/dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component');
    const task = this.task();
    this._matDialog.open(DialogEditTaskRepeatCfgComponent, {
      data: {
        task,
        targetDate: task.dueDay || getDbDateStr(task.dueWithTime || task.created),
      },
    });
  }

  openTagRow(): void {
    this.isTagRowShown.set(true);
    // The input renders with the row, after this change detection pass.
    this._scheduleTaskGuardedFocus(0, () => this.tagEdit()?.focusInput());
  }

  removeDeadline(ev: Event): void {
    ev.stopPropagation();
    this._store.dispatch(TaskSharedActions.removeDeadline({ taskId: this.task().id }));
  }

  addAttachment(): void {
    this._matDialog
      .open(DialogEditTaskAttachmentComponent, {
        data: { taskId: this.task().id },
      })
      .afterClosed()
      .subscribe((result) => {
        if (result) {
          this.attachmentService.addAttachment(this.task().id, {
            ...result,
          });
        }
      });
  }

  /**
   * The "+ Add subtask" button below the section. An open draft with text is
   * committed, as by its own submit button, so the button adds what was typed
   * and keeps the draft open for the next one (#8873). An empty draft is left
   * as it is and just gets focus. The add-subtask shortcut keeps calling
   * addSubTask() directly, which only opens or focuses the draft.
   */
  onAddSubTaskBtnClick(): void {
    if (this.isAddSubtaskInputVisible()) {
      this.addSubtaskInput()?.onSubmitClick();
    }
    this.openSubtaskInput();
  }

  toggleSubtasks(): void {
    this.subtasksExpanded.update((expanded) => !expanded);
  }

  addSubTask(): void {
    const { id, parentId } = this.task();
    // The shortcut keeps its meaning: on a subtask's own panel it adds a
    // sibling under the parent (on a nested task, one in the same group),
    // created directly as before the inline draft. The section's own button
    // opens the draft instead.
    if (parentId) {
      const nestedUnderId = this._nestedTaskService.targetById()[id];
      if (nestedUnderId) {
        this._nestedTaskService.expandGroup(nestedUnderId);
      }
      this.taskService.addSubTaskTo(parentId, nestedUnderId ? { nestedUnderId } : {});
      return;
    }
    this.openSubtaskInput();
  }

  /** Opens the section's draft: a subtask, or on a level-2 task a sub-subtask. */
  openSubtaskInput(): void {
    const task = this.task();
    this.subtasksExpanded.set(true);
    if (task._hideSubTasksMode === HideSubTasksMode.HideAll) {
      this.taskService.showSubTasks(task.id);
    }
    this.isAddSubtaskInputVisible.set(true);
    // Defer focus: the input renders with this change detection pass.
    window.setTimeout(() => this.addSubtaskInput()?.focus());
  }

  onAddSubtaskInputClosed(reason: AddSubtaskInputCloseReason): void {
    this.isAddSubtaskInputVisible.set(false);
    // Keep the sub-task section expanded so the just-added sub-tasks stay
    // visible. On Escape (a keyboard cancel) return focus to the trigger so
    // keyboard navigation continues from the panel rather than falling to body.
    if (reason === 'escape') {
      window.setTimeout(() => this.addSubTaskBtn()?.nativeElement.focus());
    } else if (reason === 'prev' || reason === 'next') {
      this._focusFromClosedSubtaskInput(reason);
    }
  }

  private _focusFromClosedSubtaskInput(direction: 'prev' | 'next'): void {
    const panelSubtaskEls = Array.from(
      this._elementRef.nativeElement.querySelectorAll<HTMLElement>('task'),
    );
    const parentId = this.task().id;
    const parentFocusTarget = findTaskFocusTarget(parentId);
    const mainParentTaskEl = parentFocusTarget?.closest('task-detail-panel')
      ? Array.from(
          document.querySelectorAll<HTMLElement>(`#t-${CSS.escape(parentId)}`),
        ).find((taskEl) => !taskEl.closest('task-detail-panel'))
      : parentFocusTarget;
    const fallbackTarget =
      panelSubtaskEls[panelSubtaskEls.length - 1] ??
      mainParentTaskEl ??
      this.addSubTaskBtn()?.nativeElement;
    const target =
      direction === 'next' && mainParentTaskEl
        ? (findNextTaskAfterSubtree(mainParentTaskEl) ?? fallbackTarget)
        : fallbackTarget;

    window.setTimeout(() => target?.focus());
  }

  collapseParent(): void {
    if (!this.isDialogMode()) {
      this.taskService.setSelectedId(null);
      // NOTE: we delay for a frame to avoid problems with the global task keyboard shortcut handler
      window.setTimeout(() => {
        this.taskService.focusTaskIfPossible(this.task().id);
      });
    }
  }

  async openParent(): Promise<void> {
    await this.taskService.setSelectedIdToParentAndSwitchContextIfNecessary(
      this.task(),
      this.displayParentId(),
    );
  }

  editCompleted(): void {
    const dialogRef = this._matDialog.open(DialogSelectDateTimeComponent, {
      data: {
        dateTime: this.task().doneOn,
      },
    });

    dialogRef.afterClosed().subscribe((doneOn) => {
      if (typeof doneOn === 'number') {
        // A won't-do task is one whose `wontDoOn` matches its `doneOn`, so a
        // new date moves both; moving `doneOn` alone would complete it.
        const task = this.task();
        this.taskService.update(task.id, {
          doneOn,
          ...(isWontDoTask(task) && { wontDoOn: doneOn }),
        });
      }
    });
  }

  editCreated(): void {
    const dialogRef = this._matDialog.open(DialogSelectDateTimeComponent, {
      data: {
        dateTime: this.task().created,
      },
    });

    dialogRef.afterClosed().subscribe((created) => {
      if (typeof created === 'number') {
        this.taskService.update(this.task().id, { created });
      }
    });
  }

  onItemKeyPress(ev: KeyboardEvent): void {
    // Modified arrows are task shortcuts (e.g. Ctrl+Alt+ArrowDown on a sub-task).
    if (hasModifierKey(ev)) {
      return;
    }
    const itemEls = this.itemEls();
    if (!itemEls) {
      throw new Error();
    }

    // Start from the item the key was pressed on: rows come and go (the tag
    // chip becomes a row), so the stored index can point at another item.
    const keyItemIndex = itemEls.findIndex((item) =>
      item.elementRef.nativeElement.contains(ev.target as Node),
    );
    const currentIndex =
      keyItemIndex === -1 ? this.panelState.selectedItemIndex() : keyItemIndex;
    if (ev.key === 'ArrowUp' && currentIndex > 0) {
      this.panelState.selectedItemIndex.set(currentIndex - 1);
      itemEls[currentIndex - 1].focusEl();
    } else if (ev.key === 'ArrowDown' && itemEls.length > currentIndex + 1) {
      this.panelState.selectedItemIndex.set(currentIndex + 1);
      itemEls[currentIndex + 1].focusEl();
    }
  }

  focusItem(cmpInstance: TaskDetailItemComponent, timeoutDuration: number = 150): void {
    this._scheduleTaskGuardedFocus(timeoutDuration, () => {
      const itemEls = this.itemEls();
      if (!itemEls) {
        throw new Error();
      }

      const i = itemEls.findIndex((el) => el === cmpInstance);
      if (i === -1) {
        this.focusItem(cmpInstance);
      } else {
        this.panelState.selectedItemIndex.set(i);
        cmpInstance.elementRef.nativeElement.focus();
      }
    });
  }

  /**
   * Schedules a deferred focus action, but only runs it if the panel still
   * shows the same task when the timer fires. A focus scheduled for one task
   * (e.g. the auto-focus on panel open) must not steal focus once the user has
   * navigated the list to a different task (#6578). Capturing the id at
   * schedule time — not at fire time — is what makes a late timer a no-op.
   */
  /**
   * Whether the open draft input holds focus or is still about to receive it
   * (its input element is not rendered yet — the #8617 race). A draft the user
   * deliberately left with text in it stays open but does *not* own focus, so
   * it must not suppress the panel's deferred focus for the rest of the
   * task's session. See _scheduleTaskGuardedFocus.
   */
  private _isDraftOwningFocus(): boolean {
    const inputEl = this.addSubtaskInput()?.inputEl()?.nativeElement;
    return !inputEl || document.activeElement === inputEl;
  }

  private _scheduleTaskGuardedFocus(delayMs: number, focusFn: () => void): void {
    window.clearTimeout(this._focusTimeout);
    const scheduledForTaskId = this.task().id;
    this._focusTimeout = window.setTimeout(() => {
      // Never steal focus from an inline "add subtask" draft that owns focus.
      // The panel's on-open auto-focus runs behind delay(50) + 150ms timers;
      // under load those can fire *after* the user already opened the draft.
      // Focusing a panel item then blurs the draft input — leaving "Add
      // subtask" silently broken (#8617/#8630).
      if (this.isAddSubtaskInputVisible() && this._isDraftOwningFocus()) {
        return;
      }
      // Nor from any other text field the user moved into while this timer was
      // pending. Escape in the notes editor blurs it and schedules this focus
      // 150ms out; clicking straight back into the notes inside that window
      // would otherwise have the caret yanked out again. The panel's own
      // on-open auto-focus is the second way in: click into the notes before
      // its delay(50) + 150ms timers fire and the keystrokes that follow land
      // on a plain <task-detail-item>, where the global handler reads them as
      // task shortcuts — a typed note scheduled the task instead (#9910).
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement && isInputElement(activeEl)) {
        return;
      }
      // Nor from a sub-task row the user focused in this panel meanwhile: the
      // next task shortcut (move, done, …) would otherwise find no focused task.
      if (
        activeEl?.closest('task') &&
        this._elementRef.nativeElement.contains(activeEl)
      ) {
        return;
      }
      if (this.task().id === scheduledForTaskId) {
        focusFn();
      }
    }, delayMs);
  }

  updateTaskTitleIfChanged(isChanged: boolean, newTitle: string): void {
    if (isChanged) {
      this.taskService.update(this.task().id, { title: newTitle });
    }
  }

  private _focusFirst(): void {
    this._scheduleTaskGuardedFocus(150, () => {
      const itemEls = this.itemEls();
      if (!itemEls) {
        throw new Error('No items found');
      }
      if (itemEls.length && itemEls[0]) {
        this.focusItem(itemEls[0], 0);
      }
    });
  }
}
