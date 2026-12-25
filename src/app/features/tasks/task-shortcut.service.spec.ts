import { TestBed } from '@angular/core/testing';
import { TaskShortcutService } from './task-shortcut.service';
import { TaskFocusService } from './task-focus.service';
import { TaskService } from './task.service';
import { GlobalConfigService } from '../config/global-config.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { signal } from '@angular/core';
import { TaskMultiSelectService } from './task-multi-select.service';
import { TaskBulkActionService } from './task-bulk-action.service';
import { of } from 'rxjs';
import { Task, TaskWithSubTasks } from './task.model';

describe('TaskShortcutService', () => {
  let service: TaskShortcutService;
  let mockTaskFocusService: {
    focusedTaskId: ReturnType<typeof signal<string | null>>;
    lastFocusedTaskComponent: ReturnType<typeof signal<any>>;
  };
  let mockTaskService: jasmine.SpyObj<TaskService> & {
    selectedTaskId: ReturnType<typeof signal<string | null>>;
    currentTaskId: ReturnType<typeof signal<string | null>>;
  };
  let mockConfigService: {
    cfg: ReturnType<typeof signal<any>>;
    appFeatures: ReturnType<typeof signal<any>>;
  };
  let mockMultiSelect: {
    isActive: ReturnType<typeof signal<boolean>>;
    isSelecting: ReturnType<typeof signal<boolean>>;
    count: ReturnType<typeof signal<number>>;
    has: jasmine.Spy;
    focusedRowId: () => string | null;
    toggle: jasmine.Spy;
    selectAllInListOfFocused: jasmine.Spy;
    clear: jasmine.Spy;
    extendFromFocused: jasmine.Spy;
    requestMenuOpen: jasmine.Spy;
  };
  let mockBulkActions: Record<string, jasmine.Spy>;
  const mockLayoutService = {
    isShowAddTaskBar: signal(false),
    isMobileSideNavOpen: signal(false),
  };

  const defaultKeyboardConfig = {
    togglePlay: 'Y',
    taskEditTitle: 'Enter',
    taskToggleDetailPanelOpen: 'I',
    taskOpenNotesPanel: 'N',
    taskOpenNotesFullscreen: 'Shift+N',
    taskOpenEstimationDialog: 'T',
    taskSchedule: 'S',
    taskScheduleDeadline: 'Shift+S',
    taskToggleDone: 'D',
    taskToggleWontDo: 'Shift+W',
    taskAddSubTask: 'A',
    taskAddSubTaskUnder: 'Alt+A',
    taskIndent: 'Alt+Shift+ArrowRight',
    taskOutdent: 'Alt+Shift+ArrowLeft',
    taskDuplicate: 'Ctrl+D',
    taskAddAttachment: null,
    taskDelete: 'Backspace',
    taskMoveToProject: 'P',
    taskEditTags: 'G',
    taskToggleSelect: 'X',
    taskOpenContextMenu: null,
    moveToBacklog: 'B',
    taskScheduleToday: 'F',
    selectPreviousTask: 'K',
    selectNextTask: 'J',
    collapseSubTasks: 'H',
    expandSubTasks: 'L',
    moveTaskUp: null,
    moveTaskDown: null,
    moveTaskToTop: null,
    moveTaskToBottom: null,
  };

  const createKeyboardEvent = (
    key: string,
    code?: string,
    init: KeyboardEventInit = {},
  ): KeyboardEvent => {
    return new KeyboardEvent('keydown', {
      key,
      code: code || (key.length === 1 ? `Key${key.toUpperCase()}` : key),
      bubbles: true,
      cancelable: true,
      ...init,
    });
  };

  beforeEach(() => {
    // Create signal-based mocks
    mockTaskFocusService = {
      focusedTaskId: signal<string | null>(null),
      lastFocusedTaskComponent: signal<any>(null),
    };

    mockTaskService = {
      selectedTaskId: signal<string | null>(null),
      currentTaskId: signal<string | null>(null),
      setCurrentId: jasmine.createSpy('setCurrentId'),
      toggleStartTask: jasmine.createSpy('toggleStartTask'),
      scheduleForTodayById: jasmine.createSpy('scheduleForTodayById'),
      focusLastFocusedTask: jasmine.createSpy('focusLastFocusedTask'),
      focusFirstTaskIfVisible: jasmine.createSpy('focusFirstTaskIfVisible'),
      focusTaskIfPossible: jasmine.createSpy('focusTaskIfPossible'),
      getByIdWithSubTaskData$: jasmine
        .createSpy('getByIdWithSubTaskData$')
        .and.returnValue(of(null)),
    } as any;

    mockMultiSelect = {
      isActive: signal(false),
      isSelecting: signal(false),
      count: signal(0),
      has: jasmine.createSpy('has').and.returnValue(true),
      // Mirrors the real lookup: the focused <task> outside the detail panel.
      focusedRowId: () => {
        const el = document.activeElement?.closest('task');
        return el && !el.closest('task-detail-panel')
          ? el.getAttribute('data-task-id')
          : null;
      },
      toggle: jasmine.createSpy('toggle'),
      selectAllInListOfFocused: jasmine.createSpy('selectAllInListOfFocused'),
      clear: jasmine.createSpy('clear'),
      extendFromFocused: jasmine.createSpy('extendFromFocused').and.returnValue(null),
      requestMenuOpen: jasmine.createSpy('requestMenuOpen'),
    };
    mockBulkActions = {
      duplicateSelected: jasmine.createSpy('duplicateSelected'),
      toggleDone: jasmine.createSpy('toggleDone'),
      deleteSelected: jasmine.createSpy('deleteSelected'),
      openScheduleDialog: jasmine.createSpy('openScheduleDialog'),
      addToToday: jasmine.createSpy('addToToday'),
    };

    mockConfigService = {
      cfg: signal({
        keyboard: defaultKeyboardConfig,
        appFeatures: {
          isTimeTrackingEnabled: true,
        },
      }),
      appFeatures: signal({
        isTimeTrackingEnabled: true,
      }),
    };

    TestBed.configureTestingModule({
      providers: [
        TaskShortcutService,
        { provide: TaskFocusService, useValue: mockTaskFocusService },
        { provide: TaskService, useValue: mockTaskService },
        { provide: GlobalConfigService, useValue: mockConfigService },
        { provide: LayoutService, useValue: mockLayoutService },
        { provide: TaskMultiSelectService, useValue: mockMultiSelect },
        { provide: TaskBulkActionService, useValue: mockBulkActions },
      ],
    });

    service = TestBed.inject(TaskShortcutService);
  });

  // The shortcut handler now treats the DOM as authoritative for task focus
  // (#8851): a task shortcut only fires when document.activeElement is inside
  // the <task> matching focusedTaskId. Helper stubs both so "a task is focused"
  // tests reflect real focus. activeElement is stubbed directly rather than via
  // el.focus() — headless Chrome only updates activeElement when the test iframe
  // has window focus, which is not guaranteed inside a large suite.
  let focusedTaskEl: HTMLElement | null = null;
  let detailPanelEl: HTMLElement | null = null;
  let activeElementStubbed = false;

  const stubActiveElement = (el: Element | null): void => {
    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      get: () => el,
    });
    activeElementStubbed = true;
  };

  const setFocusedTask = (id: string): HTMLElement => {
    focusedTaskEl = document.createElement('task');
    focusedTaskEl.setAttribute('data-task-id', id);
    document.body.appendChild(focusedTaskEl);
    stubActiveElement(focusedTaskEl);
    mockTaskFocusService.focusedTaskId.set(id);
    return focusedTaskEl;
  };

  afterEach(() => {
    focusedTaskEl?.remove();
    focusedTaskEl = null;
    detailPanelEl?.remove();
    detailPanelEl = null;
    if (activeElementStubbed) {
      delete (document as unknown as { activeElement?: unknown }).activeElement;
      activeElementStubbed = false;
    }
  });

  describe('group header navigation', () => {
    let group: HTMLElement;
    let header: HTMLElement;
    let task: HTMLElement;

    beforeEach(() => {
      group = document.createElement('collapsible');
      group.className = 'is-group';
      header = document.createElement('div');
      header.className = 'collapsible-header';
      header.tabIndex = 0;
      task = document.createElement('task');
      task.tabIndex = 0;
      group.append(header, task);
      document.body.appendChild(group);
      stubActiveElement(header);
    });

    afterEach(() => group.remove());

    it('continues to the next task from a group header with J', () => {
      const focus = spyOn(task, 'focus');
      const event = createKeyboardEvent('j');

      expect(service.handleTaskShortcuts(event)).toBe(true);
      expect(focus).toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
    });

    it('returns to the previous task from a group header with K', () => {
      group.prepend(task);
      const focus = spyOn(task, 'focus');

      expect(service.handleTaskShortcuts(createKeyboardEvent('k'))).toBe(true);
      expect(focus).toHaveBeenCalled();
    });

    it('uses the configured navigation shortcut instead of hardcoded J', () => {
      mockConfigService.cfg.set({
        keyboard: { ...defaultKeyboardConfig, selectNextTask: 'Ctrl+N' },
      });
      const focus = spyOn(task, 'focus');

      expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(false);
      expect(focus).not.toHaveBeenCalled();
      expect(
        service.handleTaskShortcuts(createKeyboardEvent('n', 'KeyN', { ctrlKey: true })),
      ).toBe(true);
      expect(focus).toHaveBeenCalled();
    });

    it('keeps focus on the first header when there is no preceding row', () => {
      const event = createKeyboardEvent('k');
      const focus = spyOn(task, 'focus');

      expect(service.handleTaskShortcuts(event)).toBe(true);
      expect(focus).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
    });

    it('keeps focus on the last header when there is no following row', () => {
      group.prepend(task);
      const event = createKeyboardEvent('j');
      const focus = spyOn(task, 'focus');

      expect(service.handleTaskShortcuts(event)).toBe(true);
      expect(focus).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(true);
    });

    it('does not treat a control within a header as the focused group', () => {
      const button = document.createElement('button');
      header.appendChild(button);
      stubActiveElement(button);

      expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(false);
    });
  });

  describe('J and K without a focused task', () => {
    let row: HTMLElement;

    beforeEach(() => {
      row = document.createElement('task');
      row.tabIndex = 0;
      row.setAttribute('data-task-id', 'some-task');
      document.body.appendChild(row);
    });

    afterEach(() => row.remove());

    for (const key of ['j', 'k']) {
      it(`returns to the last focused task with ${key}`, () => {
        mockTaskService.focusLastFocusedTask.and.callFake(() => row.focus());
        const event = createKeyboardEvent(key);

        expect(service.handleTaskShortcuts(event)).toBe(true);
        expect(event.defaultPrevented).toBe(true);
        expect(mockTaskService.focusFirstTaskIfVisible).not.toHaveBeenCalled();
      });

      it(`goes to the first task with ${key} when the last one is gone`, () => {
        mockTaskService.focusFirstTaskIfVisible.and.callFake(() => row.focus());

        expect(service.handleTaskShortcuts(createKeyboardEvent(key))).toBe(true);
        expect(mockTaskService.focusLastFocusedTask).toHaveBeenCalledTimes(1);
      });
    }

    it('leaves the key to others on a page without tasks', () => {
      const event = createKeyboardEvent('j');

      expect(service.handleTaskShortcuts(event)).toBe(false);
      expect(event.defaultPrevented).toBe(false);
    });

    it('goes to the first task when a button stood in for the last one', () => {
      const button = document.createElement('button');
      document.body.appendChild(button);
      mockTaskService.focusLastFocusedTask.and.callFake(() => button.focus());
      mockTaskService.focusFirstTaskIfVisible.and.callFake(() => row.focus());

      expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(true);
      expect(document.activeElement).toBe(row);
      button.remove();
    });

    for (const [where, html] of [
      ['a page in the side nav', '<magic-side-nav><button></button></magic-side-nav>'],
      [
        'the wrapper of a team list',
        '<div class="task-list-wrapper" tabindex="-1"></div>',
      ],
    ]) {
      it(`enters the list from ${where}`, () => {
        mockTaskService.focusFirstTaskIfVisible.and.callFake(() => row.focus());
        const host = document.createElement('div');
        host.innerHTML = html;
        document.body.appendChild(host);
        host.querySelector<HTMLElement>('button, div')?.focus();
        expect(host.contains(document.activeElement)).toBe(true);

        expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(true);
        expect(document.activeElement).toBe(row);
        host.remove();
      });
    }

    it('leaves the key to a button that has the focus', () => {
      mockTaskService.focusFirstTaskIfVisible.and.callFake(() => row.focus());
      const button = document.createElement('button');
      document.body.appendChild(button);
      button.focus();

      expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(false);
      expect(document.activeElement).toBe(button);
      button.remove();
    });

    for (const cover of ['isShowAddTaskBar', 'isMobileSideNavOpen'] as const) {
      it(`leaves the list alone while it is covered (${cover})`, () => {
        mockTaskService.focusFirstTaskIfVisible.and.callFake(() => row.focus());
        mockLayoutService[cover].set(true);

        expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(false);
        mockLayoutService[cover].set(false);
        expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(true);
      });
    }

    it('goes to the task of the open detail panel, and to no other', () => {
      mockTaskService.selectedTaskId.set('some-task');

      expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(false);

      mockTaskService.focusTaskIfPossible.and.callFake(() => row.focus());
      expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(true);
      expect(mockTaskService.focusTaskIfPossible).toHaveBeenCalledWith('some-task');
      expect(mockTaskService.focusLastFocusedTask).not.toHaveBeenCalled();
      expect(mockTaskService.focusFirstTaskIfVisible).not.toHaveBeenCalled();
    });

    it('leaves the key to another shortcut on the same combo', () => {
      mockTaskService.focusFirstTaskIfVisible.and.callFake(() => row.focus());
      mockConfigService.cfg.set({
        keyboard: { ...defaultKeyboardConfig, goToScheduledView: 'J' },
      });

      expect(service.handleTaskShortcuts(createKeyboardEvent('j'))).toBe(false);
      expect(service.handleTaskShortcuts(createKeyboardEvent('k'))).toBe(true);
    });

    it('leaves the arrow keys to the page', () => {
      expect(service.handleTaskShortcuts(createKeyboardEvent('ArrowDown'))).toBe(false);
      expect(mockTaskService.focusLastFocusedTask).not.toHaveBeenCalled();
      expect(mockTaskService.focusFirstTaskIfVisible).not.toHaveBeenCalled();
    });
  });

  describe('handleTaskShortcuts - togglePlay (Y key)', () => {
    describe('when focused task exists', () => {
      it('should delegate to focused task component togglePlayPause method', () => {
        // Arrange
        const mockTaskComponent = {
          task: () => ({ id: 'focused-task-1' }),
          togglePlayPause: jasmine.createSpy('togglePlayPause'),
          taskContextMenu: () => undefined, // No context menu open
        };
        setFocusedTask('focused-task-1');
        mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

        const event = createKeyboardEvent('Y');
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTaskShortcuts(event);

        // Assert
        expect(result).toBe(true);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(mockTaskComponent.togglePlayPause).toHaveBeenCalled();
        expect(mockTaskService.setCurrentId).not.toHaveBeenCalled();
        expect(mockTaskService.toggleStartTask).not.toHaveBeenCalled();
      });
    });

    describe('when no focused task but selected task exists', () => {
      it('should return false (delegating to ShortcutService fallback)', () => {
        // Arrange
        mockTaskFocusService.focusedTaskId.set(null);
        mockTaskService.selectedTaskId.set('selected-task-1');
        mockTaskService.currentTaskId.set(null);

        const event = createKeyboardEvent('Y');
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTaskShortcuts(event);

        // Assert
        expect(result).toBe(false);
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(mockTaskService.setCurrentId).not.toHaveBeenCalled();
      });
    });

    describe('when neither focused nor selected task exists', () => {
      it('should return false (delegating to ShortcutService fallback)', () => {
        // Arrange
        mockTaskFocusService.focusedTaskId.set(null);
        mockTaskService.selectedTaskId.set(null);

        const event = createKeyboardEvent('Y');
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTaskShortcuts(event);

        // Assert
        expect(result).toBe(false);
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(mockTaskService.toggleStartTask).not.toHaveBeenCalled();
      });
    });

    describe('handleTogglePlayFallback', () => {
      it('should start tracking selected task when not currently tracking it', () => {
        // Arrange
        mockTaskService.selectedTaskId.set('selected-task-1');
        mockTaskService.currentTaskId.set(null);

        const event = createKeyboardEvent('Y');
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTogglePlayFallback(event);

        // Assert
        expect(result).toBe(true);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(mockTaskService.setCurrentId).toHaveBeenCalledWith('selected-task-1');
      });

      it('should stop tracking when selected task is already being tracked', () => {
        // Arrange
        mockTaskService.selectedTaskId.set('selected-task-1');
        mockTaskService.currentTaskId.set('selected-task-1');

        const event = createKeyboardEvent('Y');
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTogglePlayFallback(event);

        // Assert
        expect(result).toBe(true);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(mockTaskService.setCurrentId).toHaveBeenCalledWith(null);
      });

      it('should use global toggle behavior when no task is selected', () => {
        // Arrange
        mockTaskService.selectedTaskId.set(null);

        const event = createKeyboardEvent('Y');
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTogglePlayFallback(event);

        // Assert
        expect(result).toBe(true);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(mockTaskService.toggleStartTask).toHaveBeenCalled();
      });
    });

    describe('when time tracking is disabled', () => {
      it('should not handle Y key when time tracking is disabled', () => {
        // Arrange
        mockConfigService.cfg.set({
          keyboard: defaultKeyboardConfig,
          appFeatures: {
            isTimeTrackingEnabled: false,
          },
        });
        mockConfigService.appFeatures.set({
          isTimeTrackingEnabled: false,
        });
        mockTaskFocusService.focusedTaskId.set(null);
        mockTaskService.selectedTaskId.set('selected-task-1');

        const event = createKeyboardEvent('Y');
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTaskShortcuts(event);

        // Assert
        expect(result).toBe(false);
        expect(event.preventDefault).not.toHaveBeenCalled();
        expect(mockTaskService.setCurrentId).not.toHaveBeenCalled();
        expect(mockTaskService.toggleStartTask).not.toHaveBeenCalled();
      });
    });

    describe('priority: focused task takes priority over selected task', () => {
      it('should use focused task even when selected task is different', () => {
        // Arrange
        const mockTaskComponent = {
          task: () => ({ id: 'focused-task-1' }),
          togglePlayPause: jasmine.createSpy('togglePlayPause'),
          taskContextMenu: () => undefined, // No context menu open
        };
        setFocusedTask('focused-task-1');
        mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);
        mockTaskService.selectedTaskId.set('selected-task-2'); // Different task selected

        const event = createKeyboardEvent('Y');
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTaskShortcuts(event);

        // Assert
        expect(result).toBe(true);
        expect(mockTaskComponent.togglePlayPause).toHaveBeenCalled();
        expect(mockTaskService.setCurrentId).not.toHaveBeenCalled();
      });
    });
  });

  describe('other shortcuts require focused task', () => {
    it('should close an open context menu through its inner component', () => {
      const innerMenu = {
        onClose: jasmine.createSpy('onClose'),
      };
      const contextMenu = {
        isOpen: signal(true),
        taskContextMenuInner: () => innerMenu,
      };
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        openNotesPanel: jasmine.createSpy('openNotesPanel'),
        taskContextMenu: () => contextMenu,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const result = service.handleTaskShortcuts(createKeyboardEvent('N'));

      expect(result).toBe(true);
      expect(innerMenu.onClose).toHaveBeenCalledTimes(1);
      expect(mockTaskComponent.openNotesPanel).toHaveBeenCalled();
    });

    it('should delegate taskOpenNotesPanel shortcut to focused task component', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        openNotesPanel: jasmine.createSpy('openNotesPanel'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('N');
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(mockTaskComponent.openNotesPanel).toHaveBeenCalled();
    });

    it('should delegate taskDuplicate shortcut to the focused task component', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        duplicateTask: jasmine.createSpy('duplicateTask'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('d', 'KeyD', { ctrlKey: true });
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(mockTaskComponent.duplicateTask).toHaveBeenCalledTimes(1);
    });

    it('should keep plain D bound to toggle done', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        toggleDoneKeyboard: jasmine.createSpy('toggleDoneKeyboard'),
        duplicateTask: jasmine.createSpy('duplicateTask'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const result = service.handleTaskShortcuts(createKeyboardEvent('D'));

      expect(result).toBe(true);
      expect(mockTaskComponent.toggleDoneKeyboard).toHaveBeenCalledTimes(1);
      expect(mockTaskComponent.duplicateTask).not.toHaveBeenCalled();
    });

    it('should delegate taskToggleWontDo shortcut to focused task component', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        toggleWontDoKeyboard: jasmine.createSpy('toggleWontDoKeyboard'),
        toggleDoneKeyboard: jasmine.createSpy('toggleDoneKeyboard'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const result = service.handleTaskShortcuts(
        createKeyboardEvent('W', 'KeyW', { shiftKey: true }),
      );

      expect(result).toBe(true);
      expect(mockTaskComponent.toggleWontDoKeyboard).toHaveBeenCalledTimes(1);
      expect(mockTaskComponent.toggleDoneKeyboard).not.toHaveBeenCalled();
    });

    it('should delegate taskScheduleDeadline shortcut to focused task component', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        openDeadlineDialog: jasmine.createSpy('openDeadlineDialog'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('S', 'KeyS', { shiftKey: true });
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(mockTaskComponent.openDeadlineDialog).toHaveBeenCalled();
    });

    it('should open the task context menu when the native Menu key is pressed', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        openContextMenu: jasmine.createSpy('openContextMenu'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('ContextMenu', 'ContextMenu');
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(mockTaskComponent.openContextMenu).toHaveBeenCalledWith(event);
    });

    it('should recognize Linux Menu key events by physical ContextMenu code', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        openContextMenu: jasmine.createSpy('openContextMenu'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('Unidentified', 'ContextMenu');
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(mockTaskComponent.openContextMenu).toHaveBeenCalledWith(event);
    });

    it('should not treat modified Menu key presses as the native context menu key', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        openContextMenu: jasmine.createSpy('openContextMenu'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('ContextMenu', 'ContextMenu', {
        ctrlKey: true,
      });

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(false);
      expect(mockTaskComponent.openContextMenu).not.toHaveBeenCalled();
    });

    it('adds next to a subtask with A and under it with Alt+A', () => {
      const mockTaskComponent = {
        task: () => ({ id: 'focused-task-1', parentId: 'parent-1' }),
        addSubTask: jasmine.createSpy('addSubTask'),
        addSubTaskUnder: jasmine.createSpy('addSubTaskUnder'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      // macOS reports the typed character as the key, so only the code is an A.
      const altA = createKeyboardEvent('å', 'KeyA', { altKey: true });
      expect(service.handleTaskShortcuts(altA)).toBe(true);
      expect(altA.defaultPrevented).toBe(true);
      expect(mockTaskComponent.addSubTaskUnder).toHaveBeenCalledTimes(1);
      expect(mockTaskComponent.addSubTask).not.toHaveBeenCalled();

      expect(service.handleTaskShortcuts(createKeyboardEvent('a'))).toBe(true);
      expect(mockTaskComponent.addSubTaskUnder).toHaveBeenCalledTimes(1);
      expect(mockTaskComponent.addSubTask).toHaveBeenCalledTimes(1);
    });

    it('indents and outdents subtasks, and leaves the arrow keys to top-level tasks', () => {
      let task: { id: string; parentId?: string } = { id: 'focused-task-1' };
      const mockTaskComponent = {
        task: () => task,
        indentTask: jasmine.createSpy('indentTask'),
        outdentTask: jasmine.createSpy('outdentTask'),
        handleArrowLeft: jasmine.createSpy('handleArrowLeft'),
        handleArrowRight: jasmine.createSpy('handleArrowRight'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);
      const arrow = (key: string, init: KeyboardEventInit = {}): boolean =>
        service.handleTaskShortcuts(createKeyboardEvent(key, key, init));

      const altShift = { altKey: true, shiftKey: true };

      arrow('ArrowRight', altShift);
      arrow('ArrowLeft', altShift);
      expect(mockTaskComponent.handleArrowRight).toHaveBeenCalledTimes(1);
      expect(mockTaskComponent.handleArrowLeft).toHaveBeenCalledTimes(1);
      expect(mockTaskComponent.indentTask).not.toHaveBeenCalled();
      expect(mockTaskComponent.outdentTask).not.toHaveBeenCalled();

      task = { id: 'focused-task-1', parentId: 'parent-1' };
      expect(arrow('ArrowRight', altShift)).toBe(true);
      expect(arrow('ArrowLeft', altShift)).toBe(true);
      expect(mockTaskComponent.indentTask).toHaveBeenCalledTimes(1);
      expect(mockTaskComponent.outdentTask).toHaveBeenCalledTimes(1);

      arrow('ArrowRight');
      arrow('ArrowLeft');
      expect(mockTaskComponent.handleArrowRight).toHaveBeenCalledTimes(2);
      expect(mockTaskComponent.handleArrowLeft).toHaveBeenCalledTimes(2);
    });

    it('should return false for non-togglePlay shortcuts when no focused task', () => {
      // Arrange
      mockTaskFocusService.focusedTaskId.set(null);

      // Various other shortcut keys
      const otherKeys = ['D', 'Enter', 'ArrowUp', 'ArrowDown'];

      for (const key of otherKeys) {
        const event = createKeyboardEvent(key);
        spyOn(event, 'preventDefault');

        // Act
        const result = service.handleTaskShortcuts(event);

        // Assert
        expect(result).toBe(false);
      }
    });
  });

  describe('copy focused task shortcut', () => {
    let originalClipboardDescriptor: PropertyDescriptor | undefined;
    let writeText: jasmine.Spy;

    const stubFocusedTaskData = (task: Partial<TaskWithSubTasks> | undefined): void => {
      mockTaskService.getByIdWithSubTaskData$.and.returnValue(
        of(task as TaskWithSubTasks | undefined),
      );
    };

    beforeEach(() => {
      writeText = jasmine.createSpy('writeText').and.returnValue(Promise.resolve());
      originalClipboardDescriptor = Object.getOwnPropertyDescriptor(
        navigator,
        'clipboard',
      );
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText },
      });
      setFocusedTask('focused-task-1');
      stubFocusedTaskData({
        id: 'focused-task-1',
        title: 'Task title to copy',
        isDone: false,
        subTasks: [],
      });
      mockTaskFocusService.lastFocusedTaskComponent.set({
        task: () => ({ id: 'focused-task-1', title: 'Task title to copy' }),
        taskContextMenu: () => undefined,
      });
    });

    afterEach(() => {
      if (originalClipboardDescriptor) {
        Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
      } else {
        delete (navigator as { clipboard?: Clipboard }).clipboard;
      }
      originalClipboardDescriptor = undefined;
    });

    it('should copy the focused task as a markdown checklist on Ctrl+C', () => {
      const event = createKeyboardEvent('c', 'KeyC', { ctrlKey: true });
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(writeText).toHaveBeenCalledWith('- [ ] Task title to copy');
      expect(event.preventDefault).toHaveBeenCalled();
    });

    it('should copy the focused task as a markdown checklist on Cmd+C', () => {
      const event = createKeyboardEvent('c', 'KeyC', { metaKey: true });
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(writeText).toHaveBeenCalledWith('- [ ] Task title to copy');
      expect(event.preventDefault).toHaveBeenCalled();
    });

    it('should fire on non-Latin keyboard layouts (key=Cyrillic, code=KeyC)', () => {
      // Cyrillic 'с' (U+0441) — what the physical KeyC produces on a
      // Russian layout. The shortcut must still trigger so behavior matches
      // the browser's native Ctrl+C, which binds on physical position.
      const event = createKeyboardEvent('с', 'KeyC', { ctrlKey: true });
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(writeText).toHaveBeenCalledWith('- [ ] Task title to copy');
      expect(event.preventDefault).toHaveBeenCalled();
    });

    it('should copy sub tasks as an indented checklist', () => {
      stubFocusedTaskData({
        id: 'focused-task-1',
        title: 'Parent',
        isDone: false,
        subTasks: [
          { title: 'Sub done', isDone: true },
          { title: 'Sub open', isDone: false },
        ] as Task[],
      });
      const event = createKeyboardEvent('c', 'KeyC', { ctrlKey: true });

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(writeText).toHaveBeenCalledWith(
        '- [ ] Parent\n  - [x] Sub done\n  - [ ] Sub open',
      );
    });

    it('should copy the task under the focus border even when lastFocusedTaskComponent is stale', () => {
      mockTaskFocusService.lastFocusedTaskComponent.set({
        task: () => ({ id: 'some-other-task', title: 'Stale title' }),
        taskContextMenu: () => undefined,
      });
      const event = createKeyboardEvent('c', 'KeyC', { ctrlKey: true });
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(mockTaskService.getByIdWithSubTaskData$).toHaveBeenCalledWith(
        'focused-task-1',
      );
      expect(writeText).toHaveBeenCalledWith('- [ ] Task title to copy');
      expect(event.preventDefault).toHaveBeenCalled();
    });

    it('should swallow the key without copying when the task is missing from the store', () => {
      // selectTaskByIdWithSubTaskData returns undefined for an unknown id (#9946).
      stubFocusedTaskData(undefined);
      const event = createKeyboardEvent('c', 'KeyC', { ctrlKey: true });

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(writeText).not.toHaveBeenCalled();
    });

    it('should not override native copy when the event target is an input', () => {
      const input = document.createElement('input');
      const event = createKeyboardEvent('c', 'KeyC', { metaKey: true });
      Object.defineProperty(event, 'target', { configurable: true, value: input });
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(false);
      expect(writeText).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
    });

    it('should not override native copy when text is selected', () => {
      spyOn(window, 'getSelection').and.returnValue({
        toString: () => 'selected text',
      } as unknown as Selection);
      const event = createKeyboardEvent('c', 'KeyC', { ctrlKey: true });
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(false);
      expect(writeText).not.toHaveBeenCalled();
      expect(event.preventDefault).not.toHaveBeenCalled();
    });
  });

  describe('focusedTaskId recovery from active element', () => {
    /**
     * Regression: a `focusout` from a textarea inside a task can clear
     * focusedTaskId without a paired focusin firing on the task host (e.g.
     * after addSubtask's title-commit refocuses the host that was already
     * the implicit focus target). The shortcut handler must recover the
     * id from document.activeElement so keystrokes don't silently drop.
     *
     * Tests stub `document.activeElement` directly rather than calling
     * `el.focus()` — headless Chrome only updates activeElement when the
     * test iframe has window focus, which is not guaranteed inside a
     * large suite (other tests can steal/drop focus).
     */
    // Reuses the outer stubActiveElement helper (and its afterEach cleanup).
    let taskEl: HTMLElement;

    afterEach(() => {
      taskEl?.remove();
    });

    const createTaskEl = (taskId: string): HTMLElement => {
      const el = document.createElement('task');
      el.setAttribute('data-task-id', taskId);
      document.body.appendChild(el);
      return el;
    };

    it('recovers focusedTaskId from document.activeElement and dispatches the shortcut', () => {
      taskEl = createTaskEl('recovered-task');
      stubActiveElement(taskEl);

      const mockTaskComponent = {
        task: () => ({ id: 'recovered-task' }),
        toggleDoneKeyboard: jasmine.createSpy('toggleDoneKeyboard'),
        taskContextMenu: () => undefined,
      };
      mockTaskFocusService.focusedTaskId.set(null); // simulate the bug
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('D');
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(mockTaskComponent.toggleDoneKeyboard).toHaveBeenCalled();
    });

    it('skips delegation when active element id does not match lastFocusedTaskComponent', () => {
      // active element is a different task than lastFocusedTaskComponent
      taskEl = createTaskEl('other-task');
      stubActiveElement(taskEl);

      const mockTaskComponent = {
        task: () => ({ id: 'stale-task' }),
        toggleDoneKeyboard: jasmine.createSpy('toggleDoneKeyboard'),
        taskContextMenu: () => undefined,
      };
      mockTaskFocusService.focusedTaskId.set(null);
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('D');

      const result = service.handleTaskShortcuts(event);

      // Recovery picks up 'other-task' from DOM, but lastFocusedTaskComponent
      // points at 'stale-task' — guard prevents delegating to wrong component.
      // We should still return true to prevent fall-through to global shortcuts
      // when we are clearly focused inside a task.
      expect(result).toBe(true);
      expect(mockTaskComponent.toggleDoneKeyboard).not.toHaveBeenCalled();
    });

    it('returns false when active element is outside any task', () => {
      // body is the active element (not inside a <task>)
      stubActiveElement(document.body);
      mockTaskFocusService.focusedTaskId.set(null);
      mockTaskFocusService.lastFocusedTaskComponent.set(null);

      const event = createKeyboardEvent('D');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(false);
    });

    it('recovers when active element is a descendant of <task> (e.g. button inside)', () => {
      // Real-world shape: a focused button inside a task host. closest('task')
      // walks up to the host so recovery still resolves the id.
      taskEl = createTaskEl('host-with-child-focus');
      const innerBtn = document.createElement('button');
      taskEl.appendChild(innerBtn);
      stubActiveElement(innerBtn);

      const mockTaskComponent = {
        task: () => ({ id: 'host-with-child-focus' }),
        toggleDoneKeyboard: jasmine.createSpy('toggleDoneKeyboard'),
        taskContextMenu: () => undefined,
      };
      mockTaskFocusService.focusedTaskId.set(null);
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const event = createKeyboardEvent('D');
      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(mockTaskComponent.toggleDoneKeyboard).toHaveBeenCalled();
    });
  });

  describe('stale-focus guard (#8851)', () => {
    let taskEl: HTMLElement;

    afterEach(() => {
      taskEl?.remove();
    });

    it('drops a task shortcut when focus has left all <task> elements', () => {
      // focusedTaskId still points at a task, but the DOM contradicts it:
      // the active element is <body>, i.e. focus left every <task> (e.g. after
      // navigating to a view with no live <task>). The shortcut must not fire.
      stubActiveElement(document.body);
      const mockTaskComponent = {
        task: () => ({ id: 'stale-task' }),
        toggleDoneKeyboard: jasmine.createSpy('toggleDoneKeyboard'),
        taskContextMenu: () => undefined,
      };
      mockTaskFocusService.focusedTaskId.set('stale-task');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const result = service.handleTaskShortcuts(createKeyboardEvent('D'));

      expect(result).toBe(false);
      expect(mockTaskComponent.toggleDoneKeyboard).not.toHaveBeenCalled();
    });

    it('uses the <task> containing focus over a mismatched focusedTaskId', () => {
      // Active element is inside a different <task> than focusedTaskId claims —
      // the DOM wins, so delegation targets the DOM task, not the stale id.
      taskEl = document.createElement('task');
      taskEl.setAttribute('data-task-id', 'dom-task');
      document.body.appendChild(taskEl);
      stubActiveElement(taskEl);

      const mockTaskComponent = {
        task: () => ({ id: 'dom-task' }),
        toggleDoneKeyboard: jasmine.createSpy('toggleDoneKeyboard'),
        taskContextMenu: () => undefined,
      };
      mockTaskFocusService.focusedTaskId.set('stale-task');
      mockTaskFocusService.lastFocusedTaskComponent.set(mockTaskComponent);

      const result = service.handleTaskShortcuts(createKeyboardEvent('D'));

      expect(result).toBe(true);
      expect(mockTaskComponent.toggleDoneKeyboard).toHaveBeenCalled();
    });
  });

  it('routes a configured modified navigation key to the focused Planner card', () => {
    mockConfigService.cfg.set({
      keyboard: { ...defaultKeyboardConfig, selectNextTask: 'Ctrl+Alt+J' },
      appFeatures: { isTimeTrackingEnabled: true },
    });
    const plannerEl = document.createElement('planner-task');
    plannerEl.setAttribute('data-task-id', 'planner-task');
    plannerEl.setAttribute('data-task-selectable', 'true');
    document.body.appendChild(plannerEl);
    stubActiveElement(plannerEl);
    const routed = jasmine.createSpy('routed');
    plannerEl.addEventListener('planner-task-shortcut', (event) => {
      routed();
      event.preventDefault();
    });

    const result = service.handleTaskShortcuts(
      createKeyboardEvent('j', 'KeyJ', { ctrlKey: true, altKey: true }),
    );

    expect(result).toBeTrue();
    expect(routed).toHaveBeenCalled();
    plannerEl.remove();
  });

  it('leaves a configured Meta shortcut untouched while editing inside Planner', () => {
    mockConfigService.cfg.set({
      keyboard: { ...defaultKeyboardConfig, taskToggleDone: 'Meta+D' },
      appFeatures: { isTimeTrackingEnabled: true },
    });
    const plannerEl = document.createElement('planner-task');
    plannerEl.setAttribute('data-task-id', 'planner-task');
    plannerEl.setAttribute('data-task-selectable', 'true');
    const input = document.createElement('input');
    plannerEl.appendChild(input);
    document.body.appendChild(plannerEl);
    stubActiveElement(input);
    const routed = jasmine.createSpy('routed');
    plannerEl.addEventListener('planner-task-shortcut', routed);

    const event = createKeyboardEvent('d', 'KeyD', { metaKey: true });
    Object.defineProperty(event, 'target', { value: input });
    const result = service.handleTaskShortcuts(event);

    expect(result).toBeFalse();
    expect(routed).not.toHaveBeenCalled();
    expect(mockBulkActions['toggleDone']).not.toHaveBeenCalled();
    plannerEl.remove();
  });

  describe('schedule-today shortcut (#8851)', () => {
    let hostEl: HTMLElement;

    afterEach(() => {
      hostEl?.remove();
    });

    it('delegates to the focused <task> component (preserves overdue/backlog branching)', () => {
      const taskComponent = {
        task: () => ({ id: 'focused-task-1' }),
        scheduleForTodayWithFocus: jasmine.createSpy('scheduleForTodayWithFocus'),
        taskContextMenu: () => undefined,
      };
      setFocusedTask('focused-task-1');
      mockTaskFocusService.lastFocusedTaskComponent.set(taskComponent);

      const event = createKeyboardEvent('F');
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(taskComponent.scheduleForTodayWithFocus).toHaveBeenCalled();
      expect(mockTaskService.scheduleForTodayById).not.toHaveBeenCalled();
    });

    it('schedules by id from a focused <planner-task> without a live <task>', () => {
      // The Planner overdue list renders <planner-task>, which is not a
      // TaskComponent and never registers focus. It carries data-task-id and is
      // focusable, so Shift+T resolves the id from the DOM and dispatches
      // planTasksForToday by id instead of delegating to a stale <task>.
      hostEl = document.createElement('planner-task');
      hostEl.setAttribute('data-task-id', 'overdue-planner-task');
      document.body.appendChild(hostEl);
      stubActiveElement(hostEl);
      mockTaskFocusService.focusedTaskId.set(null);

      const event = createKeyboardEvent('F');
      spyOn(event, 'preventDefault');

      const result = service.handleTaskShortcuts(event);

      expect(result).toBe(true);
      expect(event.preventDefault).toHaveBeenCalled();
      expect(mockTaskService.scheduleForTodayById).toHaveBeenCalledWith(
        'overdue-planner-task',
      );
    });

    it('does nothing when no task can be resolved from focus', () => {
      stubActiveElement(document.body);
      mockTaskFocusService.focusedTaskId.set(null);

      const result = service.handleTaskShortcuts(createKeyboardEvent('F'));

      expect(result).toBe(false);
      expect(mockTaskService.scheduleForTodayById).not.toHaveBeenCalled();
    });

    it('schedules the focused planner-task, not a stale focusedTaskId (literal #8851 repro)', () => {
      // The exact reported shape: focusedTaskId still points at a <task> from a
      // previously-visited view, while a <planner-task> in the overdue list
      // actually holds DOM focus. Shift+T must act on the planner task's id and
      // never touch the stale component (which produced the stray sync write).
      hostEl = document.createElement('planner-task');
      hostEl.setAttribute('data-task-id', 'overdue-planner-task');
      document.body.appendChild(hostEl);
      stubActiveElement(hostEl);

      const staleComponent = {
        task: () => ({ id: 'stale-task-elsewhere' }),
        scheduleForTodayWithFocus: jasmine.createSpy('scheduleForTodayWithFocus'),
        taskContextMenu: () => undefined,
      };
      mockTaskFocusService.focusedTaskId.set('stale-task-elsewhere');
      mockTaskFocusService.lastFocusedTaskComponent.set(staleComponent);

      const result = service.handleTaskShortcuts(createKeyboardEvent('F'));

      expect(result).toBe(true);
      expect(mockTaskService.scheduleForTodayById).toHaveBeenCalledWith(
        'overdue-planner-task',
      );
      expect(mockTaskService.scheduleForTodayById).toHaveBeenCalledTimes(1);
      expect(staleComponent.scheduleForTodayWithFocus).not.toHaveBeenCalled();
    });
  });

  describe('multi-select shortcuts', () => {
    it('Esc clears an active selection and is consumed', () => {
      mockMultiSelect.isActive.set(true);
      mockMultiSelect.isSelecting.set(true);
      const ev = createKeyboardEvent('Escape', 'Escape');
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockMultiSelect.clear).toHaveBeenCalled();
      expect(ev.defaultPrevented).toBeTrue();
    });

    it('Esc leaves an empty touch selection mode', () => {
      mockMultiSelect.isSelecting.set(true);
      const ev = createKeyboardEvent('Escape', 'Escape');
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockMultiSelect.clear).toHaveBeenCalled();
    });

    it('X yields to a user binding on the same combo', () => {
      mockConfigService.cfg.set({
        keyboard: { ...defaultKeyboardConfig, taskAddSubTask: 'X' },
        appFeatures: { isTimeTrackingEnabled: true },
      });
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('x', 'KeyX');
      service.handleTaskShortcuts(ev);
      expect(mockMultiSelect.toggle).not.toHaveBeenCalled();
    });

    it('ignores selection keys for a row inside the detail panel', () => {
      detailPanelEl = document.createElement('task-detail-panel');
      document.body.appendChild(detailPanelEl);
      const el = setFocusedTask('task-1');
      detailPanelEl.appendChild(el);
      service.handleTaskShortcuts(createKeyboardEvent('x', 'KeyX'));
      service.handleTaskShortcuts(createKeyboardEvent('a', 'KeyA', { ctrlKey: true }));
      service.handleTaskShortcuts(
        createKeyboardEvent('ArrowDown', 'ArrowDown', { shiftKey: true }),
      );
      expect(mockMultiSelect.toggle).not.toHaveBeenCalled();
      expect(mockMultiSelect.selectAllInListOfFocused).not.toHaveBeenCalled();
      expect(mockMultiSelect.extendFromFocused).not.toHaveBeenCalled();
    });

    it('X ignores key auto-repeat', () => {
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('x', 'KeyX');
      Object.defineProperty(ev, 'repeat', { value: true });
      service.handleTaskShortcuts(ev);
      expect(mockMultiSelect.toggle).not.toHaveBeenCalled();
    });

    it('Ctrl+A yields to a user binding on the same combo', () => {
      mockConfigService.cfg.set({
        keyboard: { ...defaultKeyboardConfig, taskAddSubTask: 'Ctrl+A' },
        appFeatures: { isTimeTrackingEnabled: true },
      });
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('a', 'KeyA', { ctrlKey: true });
      service.handleTaskShortcuts(ev);
      expect(mockMultiSelect.selectAllInListOfFocused).not.toHaveBeenCalled();
    });

    it('Esc without a selection is not handled', () => {
      const ev = createKeyboardEvent('Escape', 'Escape');
      expect(service.handleTaskShortcuts(ev)).toBeFalse();
      expect(mockMultiSelect.clear).not.toHaveBeenCalled();
    });

    it('Shift+ArrowDown on a focused task extends the selection', () => {
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('ArrowDown', 'ArrowDown', { shiftKey: true });
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockMultiSelect.extendFromFocused).toHaveBeenCalledWith('down');
    });

    it('Shift+ArrowUp yields to a user binding on the same combo', () => {
      mockConfigService.cfg.set({
        keyboard: { ...defaultKeyboardConfig, moveTaskUp: 'Shift+ArrowUp' },
        appFeatures: { isTimeTrackingEnabled: true },
      });
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('ArrowUp', 'ArrowUp', { shiftKey: true });
      service.handleTaskShortcuts(ev);
      expect(mockMultiSelect.extendFromFocused).not.toHaveBeenCalled();
    });

    it('X toggles the focused task in the selection', () => {
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('x', 'KeyX');
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockMultiSelect.toggle).toHaveBeenCalledWith('task-1');
    });

    it('Ctrl+A selects the focused list but not while typing', () => {
      const el = setFocusedTask('task-1');
      const ev = createKeyboardEvent('a', 'KeyA', { ctrlKey: true });
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockMultiSelect.selectAllInListOfFocused).toHaveBeenCalled();

      mockMultiSelect.selectAllInListOfFocused.calls.reset();
      const input = document.createElement('textarea');
      el.appendChild(input);
      const typingEv = new KeyboardEvent('keydown', {
        code: 'KeyA',
        key: 'a',
        ctrlKey: true,
        bubbles: true,
      });
      Object.defineProperty(typingEv, 'target', { value: input });
      service.handleTaskShortcuts(typingEv);
      expect(mockMultiSelect.selectAllInListOfFocused).not.toHaveBeenCalled();
    });

    it('routes an allowlisted shortcut to the bulk service while a selection exists', () => {
      mockMultiSelect.isActive.set(true);
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('d', 'KeyD');
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockBulkActions['toggleDone']).toHaveBeenCalled();
    });

    it('routes bulk shortcuts even without a focused task', () => {
      mockMultiSelect.isActive.set(true);
      const ev = createKeyboardEvent('Backspace', 'Backspace');
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockBulkActions['deleteSelected']).toHaveBeenCalled();
    });

    it('duplicates the selection with Ctrl+D instead of only the focused task', () => {
      mockMultiSelect.isActive.set(true);
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('d', 'KeyD', { ctrlKey: true });
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockBulkActions['duplicateSelected']).toHaveBeenCalledTimes(1);
    });

    it('opens the plain bulk menu for the context menu key', () => {
      mockMultiSelect.isActive.set(true);
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('ContextMenu', 'ContextMenu');
      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(mockMultiSelect.requestMenuOpen).toHaveBeenCalledWith(
        jasmine.any(Object),
        undefined,
      );
    });

    it('opens the bulk menu straight into the submenu a key names', () => {
      mockMultiSelect.isActive.set(true);
      setFocusedTask('task-1');
      for (const [key, code, submenu] of [
        ['g', 'KeyG', 'tags'],
        ['p', 'KeyP', 'project'],
        ['t', 'KeyT', 'estimate'],
      ]) {
        mockMultiSelect.requestMenuOpen.calls.reset();
        expect(service.handleTaskShortcuts(createKeyboardEvent(key, code))).toBeTrue();
        expect(mockMultiSelect.requestMenuOpen).toHaveBeenCalledWith(
          jasmine.any(Object),
          submenu,
        );
      }
    });

    it('leaves non-bulk shortcuts to the focused task', () => {
      mockMultiSelect.isActive.set(true);
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('i', 'KeyI');
      service.handleTaskShortcuts(ev);
      expect(mockBulkActions['toggleDone']).not.toHaveBeenCalled();
      expect(mockMultiSelect.requestMenuOpen).not.toHaveBeenCalled();
    });

    it('clears the selection when the focused task is not part of it', () => {
      mockMultiSelect.isActive.set(true);
      mockMultiSelect.has.and.returnValue(false);
      setFocusedTask('task-1');
      const ev = createKeyboardEvent('d', 'KeyD');
      service.handleTaskShortcuts(ev);
      expect(mockMultiSelect.clear).toHaveBeenCalled();
      expect(mockBulkActions['toggleDone']).not.toHaveBeenCalled();
    });
  });

  describe('Escape unfocuses the focused task', () => {
    it('blurs the focused row and consumes the event', () => {
      const el = setFocusedTask('task-1');
      const blurSpy = spyOn(el, 'blur');
      const ev = createKeyboardEvent('Escape', 'Escape');

      expect(service.handleTaskShortcuts(ev)).toBeTrue();
      expect(blurSpy).toHaveBeenCalled();
      // Time tracking is untouched — Escape only drops keyboard focus.
      expect(mockTaskService.setCurrentId).not.toHaveBeenCalled();
      expect(mockTaskService.toggleStartTask).not.toHaveBeenCalled();
      // Not defaultPrevented, so other document-level Escape handlers still run.
      expect(ev.defaultPrevented).toBeFalse();
    });

    it('blurs a row inside the detail panel too', () => {
      detailPanelEl = document.createElement('task-detail-panel');
      document.body.appendChild(detailPanelEl);
      const el = setFocusedTask('task-1');
      detailPanelEl.appendChild(el);
      const blurSpy = spyOn(el, 'blur');

      expect(service.handleTaskShortcuts(createKeyboardEvent('Escape', 'Escape'))).toBe(
        true,
      );
      expect(blurSpy).toHaveBeenCalled();
    });

    it('blurs a focused child of the row (e.g. a hover control)', () => {
      const el = setFocusedTask('task-1');
      const btn = document.createElement('button');
      el.appendChild(btn);
      stubActiveElement(btn);
      const blurSpy = spyOn(btn, 'blur');

      expect(service.handleTaskShortcuts(createKeyboardEvent('Escape', 'Escape'))).toBe(
        true,
      );
      expect(blurSpy).toHaveBeenCalled();
    });

    it('clears an active selection first, keeping focus for a second Escape', () => {
      const el = setFocusedTask('task-1');
      const blurSpy = spyOn(el, 'blur');
      mockMultiSelect.isActive.set(true);
      mockMultiSelect.isSelecting.set(true);

      expect(service.handleTaskShortcuts(createKeyboardEvent('Escape', 'Escape'))).toBe(
        true,
      );
      expect(mockMultiSelect.clear).toHaveBeenCalled();
      expect(blurSpy).not.toHaveBeenCalled();

      mockMultiSelect.isSelecting.set(false);
      mockMultiSelect.isActive.set(false);
      expect(service.handleTaskShortcuts(createKeyboardEvent('Escape', 'Escape'))).toBe(
        true,
      );
      expect(blurSpy).toHaveBeenCalled();
    });

    it('does nothing without a focused task', () => {
      expect(service.handleTaskShortcuts(createKeyboardEvent('Escape', 'Escape'))).toBe(
        false,
      );
    });

    it('ignores Escape with modifiers', () => {
      const el = setFocusedTask('task-1');
      const blurSpy = spyOn(el, 'blur');

      // metaKey matters most: Cmd+key is the one combo ShortcutService lets
      // through from inputs, so a title edit must not lose focus to it.
      [
        { shiftKey: true },
        { ctrlKey: true },
        { altKey: true },
        { metaKey: true },
      ].forEach((init) => {
        expect(
          service.handleTaskShortcuts(createKeyboardEvent('Escape', 'Escape', init)),
        ).toBe(false);
      });
      expect(blurSpy).not.toHaveBeenCalled();
    });
  });
});
