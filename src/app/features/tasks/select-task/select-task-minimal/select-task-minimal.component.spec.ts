import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { skip, first } from 'rxjs/operators';
import { Store } from '@ngrx/store';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { SelectTaskMinimalComponent } from './select-task-minimal.component';
import { WorkContextService } from '../../../work-context/work-context.service';
import { Task } from '../../task.model';

describe('SelectTaskMinimalComponent', () => {
  let component: SelectTaskMinimalComponent;
  let fixture: ComponentFixture<SelectTaskMinimalComponent>;
  let mockStore: jasmine.SpyObj<Store>;
  let tasksSubject: BehaviorSubject<Task[]>;

  const validTask: Task = {
    id: 'task-1',
    title: 'Valid task',
    isDone: false,
    subTaskIds: [],
    tagIds: [],
    parentId: undefined,
  } as Partial<Task> as Task;

  const taskWithUndefinedTitle: Task = {
    id: 'task-2',
    title: undefined,
    isDone: false,
    subTaskIds: [],
    tagIds: [],
    parentId: undefined,
  } as unknown as Task;

  const taskWithNullTitle: Task = {
    id: 'task-3',
    title: null,
    isDone: false,
    subTaskIds: [],
    tagIds: [],
    parentId: undefined,
  } as unknown as Task;

  beforeEach(async () => {
    tasksSubject = new BehaviorSubject<Task[]>([validTask]);

    mockStore = jasmine.createSpyObj('Store', ['select', 'dispatch']);
    mockStore.select.and.returnValue(tasksSubject);

    const mockWorkContextService = jasmine.createSpyObj('WorkContextService', [], {
      startableTasksForActiveContext$: tasksSubject,
      trackableTasksForActiveContext$: tasksSubject,
    });

    await TestBed.configureTestingModule({
      imports: [SelectTaskMinimalComponent, NoopAnimationsModule],
      providers: [
        { provide: Store, useValue: mockStore },
        { provide: WorkContextService, useValue: mockWorkContextService },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SelectTaskMinimalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  // `keyCode: 229` with `isComposing: false` is what Safari sends.
  for (const init of [
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ]) {
    it(`should keep an Enter that confirms an IME candidate (${JSON.stringify(init)})`, () => {
      const keyPressed = jasmine.createSpy('keyPressed');
      component.keyPressed.subscribe(keyPressed);
      const input: HTMLInputElement = fixture.nativeElement.querySelector('input');

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ...init }));
      expect(keyPressed).not.toHaveBeenCalled();

      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13 }));
      expect(keyPressed).toHaveBeenCalledTimes(1);
    });
  }

  describe('filteredTasks$', () => {
    it('should filter tasks by search text', (done) => {
      component.filteredTasks$.pipe(skip(1), first()).subscribe((result) => {
        expect(result.length).toBe(1);
        expect(result[0].id).toBe('task-1');
        done();
      });
      component.taskSelectCtrl.setValue('valid');
    });

    it('should not crash when a task has undefined title', (done) => {
      tasksSubject.next([validTask, taskWithUndefinedTitle]);
      component.filteredTasks$.pipe(skip(1), first()).subscribe((result) => {
        expect(result.length).toBe(1);
        expect(result[0].id).toBe('task-1');
        done();
      });
      component.taskSelectCtrl.setValue('valid');
    });

    it('should not crash when a task has null title', (done) => {
      tasksSubject.next([validTask, taskWithNullTitle]);
      component.filteredTasks$.pipe(skip(1), first()).subscribe((result) => {
        expect(result.length).toBe(1);
        expect(result[0].id).toBe('task-1');
        done();
      });
      component.taskSelectCtrl.setValue('valid');
    });
  });
});
