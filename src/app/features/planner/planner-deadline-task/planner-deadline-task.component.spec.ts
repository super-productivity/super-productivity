import { Component, forwardRef, input } from '@angular/core';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { PlannerDeadlineTaskComponent } from './planner-deadline-task.component';
import { TaskService } from '../../tasks/task.service';
import { DEFAULT_TASK, TaskCopy } from '../../tasks/task.model';
import { TaskContextMenuComponent } from '../../tasks/task-context-menu/task-context-menu.component';

@Component({
  selector: 'task-context-menu',
  standalone: true,
  template: '',
  providers: [
    {
      provide: TaskContextMenuComponent,
      useExisting: forwardRef(() => TaskContextMenuStubComponent),
    },
  ],
})
class TaskContextMenuStubComponent {
  task = input<TaskCopy>();
  open = jasmine.createSpy('open');
}

describe('PlannerDeadlineTaskComponent', () => {
  let fixture: ComponentFixture<PlannerDeadlineTaskComponent>;
  let taskServiceMock: jasmine.SpyObj<TaskService>;

  const card = (): HTMLElement =>
    (fixture.nativeElement as HTMLElement).querySelector('div') as HTMLElement;

  beforeEach(() => {
    taskServiceMock = jasmine.createSpyObj('TaskService', ['setSelectedId']);

    TestBed.configureTestingModule({
      imports: [PlannerDeadlineTaskComponent],
      providers: [{ provide: TaskService, useValue: taskServiceMock }],
    }).overrideComponent(PlannerDeadlineTaskComponent, {
      remove: { imports: [TaskContextMenuComponent] },
      add: { imports: [TaskContextMenuStubComponent] },
    });

    fixture = TestBed.createComponent(PlannerDeadlineTaskComponent);
    fixture.componentRef.setInput('task', {
      ...DEFAULT_TASK,
      id: 'deadline-task-1',
      title: 'Hand in report',
      deadlineDay: '2026-11-20',
    } as TaskCopy);
    fixture.detectChanges();
  });

  it('opens the task on click', () => {
    card().click();

    expect(taskServiceMock.setSelectedId).toHaveBeenCalledOnceWith('deadline-task-1');
  });

  it('is reachable by keyboard and opens the task on Enter', () => {
    expect(card().getAttribute('tabindex')).toBe('0');

    card().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(taskServiceMock.setSelectedId).toHaveBeenCalledOnceWith('deadline-task-1');
  });

  it('does not open the task on other keys', () => {
    card().dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));

    expect(taskServiceMock.setSelectedId).not.toHaveBeenCalled();
  });

  it('lazily loads and opens the context menu on right-click', fakeAsync(() => {
    expect(fixture.componentInstance.isContextMenuLoaded()).toBeFalse();

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    (fixture.nativeElement as HTMLElement).dispatchEvent(event);
    fixture.detectChanges();

    expect(event.defaultPrevented).toBeTrue();
    expect(fixture.componentInstance.isContextMenuLoaded()).toBeTrue();

    tick();
    const menu =
      fixture.componentInstance.taskContextMenu() as unknown as TaskContextMenuStubComponent;
    expect(menu.open).toHaveBeenCalledOnceWith(event);

    const secondEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
    });
    (fixture.nativeElement as HTMLElement).dispatchEvent(secondEvent);
    expect(menu.open).toHaveBeenCalledTimes(2);
    expect(menu.open).toHaveBeenCalledWith(secondEvent);
  }));
});
