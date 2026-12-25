import { TestBed } from '@angular/core/testing';
import { EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { FocusModeTaskSelectorComponent } from './focus-mode-task-selector.component';
import { TaskService } from '../../tasks/task.service';
import { SelectTaskComponent } from '../../tasks/select-task/select-task.component';
import { UntypedFormControl } from '@angular/forms';
import { SimpleCounterService } from '../../simple-counter/simple-counter.service';
import {
  SimpleCounter,
  SimpleCounterType,
} from '../../simple-counter/simple-counter.model';

describe('FocusModeTaskSelectorComponent', () => {
  let component: FocusModeTaskSelectorComponent;
  let mockTaskService: jasmine.SpyObj<TaskService>;
  let enabledSimpleCounters$: BehaviorSubject<SimpleCounter[]>;
  let environmentInjector: EnvironmentInjector;

  beforeEach(() => {
    mockTaskService = jasmine.createSpyObj('TaskService', ['add']);
    mockTaskService.add.and.returnValue('new-task-id');
    enabledSimpleCounters$ = new BehaviorSubject<SimpleCounter[]>([]);

    TestBed.configureTestingModule({
      providers: [
        { provide: TaskService, useValue: mockTaskService },
        {
          provide: SimpleCounterService,
          useValue: { enabledSimpleCounters$: enabledSimpleCounters$.asObservable() },
        },
      ],
    });

    environmentInjector = TestBed.inject(EnvironmentInjector);

    runInInjectionContext(environmentInjector, () => {
      component = new FocusModeTaskSelectorComponent();
    });
  });

  describe('initialization', () => {
    it('should initialize currentTaskInputText as empty string', () => {
      expect(component.currentTaskInputText()).toBe('');
    });
  });

  describe('time-based focus targets', () => {
    const makeCounter = (id: string, type: SimpleCounterType): SimpleCounter =>
      ({
        id,
        title: id,
        type,
        isEnabled: true,
        isOn: false,
        icon: null,
        countOnDay: {},
      }) as SimpleCounter;

    it('offers enabled Stopwatch and Repeated Countdown counters, not Click Counters', () => {
      const stopwatch = makeCounter('stopwatch', SimpleCounterType.StopWatch);
      const countdown = makeCounter(
        'countdown',
        SimpleCounterType.RepeatedCountdownReminder,
      );
      const clickCounter = makeCounter('click', SimpleCounterType.ClickCounter);
      enabledSimpleCounters$.next([stopwatch, countdown, clickCounter]);

      expect(component.selectableSimpleCounters()).toEqual([stopwatch, countdown]);
    });

    it('emits the selected counter ID', () => {
      const selectedSpy = spyOn(component.simpleCounterSelected, 'emit');

      component.selectSimpleCounter('stopwatch');

      expect(selectedSpy).toHaveBeenCalledOnceWith('stopwatch');
    });
  });

  describe('onTaskChange', () => {
    it('should set currentTaskInputText when receiving a string', () => {
      component.onTaskChange('New task title');

      expect(component.currentTaskInputText()).toBe('New task title');
    });

    it('should emit taskSelected and clear input when receiving a task object', () => {
      const taskSelectedSpy = spyOn(component.taskSelected, 'emit');
      const mockTask = { id: 'task-123', title: 'Test Task' } as any;

      component.onTaskChange(mockTask);

      expect(taskSelectedSpy).toHaveBeenCalledWith('task-123');
      expect(component.currentTaskInputText()).toBe('');
    });

    it('should not emit when receiving null', () => {
      const taskSelectedSpy = spyOn(component.taskSelected, 'emit');

      component.onTaskChange(null);

      expect(taskSelectedSpy).not.toHaveBeenCalled();
    });
  });

  describe('createAndSelectTaskFromInput', () => {
    it('should create task and emit taskSelected when input has text', () => {
      const taskSelectedSpy = spyOn(component.taskSelected, 'emit');
      component.currentTaskInputText.set('New task');

      component.createAndSelectTaskFromInput();

      expect(mockTaskService.add).toHaveBeenCalledWith('New task', false, {});
      expect(taskSelectedSpy).toHaveBeenCalledWith('new-task-id');
      expect(component.currentTaskInputText()).toBe('');
    });

    it('should not create task when input is empty', () => {
      const taskSelectedSpy = spyOn(component.taskSelected, 'emit');
      component.currentTaskInputText.set('');

      component.createAndSelectTaskFromInput();

      expect(mockTaskService.add).not.toHaveBeenCalled();
      expect(taskSelectedSpy).not.toHaveBeenCalled();
    });

    it('should not create task when input contains only whitespace', () => {
      const taskSelectedSpy = spyOn(component.taskSelected, 'emit');
      component.currentTaskInputText.set('   ');

      component.createAndSelectTaskFromInput();

      expect(mockTaskService.add).not.toHaveBeenCalled();
      expect(taskSelectedSpy).not.toHaveBeenCalled();
    });

    it('should trim whitespace from task title', () => {
      component.currentTaskInputText.set('  Task with spaces  ');

      component.createAndSelectTaskFromInput();

      expect(mockTaskService.add).toHaveBeenCalledWith('Task with spaces', false, {});
    });

    describe('when the input is ahead of currentTaskInputText', () => {
      const setInputValue = (value: unknown): void => {
        component.selectTaskComponent = {
          taskSelectCtrl: new UntypedFormControl(value),
          isInCreateMode: () => true,
        } as unknown as SelectTaskComponent;
        component.currentTaskInputText.set('Earlier draft');
      };

      it('should create the task from the text in the input', () => {
        setInputValue('  Final draft  ');

        component.createAndSelectTaskFromInput();

        expect(mockTaskService.add).toHaveBeenCalledOnceWith('Final draft', false, {});
      });

      it('should consume the input before emitting and ignore a second submission before rendering', () => {
        setInputValue('  Final draft  ');
        const taskSelectedSpy = spyOn(component.taskSelected, 'emit').and.callFake(() => {
          expect(component.selectTaskComponent?.taskSelectCtrl.value).toBe('');
          expect(component.currentTaskInputText()).toBe('');
        });

        component.handleEnter(new KeyboardEvent('keydown', { key: 'Enter' }));
        component.createAndSelectTaskFromInput();

        expect(mockTaskService.add).toHaveBeenCalledOnceWith('Final draft', false, {});
        expect(taskSelectedSpy).toHaveBeenCalledOnceWith('new-task-id');
      });

      it('should not create the earlier draft when the input was cleared', () => {
        setInputValue(null);

        component.createAndSelectTaskFromInput();

        expect(mockTaskService.add).not.toHaveBeenCalled();
      });

      it('should not create the earlier draft when a task was selected', () => {
        setInputValue({ id: 'task-123', title: 'Existing task' });

        component.createAndSelectTaskFromInput();

        expect(mockTaskService.add).not.toHaveBeenCalled();
      });
    });
  });

  describe('close', () => {
    it('should emit closed event', () => {
      const closedSpy = spyOn(component.closed, 'emit');

      component.close();

      expect(closedSpy).toHaveBeenCalled();
    });
  });

  describe('onKeyDown', () => {
    it('should call close when Escape is pressed', () => {
      const closedSpy = spyOn(component.closed, 'emit');
      const event = new KeyboardEvent('keydown', { key: 'Escape' });

      component.onKeyDown(event);

      expect(closedSpy).toHaveBeenCalled();
    });

    it('should not close for other keys', () => {
      const closedSpy = spyOn(component.closed, 'emit');
      const event = new KeyboardEvent('keydown', { key: 'Enter' });

      component.onKeyDown(event);

      expect(closedSpy).not.toHaveBeenCalled();
    });
  });

  for (const eventInit of [
    { key: 'Enter', isComposing: true, keyCode: 13 },
    { key: 'Enter', isComposing: false, keyCode: 229 },
    { key: 'Escape', isComposing: true, keyCode: 27 },
  ]) {
    it(`preserves the task draft for IME ${eventInit.key}/${eventInit.keyCode}`, () => {
      const createSpy = spyOn(component, 'createAndSelectTaskFromInput');
      const selectTask = jasmine.createSpyObj<SelectTaskComponent>(
        'SelectTaskComponent',
        ['isInCreateMode'],
      );
      selectTask.isInCreateMode.and.returnValue(true);
      component.selectTaskComponent = selectTask;
      const closedSpy = spyOn(component.closed, 'emit');
      const event = new KeyboardEvent('keydown', eventInit);
      component.currentTaskInputText.set('Draft');
      if (eventInit.key === 'Enter') {
        component.handleEnter(event);
      } else {
        component.onKeyDown(event);
      }
      expect(createSpy).not.toHaveBeenCalled();
      expect(closedSpy).not.toHaveBeenCalled();
      expect(component.currentTaskInputText()).toBe('Draft');
    });
  }

  describe('handleEnter', () => {
    it('should call createAndSelectTaskFromInput when in create mode', () => {
      const createSpy = spyOn(component, 'createAndSelectTaskFromInput');
      component.selectTaskComponent = {
        isInCreateMode: () => true,
      } as any;
      const event = new KeyboardEvent('keydown', { key: 'Enter' });
      const preventDefaultSpy = spyOn(event, 'preventDefault');

      component.handleEnter(event);

      expect(preventDefaultSpy).toHaveBeenCalled();
      expect(createSpy).toHaveBeenCalled();
    });

    it('should not call createAndSelectTaskFromInput when not in create mode', () => {
      const createSpy = spyOn(component, 'createAndSelectTaskFromInput');
      component.selectTaskComponent = {
        isInCreateMode: () => false,
      } as any;
      const event = new KeyboardEvent('keydown', { key: 'Enter' });

      component.handleEnter(event);

      expect(createSpy).not.toHaveBeenCalled();
    });

    it('should not call createAndSelectTaskFromInput when selectTaskComponent is undefined', () => {
      const createSpy = spyOn(component, 'createAndSelectTaskFromInput');
      component.selectTaskComponent = undefined;
      const event = new KeyboardEvent('keydown', { key: 'Enter' });

      component.handleEnter(event);

      expect(createSpy).not.toHaveBeenCalled();
    });
  });
});
