import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { ComponentRef, NO_ERRORS_SCHEMA, signal, WritableSignal } from '@angular/core';
import { EMPTY, NEVER, of } from 'rxjs';
import { TaskDetailPanelComponent } from './task-detail-panel.component';
import { ClipboardImageService } from '../../../core/clipboard-image/clipboard-image.service';
import { TaskAttachmentService } from '../task-attachment/task-attachment.service';
import { TaskService } from '../task.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { IssueService } from '../../issue/issue.service';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { MarkdownPasteService } from '../markdown-paste.service';
import { MatDialog } from '@angular/material/dialog';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { Store } from '@ngrx/store';
import { MentionConfigService } from '../mention-config.service';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { MarkdownModule } from 'ngx-markdown';
import { DEFAULT_TASK, TaskDetailTargetPanel, TaskWithSubTasks } from '../task.model';
import { TaskDetailItemComponent } from './task-additional-info-item/task-detail-item.component';
import { TaskContextMenuComponent } from '../task-context-menu/task-context-menu.component';
import { Navigation, Router } from '@angular/router';
import { AddSubtaskInputComponent } from '../add-subtask-input/add-subtask-input.component';
import { TaskAttachmentListComponent } from '../task-attachment/task-attachment-list/task-attachment-list.component';
import { SnackService } from '../../../core/snack/snack.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { ProjectService } from '../../project/project.service';
import { TaskMoveToProjectService } from '../task-move-to-project.service';
import { provideEmptyNestedTaskService } from '../nested-task.test-helper';
import { NestedTaskService } from '../nested-task.service';
import { TaskFocusService } from '../task-focus.service';
import { TaskComponent } from '../task/task.component';

// The project row's services pull in the whole store; no spec here moves a task.
const PROJECT_ROW_PROVIDERS = [
  {
    provide: ProjectService,
    useValue: { list: signal([]), listInTreeOrder: signal([]) },
  },
  {
    provide: TaskMoveToProjectService,
    useValue: { moveToProject: () => Promise.resolve() },
  },
];

const MOCK_TASK: TaskWithSubTasks = {
  ...(DEFAULT_TASK as TaskWithSubTasks),
  id: 'test-task-id',
  title: 'Test Task',
  subTasks: [],
  attachments: [],
};

describe('TaskDetailPanelComponent', () => {
  let component: TaskDetailPanelComponent;
  let fixture: ComponentFixture<TaskDetailPanelComponent>;
  let componentRef: ComponentRef<TaskDetailPanelComponent>;
  let mockClipboardImageService: jasmine.SpyObj<ClipboardImageService>;
  let mockAttachmentService: jasmine.SpyObj<TaskAttachmentService>;
  let mockTaskService: jasmine.SpyObj<TaskService>;
  let mockMarkdownPasteService: jasmine.SpyObj<MarkdownPasteService>;
  let isXs: WritableSignal<boolean>;
  let currentNavigation: WritableSignal<Navigation | null>;
  let todayDateStr: WritableSignal<string>;
  let clockTimestamp: WritableSignal<number>;
  let clockMinute: WritableSignal<number>;

  beforeEach(async () => {
    isXs = signal(true);
    currentNavigation = signal(null);
    todayDateStr = signal(getDbDateStr());
    clockTimestamp = signal(Date.now());
    clockMinute = signal(Math.floor(Date.now() / 60000));
    mockClipboardImageService = jasmine.createSpyObj('ClipboardImageService', [
      'handlePasteWithProgress',
    ]);
    mockAttachmentService = jasmine.createSpyObj('TaskAttachmentService', [
      'addAttachment',
      'createFromDrop',
    ]);
    mockTaskService = jasmine.createSpyObj(
      'TaskService',
      [
        'update',
        'setSelectedId',
        'focusTaskIfPossible',
        'addSubTaskTo',
        'showSubTasks',
        'getByIdWithSubTaskData$',
        'setSelectedIdToParentAndSwitchContextIfNecessary',
      ],
      {
        taskDetailPanelTargetPanel$: of(null),
        selectedTaskId: jasmine.createSpy().and.returnValue(null),
      },
    );
    mockTaskService.getByIdWithSubTaskData$.and.returnValue(of(undefined));
    mockMarkdownPasteService = jasmine.createSpyObj('MarkdownPasteService', [
      'convertChecklistToSubTasks',
    ]);
    const mockLayoutService = jasmine.createSpyObj('LayoutService', [], {
      isShowList: jasmine.createSpy().and.returnValue(true),
      isXs,
    });
    const mockGlobalConfigService = jasmine.createSpyObj('GlobalConfigService', [], {
      cfg: jasmine.createSpy().and.returnValue({ keyboard: {} }),
      // Formatting off keeps these specs on the plain-textarea notes path; the
      // live markdown editor (#9910) has its own specs and an e2e.
      tasks: jasmine
        .createSpy()
        .and.returnValue({ isMarkdownFormattingInNotesEnabled: false }),
      clipboardImages: jasmine.createSpy().and.returnValue(null),
      misc: jasmine.createSpy().and.returnValue({}),
    });
    const mockIssueService = jasmine.createSpyObj(
      'IssueService',
      ['getById$', 'getMappedAttachments'],
      {},
    );
    mockIssueService.getById$.and.returnValue(of(null));
    mockIssueService.getMappedAttachments.and.returnValue([]);

    const mockTaskRepeatCfgService = jasmine.createSpyObj('TaskRepeatCfgService', [
      'getTaskRepeatCfgByIdAllowUndefined$',
    ]);
    mockTaskRepeatCfgService.getTaskRepeatCfgByIdAllowUndefined$.and.returnValue(
      of(null),
    );

    const mockMatDialog = jasmine.createSpyObj('MatDialog', ['open']);
    const mockDateTimeFormatService = jasmine.createSpyObj(
      'DateTimeFormatService',
      ['formatDateTime'],
      {
        currentLocale: jasmine.createSpy().and.returnValue('en'),
        textLocale: jasmine.createSpy().and.returnValue('en'),
      },
    );
    const mockStore = jasmine.createSpyObj('Store', ['select', 'dispatch', 'pipe']);
    mockStore.select.and.returnValue(of([]));
    mockStore.pipe.and.returnValue(of([]));

    await TestBed.configureTestingModule({
      imports: [TaskDetailPanelComponent, NoopAnimationsModule, MarkdownModule.forRoot()],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        provideEmptyNestedTaskService(),
        provideTranslateService(),
        { provide: ClipboardImageService, useValue: mockClipboardImageService },
        { provide: TaskAttachmentService, useValue: mockAttachmentService },
        { provide: TaskService, useValue: mockTaskService },
        { provide: MarkdownPasteService, useValue: mockMarkdownPasteService },
        { provide: LayoutService, useValue: mockLayoutService },
        { provide: GlobalConfigService, useValue: mockGlobalConfigService },
        { provide: IssueService, useValue: mockIssueService },
        { provide: TaskRepeatCfgService, useValue: mockTaskRepeatCfgService },
        { provide: MatDialog, useValue: mockMatDialog },
        { provide: DateTimeFormatService, useValue: mockDateTimeFormatService },
        { provide: Store, useValue: mockStore },
        { provide: MentionConfigService, useValue: { mentionConfig$: EMPTY } },
        ...PROJECT_ROW_PROVIDERS,
        { provide: Router, useValue: { currentNavigation } },
        {
          provide: GlobalTrackingIntervalService,
          useValue: jasmine.createSpyObj('GlobalTrackingIntervalService', [], {
            todayDateStr,
            clockTimestamp,
            clockMinute,
          }),
        },
        // Injected by the attachment list, which renders once a task has one.
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
      ],
    })
      .overrideComponent(TaskContextMenuComponent, {
        set: { template: '', imports: [] },
      })
      // These specs only need to know whether the attachments panel renders.
      .overrideComponent(TaskAttachmentListComponent, {
        set: { template: '', imports: [] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(TaskDetailPanelComponent);
    componentRef = fixture.componentRef;
    component = fixture.componentInstance;
    componentRef.setInput('task', MOCK_TASK);
    fixture.detectChanges();
  });

  const createPasteEvent = (
    target: HTMLElement,
    types: string[] = [],
  ): ClipboardEvent => {
    const event = new ClipboardEvent('paste', { bubbles: true });
    Object.defineProperty(event, 'target', { value: target, configurable: true });
    Object.defineProperty(event, 'clipboardData', {
      value: { types },
      configurable: true,
    });
    return event;
  };

  describe('onPaste', () => {
    it('should add attachment when image is pasted on panel', fakeAsync(() => {
      const imageUrl = 'indexeddb://clipboard-images/test-id';
      mockClipboardImageService.handlePasteWithProgress.and.returnValue({
        placeholderText: '![Saving image...]()',
        resultPromise: Promise.resolve({ success: true, imageUrl }),
      });

      const divTarget = document.createElement('div');
      const event = createPasteEvent(divTarget, ['Files']);

      component.onPaste(event);
      tick();

      expect(mockClipboardImageService.handlePasteWithProgress).toHaveBeenCalledWith(
        event,
      );
      expect(mockAttachmentService.addAttachment).toHaveBeenCalledWith(
        MOCK_TASK.id,
        jasmine.objectContaining({ type: 'IMG', path: imageUrl }),
      );
    }));

    it('should NOT intercept paste when target is textarea', fakeAsync(() => {
      const textarea = document.createElement('textarea');
      const event = createPasteEvent(textarea);

      component.onPaste(event);
      tick();

      expect(mockClipboardImageService.handlePasteWithProgress).not.toHaveBeenCalled();
      expect(mockAttachmentService.addAttachment).not.toHaveBeenCalled();
    }));

    it('should NOT intercept paste when target is input', fakeAsync(() => {
      const input = document.createElement('input');
      const event = createPasteEvent(input);

      component.onPaste(event);
      tick();

      expect(mockClipboardImageService.handlePasteWithProgress).not.toHaveBeenCalled();
      expect(mockAttachmentService.addAttachment).not.toHaveBeenCalled();
    }));

    it('should NOT intercept paste when target is contenteditable', fakeAsync(() => {
      const div = document.createElement('div');
      div.contentEditable = 'true';
      const event = createPasteEvent(div);

      component.onPaste(event);
      tick();

      expect(mockClipboardImageService.handlePasteWithProgress).not.toHaveBeenCalled();
      expect(mockAttachmentService.addAttachment).not.toHaveBeenCalled();
    }));

    it('should NOT intercept paste when clipboard contains text (e.g. OneNote)', fakeAsync(() => {
      const divTarget = document.createElement('div');
      const event = createPasteEvent(divTarget, ['text/plain', 'Files']);

      component.onPaste(event);
      tick();

      expect(mockClipboardImageService.handlePasteWithProgress).not.toHaveBeenCalled();
      expect(mockAttachmentService.addAttachment).not.toHaveBeenCalled();
    }));

    it('should NOT add attachment when clipboard has no image', fakeAsync(() => {
      mockClipboardImageService.handlePasteWithProgress.and.returnValue(null);

      const divTarget = document.createElement('div');
      const event = createPasteEvent(divTarget, ['Files']);

      component.onPaste(event);
      tick();

      expect(mockAttachmentService.addAttachment).not.toHaveBeenCalled();
    }));

    it('should NOT add attachment when image save fails', fakeAsync(() => {
      mockClipboardImageService.handlePasteWithProgress.and.returnValue({
        placeholderText: '![Saving image...]()',
        resultPromise: Promise.resolve({ success: false }),
      });

      const divTarget = document.createElement('div');
      const event = createPasteEvent(divTarget, ['Files']);

      component.onPaste(event);
      tick();

      expect(mockAttachmentService.addAttachment).not.toHaveBeenCalled();
    }));
  });

  describe('mobile task actions', () => {
    it('shows a single more-actions button in the mobile header', () => {
      const moreButton: HTMLButtonElement | null = fixture.nativeElement.querySelector(
        '.task-detail-more-btn',
      );

      expect(moreButton).not.toBeNull();
      expect(moreButton?.getAttribute('aria-label')).toBeTruthy();
      expect(moreButton?.getAttribute('aria-haspopup')).toBe('menu');
      expect(moreButton?.getAttribute('aria-expanded')).toBe('false');
    });

    it('opens the actions menu and reports keyboard activation through the view child', () => {
      const taskContextMenu = component.taskContextMenu();
      expect(taskContextMenu).toBeDefined();
      const open = spyOn(taskContextMenu!, 'open').and.callFake(() =>
        taskContextMenu!.isOpen.set(true),
      );

      const moreButton: HTMLButtonElement = fixture.nativeElement.querySelector(
        '.task-detail-more-btn',
      );

      moreButton.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
      fixture.detectChanges();

      expect(open).toHaveBeenCalledWith(jasmine.any(MouseEvent), true, moreButton);
      expect(moreButton.getAttribute('aria-expanded')).toBe('true');
    });

    it('hides the mobile actions above the mobile breakpoint', () => {
      isXs.set(false);
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.task-detail-more-btn')).toBeNull();
    });

    it('opens linked tasks with a collapsed issue before notes on mobile and desktop', () => {
      componentRef.setInput('task', {
        ...MOCK_TASK,
        issueType: 'GITHUB',
        issueId: '42',
        title: '#42 Fix sync',
      });
      for (const mobile of [true, false]) {
        isXs.set(mobile);
        fixture.detectChanges();
        const host = fixture.nativeElement as HTMLElement;
        expect(host.querySelector('task-detail-item issue-header')).not.toBeNull();
        expect(
          host.querySelector('mat-expansion-panel-header')?.getAttribute('aria-expanded'),
        ).toBe('false');
        expect(host.querySelector('task-title')?.textContent?.trim()).toBe('Fix sync');
        expect(host.querySelector('issue-header')?.textContent).toContain('#42');
        expect(component.noteWrapperElRef()).toBe(component.itemEls()[1]);
      }
    });
  });

  it('clears the previous preview and closes the issue when switching providers with the same issue number', () => {
    const service = TestBed.inject(IssueService) as jasmine.SpyObj<IssueService>;
    service.getById$.and.returnValues(
      of({ id: '42', title: 'First issue', body: 'First description' }),
      NEVER,
    );
    const task = {
      ...MOCK_TASK,
      issueType: 'GITHUB',
      issueId: '42',
      issueProviderId: 'a',
    };
    componentRef.setInput('task', task);
    fixture.detectChanges();
    const header = fixture.nativeElement.querySelector(
      'mat-expansion-panel-header',
    ) as HTMLElement;
    expect(header.textContent).toContain('First description');
    header.click();
    fixture.detectChanges();
    expect(header.getAttribute('aria-expanded')).toBe('true');

    componentRef.setInput('task', { ...task, id: 'next', issueProviderId: 'b' });
    fixture.detectChanges();
    expect(component.issueData()).toBeNull();
    expect(header.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps subtasks open through updates and folds them on task change', () => {
    component.subtasksExpanded.set(true);
    componentRef.setInput('task', { ...MOCK_TASK, title: 'Edited' });
    fixture.detectChanges();
    expect(component.subtasksExpanded()).toBeTrue();

    componentRef.setInput('task', { ...MOCK_TASK, id: 'next' });
    fixture.detectChanges();
    expect(component.subtasksExpanded()).toBeFalse();
  });

  it('unfolds the subtask list when adding a subtask', () => {
    // No change detection: rendering the subtask list needs the store.
    const subTask = { ...MOCK_TASK, id: 'sub', parentId: MOCK_TASK.id };
    componentRef.setInput('task', {
      ...MOCK_TASK,
      subTaskIds: ['sub'],
      subTasks: [subTask],
    });
    expect(component.isSubtaskListCollapsed()).toBeTrue();

    component.addSubTask();

    expect(component.isSubtaskListCollapsed()).toBeFalse();
  });

  describe('addAttachment()', () => {
    // the dialog needs the task id to hint on repeating instances
    it('opens the attachment dialog with the id of the panel task', () => {
      const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;
      matDialog.open.and.returnValue({
        afterClosed: () => of(undefined),
      } as ReturnType<MatDialog['open']>);

      component.addAttachment();

      expect(matDialog.open).toHaveBeenCalledOnceWith(jasmine.anything(), {
        data: { taskId: 'test-task-id' },
      });
    });
  });

  // A won't-do task is one whose `wontDoOn` matches its `doneOn`.
  describe('editCompleted()', () => {
    const editCompletedTo = (task: TaskWithSubTasks, doneOn: number): void => {
      componentRef.setInput('task', task);
      const matDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;
      matDialog.open.and.returnValue({
        afterClosed: () => of(doneOn),
      } as ReturnType<MatDialog['open']>);
      component.editCompleted();
    };

    it("moves wontDoOn with doneOn so a won't-do task stays won't do", () => {
      editCompletedTo({ ...MOCK_TASK, isDone: true, doneOn: 5, wontDoOn: 5 }, 9);

      expect(mockTaskService.update).toHaveBeenCalledOnceWith(MOCK_TASK.id, {
        doneOn: 9,
        wontDoOn: 9,
      });
    });

    it('moves only doneOn on a completed task', () => {
      editCompletedTo({ ...MOCK_TASK, isDone: true, doneOn: 5, wontDoOn: 3 }, 9);

      expect(mockTaskService.update).toHaveBeenCalledOnceWith(MOCK_TASK.id, {
        doneOn: 9,
      });
    });
  });

  // The panel often stays open on a task nobody tracks or edits, so the task
  // input keeps its reference; clock-derived state must follow the clock. #9393
  describe('clock-derived state while the panel stays open', () => {
    const setClock = (d: Date): void => {
      jasmine.clock().mockDate(d);
      clockTimestamp.set(d.getTime());
      clockMinute.set(Math.floor(d.getTime() / 60000));
      todayDateStr.set(getDbDateStr(d));
    };

    beforeEach(() => jasmine.clock().install());
    afterEach(() => jasmine.clock().uninstall());

    it('flips once a timed task passes its due time', () => {
      const noon = new Date(2026, 4, 5, 12, 0);
      setClock(noon);
      componentRef.setInput('task', {
        ...MOCK_TASK,
        dueWithTime: new Date(2026, 4, 5, 12, 30).getTime(),
      });
      expect(component.isOverdue()).toBe(false);

      setClock(new Date(2026, 4, 5, 12, 31));
      expect(component.isOverdue()).toBe(true);
    });

    it('flips when the day rolls past a task due today', () => {
      setClock(new Date(2026, 4, 5, 23, 50));
      componentRef.setInput('task', { ...MOCK_TASK, dueDay: '2026-05-05' });
      expect(component.isOverdue()).toBe(false);

      setClock(new Date(2026, 4, 6, 0, 10));
      expect(component.isOverdue()).toBe(true);
    });

    it('does not mark done tasks as overdue', () => {
      setClock(new Date(2026, 4, 6, 12, 0));
      componentRef.setInput('task', { ...MOCK_TASK, dueDay: '2026-05-05', isDone: true });
      expect(component.isOverdue()).toBe(false);
    });

    it('stops showing "Today" once the day rolls past the due day', () => {
      setClock(new Date(2026, 4, 5, 23, 50));
      componentRef.setInput('task', { ...MOCK_TASK, dueDay: '2026-05-05' });
      expect(component.isPlannedForTodayDay()).toBe(true);

      setClock(new Date(2026, 4, 6, 0, 10));
      expect(component.isPlannedForTodayDay()).toBe(false);
    });

    it('starts showing "Today" once the day rolls onto the due day', () => {
      setClock(new Date(2026, 4, 5, 23, 50));
      componentRef.setInput('task', { ...MOCK_TASK, dueDay: '2026-05-06' });
      expect(component.isPlannedForTodayDay()).toBe(false);

      setClock(new Date(2026, 4, 6, 0, 10));
      expect(component.isPlannedForTodayDay()).toBe(true);
    });

    it('marks a timed deadline overdue once it passes', () => {
      setClock(new Date(2026, 4, 5, 12, 0));
      componentRef.setInput('task', {
        ...MOCK_TASK,
        deadlineWithTime: new Date(2026, 4, 5, 12, 30).getTime(),
      });
      expect(component.isDeadlineOverdue()).toBe(false);

      setClock(new Date(2026, 4, 5, 12, 31));
      expect(component.isDeadlineOverdue()).toBe(true);
    });

    it('marks a day deadline overdue once the day rolls past it', () => {
      setClock(new Date(2026, 4, 5, 23, 50));
      componentRef.setInput('task', { ...MOCK_TASK, deadlineDay: '2026-05-05' });
      expect(component.isDeadlineOverdue()).toBe(false);

      setClock(new Date(2026, 4, 6, 0, 10));
      expect(component.isDeadlineOverdue()).toBe(true);
    });

    it('does not mark the deadline of a done task as overdue', () => {
      setClock(new Date(2026, 4, 6, 12, 0));
      componentRef.setInput('task', {
        ...MOCK_TASK,
        deadlineWithTime: new Date(2026, 4, 5, 12, 30).getTime(),
        isDone: true,
      });
      expect(component.isDeadlineOverdue()).toBe(false);
    });
  });

  describe('showScheduleIcon', () => {
    it("returns 'today' when a due day is set", () => {
      componentRef.setInput('task', {
        ...MOCK_TASK,
        dueDay: '2026-05-26',
        dueWithTime: undefined,
        repeatCfgId: undefined,
      });
      fixture.detectChanges();
      expect(component.showScheduleIcon()).toBe('today');
    });

    it("returns 'schedule' for a timed due date without a reminder", () => {
      componentRef.setInput('task', {
        ...MOCK_TASK,
        dueDay: undefined,
        dueWithTime: 1700000000000,
        remindAt: undefined,
        repeatCfgId: undefined,
      });
      fixture.detectChanges();
      expect(component.showScheduleIcon()).toBe('schedule');
    });

    // Recurrence has its own row now, so it no longer takes over this icon.
    it("returns 'today' for a recurring task with no due date", () => {
      componentRef.setInput('task', {
        ...MOCK_TASK,
        dueDay: undefined,
        dueWithTime: undefined,
        repeatCfgId: 'cfg-1',
      });
      fixture.detectChanges();
      expect(component.showScheduleIcon()).toBe('today');
    });
  });

  describe('unset fields as placeholder rows', () => {
    // No translation loader is configured, so the translate pipe renders keys.
    const LINKS = 'F.TASK.ADDITIONAL_INFO.ADD_ATTACHMENT';
    const DEADLINE = 'F.TASK.ADDITIONAL_INFO.DEADLINE';
    const TAGS = 'F.TAG.D_EDIT.LABEL';
    const PRIORITY = 'F.TASK.CMP.PRIORITY';

    const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
    const placeholders = (): string[] =>
      Array.from(host().querySelectorAll('task-detail-item .placeholder')).map((el) =>
        (el.textContent || '').trim(),
      );
    const rowWithLabel = (label: string): HTMLElement =>
      Array.from(host().querySelectorAll<HTMLElement>('task-detail-item')).find(
        (el) => el.querySelector('.input-item__title')?.getAttribute('title') === label,
      ) as HTMLElement;

    it('shows each unset field by its name, muted, in place of a value', () => {
      expect(placeholders()).toEqual(
        jasmine.arrayContaining([PRIORITY, TAGS, DEADLINE, LINKS]),
      );
      expect(host().querySelector('tag-edit')).toBeNull();
    });

    // The row's hidden label already names the field; reading the placeholder
    // too would announce "Priority Priority".
    it('hides placeholders from screen readers', () => {
      const els = Array.from(host().querySelectorAll('task-detail-item .placeholder'));
      expect(els.length).toBeGreaterThan(0);
      els.forEach((el) => expect(el.getAttribute('aria-hidden')).toBe('true'));
    });

    // Rows show icon and value only, so the name stays on the icon.
    it('keeps the field name as tooltip and screen-reader text of a set field', () => {
      componentRef.setInput('task', { ...MOCK_TASK, priority: 3 });
      fixture.detectChanges();

      const row = rowWithLabel(PRIORITY);
      expect(row.querySelector('.cdk-visually-hidden')?.textContent).toBe(PRIORITY);
      expect(row.querySelector('.input-item__value')?.textContent).toContain(
        'F.TASK.CMP.PRIORITY_HIGH',
      );
      expect(placeholders()).not.toContain(PRIORITY);
    });

    it('replaces the links placeholder with the list once the task has a link', () => {
      componentRef.setInput('task', {
        ...MOCK_TASK,
        attachments: [{ id: 'a1', type: 'LINK', path: 'https://example.com' }],
      });
      fixture.detectChanges();

      expect(placeholders()).not.toContain(LINKS);
    });

    it('shows the tag editor instead of its placeholder once the task has a tag', () => {
      componentRef.setInput('task', { ...MOCK_TASK, tagIds: ['tag-1'] });
      fixture.detectChanges();

      expect(placeholders()).not.toContain(TAGS);
      expect(host().querySelector('tag-edit')).not.toBeNull();
    });

    it('opens the tag editor from its placeholder and focuses the tag input', fakeAsync(() => {
      document.body.appendChild(host());
      rowWithLabel(TAGS).querySelector<HTMLElement>('section')!.click();
      fixture.detectChanges();
      tick(0);

      expect(placeholders()).not.toContain(TAGS);
      expect(document.activeElement).toBe(host().querySelector('tag-edit input'));
      host().remove();
    }));

    // Removing the last tag must not pull the input out from under the user.
    it('keeps the tag editor for the same task after its last tag is removed', () => {
      componentRef.setInput('task', { ...MOCK_TASK, tagIds: ['tag-1'] });
      fixture.detectChanges();
      componentRef.setInput('task', { ...MOCK_TASK, tagIds: [] });
      fixture.detectChanges();

      expect(host().querySelector('tag-edit')).not.toBeNull();
      expect(placeholders()).not.toContain(TAGS);
    });

    it('shows the tag placeholder again for the next task without tags', () => {
      component.isTagRowShown.set(true);
      fixture.detectChanges();
      componentRef.setInput('task', { ...MOCK_TASK, id: 'other-task-id' });
      fixture.detectChanges();

      expect(placeholders()).toContain(TAGS);
      expect(host().querySelector('tag-edit')).toBeNull();
    });

    // The notes template is markdown: rendered as a preview it showed as bold
    // text, so empty notes show the placeholder until the user starts editing.
    it('shows empty notes as a placeholder, not the rendered notes template', () => {
      expect(placeholders()).toContain('F.TASK.ADDITIONAL_INFO.NOTES_OR_CHECKLIST');
      expect(host().querySelector('inline-markdown')).toBeNull();

      component.panelState.isFocusNotes.set(true);
      fixture.detectChanges();

      expect(host().querySelector('inline-markdown')).not.toBeNull();
    });
  });

  describe('project row', () => {
    const projects = (): WritableSignal<unknown[]> =>
      (TestBed.inject(ProjectService) as unknown as { list: WritableSignal<unknown[]> })
        .list;
    const icon = (): HTMLElement =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '.input-item__title[title="F.TASK.ADDITIONAL_INFO.PROJECT"] mat-icon',
      ) as HTMLElement;
    const showProject = (project: object): void => {
      projects().set([{ id: 'p1', title: 'Desk App', ...project }]);
      componentRef.setInput('task', { ...MOCK_TASK, projectId: 'p1' });
      fixture.detectChanges();
    };

    afterEach(() => projects().set([]));

    it("shows the project's emoji icon in the emoji font", () => {
      showProject({ icon: '🚀', theme: { primary: '#e0603a' } });

      expect(icon().textContent?.trim()).toBe('🚀');
      expect(icon().classList).toContain('project-icon-emoji');
    });

    it('shows the default project icon in the project color when none is set', () => {
      showProject({ icon: null, theme: { primary: 'rgb(224, 96, 58)' } });

      expect(icon().textContent?.trim()).toBe('list_alt');
      expect(icon().style.color).toBe('rgb(224, 96, 58)');
      expect(icon().classList).not.toContain('project-icon-emoji');
    });
  });

  describe('priority row icon', () => {
    const title = (): HTMLElement =>
      (fixture.nativeElement as HTMLElement).querySelector(
        '.input-item__title[title="F.TASK.CMP.PRIORITY"]',
      ) as HTMLElement;

    it('shows the coloured priority icon instead of a generic one', () => {
      componentRef.setInput('task', { ...MOCK_TASK, priority: 3 });
      fixture.detectChanges();

      expect(
        title().querySelector('task-priority-indicator')?.getAttribute('data-priority'),
      ).toBe('3');
      expect(
        fixture.nativeElement.querySelector(
          '.input-item__title[title="F.TASK.CMP.PRIORITY"] + .input-item__value task-priority-indicator',
        ),
      ).toBeNull();
    });

    // The chevrons preset's "High" glyph would read as a set priority.
    it('shows the generic priority icon while none is set', () => {
      componentRef.setInput('task', { ...MOCK_TASK, priority: undefined });
      fixture.detectChanges();

      expect(title().querySelector('task-priority-indicator')).toBeNull();
      expect(title().querySelector('mat-icon')?.textContent?.trim()).toBe(
        'priority_high',
      );
    });
  });

  describe('priority and repeat rows', () => {
    it('sets the chosen priority and skips an unchanged one', () => {
      component.setPriority(2);
      expect(mockTaskService.update).toHaveBeenCalledWith(MOCK_TASK.id, { priority: 2 });

      mockTaskService.update.calls.reset();
      componentRef.setInput('task', { ...MOCK_TASK, priority: 2 });
      component.setPriority(2);
      expect(mockTaskService.update).not.toHaveBeenCalled();
    });

    // Same rule as the schedule dialog's repeat field.
    it('offers repeat only for top-level tasks that are not issues', () => {
      expect(component.canRepeat()).toBeTrue();
      componentRef.setInput('task', { ...MOCK_TASK, parentId: 'P' });
      expect(component.canRepeat()).toBeFalse();
      componentRef.setInput('task', { ...MOCK_TASK, issueId: 'I-1' });
      expect(component.canRepeat()).toBeFalse();
    });
  });

  describe('parent row of a sub-subtask', () => {
    beforeEach(() => {
      const nested = TestBed.inject(NestedTaskService);
      (nested.targetById as WritableSignal<Record<string, string | undefined>>).set({
        G: 'M',
      });
      mockTaskService.getByIdWithSubTaskData$.and.callFake((id: string) =>
        of({ ...MOCK_TASK, id, title: id === 'M' ? 'Middle' : 'Root' }),
      );
      mockTaskService.setSelectedIdToParentAndSwitchContextIfNecessary.and.resolveTo();
    });

    it('names the middle task as parent', async () => {
      componentRef.setInput('task', { ...MOCK_TASK, id: 'G', parentId: 'R' });
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      expect(fixture.nativeElement.textContent).toContain('Middle');
      expect(fixture.nativeElement.textContent).not.toContain('Root');
    });

    it('opens the middle task, and the stored parent for a plain subtask', async () => {
      for (const [id, shownParentId] of [
        ['G', 'M'],
        ['S', 'R'],
      ]) {
        componentRef.setInput('task', { ...MOCK_TASK, id, parentId: 'R' });

        await component.openParent();

        expect(
          mockTaskService.setSelectedIdToParentAndSwitchContextIfNecessary,
        ).toHaveBeenCalledWith(jasmine.objectContaining({ id }), shownParentId);
      }
    });
  });

  describe('title editor sizing (#9641)', () => {
    // task-title sizes its edit box from an invisible .height-measure span and
    // overlays an absolutely positioned, overflow:hidden textarea on it. If the
    // panel styles the textarea differently from the measurer, the text wraps
    // to more lines than the box is tall, and because focusing moves the caret
    // to the end the textarea scrolls down — hiding the start of a long title
    // with no way to scroll back.
    const LONG_TITLE =
      'Test1 Test2 Test3 Test4 Test Test Test Test Test Test Test Test Test Test Test Test';

    const startEditingTitle = (): { textarea: HTMLElement; measurer: HTMLElement } => {
      const titleEl = fixture.nativeElement.querySelector('task-title') as HTMLElement;
      titleEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      fixture.detectChanges();

      const textarea = titleEl.querySelector('textarea') as HTMLElement | null;
      const measurer = titleEl.querySelector('.height-measure') as HTMLElement | null;
      expect(textarea).toBeTruthy();
      expect(measurer).toBeTruthy();
      return { textarea: textarea as HTMLElement, measurer: measurer as HTMLElement };
    };

    beforeEach(() => {
      componentRef.setInput('task', { ...MOCK_TASK, title: LONG_TITLE });
      // Phone-width viewport: a long title has to wrap for the bug to show.
      fixture.nativeElement.style.width = '360px';
      fixture.detectChanges();
    });

    it('renders the title textarea with the same text metrics as its measurer', () => {
      const { textarea, measurer } = startEditingTitle();

      expect(getComputedStyle(textarea).fontWeight).toBe(
        getComputedStyle(measurer).fontWeight,
      );
    });

    it('does not clip the title textarea below its own content height', () => {
      const words = LONG_TITLE.split(' ');
      const clipped: string[] = [];

      for (let wordCount = 4; wordCount <= words.length; wordCount++) {
        const title = words.slice(0, wordCount).join(' ');
        componentRef.setInput('task', { ...MOCK_TASK, title });
        fixture.detectChanges();
        const { textarea } = startEditingTitle();
        if (textarea.scrollHeight > textarea.clientHeight) {
          clipped.push(
            `${title} (${textarea.scrollHeight}px content in ${textarea.clientHeight}px box)`,
          );
        }
      }

      expect(clipped).toEqual([]);
    });
  });

  describe('history entry on destroy', () => {
    // ngOnInit pushed the panel's history entry, so it is the current one here
    it('pops the panel history entry when the panel just closes', () => {
      const back = spyOn(window.history, 'back');
      fixture.destroy();
      expect(back).toHaveBeenCalledTimes(1);
    });

    it('keeps history alone while a router navigation is in flight', () => {
      // a popstate here would cancel the navigation that closed the panel
      const back = spyOn(window.history, 'back');
      currentNavigation.set({} as Navigation);
      fixture.destroy();
      expect(back).not.toHaveBeenCalled();
    });
  });

  describe('convertChecklistToSubTasks', () => {
    it('calls markdownPasteService.convertChecklistToSubTasks with emitted notes for a parent task', () => {
      componentRef.setInput('task', {
        ...MOCK_TASK,
        id: 'task-1',
        notes: '',
      });
      component.convertChecklistToSubTasks('- [ ] item 1\n- [ ] item 2');
      expect(mockMarkdownPasteService.convertChecklistToSubTasks).toHaveBeenCalledWith(
        'task-1',
        '- [ ] item 1\n- [ ] item 2',
      );
      expect(component.subtasksExpanded()).toBeTrue();
    });

    it('unhides subtasks if subtask mode was HideAll', () => {
      componentRef.setInput('task', {
        ...MOCK_TASK,
        id: 'task-1',
        notes: '- [ ] item 1',
        _hideSubTasksMode: 2, // HideSubTasksMode.HideAll
      });
      component.convertChecklistToSubTasks('- [ ] item 1');
      expect(mockTaskService.showSubTasks).toHaveBeenCalledWith('task-1');
    });

    it('does not call convertChecklistToSubTasks when task is a subtask', () => {
      componentRef.setInput('task', {
        ...MOCK_TASK,
        id: 'subtask-1',
        parentId: 'parent-1',
        notes: '- [ ] item 1',
      });
      component.convertChecklistToSubTasks('- [ ] item 1');
      expect(mockMarkdownPasteService.convertChecklistToSubTasks).not.toHaveBeenCalled();
    });
  });
});

const fakeTask = (id: string): TaskWithSubTasks =>
  ({ id, subTasks: [], tagIds: [] }) as unknown as TaskWithSubTasks;

/**
 * Regression coverage for the #6578 stale-focus race: a deferred auto-focus
 * scheduled while the panel showed one task must not steal focus once the
 * panel has switched to a different task (e.g. the user arrow-navigated the
 * list). The e2e suite only surfaces this under load, so the timing is proven
 * deterministically here with fakeAsync.
 */
describe('TaskDetailPanelComponent stale-focus guard', () => {
  let component: TaskDetailPanelComponent;
  let fixture: ComponentFixture<TaskDetailPanelComponent>;

  const makeItem = (): TaskDetailItemComponent =>
    ({
      elementRef: { nativeElement: { focus: jasmine.createSpy('focus') } },
    }) as unknown as TaskDetailItemComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TaskDetailPanelComponent],
      providers: [
        provideEmptyNestedTaskService(),
        {
          provide: TaskService,
          useValue: {
            taskDetailPanelTargetPanel$: EMPTY,
            selectedTaskId: () => undefined,
            getByIdWithSubTaskData$: () => of(null),
            update: () => undefined,
            setSelectedId: () => undefined,
            focusTaskIfPossible: () => undefined,
          },
        },
        { provide: TaskAttachmentService, useValue: {} },
        { provide: MarkdownPasteService, useValue: {} },
        { provide: ClipboardImageService, useValue: {} },
        { provide: LayoutService, useValue: { isXs: () => false } },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: () => ({}),
            misc: () => ({}),
            tasks: () => ({ isMarkdownFormattingInNotesEnabled: false }),
          },
        },
        { provide: IssueService, useValue: { getById$: () => of(null) } },
        {
          provide: TaskRepeatCfgService,
          useValue: { getTaskRepeatCfgByIdAllowUndefined$: () => of(null) },
        },
        { provide: DateTimeFormatService, useValue: { currentLocale: () => 'en-US' } },
        { provide: MatDialog, useValue: {} },
        { provide: Store, useValue: { select: () => EMPTY, dispatch: () => undefined } },
        { provide: TranslateService, useValue: { instant: (k: string) => k } },
        { provide: MentionConfigService, useValue: { mentionConfig$: EMPTY } },
        ...PROJECT_ROW_PROVIDERS,
      ],
    })
      // Drop the real template/child components — only the focus timing logic is under test.
      .overrideComponent(TaskDetailPanelComponent, {
        set: { template: '', imports: [], schemas: [NO_ERRORS_SCHEMA] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(TaskDetailPanelComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('task', fakeTask('B'));
    fixture.detectChanges();
  });

  it('does not auto-focus the panel when the task changed before the timer fires', fakeAsync(() => {
    // One rendered item so the unguarded code path *would* call focusItem.
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [makeItem()];
    const focusItemSpy = spyOn(component, 'focusItem');

    // Scheduled while showing task B...
    (component as unknown as { _focusFirst: () => void })._focusFirst();
    // ...then the user navigates the list to task A before the 150ms timer fires.
    fixture.componentRef.setInput('task', fakeTask('A'));

    tick(200);

    expect(focusItemSpy).not.toHaveBeenCalled();
  }));

  it('auto-focuses the first item when the task is unchanged', fakeAsync(() => {
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [makeItem()];
    const focusItemSpy = spyOn(component, 'focusItem');

    (component as unknown as { _focusFirst: () => void })._focusFirst();

    tick(200);

    expect(focusItemSpy).toHaveBeenCalled();
  }));

  it('focusItem does not steal focus once the panel switched tasks', fakeAsync(() => {
    const item = makeItem();
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [item];

    component.focusItem(item, 0);
    fixture.componentRef.setInput('task', fakeTask('A'));

    tick(50);

    expect(item.elementRef.nativeElement.focus).not.toHaveBeenCalled();
  }));

  // A late panel auto-focus must not blur an open "add subtask" draft: it left
  // "Add subtask" silently broken when opened from the Planner under load
  // (#8617/#8630). The draft here is not rendered yet — the actual race.
  it('does not steal focus from an add-subtask draft that owns focus', fakeAsync(() => {
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [makeItem()];
    const focusItemSpy = spyOn(component, 'focusItem');

    // The user opened the inline draft (it owns focus)...
    component.isAddSubtaskInputVisible.set(true);
    // ...then the on-open auto-focus timer fires late.
    (component as unknown as { _focusFirst: () => void })._focusFirst();

    tick(200);

    expect(focusItemSpy).not.toHaveBeenCalled();
  }));

  // A draft with text stays open after losing focus, so suppressing on its mere
  // existence would disable every deferred panel focus for the rest of the
  // task's session (keyboard nav dropping to <body>).
  it('still focuses the panel item when an open draft no longer holds focus', fakeAsync(() => {
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [makeItem()];
    const focusItemSpy = spyOn(component, 'focusItem');
    const draftInput = document.createElement('input');
    document.body.appendChild(draftInput);
    // A rendered draft input that something else has focus over.
    (
      component as unknown as {
        addSubtaskInput: () => { inputEl: () => { nativeElement: HTMLInputElement } };
      }
    ).addSubtaskInput = () => ({ inputEl: () => ({ nativeElement: draftInput }) });
    component.isAddSubtaskInputVisible.set(true);

    (component as unknown as { _focusFirst: () => void })._focusFirst();

    tick(200);

    expect(focusItemSpy).toHaveBeenCalled();
    draftInput.remove();
  }));

  // Escape in the notes editor blurs it and hands focus back to the notes item
  // 150ms later. Clicking straight back into the editor inside that window must
  // not have the caret yanked out again by the pending timer.
  it('does not steal focus from a text field focused while the timer is pending', fakeAsync(() => {
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [makeItem()];
    const focusItemSpy = spyOn(component, 'focusItem');
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    editable.tabIndex = 0;
    document.body.appendChild(editable);

    (component as unknown as { _focusFirst: () => void })._focusFirst();
    // ...the user clicks back into the editor before the timer fires.
    editable.focus();

    tick(200);

    expect(focusItemSpy).not.toHaveBeenCalled();
    editable.remove();
  }));

  // The on-open auto-focus fires 200ms+ after opening, later under load. A
  // sub-task row focused in the panel by then must keep focus, or the next
  // task shortcut (e.g. Ctrl+Alt+ArrowUp) finds no focused task.
  it('does not steal focus from a panel sub-task focused while the timer is pending', fakeAsync(() => {
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [makeItem()];
    const focusItemSpy = spyOn(component, 'focusItem');
    const subTask = document.createElement('task');
    subTask.tabIndex = 0;
    fixture.nativeElement.appendChild(subTask);

    (component as unknown as { _focusFirst: () => void })._focusFirst();
    subTask.focus();

    tick(200);

    expect(focusItemSpy).not.toHaveBeenCalled();
    subTask.remove();
  }));

  // Opening the panel with `i` leaves focus on the main-list row; the on-open
  // auto-focus must still move into the panel.
  it('still focuses the panel item when a main-list task row holds focus', fakeAsync(() => {
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [makeItem()];
    const focusItemSpy = spyOn(component, 'focusItem');
    const listTask = document.createElement('task');
    listTask.tabIndex = 0;
    document.body.appendChild(listTask);
    listTask.focus();

    (component as unknown as { _focusFirst: () => void })._focusFirst();

    tick(200);

    expect(focusItemSpy).toHaveBeenCalled();
    listTask.remove();
  }));

  it('still focuses the panel item when focus is not in a text field', fakeAsync(() => {
    (component as unknown as { itemEls: () => TaskDetailItemComponent[] }).itemEls =
      () => [makeItem()];
    const focusItemSpy = spyOn(component, 'focusItem');
    const item = document.createElement('div');
    item.tabIndex = 0;
    document.body.appendChild(item);

    (component as unknown as { _focusFirst: () => void })._focusFirst();
    item.focus();

    tick(200);

    expect(focusItemSpy).toHaveBeenCalled();
    item.remove();
  }));

  describe('onItemKeyPress', () => {
    let items: { focusEl: jasmine.Spy; elementRef: { nativeElement: HTMLElement } }[];

    beforeEach(() => {
      items = [0, 1, 2].map(() => ({
        focusEl: jasmine.createSpy(),
        elementRef: { nativeElement: document.createElement('div') },
      }));
      (component as unknown as { itemEls: () => unknown[] }).itemEls = () => items;
    });

    it('moves to the next item on ArrowDown', () => {
      component.onItemKeyPress(new KeyboardEvent('keydown', { key: 'ArrowDown' }));

      expect(component.panelState.selectedItemIndex()).toBe(1);
      expect(items[1].focusEl).toHaveBeenCalled();
    });

    // Ctrl+Alt+ArrowDown (move to bottom) on a panel sub-task must keep focus
    // on the sub-task, or the task shortcut finds no focused task.
    it('ignores ArrowDown with a modifier key', () => {
      component.onItemKeyPress(
        new KeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true, altKey: true }),
      );

      expect(component.panelState.selectedItemIndex()).toBe(0);
      expect(items[1].focusEl).not.toHaveBeenCalled();
    });

    // Rows come and go (the tag placeholder becomes the editor), so the stored index can
    // point at another item than the one the key was pressed on.
    it('moves on from the item the key was pressed on, not a stale index', () => {
      const fromEl = items[1].elementRef.nativeElement;
      fromEl.addEventListener('keydown', (ev) => component.onItemKeyPress(ev));

      fromEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' }));

      expect(component.panelState.selectedItemIndex()).toBe(2);
      expect(items[2].focusEl).toHaveBeenCalled();
    });
  });
});

// Opening the notes panel via a checklist's progress badge routes through
// TaskDetailTargetPanel.Notes. It must not auto-focus the notes editor: doing
// both briefly flashed the raw "- [ ] " source before focusItem() blurred it
// back. (These specs run the markdown-formatting-off path, so "not focused"
// means the preview stays up; on the default path it means the live editor
// keeps its syntax hidden.)
describe('TaskDetailPanelComponent notes target does not auto-edit', () => {
  let component: TaskDetailPanelComponent;
  let fixture: ComponentFixture<TaskDetailPanelComponent>;

  const makeItem = (): TaskDetailItemComponent =>
    ({
      elementRef: { nativeElement: { focus: jasmine.createSpy('focus') } },
    }) as unknown as TaskDetailItemComponent;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TaskDetailPanelComponent],
      providers: [
        provideEmptyNestedTaskService(),
        {
          provide: TaskService,
          useValue: {
            taskDetailPanelTargetPanel$: of(TaskDetailTargetPanel.Notes),
            selectedTaskId: () => 'B',
            getByIdWithSubTaskData$: () => of(null),
            update: () => undefined,
            setSelectedId: () => undefined,
            focusTaskIfPossible: () => undefined,
          },
        },
        { provide: TaskAttachmentService, useValue: {} },
        { provide: MarkdownPasteService, useValue: {} },
        { provide: ClipboardImageService, useValue: {} },
        { provide: LayoutService, useValue: { isXs: () => false } },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: () => ({}),
            misc: () => ({}),
            tasks: () => ({ isMarkdownFormattingInNotesEnabled: false }),
          },
        },
        { provide: IssueService, useValue: { getById$: () => of(null) } },
        {
          provide: TaskRepeatCfgService,
          useValue: { getTaskRepeatCfgByIdAllowUndefined$: () => of(null) },
        },
        { provide: DateTimeFormatService, useValue: { currentLocale: () => 'en-US' } },
        { provide: MatDialog, useValue: {} },
        { provide: Store, useValue: { select: () => EMPTY, dispatch: () => undefined } },
        { provide: TranslateService, useValue: { instant: (k: string) => k } },
        { provide: MentionConfigService, useValue: { mentionConfig$: EMPTY } },
        ...PROJECT_ROW_PROVIDERS,
      ],
    })
      .overrideComponent(TaskDetailPanelComponent, {
        set: { template: '', imports: [], schemas: [NO_ERRORS_SCHEMA] },
      })
      .compileComponents();
  });

  // The fixture is created INSIDE fakeAsync on purpose. The suite runs zoneless
  // (src/test.ts provides provideZonelessChangeDetection globally), and
  // ComponentFixture.autoDetectDefault is `true` whenever zoneless is enabled —
  // so createComponent()/setInput() schedule an ApplicationRef tick. Created in
  // the async beforeEach, that tick can fire before the spec body, running
  // ngAfterViewInit outside the fake zone: its delay(50) then registers a REAL
  // timer that tick() can never flush, and the focusItem spy is installed too
  // late to observe the call. That is an order/load-dependent flake that fails
  // roughly like "focusItem ... was never called" (it defeated an earlier
  // tick(50) -> tick(100) fix, because the timer was never in the fake clock).
  it('focuses the notes section without entering edit mode', fakeAsync(() => {
    fixture = TestBed.createComponent(TaskDetailPanelComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('task', fakeTask('B'));

    // Provide a notes wrapper so the real focus path (not the devError branch) runs.
    const noteItem = makeItem();
    (
      component as unknown as { noteWrapperElRef: () => TaskDetailItemComponent }
    ).noteWrapperElRef = () => noteItem;
    const focusItemSpy = spyOn(component, 'focusItem');

    fixture.detectChanges(); // ngAfterViewInit subscribes; target emits after delay(50)
    // Advance beyond the delay instead of relying on tasks scheduled for the
    // exact same virtual timestamp.
    tick(100);

    // The notes section is focused...
    expect(focusItemSpy).toHaveBeenCalledWith(noteItem);
    // ...but the editor is NOT auto-opened (no raw-text flash).
    expect(component.panelState.isFocusNotes()).toBe(false);
  }));
});

/**
 * Coverage for adding a sub-task while the detail panel is open. When focus is
 * inside the panel the global task-shortcut handler can't resolve a focused
 * task, so the panel routes the add-subtask shortcut itself. Focusing the new
 * sub-task is handled by TaskService.focusTaskById (covered separately).
 */
describe('TaskDetailPanelComponent add sub-task', () => {
  let fixture: ComponentFixture<TaskDetailPanelComponent>;
  let component: TaskDetailPanelComponent;
  let addSubTaskToSpy: jasmine.Spy;

  const keydown = (
    key: string,
    target: HTMLElement,
    init: KeyboardEventInit = {},
  ): KeyboardEvent => {
    const ev = new KeyboardEvent('keydown', {
      key,
      code: `Key${key.toUpperCase()}`,
      bubbles: true,
      ...init,
    });
    Object.defineProperty(ev, 'target', { value: target, configurable: true });
    return ev;
  };

  beforeEach(async () => {
    addSubTaskToSpy = jasmine.createSpy('addSubTaskTo').and.returnValue('new-sub-id');

    await TestBed.configureTestingModule({
      imports: [TaskDetailPanelComponent],
      providers: [
        provideEmptyNestedTaskService(),
        {
          provide: TaskService,
          useValue: {
            taskDetailPanelTargetPanel$: EMPTY,
            selectedTaskId: () => undefined,
            getByIdWithSubTaskData$: () => of(null),
            update: () => undefined,
            setSelectedId: () => undefined,
            focusTaskIfPossible: () => undefined,
            addSubTaskTo: addSubTaskToSpy,
            showSubTasks: () => undefined,
            focusTaskById: () => undefined,
          },
        },
        { provide: TaskAttachmentService, useValue: {} },
        { provide: MarkdownPasteService, useValue: {} },
        { provide: ClipboardImageService, useValue: {} },
        { provide: LayoutService, useValue: { isXs: () => false } },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: () => ({
              keyboard: { taskAddSubTask: 'a', taskAddSubTaskUnder: 'Alt+A' },
            }),
            misc: () => ({}),
            tasks: () => ({ isMarkdownFormattingInNotesEnabled: false }),
          },
        },
        { provide: IssueService, useValue: { getById$: () => of(null) } },
        {
          provide: TaskRepeatCfgService,
          useValue: { getTaskRepeatCfgByIdAllowUndefined$: () => of(null) },
        },
        { provide: DateTimeFormatService, useValue: { currentLocale: () => 'en-US' } },
        { provide: MatDialog, useValue: {} },
        { provide: Store, useValue: { select: () => EMPTY, dispatch: () => undefined } },
        { provide: TranslateService, useValue: { instant: (k: string) => k } },
        { provide: MentionConfigService, useValue: { mentionConfig$: EMPTY } },
        ...PROJECT_ROW_PROVIDERS,
      ],
    })
      .overrideComponent(TaskDetailPanelComponent, {
        set: { template: '', imports: [], schemas: [NO_ERRORS_SCHEMA] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(TaskDetailPanelComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('task', fakeTask('P'));
    fixture.detectChanges();
  });

  it('shows the inline subtask input in the panel for a top-level task', () => {
    component.addSubTask();
    // The input is hosted by the panel itself (not delegated to a <task> row),
    // so it works regardless of which view opened the panel (#8617).
    expect(component.isAddSubtaskInputVisible()).toBe(true);
    expect(addSubTaskToSpy).not.toHaveBeenCalled();
  });

  it('commits an open draft when the "Add subtask" button is clicked again', () => {
    const draft = jasmine.createSpyObj<AddSubtaskInputComponent>('draft', [
      'onSubmitClick',
      'focus',
    ]);
    spyOn(component, 'addSubtaskInput').and.returnValue(draft);

    component.onAddSubTaskBtnClick();
    expect(draft.onSubmitClick).not.toHaveBeenCalled();

    component.onAddSubTaskBtnClick();
    expect(draft.onSubmitClick).toHaveBeenCalledTimes(1);
    expect(component.isAddSubtaskInputVisible()).toBe(true);
  });

  it('leaves an open draft pending when the add-subtask shortcut is used', () => {
    const draft = jasmine.createSpyObj<AddSubtaskInputComponent>('draft', [
      'onSubmitClick',
      'focus',
    ]);
    spyOn(component, 'addSubtaskInput').and.returnValue(draft);

    component.addSubTask();
    component.addSubTask();

    expect(draft.onSubmitClick).not.toHaveBeenCalled();
    expect(component.isAddSubtaskInputVisible()).toBe(true);
  });

  it('creates a sibling directly when adding a subtask from a subtask panel', () => {
    const subFixture = TestBed.createComponent(TaskDetailPanelComponent);
    const subComponent = subFixture.componentInstance;
    subFixture.componentRef.setInput('task', {
      id: 'SUB',
      parentId: 'P',
      subTasks: [],
      tagIds: [],
    } as unknown as TaskWithSubTasks);
    subFixture.detectChanges();

    subComponent.addSubTask();

    expect(addSubTaskToSpy).toHaveBeenCalledWith('P', {});
    expect(subComponent.isAddSubtaskInputVisible()).toBe(false);
  });

  it('keeps the shortcut sibling in the nested group of a sub-subtask panel', () => {
    (
      TestBed.inject(NestedTaskService).targetById as WritableSignal<
        Record<string, string | undefined>
      >
    ).set({ G: 'M' });
    const subFixture = TestBed.createComponent(TaskDetailPanelComponent);
    subFixture.componentRef.setInput('task', {
      id: 'G',
      parentId: 'R',
      subTasks: [],
      tagIds: [],
    } as unknown as TaskWithSubTasks);

    subFixture.componentInstance.addSubTask();

    expect(addSubTaskToSpy).toHaveBeenCalledWith('R', { nestedUnderId: 'M' });
  });

  it('opens the draft for a sub-subtask from a subtask panel section', () => {
    const subFixture = TestBed.createComponent(TaskDetailPanelComponent);
    const subComponent = subFixture.componentInstance;
    subFixture.componentRef.setInput('task', {
      id: 'SUB',
      parentId: 'P',
      subTasks: [],
      tagIds: [],
    } as unknown as TaskWithSubTasks);

    expect(subComponent.isShowSubTasksPanel()).toBeTruthy();
    subComponent.openSubtaskInput();

    expect(subComponent.isAddSubtaskInputVisible()).toBe(true);
    expect(addSubTaskToSpy).not.toHaveBeenCalled();
  });

  it('shows no subtask section on a sub-subtask panel', () => {
    (
      TestBed.inject(NestedTaskService).targetById as WritableSignal<
        Record<string, string | undefined>
      >
    ).set({ G: 'M' });
    const subFixture = TestBed.createComponent(TaskDetailPanelComponent);
    subFixture.componentRef.setInput('task', {
      id: 'G',
      parentId: 'R',
      subTasks: [],
      tagIds: [],
    } as unknown as TaskWithSubTasks);

    expect(subFixture.componentInstance.isShowSubTasksPanel()).toBeFalsy();
  });

  it('shows no subtask section where a link chain makes nesting impossible', () => {
    // Such a task shows flat, so it has no target, but can't hold a subtask.
    spyOn(TestBed.inject(NestedTaskService), 'canAddUnder').and.returnValue(false);
    const subFixture = TestBed.createComponent(TaskDetailPanelComponent);
    subFixture.componentRef.setInput('task', {
      id: 'G',
      parentId: 'R',
      subTasks: [],
      tagIds: [],
    } as unknown as TaskWithSubTasks);

    expect(subFixture.componentInstance.isShowSubTasksPanel()).toBeFalsy();
  });

  it('hides the input again when it is closed', () => {
    component.addSubTask();
    expect(component.isAddSubtaskInputVisible()).toBe(true);
    component.onAddSubtaskInputClosed('blur');
    expect(component.isAddSubtaskInputVisible()).toBe(false);
  });

  it('focuses the last panel subtask on previous navigation', fakeAsync(() => {
    const lastSubtask = document.createElement('task');
    lastSubtask.tabIndex = 0;
    fixture.nativeElement.append(lastSubtask);
    component.isAddSubtaskInputVisible.set(true);

    component.onAddSubtaskInputClosed('prev');
    tick();

    expect(document.activeElement).toBe(lastSubtask);
  }));

  it('focuses the next main-list task on next navigation', fakeAsync(() => {
    const mainList = document.createElement('div');
    const parentTask = document.createElement('task');
    const mainSubtask = document.createElement('task');
    const nextTask = document.createElement('task');
    parentTask.id = 't-P';
    parentTask.tabIndex = 0;
    mainSubtask.tabIndex = 0;
    nextTask.tabIndex = 0;
    parentTask.append(mainSubtask);
    mainList.append(parentTask, nextTask);
    document.body.append(mainList);
    component.isAddSubtaskInputVisible.set(true);

    component.onAddSubtaskInputClosed('next');
    tick();

    expect(document.activeElement).toBe(nextTask);
    mainList.remove();
  }));

  it('keeps focus on the last panel subtask when there is no next task', fakeAsync(() => {
    const mainParentTask = document.createElement('task');
    const panelSubtask = document.createElement('task');
    mainParentTask.id = 't-P';
    mainParentTask.tabIndex = 0;
    panelSubtask.tabIndex = 0;
    document.body.append(mainParentTask);
    fixture.nativeElement.append(panelSubtask);
    component.isAddSubtaskInputVisible.set(true);

    component.onAddSubtaskInputClosed('next');
    tick();

    expect(document.activeElement).toBe(panelSubtask);
    mainParentTask.remove();
  }));

  it('returns focus to the retained parent button when the parent has no native row', fakeAsync(() => {
    const parentButton = document.createElement('button');
    parentButton.id = 'task-focus-P';
    document.body.append(parentButton);

    try {
      component.isAddSubtaskInputVisible.set(true);
      component.onAddSubtaskInputClosed('prev');
      tick();

      expect(document.activeElement).toBe(parentButton);
    } finally {
      parentButton.remove();
    }
  }));

  it('routes the add-subtask shortcut to addSubTask (with prevent/stopPropagation)', () => {
    spyOn(component, 'addSubTask');
    const ev = keydown('a', document.createElement('div'));
    const preventSpy = spyOn(ev, 'preventDefault');
    const stopSpy = spyOn(ev, 'stopPropagation');

    component.onKeydown(ev);

    expect(component.addSubTask).toHaveBeenCalled();
    expect(preventSpy).toHaveBeenCalled();
    expect(stopSpy).toHaveBeenCalled();
  });

  it('leaves the add-subtask shortcut on a nested row to the group it sits in', () => {
    let isInGroup = true;
    TestBed.inject(TaskFocusService).lastFocusedTaskComponent.set({
      openNestedGroupDraft: () => isInGroup,
    } as TaskComponent);

    component.onKeydown(keydown('a', document.createElement('task')));
    expect(component.isAddSubtaskInputVisible()).toBe(false);

    // Any other row is next to the ones the section adds.
    isInGroup = false;
    component.onKeydown(keydown('a', document.createElement('task')));
    expect(component.isAddSubtaskInputVisible()).toBe(true);
    expect(addSubTaskToSpy).not.toHaveBeenCalled();
  });

  describe('the shortcut that adds under the task', () => {
    const openSubtaskPanel = (): TaskDetailPanelComponent => {
      const subFixture = TestBed.createComponent(TaskDetailPanelComponent);
      subFixture.componentRef.setInput('task', {
        id: 'SUB',
        parentId: 'P',
        subTasks: [],
        tagIds: [],
      } as unknown as TaskWithSubTasks);
      return subFixture.componentInstance;
    };

    it('opens the draft in the panel of a subtask', () => {
      const panel = openSubtaskPanel();
      const ev = keydown('a', document.createElement('div'), { altKey: true });
      const stopSpy = spyOn(ev, 'stopPropagation');

      panel.onKeydown(ev);

      expect(panel.isAddSubtaskInputVisible()).toBe(true);
      expect(stopSpy).toHaveBeenCalled();
      expect(addSubTaskToSpy).not.toHaveBeenCalled();
    });

    it('opens nothing where a subtask cannot hold another', () => {
      spyOn(TestBed.inject(NestedTaskService), 'checkCanAddUnder').and.returnValue(false);
      const panel = openSubtaskPanel();

      panel.onKeydown(keydown('a', document.createElement('div'), { altKey: true }));

      expect(panel.isAddSubtaskInputVisible()).toBe(false);
    });

    it('leaves it to a focused task row in the panel', () => {
      const panel = openSubtaskPanel();
      const ev = keydown('a', document.createElement('task'), { altKey: true });
      const stopSpy = spyOn(ev, 'stopPropagation');

      panel.onKeydown(ev);

      expect(panel.isAddSubtaskInputVisible()).toBe(false);
      expect(stopSpy).not.toHaveBeenCalled();
    });
  });

  it('does not route the shortcut while typing in an input', () => {
    spyOn(component, 'addSubTask');
    component.onKeydown(keydown('a', document.createElement('textarea')));
    expect(component.addSubTask).not.toHaveBeenCalled();
  });
});
