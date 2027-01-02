import { TaskContextMenuInnerComponent } from './task-context-menu-inner.component';
import { ComponentFixture, TestBed, fakeAsync, flush, tick } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { TaskPromotionService } from '../../task-promotion.service';
import { TaskService } from '../../task.service';
import { TaskArchiveOrchestratorService } from '../../task-archive-orchestrator.service';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { TaskRepeatCfgService } from '../../../task-repeat-cfg/task-repeat-cfg.service';
import { MatDialog } from '@angular/material/dialog';
import { IssueService } from '../../../issue/issue.service';
import { SnackService } from '../../../../core/snack/snack.service';
import { ProjectService } from '../../../project/project.service';
import { GlobalConfigService } from '../../../config/global-config.service';
import { TagService } from '../../../tag/tag.service';
import { provideTranslateService } from '@ngx-translate/core';
import { WorkContextService } from '../../../work-context/work-context.service';
import { TaskFocusService } from '../../task-focus.service';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { DateAdapter } from '@angular/material/core';
import { of, throwError } from 'rxjs';
import { selectTaskByIdWithSubTaskData } from '../../store/task.selectors';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { DateService } from '../../../../core/date/date.service';
import { getDbDateStr } from '../../../../util/get-db-date-str';
import { combineDateAndTime } from '../../../../util/combine-date-and-time';
import { DateTimeFormatService } from '../../../../core/date-time-format/date-time-format.service';
import { TaskSchedulingService } from '../../task-scheduling.service';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { AddSubtaskInputService } from '../../add-subtask-input/add-subtask-input.service';
import { Project } from '../../../project/project.model';
import { Tag } from '../../../tag/tag.model';
import {
  DEFAULT_TASK,
  Task,
  TaskReminderOptionId,
  TaskWithSubTasks,
} from '../../task.model';
import { DialogScheduleTaskComponent } from '../../../planner/dialog-schedule-task/dialog-schedule-task.component';
import { By } from '@angular/platform-browser';
import { MatMenu } from '@angular/material/menu';
import { TaskDuplicateService } from '../../task-duplicate.service';
import { TaskMultiSelectService } from '../../task-multi-select.service';
import { FocusModeService } from '../../../focus-mode/focus-mode.service';
import { showFocusOverlay } from '../../../focus-mode/store/focus-mode.actions';
import { T } from '../../../../t.const';
import { ESTIMATE_OPTIONS } from '../../add-task-bar/add-task-bar.const';
import { PluginTaskContextMenuRegistryService } from '../../../../plugins/plugin-task-context-menu-registry.service';
import { IssueSyncStateService } from '../../../issue/two-way-sync/issue-sync-state.service';
import { PlainspaceHandoffService } from '../../../issue/providers/plainspace/plainspace-handoff.service';
import { NestedTaskService } from '../../nested-task.service';
import { provideEmptyNestedTaskService } from '../../nested-task.test-helper';

const projectInTreeOrder = (id: string, title: string): Project =>
  ({
    id,
    title,
    taskIds: [],
    backlogTaskIds: [],
    noteIds: [],
  }) as unknown as Project;

const tagInTreeOrder = (id: string, title: string): Tag =>
  ({
    id,
    title,
    taskIds: [],
    theme: { primary: '#999999' },
  }) as unknown as Tag;

/** A quick-access option's caption, which is also its accessible name. */
const caption = (btn: Element): string | undefined =>
  btn.querySelector('.quick-option-caption')?.textContent?.trim();
const ONE_HOUR_MS = 60 * 60 * 1000;

describe('TaskContextMenuInnerComponent', () => {
  let component: TaskContextMenuInnerComponent;
  let fixture: ComponentFixture<TaskContextMenuInnerComponent>;
  let taskService: jasmine.SpyObj<TaskService>;
  let taskArchiveOrchestrator: jasmine.SpyObj<TaskArchiveOrchestratorService>;
  let taskDuplicateService: jasmine.SpyObj<TaskDuplicateService>;
  let addSubtaskInputService: jasmine.SpyObj<AddSubtaskInputService>;
  let store: MockStore;
  let focusModeService: jasmine.SpyObj<FocusModeService>;
  let isTaskContextMenuOpen: ReturnType<typeof signal<boolean>>;
  let closeActiveTaskContextMenu: ReturnType<typeof signal<(() => void) | null>>;

  beforeEach(async () => {
    taskService = jasmine.createSpyObj('TaskService', [
      'currentTaskId',
      'selectedTaskId',
      'setSelectedId',
      'moveToProject',
      'remove',
      'getTasksWithSubTasksByRepeatCfgId$',
      'update',
      'setCurrentId',
      'moveToTop',
      'moveToBottom',
      'updateTags',
    ]);
    taskArchiveOrchestrator = jasmine.createSpyObj('TaskArchiveOrchestratorService', [
      'getArchiveTasksForRepeatCfgId',
    ]);
    taskService.currentTaskId.and.returnValue('some-id');
    focusModeService = jasmine.createSpyObj<FocusModeService>('FocusModeService', [
      'tryStartSessionForTask',
    ]);
    taskDuplicateService = jasmine.createSpyObj<TaskDuplicateService>(
      'TaskDuplicateService',
      ['duplicate'],
    );
    addSubtaskInputService = jasmine.createSpyObj<AddSubtaskInputService>(
      'AddSubtaskInputService',
      ['requestOpen'],
    );
    isTaskContextMenuOpen = signal(false);
    closeActiveTaskContextMenu = signal<(() => void) | null>(null);

    await TestBed.configureTestingModule({
      imports: [TaskContextMenuInnerComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        provideMockStore(),
        provideEmptyNestedTaskService(),
        { provide: TaskService, useValue: taskService },
        {
          provide: TaskPromotionService,
          useValue: jasmine.createSpyObj('TaskPromotionService', ['convertToMainTask']),
        },
        { provide: TaskArchiveOrchestratorService, useValue: taskArchiveOrchestrator },
        { provide: TaskDuplicateService, useValue: taskDuplicateService },
        { provide: AddSubtaskInputService, useValue: addSubtaskInputService },
        { provide: FocusModeService, useValue: focusModeService },
        {
          provide: TaskRepeatCfgService,
          useValue: {
            getTaskRepeatCfgById$: () => of(null),
            getTaskRepeatCfgByIdAllowUndefined$: () => of(undefined),
          },
        },
        { provide: MatDialog, useValue: { open: () => ({ afterClosed: () => of() }) } },
        {
          provide: IssueService,
          useValue: { issueLink: () => Promise.resolve('') },
        },
        { provide: SnackService, useValue: {} },
        {
          provide: ProjectService,
          useValue: {
            getProjectsWithoutIdInTreeOrder$: () =>
              of([
                projectInTreeOrder('project-b', 'Project B'),
                projectInTreeOrder('project-a', 'Project A'),
              ]),
            getByIdOnce$: () => of({}),
            moveTaskToTodayList: () => {},
            moveTaskToBacklog: () => {},
          },
        },
        {
          provide: GlobalConfigService,
          useValue: {
            appFeatures: () => ({}),
            cfg: () => ({ reminder: {}, tasks: {} }),
          },
        },
        {
          provide: TagService,
          useValue: {
            tagsNoMyDayAndNoListInTreeOrder: signal([
              tagInTreeOrder('tag-b', 'Tag B'),
              tagInTreeOrder('tag-a', 'Tag A'),
            ]),
          },
        },
        { provide: WorkContextService, useValue: { activeWorkContext$: of({}) } },
        {
          provide: TaskFocusService,
          useValue: {
            focusedTaskId: { set: () => {} },
            isTaskContextMenuOpen,
            closeActiveTaskContextMenu,
          },
        },
        { provide: LocaleDatePipe, useValue: {} },
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: () => 'en-US',
            textLocale: () => 'en-US',
            monthDayLocale: () => 'en-US',
          },
        },
        {
          provide: DateAdapter,
          useValue: {
            getFirstDayOfWeek: () => 1,
            getDayOfWeek: (d: Date) => d.getDay(),
            getDayOfWeekNames: () => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TaskContextMenuInnerComponent);
    component = fixture.componentInstance;
    component.task = {
      ...DEFAULT_TASK,
      id: 'task-default',
      title: 'Default Task',
      projectId: 'project-current',
    } as Task;
    store = TestBed.inject(MockStore);
  });

  afterEach(() => {
    selectTaskByIdWithSubTaskData.release();
    store.resetSelectors();
  });

  describe('touch selection entry point', () => {
    for (const [name, selectable, inDetails, expected] of [
      ['planner card', true, false, true],
      ['opted-out card', false, false, false],
      ['detail panel card', true, true, false],
    ] as const) {
      it(`recognizes ${name}`, fakeAsync(() => {
        const container = document.createElement(inDetails ? 'task-detail-panel' : 'div');
        const card = document.createElement('planner-task');
        if (selectable) card.setAttribute('data-task-selectable', 'true');
        container.appendChild(card);
        card.appendChild(fixture.nativeElement);
        component.ngAfterViewInit();
        expect(component.isInTaskRow).toBe(expected);
        flush();
      }));
    }
  });

  describe('goToFocusMode()', () => {
    it('leaves starting to the focus mode service when it can start right away', () => {
      focusModeService.tryStartSessionForTask.and.returnValue(true);
      const dispatchSpy = spyOn(store, 'dispatch');
      component.goToFocusMode();
      expect(focusModeService.tryStartSessionForTask).toHaveBeenCalledWith(
        component.task,
      );
      expect(taskService.setCurrentId).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('tracks the task and opens the overlay when it cannot start right away', () => {
      focusModeService.tryStartSessionForTask.and.returnValue(false);
      const dispatchSpy = spyOn(store, 'dispatch');
      component.goToFocusMode();
      expect(taskService.setCurrentId).toHaveBeenCalledWith('task-default');
      expect(dispatchSpy).toHaveBeenCalledWith(showFocusOverlay());
    });
  });

  describe('enterSelectionMode()', () => {
    it('enters touch selection mode with the task selected', () => {
      const multiSelect = TestBed.inject(TaskMultiSelectService);
      taskService.selectedTaskId.and.returnValue(null);
      component.enterSelectionMode();
      expect(multiSelect.isTouchSelectionMode()).toBeTrue();
      expect(multiSelect.has('task-default')).toBeTrue();
      expect(taskService.setSelectedId).not.toHaveBeenCalled();
      multiSelect.clear();
    });

    it('closes an open detail panel first', () => {
      const multiSelect = TestBed.inject(TaskMultiSelectService);
      taskService.selectedTaskId.and.returnValue('other-task');
      component.enterSelectionMode();
      expect(taskService.setSelectedId).toHaveBeenCalledWith(null);
      multiSelect.clear();
    });
  });

  describe('tree ordered dropdown data', () => {
    it('should expose move projects in the order provided by ProjectService', (done) => {
      component.taskSet = {
        ...DEFAULT_TASK,
        id: 'task-1',
        title: 'Task 1',
        projectId: 'project-current',
        tagIds: [],
        subTaskIds: [],
      } as unknown as Task;

      component.moveToProjectList$.subscribe((projects) => {
        expect(projects.map((project) => project.id)).toEqual(['project-b', 'project-a']);
        done();
      });
    });

    it('should expose toggle tags in the order provided by TagService', () => {
      expect(component.toggleTagList().map((tag) => tag.id)).toEqual(['tag-b', 'tag-a']);
    });
  });

  describe('plugin task context menu entries', () => {
    let registry: PluginTaskContextMenuRegistryService;

    beforeEach(() => {
      registry = TestBed.inject(PluginTaskContextMenuRegistryService);
      registry.unregisterPlugin('plugin-a');
    });

    it('does not invoke plugin callbacks while rendering the menu', () => {
      const onClick = jasmine.createSpy('onClick');
      registry.register('plugin-a', {
        id: 'action',
        label: 'Run action',
        onClick,
      });

      component.taskSet = {
        ...DEFAULT_TASK,
        id: 'task-1',
      } as Task;
      fixture.detectChanges();

      expect(component.pluginTaskContextMenuEntries()).toHaveSize(1);
      expect(onClick).not.toHaveBeenCalled();
    });

    it('passes only the exact task id when the plugin action is selected', async () => {
      const onClick = jasmine.createSpy('onClick');
      registry.register('plugin-a', {
        id: 'action',
        label: 'Run action',
        onClick,
      });
      component.taskSet = {
        ...DEFAULT_TASK,
        id: 'task-1',
      } as Task;

      await component.runPluginTaskContextMenuEntry(
        component.pluginTaskContextMenuEntries()[0],
      );

      expect(onClick).toHaveBeenCalledOnceWith({ taskId: 'task-1' });
    });

    it('lists plugin entries under More and runs the selected entry on click', fakeAsync(() => {
      const onClick = jasmine.createSpy('onClick');
      registry.register('plugin-a', {
        id: 'action',
        label: 'Run action',
        onClick,
      });
      component.taskSet = {
        ...DEFAULT_TASK,
        id: 'task-1',
      } as Task;
      fixture.detectChanges();

      const findMenuItem = (text: string): HTMLElement | undefined =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            '.cdk-overlay-container [mat-menu-item]',
          ),
        ).find((el) => el.textContent?.includes(text));

      component.contextMenuTrigger()?.openMenu();
      fixture.detectChanges();
      tick();
      const submenuTrigger = findMenuItem(T.F.TASK.CMP.MORE);
      expect(submenuTrigger).toBeDefined();

      submenuTrigger!.click();
      fixture.detectChanges();
      tick();
      const entryButton = findMenuItem('Run action');
      expect(entryButton).toBeDefined();

      entryButton!.click();
      flush();

      expect(onClick).toHaveBeenCalledOnceWith({ taskId: 'task-1' });
      component.contextMenuTrigger()?.closeMenu();
      flush();
    }));

    it('uses SUBTASK filtering for tasks with a parent', () => {
      registry.register('plugin-a', {
        id: 'subtask-action',
        label: 'Subtask action',
        showFor: ['SUBTASK'],
        onClick: () => undefined,
      });

      component.taskSet = {
        ...DEFAULT_TASK,
        id: 'subtask-1',
        parentId: 'task-1',
      } as Task;

      expect(
        component.pluginTaskContextMenuEntries().map((entry) => entry.entryId),
      ).toEqual(['subtask-action']);
    });
  });

  // One order on touch and desktop, frequent actions first and the destructive
  // ones last, so Delete stays above the fold of a phone-sized menu.
  describe('menu layout', () => {
    const ITEM_KEYS = [
      T.F.TASK.CMP.FOCUS_SESSION,
      T.F.TASK.CMP.ADD_SUB_TASK,
      T.F.TASK.CMP.ESTIMATE,
      T.F.TASK.CMP.TOGGLE_TAGS,
      T.F.TASK.CMP.MOVE_TO_OTHER_PROJECT,
      T.F.TASK.CMP.OPEN_ISSUE,
      T.F.TASK.CMP.MORE,
      T.F.TASK.CMP.DUPLICATE,
      T.F.TASK.CMP.UPDATE_ISSUE_DATA,
      T.F.TASK.CMP.MARK_WONT_DO,
      T.F.TASK.CMP.DELETE,
      T.F.TASK.CMP.MOVE_TO_TOP,
      T.F.TASK.CMP.MOVE_TO_BOTTOM,
    ];
    const overlayItems = (): HTMLElement[] =>
      Array.from(
        document.querySelectorAll<HTMLElement>('.cdk-overlay-container [mat-menu-item]'),
      );
    const itemKeys = (items: HTMLElement[]): string[] =>
      items
        .map((el) => ITEM_KEYS.find((key) => el.textContent?.includes(key)))
        .filter((key): key is string => !!key);
    const openMenu = (
      taskOverrides: Partial<Task> = {},
      isAdvancedControls = true,
    ): void => {
      Object.assign(TestBed.inject(GlobalConfigService), {
        appFeatures: () => ({ isFocusModeEnabled: true, isTimeTrackingEnabled: true }),
      });
      fixture.componentRef.setInput('isAdvancedControls', isAdvancedControls);
      component.taskSet = {
        ...DEFAULT_TASK,
        id: 'task-1',
        projectId: 'project-current',
        ...taskOverrides,
      } as Task;
      fixture.detectChanges();
      component.contextMenuTrigger()?.openMenu();
      fixture.detectChanges();
      tick();
    };
    const closeMenus = (): void => {
      component.contextMenuTrigger()?.closeMenu();
      flush();
    };

    it('lists the actions in the agreed order', fakeAsync(() => {
      openMenu();

      expect(itemKeys(overlayItems())).toEqual([
        // the tag row's "all tags" item, among the quick rows at the top
        T.F.TASK.CMP.TOGGLE_TAGS,
        T.F.TASK.CMP.FOCUS_SESSION,
        T.F.TASK.CMP.ADD_SUB_TASK,
        T.F.TASK.CMP.ESTIMATE,
        T.F.TASK.CMP.MOVE_TO_OTHER_PROJECT,
        T.F.TASK.CMP.MORE,
        T.F.TASK.CMP.MARK_WONT_DO,
        T.F.TASK.CMP.DELETE,
      ]);
      closeMenus();
    }));

    // Groups are conditional, so an empty group leaves dividers next to each
    // other; the .mat-menu-grouped styles must hide all but one of them.
    const isShown = (el: Element): boolean => getComputedStyle(el).display !== 'none';
    const shownSibling = (
      el: Element,
      dir: 'previousElementSibling' | 'nextElementSibling',
    ): Element | null => {
      let sib = el[dir];
      while (sib && !isShown(sib)) {
        sib = sib[dir];
      }
      return sib;
    };
    // direct children only: submenus have their own dividers
    const shownDividers = (): Element[] =>
      Array.from(
        document.querySelectorAll(
          '.cdk-overlay-container .mat-menu-grouped .mat-mdc-menu-content > .mat-divider',
        ),
      ).filter(isShown);
    const expectDividersBetweenItems = (): void => {
      const dividers = shownDividers();
      expect(dividers.length).toBeGreaterThan(0);
      dividers.forEach((divider) => {
        // Lines also separate the quick rows, the last of which is the tag line.
        const prev = shownSibling(divider, 'previousElementSibling');
        expect(
          !!prev?.hasAttribute('mat-menu-item') ||
            !!prev?.classList.contains('quick-access') ||
            !!prev?.classList.contains('tag-line'),
        ).toBeTrue();
        expect(
          shownSibling(divider, 'nextElementSibling')?.hasAttribute('mat-menu-item'),
        ).toBeTrue();
      });
    };
    const shownItemBefore = (key: string): Element | null => {
      const item = overlayItems().find((el) => el.textContent?.includes(key));
      return item ? shownSibling(item, 'previousElementSibling') : null;
    };

    it('shows one divider between groups when a group is empty', fakeAsync(() => {
      openMenu();

      // two between the three quick rows, one after them and two between the groups
      expect(shownDividers().length).toBe(5);
      expectDividersBetweenItems();
      expect(shownItemBefore(T.F.TASK.CMP.MARK_WONT_DO)?.classList).toContain(
        'mat-divider',
      );
      closeMenus();
    }));

    it('keeps the issue actions in the list', fakeAsync(() => {
      openMenu({ issueId: 'issue-1', issueType: 'GITHUB' } as Partial<Task>);

      expect(itemKeys(overlayItems())).toEqual([
        T.F.TASK.CMP.TOGGLE_TAGS,
        T.F.TASK.CMP.FOCUS_SESSION,
        T.F.TASK.CMP.ADD_SUB_TASK,
        T.F.TASK.CMP.ESTIMATE,
        T.F.TASK.CMP.MOVE_TO_OTHER_PROJECT,
        T.F.TASK.CMP.OPEN_ISSUE,
        T.F.TASK.CMP.UPDATE_ISSUE_DATA,
        T.F.TASK.CMP.MORE,
        T.F.TASK.CMP.MARK_WONT_DO,
        T.F.TASK.CMP.DELETE,
      ]);
      expect(shownDividers().length).toBe(5);
      expectDividersBetweenItems();
      closeMenus();
    }));

    // The planner and the calendar open the menu without advanced controls:
    // there it is the only place to start or stop tracking a task.
    for (const [name, currentId, expectedKey] of [
      [
        'offers Track time for a task not being tracked',
        'other-id',
        T.F.TASK.CMP.TRACK_TIME,
      ],
      ['offers Pause for the task being tracked', 'task-1', T.F.TASK.CMP.TRACK_TIME_STOP],
    ] as const) {
      it(`${name} in the planner and calendar`, fakeAsync(() => {
        taskService.currentTaskId.and.returnValue(currentId);
        openMenu({}, false);

        // TRACK_TIME is a prefix of TRACK_TIME_STOP, so test the longer key first
        const trackingKeys = overlayItems()
          .map((el) => el.textContent ?? '')
          .filter((text) => text.includes(T.F.TASK.CMP.TRACK_TIME))
          .map((text) =>
            text.includes(T.F.TASK.CMP.TRACK_TIME_STOP)
              ? T.F.TASK.CMP.TRACK_TIME_STOP
              : T.F.TASK.CMP.TRACK_TIME,
          );
        expect(trackingKeys).toEqual([expectedKey]);
        closeMenus();
      }));
    }

    it('leaves out what the detail panel already has when opened from it', fakeAsync(() => {
      fixture.detectChanges();
      component.isInDetailPanel = true;
      openMenu();

      const keys = itemKeys(overlayItems());
      expect(keys).not.toContain(T.F.TASK.CMP.ADD_SUB_TASK);
      expect(keys).not.toContain(T.F.TASK.CMP.ESTIMATE);
      expect(keys).not.toContain(T.F.TASK.CMP.TOGGLE_TAGS);
      expect(keys).toContain(T.F.TASK.CMP.MOVE_TO_OTHER_PROJECT);
      expect(document.querySelector('.cdk-overlay-container .tag-line')).toBeNull();
      closeMenus();
    }));

    it('offers no subtask where a link cycle makes nesting impossible', fakeAsync(() => {
      spyOn(TestBed.inject(NestedTaskService), 'canAddUnder').and.returnValue(false);
      openMenu({ parentId: 'parent-1' });

      expect(itemKeys(overlayItems())).not.toContain(T.F.TASK.CMP.ADD_SUB_TASK);
      closeMenus();
    }));

    it('offers nesting by what is listed above the row it was opened from', fakeAsync(() => {
      const canIndent = spyOn(
        TestBed.inject(NestedTaskService),
        'canIndent',
      ).and.returnValue(true);
      openMenu({ parentId: 'parent-1' });

      expect(canIndent).toHaveBeenCalledOnceWith('task-1', fixture.nativeElement);
      expect(overlayItems().map((el) => el.textContent)).toContain(
        jasmine.stringContaining(T.F.TASK.CMP.INDENT),
      );
      closeMenus();
    }));

    it('captions every date option under its icon', fakeAsync(() => {
      openMenu();

      const rows = Array.from(
        document.querySelectorAll(
          '.cdk-overlay-container .quick-access:not(.quick-time-access)',
        ),
      );
      expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
        T.F.TASK.D_SCHEDULE_TASK.QA_LABEL_PICK_DATE,
        T.F.TASK.CMP.PRIORITY,
      ]);
      // The first quick-access row holds the dates; the priority row follows.
      const dateBtns = Array.from(rows[0].querySelectorAll('button'));
      expect(dateBtns.map(caption)).toEqual([
        T.G.TODAY,
        T.G.TOMORROW,
        T.G.NEXT_WEEK,
        T.F.TASK.D_SCHEDULE_TASK.QA_LABEL_PICK_DATE,
      ]);
      expect(
        dateBtns.map((btn) => btn.querySelector('mat-icon')?.textContent?.trim()),
      ).toEqual(['wb_sunny', 'wb_twilight', 'next_week', 'today']);
      // The caption is the name: no aria-label hides it from voice control.
      expect(dateBtns.filter((btn) => btn.hasAttribute('aria-label'))).toEqual([]);
      closeMenus();
    }));

    it('reveals time choices for a selected date and disables unavailable options', fakeAsync(() => {
      openMenu();

      component.activeQuickTimeDate.set(2);
      fixture.detectChanges();

      const timeRow = document.querySelector<HTMLElement>(
        '.cdk-overlay-container .quick-time-access',
      )!;
      const timeBtns = Array.from(timeRow.querySelectorAll('button'));
      expect(timeRow.hidden).toBeFalse();
      expect(timeBtns.map(caption)).toEqual([
        T.F.TASK.D_SCHEDULE_TASK.QA_TIME_PREVIOUS,
        T.F.TASK.D_SCHEDULE_TASK.QA_TIME_ONE_HOUR_BEFORE,
        T.F.TASK.D_SCHEDULE_TASK.QA_TIME_MORNING,
        T.F.TASK.D_SCHEDULE_TASK.QA_TIME_EVENING,
        T.F.TASK.D_SCHEDULE_TASK.QA_TIME_CUSTOM,
      ]);
      expect(timeBtns.map((btn) => btn.disabled)).toEqual([
        true,
        true,
        false,
        false,
        false,
      ]);
      closeMenus();
    }));

    it('opens the time choices from the keyboard and focuses the first available option', fakeAsync(() => {
      openMenu();

      const dateButton = document.querySelector<HTMLButtonElement>(
        '.cdk-overlay-container .quick-access:not(.quick-time-access) button:nth-of-type(2)',
      )!;
      dateButton.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      fixture.detectChanges();
      tick();

      const timeRow = document.querySelector<HTMLElement>(
        '.cdk-overlay-container .quick-time-access',
      )!;
      expect(component.activeQuickTimeDate()).toBe(2);
      expect(document.activeElement).toBe(timeRow.querySelectorAll('button')[2]);
      closeMenus();
    }));

    it('reuses the task time and reminder lead on the selected day', fakeAsync(() => {
      const previousDue = new Date(2030, 5, 21, 14, 30).getTime();
      const previousReminder = previousDue - ONE_HOUR_MS;
      openMenu({ dueWithTime: previousDue, remindAt: previousReminder });
      const scheduleTask = spyOn(TestBed.inject(TaskSchedulingService), 'scheduleTask');
      component.activeQuickTimeDate.set(2);

      const selectedDay = TestBed.inject(DateService).getLogicalTodayDate();
      selectedDay.setDate(selectedDay.getDate() + 1);
      const expectedDue = combineDateAndTime(
        selectedDay,
        new Date(previousDue),
        TestBed.inject(DateService).getStartOfNextDayDiffMs(),
      );
      component.quickTimeOptionClick('previous');

      expect(scheduleTask).toHaveBeenCalledOnceWith(
        component.task,
        expectedDue.getTime(),
        TaskReminderOptionId.h1,
        false,
      );
      expect(component.activeQuickTimeDate()).toBeNull();
      closeMenus();
    }));

    for (const [option, hour] of [
      ['morning', 9],
      ['evening', 18],
    ] as const) {
      it(`schedules ${option} on the selected day`, fakeAsync(() => {
        openMenu();
        const scheduleTask = spyOn(TestBed.inject(TaskSchedulingService), 'scheduleTask');
        component.activeQuickTimeDate.set(2);

        const selectedDay = TestBed.inject(DateService).getLogicalTodayDate();
        selectedDay.setDate(selectedDay.getDate() + 1);
        const time = new Date(selectedDay);
        time.setHours(hour, 0, 0, 0);
        const expectedDue = combineDateAndTime(
          selectedDay,
          time,
          TestBed.inject(DateService).getStartOfNextDayDiffMs(),
        );
        component.quickTimeOptionClick(option);

        expect(scheduleTask).toHaveBeenCalledOnceWith(
          component.task,
          expectedDue.getTime(),
          jasmine.anything(),
          false,
        );
        closeMenus();
      }));
    }

    it('sets a one-hour reminder while reusing the task time on the selected day', fakeAsync(() => {
      const previousDue = new Date(2030, 5, 21, 14, 30).getTime();
      openMenu({ dueWithTime: previousDue });
      const scheduleTask = spyOn(TestBed.inject(TaskSchedulingService), 'scheduleTask');
      component.activeQuickTimeDate.set(2);
      const selectedDay = TestBed.inject(DateService).getLogicalTodayDate();
      selectedDay.setDate(selectedDay.getDate() + 1);
      const expectedDue = combineDateAndTime(
        selectedDay,
        new Date(previousDue),
        TestBed.inject(DateService).getStartOfNextDayDiffMs(),
      );
      component.quickTimeOptionClick('oneHourBefore');

      expect(scheduleTask).toHaveBeenCalledOnceWith(
        component.task,
        expectedDue.getTime(),
        TaskReminderOptionId.h1,
        false,
      );
      closeMenus();
    }));

    it('opens the scheduler with the chosen day for a custom time', fakeAsync(() => {
      openMenu();
      const dialogOpen = spyOn(TestBed.inject(MatDialog), 'open').and.callThrough();
      component.activeQuickTimeDate.set(2);
      const selectedDay = TestBed.inject(DateService).getLogicalTodayDate();
      selectedDay.setDate(selectedDay.getDate() + 1);

      component.quickTimeOptionClick('custom');

      expect(dialogOpen).toHaveBeenCalledWith(
        DialogScheduleTaskComponent,
        jasmine.objectContaining({
          data: { task: component.task, targetDay: getDbDateStr(selectedDay) },
        }),
      );
      closeMenus();
    }));

    describe('date shortcuts', () => {
      const dateBtns = (): HTMLButtonElement[] =>
        Array.from(
          document
            .querySelector('.cdk-overlay-container .quick-access')!
            .querySelectorAll('button'),
        );
      const dayStr = (offset: number): string => {
        const d = TestBed.inject(DateService).getLogicalTodayDate();
        d.setDate(d.getDate() + offset);
        return getDbDateStr(d);
      };

      it("presses the shortcut for the task's due day", fakeAsync(() => {
        openMenu({ dueDay: dayStr(1) });

        expect(dateBtns().map((btn) => btn.getAttribute('aria-pressed'))).toEqual([
          'false',
          'true',
          'false',
          // opens the dialog and unschedules: actions, never toggles
          null,
          null,
        ]);
        expect(dateBtns().slice(3).map(caption)).toEqual([
          T.F.TASK.D_SCHEDULE_TASK.QA_LABEL_PICK_DATE,
          T.G.CLEAR,
        ]);
        closeMenus();
      }));

      it('offers no unschedule button for a task without a date', fakeAsync(() => {
        openMenu();

        expect(dateBtns().map(caption)).not.toContain(T.G.CLEAR);
        closeMenus();
      }));

      it('presses Today for a task with a time today', fakeAsync(() => {
        const noon = TestBed.inject(DateService).getLogicalTodayDate();
        noon.setHours(12, 0, 0, 0);
        openMenu({ dueWithTime: noon.getTime() });

        expect(dateBtns()[0].getAttribute('aria-pressed')).toBe('true');
        closeMenus();
      }));

      it('presses none for another day', fakeAsync(() => {
        openMenu({ dueDay: dayStr(-3) });

        expect(
          dateBtns().filter((b) => b.getAttribute('aria-pressed') === 'true'),
        ).toEqual([]);
        closeMenus();
      }));

      it('unschedules an overdue task, which no shortcut presses', fakeAsync(() => {
        const dispatch = spyOn(store, 'dispatch');
        openMenu({ dueDay: dayStr(-3) });

        const unscheduleBtn = dateBtns().at(-1)!;
        expect(caption(unscheduleBtn)).toBe(T.G.CLEAR);
        unscheduleBtn.click();
        flush();
        expect(dispatch).toHaveBeenCalledWith(
          TaskSharedActions.unscheduleTask({ id: 'task-1' }),
        );
      }));

      it('keeps the date when its pressed shortcut is clicked, as Enter on entry does', fakeAsync(() => {
        const dispatch = spyOn(store, 'dispatch');
        const snackOpen = jasmine.createSpy('open');
        Object.assign(TestBed.inject(SnackService), { open: snackOpen });
        openMenu({ dueDay: dayStr(0) });

        dateBtns()[0].click();
        flush();
        expect(dispatch).not.toHaveBeenCalledWith(
          TaskSharedActions.unscheduleTask({ id: 'task-1' }),
        );
        expect(snackOpen).toHaveBeenCalledWith(
          jasmine.objectContaining({ msg: T.F.PLANNER.S.TASK_ALREADY_PLANNED }),
        );
      }));
    });

    it('enters the date row on Today from its zero-height anchor item', fakeAsync(() => {
      openMenu();

      const dateRow = document.querySelector('.cdk-overlay-container .quick-access');
      (dateRow!.previousElementSibling as HTMLElement).focus();
      expect(document.activeElement).toBe(dateRow!.querySelector('button'));
      closeMenus();
    }));

    it("offers the task's own tags first as chips that toggle in an open menu", fakeAsync(() => {
      openMenu({ tagIds: ['tag-a'] });

      // the toggles; an "add tag" chip follows when every tag is one
      const chips = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '.cdk-overlay-container .tag-chips button[aria-pressed]',
        ),
      );
      expect(chips.map((chip) => chip.textContent?.trim())).toEqual(['Tag A', 'Tag B']);
      expect(chips.map((chip) => chip.getAttribute('aria-pressed'))).toEqual([
        'true',
        'false',
      ]);

      chips[1].click();
      fixture.detectChanges();
      tick();
      expect(taskService.updateTags).toHaveBeenCalledWith(component.task, [
        'tag-a',
        'tag-b',
      ]);
      expect(component.contextMenuTrigger()?.menuOpen).toBeTrue();
      closeMenus();
    }));

    it('keeps the menu open when a click lands between the options', fakeAsync(() => {
      openMenu({ tagIds: ['tag-a'] });

      document
        .querySelectorAll<HTMLElement>('.cdk-overlay-container .quick-access')
        .forEach((row) => row.click());
      fixture.detectChanges();
      tick();
      expect(component.contextMenuTrigger()?.menuOpen).toBeTrue();
      closeMenus();
    }));

    it('enters the tag chips from their anchor and moves along them with arrow keys', fakeAsync(() => {
      openMenu({ tagIds: ['tag-a'] });

      const tagLine = document.querySelector('.cdk-overlay-container .tag-line')!;
      const chips = Array.from(
        tagLine.querySelectorAll<HTMLButtonElement>('.tag-chips button'),
      );
      const press = (key: string): void => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true }),
        );
      };

      (tagLine.previousElementSibling as HTMLElement).focus();
      expect(document.activeElement).toBe(chips[0]);
      press('ArrowRight');
      expect(document.activeElement).toBe(chips[1]);
      press('ArrowLeft');
      expect(document.activeElement).toBe(chips[0]);
      closeMenus();
    }));

    it('hides a chip whose name does not fit and keeps arrow keys off it', fakeAsync(() => {
      (
        TestBed.inject(TagService).tagsNoMyDayAndNoListInTreeOrder as WritableSignal<
          Tag[]
        >
      ).set([
        tagInTreeOrder('tag-a', 'Tag A'),
        // wider than any menu, so it can never share the line with Tag A
        tagInTreeOrder('tag-long', 'Errands and appointments for the whole family'),
      ]);
      openMenu({ tagIds: ['tag-a'] });

      const tagLine = document.querySelector('.cdk-overlay-container .tag-line')!;
      const chips = Array.from(
        tagLine.querySelectorAll<HTMLButtonElement>('.tag-chips button[aria-pressed]'),
      );
      expect(chips.length).toBe(2);
      expect(chips[1].offsetTop).toBeGreaterThan(chips[0].offsetTop);

      (tagLine.previousElementSibling as HTMLElement).focus();
      expect(document.activeElement).toBe(chips[0]);
      chips[0].dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      expect(document.activeElement).toBe(chips[0]);
      closeMenus();
    }));

    it('offers to add a tag after the chips once every tag is one', fakeAsync(() => {
      openMenu({ tagIds: ['tag-a'] });

      const titles = Array.from(
        document.querySelectorAll('.cdk-overlay-container .tag-chips .tag-chip-title'),
      ).map((el) => el.textContent?.trim());
      expect(titles).toEqual(['Tag A', 'Tag B', T.F.TAG.TTL.ADD_NEW_TAG]);
      closeMenus();
    }));

    it('offers to add the first tag when there are no tags', fakeAsync(() => {
      const tagService = TestBed.inject(TagService);
      (tagService.tagsNoMyDayAndNoListInTreeOrder as WritableSignal<Tag[]>).set([]);
      const addTag = jasmine.createSpy('addTag').and.returnValue('tag-new');
      Object.assign(tagService, { addTag });
      spyOn(TestBed.inject(MatDialog), 'open').and.returnValue({
        afterClosed: () => of('Errands'),
      } as unknown as ReturnType<MatDialog['open']>);
      openMenu();

      const chips = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '.cdk-overlay-container .tag-chips button',
        ),
      );
      expect(
        chips.map((chip) => chip.querySelector('.tag-chip-title')?.textContent?.trim()),
      ).toEqual([T.F.TAG.TTL.ADD_NEW_TAG]);
      // the full list stays one step away, as with tags
      expect(
        document.querySelector('.cdk-overlay-container .tag-line .e2e-edit-tags-btn'),
      ).not.toBeNull();

      chips[0].click();
      fixture.detectChanges();
      flush();
      expect(addTag).toHaveBeenCalledWith({ title: 'Errands' });
      expect(taskService.updateTags).toHaveBeenCalledWith(component.task, ['tag-new']);
      expect(component.contextMenuTrigger()?.menuOpen).toBeFalse();
    }));

    it('moves to top and bottom from the More submenu', fakeAsync(() => {
      const openReorder = (): HTMLElement[] => {
        openMenu();
        const trigger = overlayItems().find((el) =>
          el.textContent?.includes(T.F.TASK.CMP.MORE),
        );
        expect(trigger).toBeDefined();
        trigger!.click();
        fixture.detectChanges();
        tick();
        return overlayItems();
      };

      openReorder()
        .find((el) => el.textContent?.includes(T.F.TASK.CMP.MOVE_TO_TOP))!
        .click();
      flush();
      expect(taskService.moveToTop).toHaveBeenCalledWith('task-1', undefined, false);

      openReorder()
        .find((el) => el.textContent?.includes(T.F.TASK.CMP.MOVE_TO_BOTTOM))!
        .click();
      flush();
      expect(taskService.moveToBottom).toHaveBeenCalledWith('task-1', undefined, false);
      closeMenus();
    }));

    it('offers the Plainspace handoff as one Assign to… entry', fakeAsync(() => {
      const handoff = TestBed.inject(PlainspaceHandoffService);
      spyOn(handoff, 'getMembers').and.resolveTo([{ id: 'm-1', displayName: 'Anna' }]);
      const handOffSpy = spyOn(handoff, 'handOff').and.resolveTo();
      openMenu({
        issueType: 'PLAINSPACE',
        issueId: 'item-1',
        issueProviderId: 'prov-1',
      } as Partial<Task>);

      const texts = (): string[] => overlayItems().map((el) => el.textContent ?? '');
      expect(
        texts().filter((t) => t.includes(T.PLAINSPACE.HANDOFF.ASSIGN_TO)).length,
      ).toBe(1);
      expect(texts().some((t) => t.includes(T.PLAINSPACE.HANDOFF.RELEASE))).toBeFalse();

      overlayItems()
        .find((el) => el.textContent?.includes(T.PLAINSPACE.HANDOFF.ASSIGN_TO))!
        .click();
      fixture.detectChanges();
      tick();
      fixture.detectChanges();

      // the members first, then giving the task back to the Space
      const assignKeys = texts()
        .map((t) =>
          t.includes('Anna')
            ? 'Anna'
            : t.includes(T.PLAINSPACE.HANDOFF.RELEASE)
              ? 'release'
              : '',
        )
        .filter(Boolean);
      expect(assignKeys).toEqual(['Anna', 'release']);

      overlayItems()
        .find((el) => el.textContent?.includes(T.PLAINSPACE.HANDOFF.RELEASE))!
        .click();
      flush();
      expect(handOffSpy).toHaveBeenCalledWith(component.task, null);
    }));

    it('keeps the estimate labels aligned around the checked one', fakeAsync(() => {
      const thirtyMin = 30 * 60 * 1000;
      openMenu({ timeEstimate: thirtyMin });
      overlayItems()
        .find((el) => el.textContent?.includes(T.F.TASK.CMP.ESTIMATE))!
        .click();
      fixture.detectChanges();
      tick();

      const options = overlayItems().filter((el) =>
        ESTIMATE_OPTIONS.some((option) => el.textContent?.includes(option.label)),
      );
      expect(options.length).toBe(ESTIMATE_OPTIONS.length);
      // every option has an icon slot; only the current estimate's is a check
      const icons = options.map((el) =>
        el.querySelector('mat-icon')?.textContent?.trim(),
      );
      expect(icons.filter((icon) => icon === undefined)).toEqual([]);
      expect(icons.filter((icon) => icon === 'check').length).toBe(1);
      expect(
        options.find(
          (el) => el.querySelector('mat-icon')?.textContent?.trim() === 'check',
        )?.textContent,
      ).toContain('30m');
      closeMenus();
    }));
  });

  describe('priority row', () => {
    const openRow = (priority: Task['priority']): HTMLButtonElement[] => {
      component.taskSet = { ...DEFAULT_TASK, id: 'task-1', priority } as Task;
      fixture.detectChanges();
      component.contextMenuTrigger()?.openMenu();
      fixture.detectChanges();
      tick();
      const row = document.querySelector(
        `.cdk-overlay-container .quick-access[aria-label="${T.F.TASK.CMP.PRIORITY}"]`,
      );
      expect(row).not.toBeNull();
      return Array.from(row!.querySelectorAll('button'));
    };
    const closeMenus = (): void => {
      component.contextMenuTrigger()?.closeMenu();
      flush();
    };
    // The zero-height menu item ArrowUp/Down lands on before entering the row.
    const focusRowAnchor = (btns: HTMLButtonElement[]): void => {
      (btns[0].parentElement!.previousElementSibling as HTMLElement).focus();
    };

    it('shows None, Low, Medium, High, pressing only the current level', fakeAsync(() => {
      const btns = openRow('medium');

      expect(btns.map(caption)).toEqual([
        T.F.TASK.CMP.PRIORITY_NONE,
        T.F.TASK.CMP.PRIORITY_LOW,
        T.F.TASK.CMP.PRIORITY_MEDIUM,
        T.F.TASK.CMP.PRIORITY_HIGH,
      ]);
      expect(btns.map((el) => el.getAttribute('aria-pressed'))).toEqual([
        'false',
        'false',
        'true',
        'false',
      ]);
      expect(btns[1].querySelector('task-priority-indicator')).not.toBeNull();
      // Keyboard entry lands on the current level, so Enter keeps it.
      focusRowAnchor(btns);
      expect(document.activeElement).toBe(btns[2]);
      btns[2].click();
      flush();
      expect(taskService.update).not.toHaveBeenCalled();
      closeMenus();
    }));

    it('presses None and enters on it when no priority is set', fakeAsync(() => {
      const btns = openRow(undefined);

      expect(btns.length).toBe(4);
      expect(btns[0].getAttribute('aria-pressed')).toBe('true');
      focusRowAnchor(btns);
      expect(document.activeElement).toBe(btns[0]);
      closeMenus();
    }));

    it('sets the numeric level, and clears with null', fakeAsync(() => {
      openRow('medium')[3].click();
      flush();
      expect(taskService.update).toHaveBeenCalledWith('task-1', { priority: 3 });

      openRow('medium')[0].click();
      flush();
      expect(taskService.update).toHaveBeenCalledWith('task-1', { priority: null });
      closeMenus();
    }));
  });

  // A `wontDoOn` equal to `doneOn` marks won't do; both travel in the op, so
  // every client, released ones included, stores the same pair.
  describe('Plainspace handoff (#8648)', () => {
    const linked = {
      ...DEFAULT_TASK,
      id: 'ps-1',
      projectId: 'P1',
      issueType: 'PLAINSPACE',
      issueId: 'item-1',
      issueProviderId: 'prov-1',
    } as Task;

    it('is offered on a linked Plainspace task still assigned to me', () => {
      fixture.componentRef.setInput('task', linked);
      expect(component.isPlainspaceHandoff).toBeTrue();
    });

    it('is not offered once the task is no longer in my Plainspace list', () => {
      TestBed.inject(IssueSyncStateService).setMissing(['ps-1'], ['ps-1']);
      fixture.componentRef.setInput('task', linked);
      expect(component.isPlainspaceHandoff).toBeFalse();
    });

    it('is not offered on other issue types', () => {
      fixture.componentRef.setInput('task', { ...linked, issueType: 'GITHUB' });
      expect(component.isPlainspaceHandoff).toBeFalse();
    });

    it('closes the menu when the members cannot be loaded', async () => {
      const handoff = TestBed.inject(PlainspaceHandoffService);
      spyOn(handoff, 'getMembers').and.resolveTo(null);
      const closeSpy = spyOn(
        component as unknown as { _closeContextMenu: () => void },
        '_closeContextMenu',
      );
      component.task = linked;

      await component.loadPlainspaceMembers();

      expect(component.plainspaceMembers()).toBeNull();
      expect(closeSpy).toHaveBeenCalled();
    });
  });

  // #12012: at 02:00 on Mon 2030-06-17 with a 04:00 day start, today is still Jun 16
  describe('quick picks for a timed task before a 04:00 day start', () => {
    let scheduleSpy: jasmine.Spy;

    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2030, 5, 17, 2));
      TestBed.inject(DateService).setStartOfNextDayDiff('04:00');
      scheduleSpy = spyOn(TestBed.inject(TaskSchedulingService), 'scheduleTask');
    });

    afterEach(() => {
      TestBed.inject(DateService).setStartOfNextDayDiff(0);
      jasmine.clock().uninstall();
    });

    it('dates the tomorrow pick with the day after the logical today', () => {
      component.ngOnInit();
      // Mon 02:00 is still Sunday's logical day, so tomorrow is Monday the 17th
      expect(component.quickDates[1].dayStr).toMatch(/^Mon .*17/);
    });

    it('names the weekday in the UI language, month first, under ISO 8601', () => {
      // ISO 8601 resolves the date locale to the `sv` sentinel (#8987), whose
      // compact dates are day-first; ISO users get month-first ones (#11348).
      Object.assign(TestBed.inject(DateTimeFormatService), {
        currentLocale: () => 'sv',
        textLocale: () => 'en-US',
        monthDayLocale: () => 'en-US',
      });
      component.ngOnInit();
      expect(component.quickDates[1].dayStr).toBe('Mon 6/17');
    });

    it('presses only Tomorrow when next week starts tomorrow', () => {
      component.taskSet = { ...component.task, dueDay: '2030-06-17' };
      expect(component.activeQuickDate).toBe(2);
    });

    it('presses Today for a task due at 01:30, still on the logical today', () => {
      component.taskSet = {
        ...component.task,
        dueDay: undefined,
        dueWithTime: new Date(2030, 5, 17, 1, 30).getTime(),
      };
      expect(component.activeQuickDate).toBe(1);
    });

    (
      [
        { item: 1, time: [1, 30], expected: new Date(2030, 5, 17, 1, 30) },
        { item: 2, time: [1, 30], expected: new Date(2030, 5, 18, 1, 30) },
        { item: 1, time: [10, 0], expected: new Date(2030, 5, 16, 10, 0) },
      ] as const
    ).forEach(({ item, time, expected }) => {
      it(`keeps ${time[0]}h${time[1]}m on the logical day of quick pick ${item}`, async () => {
        component.task = {
          ...component.task,
          dueDay: undefined,
          dueWithTime: new Date(2030, 5, 20, time[0], time[1]).getTime(),
        };

        component.quickAccessBtnClick(item);
        await Promise.resolve();

        expect(scheduleSpy).toHaveBeenCalledOnceWith(
          jasmine.anything(),
          expected.getTime(),
          jasmine.anything(),
          false,
        );
      });
    });
  });

  describe('next week shortcut', () => {
    beforeEach(() => {
      jasmine.clock().install();
      // A Wednesday: next week starts on Monday the 24th.
      jasmine.clock().mockDate(new Date(2030, 5, 19, 12));
    });

    afterEach(() => jasmine.clock().uninstall());

    it('is pressed for a task due on the first day of next week', () => {
      component.taskSet = { ...component.task, dueDay: '2030-06-24' };
      expect(component.activeQuickDate).toBe(3);
    });
  });

  describe('setWontDo()', () => {
    it('finishes the task with a matching doneOn and wontDoOn', () => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(1_700_000_000_000));
      try {
        component.setWontDo();
      } finally {
        jasmine.clock().uninstall();
      }

      expect(taskService.update).toHaveBeenCalledOnceWith(component.task.id, {
        isDone: true,
        doneOn: 1_700_000_000_000,
        wontDoOn: 1_700_000_000_000,
      });
    });
  });

  describe('duplicate()', () => {
    it('delegates a task without subtasks directly to TaskDuplicateService', async () => {
      const mockTask: Task = {
        ...DEFAULT_TASK,
        id: 'PARENT_ID',
        title: 'Parent Task',
        projectId: 'P1',
        tagIds: [],
        subTaskIds: [],
      };

      component.task = mockTask;

      await component.duplicate();

      expect(taskDuplicateService.duplicate).toHaveBeenCalledOnceWith({
        ...mockTask,
        subTasks: [],
      });
    });

    it('delegates the complete task tree to TaskDuplicateService', fakeAsync(() => {
      const mockTask: Task = {
        ...DEFAULT_TASK,
        id: 'PARENT_ID',
        title: 'Parent Task',
        projectId: 'P1',
        tagIds: [],
        subTaskIds: ['SUB_ID'],
      };
      const mockTaskWithSubTasks: TaskWithSubTasks = {
        ...mockTask,
        subTasks: [
          {
            ...DEFAULT_TASK,
            id: 'SUB_ID',
            title: 'Sub Task',
            isDone: true,
            projectId: 'P1',
            timeEstimate: 3_600_000,
            notes: 'Some notes',
          },
        ],
      };

      component.task = mockTask;
      store.overrideSelector(selectTaskByIdWithSubTaskData, mockTaskWithSubTasks);

      void component.duplicate();
      tick(50); // for the delay(50) in _getTaskWithSubtasks

      expect(taskDuplicateService.duplicate).toHaveBeenCalledOnceWith(
        mockTaskWithSubTasks,
      );
    }));
  });

  describe('deleteTask()', () => {
    // #8583: Enter in the delete confirm deletes the task.
    it('focuses the confirm button of the delete dialog', () => {
      const openSpy = spyOn(TestBed.inject(MatDialog), 'open').and.callThrough();
      component.task = { ...DEFAULT_TASK, id: 'T1', projectId: 'P1' };

      void component.deleteTask();

      expect(openSpy).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({ isFocusConfirm: true }),
        }),
      );
    });

    // #9946: the selector returns undefined for a task that is gone from the
    // store; removing an id-less stub used to wipe every top-level task.
    it('removes nothing when the task is gone from the store', fakeAsync(() => {
      component.task = {
        ...DEFAULT_TASK,
        id: 'GONE_ID',
        projectId: 'P1',
        subTaskIds: [],
      };
      store.overrideSelector(selectTaskByIdWithSubTaskData, undefined);

      void (
        component as unknown as { _performDelete: () => Promise<void> }
      )._performDelete();
      tick(50); // for the delay(50) in _getTaskWithSubtasks

      expect(taskService.remove).not.toHaveBeenCalled();
    }));
  });

  // A page is transformed while it animates in, and then holds the menu's
  // `position: fixed` trigger: the menu opened off by the side nav's width.
  it('opens next to the pointer inside a transformed ancestor', () => {
    const hostEl = fixture.nativeElement as HTMLElement;
    hostEl.style.cssText =
      'position: fixed; left: 60px; top: 30px; transform: translateY(8px)';
    fixture.detectChanges();

    component.open(new MouseEvent('contextmenu', { clientX: 100, clientY: 200 }));
    fixture.detectChanges();

    const { x, y } = hostEl.querySelector(':scope > div')!.getBoundingClientRect();
    expect({ x, y }).toEqual({ x: 110, y: 152 });
  });

  describe('getElementById for task ID lookup', () => {
    it('registers its close callback when opened and clears it when closed', () => {
      const closeMenu = jasmine.createSpy('closeMenu');
      (
        component as unknown as {
          contextMenuTrigger: () => { closeMenu: () => void; openMenu: () => void };
        }
      ).contextMenuTrigger = () => ({ closeMenu, openMenu: () => {} });

      component.open();

      expect(closeActiveTaskContextMenu()).not.toBeNull();
      closeActiveTaskContextMenu()?.();
      expect(closeMenu).toHaveBeenCalled();

      component.onClose();
      expect(closeActiveTaskContextMenu()).toBeNull();
    });

    it('does not clear a newer menu registration when destroyed', () => {
      (
        component as unknown as {
          contextMenuTrigger: () => { closeMenu: () => void; openMenu: () => void };
        }
      ).contextMenuTrigger = () => ({ closeMenu: () => {}, openMenu: () => {} });
      component.open();
      const newerClose = (): void => {};
      closeActiveTaskContextMenu.set(newerClose);

      component.ngOnDestroy();

      expect(closeActiveTaskContextMenu()).toBe(newerClose);
    });

    it('should use getElementById for task ID in focusRelatedTaskOrNext', fakeAsync(() => {
      component.task = {
        id: 'task-with-{special}-chars',
        title: 'Test',
        projectId: 'P1',
        tagIds: [],
        subTaskIds: [],
      } as any;

      const getByIdSpy = spyOn(document, 'getElementById').and.returnValue(null);

      component.focusRelatedTaskOrNext();
      tick(100);

      expect(getByIdSpy).toHaveBeenCalledWith('t-task-with-{special}-chars');
    }));

    // Regression guard for #8533: focusing the task after the context menu
    // closes must never scroll the viewport. An action like "add to today"
    // relocates the task (Overdue -> Today), so a plain .focus() would yank the
    // list to the moved task. Focus is kept for keyboard continuity, but with
    // preventScroll so the user stays anchored where they acted.
    it('should focus the related task with preventScroll to avoid viewport jump', fakeAsync(() => {
      component.task = {
        id: 'T1',
        title: 'Test',
        projectId: 'P1',
        tagIds: [],
        subTaskIds: [],
      } as any;

      const focusSpy = jasmine.createSpy('focus');
      spyOn(document, 'getElementById').and.returnValue({
        focus: focusSpy,
      } as unknown as HTMLElement);

      component.focusRelatedTaskOrNext();
      tick(100);

      expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    }));

    it('keeps the focus on a re-rendered row while the old one animates out', fakeAsync(() => {
      component.task = { ...DEFAULT_TASK, id: 'T1', projectId: 'P1' };
      const [oldRow, newRow] = [0, 1].map(() => {
        const row = document.createElement('div');
        row.id = 't-T1';
        row.tabIndex = 0;
        document.body.appendChild(row);
        return row;
      });
      newRow.focus();

      component.focusRelatedTaskOrNext();
      tick();

      expect(document.activeElement).toBe(newRow);
      oldRow.remove();
      newRow.remove();
    }));

    it('should restore external focus only after the root menu closes', fakeAsync(() => {
      component.task = {
        id: 'T1',
        title: 'Test',
        projectId: 'P1',
        tagIds: [],
        subTaskIds: [],
      } as any;

      const trigger = document.createElement('button');
      document.body.appendChild(trigger);
      const triggerFocusSpy = spyOn(trigger, 'focus');
      const getByIdSpy = spyOn(document, 'getElementById');

      component.open(undefined, false, trigger);
      fixture.detectChanges();
      const menus = fixture.debugElement.queryAll(By.directive(MatMenu));
      expect(menus.length).toBeGreaterThan(1);

      menus[1].injector.get(MatMenu).closed.emit();
      tick();

      expect(triggerFocusSpy).not.toHaveBeenCalled();
      expect(getByIdSpy).not.toHaveBeenCalled();

      component.onClose();
      tick();

      expect(triggerFocusSpy).toHaveBeenCalledOnceWith({ preventScroll: true });
      expect(getByIdSpy).not.toHaveBeenCalled();
      trigger.remove();
    }));
  });

  describe('focusFirstSubmenuItem()', () => {
    it('should focus the submenu so Material typeahead owns keyboard input', () => {
      const menu = jasmine.createSpyObj('MatMenu', ['focusFirstItem']);
      component.task = {
        id: 'T1',
        title: 'Test',
        projectId: 'P1',
        tagIds: [],
        subTaskIds: [],
      } as any;

      component.focusFirstSubmenuItem(menu);

      expect(menu.focusFirstItem).toHaveBeenCalledWith('program');
    });
  });

  describe('addSubTask()', () => {
    // The item shows on a subtask since nesting: its own draft adds a
    // sub-subtask under it, no longer a sibling.
    it('requests the inline input of the task itself', () => {
      component.task = {
        id: 'SUB_ID',
        title: 'Subtask',
        parentId: 'PARENT_ID',
        tagIds: [],
        subTaskIds: [],
      } as any;

      component.addSubTask();

      expect(addSubtaskInputService.requestOpen).toHaveBeenCalledWith('SUB_ID');
    });
  });

  // Moving a task between the backlog and the regular list is a list-position
  // change only; it must not touch the task's schedule (issue #8592).
  describe('moveToToday() / moveToBacklog() schedule preservation (#8592)', () => {
    let projectService: ProjectService;

    beforeEach(() => {
      projectService = TestBed.inject(ProjectService);
    });

    it('moveToToday() moves to the regular list without scheduling for today', () => {
      const moveSpy = spyOn(projectService, 'moveTaskToTodayList');
      const dispatchSpy = spyOn(store, 'dispatch');
      component.task = {
        ...DEFAULT_TASK,
        id: 'task-1',
        projectId: 'project-current',
      } as Task;

      component.moveToToday();

      expect(moveSpy).toHaveBeenCalledWith('task-1', 'project-current');
      const dispatchedTypes = dispatchSpy.calls
        .allArgs()
        .map((args) => (args[0] as unknown as { type: string }).type);
      expect(dispatchedTypes).not.toContain(TaskSharedActions.planTasksForToday.type);
    });

    it('moveToBacklog() moves to the backlog without clearing a schedule set for today', () => {
      const moveSpy = spyOn(projectService, 'moveTaskToBacklog');
      const dispatchSpy = spyOn(store, 'dispatch');
      component.task = {
        ...DEFAULT_TASK,
        id: 'task-1',
        projectId: 'project-current',
        dueDay: TestBed.inject(DateService).todayStr(),
      } as Task;

      component.moveToBacklog();

      expect(moveSpy).toHaveBeenCalledWith('task-1', 'project-current');
      const dispatchedTypes = dispatchSpy.calls
        .allArgs()
        .map((args) => (args[0] as unknown as { type: string }).type);
      expect(dispatchedTypes).not.toContain(TaskSharedActions.unscheduleTask.type);
    });
  });

  // #8715: a task can reference a repeat config that was already deleted (e.g.
  // via cross-client sync). Moving it must not throw ('Missing taskRepeatCfg')
  // and crash — it should fall back to a plain task move.
  describe('moveTaskToProject() with a deleted repeat config (#8715)', () => {
    it('falls back to a plain move instead of crashing on the missing config', fakeAsync(() => {
      const taskWithRepeat = {
        ...DEFAULT_TASK,
        id: 'task-repeat',
        title: 'Repeat Task',
        projectId: 'project-current',
        repeatCfgId: 'deleted-cfg',
      } as Task;
      component.task = taskWithRepeat;

      const taskWithSubTasks = { ...taskWithRepeat, subTasks: [] } as any;
      store.overrideSelector(selectTaskByIdWithSubTaskData, taskWithSubTasks);
      // config resolves to undefined (deleted); the other repeat lookups still run
      taskService.getTasksWithSubTasksByRepeatCfgId$.and.returnValue(
        of([taskWithSubTasks]),
      );
      taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId.and.returnValue(
        Promise.resolve([]),
      );
      // guard against regressing to the throwing selector (the #8715 root cause)
      const repeatCfgService = TestBed.inject(TaskRepeatCfgService);
      (
        repeatCfgService as unknown as { getTaskRepeatCfgById$: () => unknown }
      ).getTaskRepeatCfgById$ = () =>
        throwError(() => new Error('Missing taskRepeatCfg'));

      component.moveTaskToProject('project-b');
      tick(50); // _getTaskWithSubtasks delay(50)
      flush(); // focusRelatedTaskOrNext setTimeout

      expect(taskService.moveToProject).toHaveBeenCalledWith(
        taskWithSubTasks,
        'project-b',
      );
    }));
  });
});
