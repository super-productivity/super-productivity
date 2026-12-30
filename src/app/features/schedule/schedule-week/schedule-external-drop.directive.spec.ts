import { Component, CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DragDropRegistry, DragRef } from '@angular/cdk/drag-drop';
import { DEFAULT_TASK, TaskWithSubTasks } from '../../tasks/task.model';
import { ScheduleExternalDragService } from './schedule-external-drag.service';
import {
  ScheduleExternalDropDirective,
  toScheduleEvent,
} from './schedule-external-drop.directive';
import { ScheduleWeekDragService } from './schedule-week-drag.service';

const MINUTE_MS = 60 * 1000;

const task = (changes: Partial<TaskWithSubTasks> = {}): TaskWithSubTasks => ({
  ...DEFAULT_TASK,
  id: 'task-1',
  title: 'Task',
  projectId: 'P',
  subTasks: [],
  ...changes,
});

@Component({
  template: '<schedule-week scheduleExternalDrop></schedule-week>',
  imports: [ScheduleExternalDropDirective],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
})
class HostComponent {}

describe('ScheduleExternalDropDirective', () => {
  let weekDragService: jasmine.SpyObj<ScheduleWeekDragService>;
  let source: HTMLElement;

  // Starts a drag from a card whose placeholder sits in `source`, as CDK
  // leaves it in the list while the card itself is moved out to the body.
  const startDragFrom = (sourceTag: string): void => {
    source = document.createElement(sourceTag);
    const placeholder = document.createElement('div');
    source.appendChild(placeholder);
    document.body.appendChild(source);
    TestBed.inject(ScheduleExternalDragService).setActiveTask(task(), {
      getPlaceholderElement: () => placeholder,
    } as unknown as DragRef);
    TestBed.tick();
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, clientY: 20 }));
  };

  beforeEach(() => {
    weekDragService = jasmine.createSpyObj<ScheduleWeekDragService>(
      'ScheduleWeekDragService',
      [
        'handleExternalDragMove',
        'isExternalDragOverTarget',
        'handleExternalDrop',
        'cancelExternalDrag',
      ],
    );
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [{ provide: ScheduleWeekDragService, useValue: weekDragService }],
    });
    TestBed.createComponent(HostComponent).detectChanges();
  });

  afterEach(() => {
    TestBed.inject(ScheduleExternalDragService).setActiveTask(null);
    TestBed.tick();
    source.remove();
  });

  it('follows a drag from the task panel', () => {
    startDragFrom('schedule-task-panel');

    expect(weekDragService.handleExternalDragMove).toHaveBeenCalledWith(
      jasmine.objectContaining({ id: 'task-1' }),
      { x: 10, y: 20 },
    );
  });

  it('ignores a drag from another list, such as in the bottom sheet over it', () => {
    startDragFrom('schedule-day-panel');

    expect(weekDragService.handleExternalDragMove).not.toHaveBeenCalled();
  });

  it('places nothing when the system takes the touch over', () => {
    startDragFrom('schedule-task-panel');

    TestBed.inject(DragDropRegistry).pointerUp.next(new TouchEvent('touchcancel'));

    expect(weekDragService.handleExternalDrop).not.toHaveBeenCalled();
    expect(weekDragService.cancelExternalDrag).toHaveBeenCalled();
  });
});

describe('toScheduleEvent', () => {
  it('is as long as the time left of the task', () => {
    const event = toScheduleEvent(
      task({ timeEstimate: 60 * MINUTE_MS, timeSpent: 15 * MINUTE_MS }),
    );

    expect(event.timeLeftInHours).toBe(0.75);
  });

  it('takes a quarter of an hour for a task without an estimate', () => {
    expect(toScheduleEvent(task()).timeLeftInHours).toBe(0.25);
  });
});
