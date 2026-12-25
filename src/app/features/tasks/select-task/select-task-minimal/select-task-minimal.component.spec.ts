import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';
import { skip, first } from 'rxjs/operators';
import { Store } from '@ngrx/store';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { SelectTaskMinimalComponent } from './select-task-minimal.component';
import { WorkContextService } from '../../../work-context/work-context.service';
import { Task } from '../../task.model';
import { MentionConfigService } from '../../mention-config.service';
import { MentionConfig } from '../../../../ui/mentions';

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
        {
          provide: MentionConfigService,
          useValue: {
            mentionConfig$: of({
              mentions: [
                { triggerChar: '#', items: [] },
                { triggerChar: '@', items: [] },
                { triggerChar: '!', items: [] },
                { triggerChar: '+', items: [] },
              ],
            } as MentionConfig),
          },
        },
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

  describe('short-syntax suggestions', () => {
    it('should offer tags and projects but no dates, which the schedule sets', (done) => {
      component.mentionCfg$.pipe(first()).subscribe((cfg) => {
        expect(cfg.mentions?.map((m) => m.triggerChar)).toEqual(['#', '+']);
        done();
      });
    });

    it('should leave a key the suggestion list used to the list', () => {
      const emitted: string[] = [];
      component.keyPressed.subscribe((ev) => emitted.push(ev.key));
      const keydown = (key: string, isUsedByList: boolean): KeyboardEvent => {
        const ev = new KeyboardEvent('keydown', { key, cancelable: true });
        // the autocomplete prevents the default of every Escape
        ev.preventDefault();
        if (isUsedByList) {
          ev.stopImmediatePropagation();
        }
        return ev;
      };

      // MentionDirective emits listShownChange inside its keydown listener,
      // before onKeyDown runs.
      component.onMentionListShownChange(true);
      component.onKeyDown(keydown('ArrowDown', true));
      // Escape closes the list: it is hidden by the time onKeyDown runs.
      component.onMentionListShownChange(false);
      component.onKeyDown(keydown('Escape', true));
      expect(emitted).toEqual([]);

      component.onKeyDown(keydown('Escape', false));
      expect(emitted).toEqual(['Escape']);

      component.onMentionListShownChange(true);
      component.onKeyDown(keydown('a', false));
      // Enter picks a suggestion, which hides the list.
      component.onMentionListShownChange(false);
      component.onKeyDown(keydown('Enter', true));
      expect(emitted).toEqual(['Escape', 'a']);
    });

    it('should close the editor on Escape while a search shows no list', () => {
      const emitted: string[] = [];
      component.keyPressed.subscribe((ev) => emitted.push(ev.key));
      // Typing "#zzz": "#" shows the list, no tag matches, so it is hidden.
      component.onMentionListShownChange(true);
      component.onMentionListShownChange(false);
      component.onKeyDown(new KeyboardEvent('keydown', { key: '#' }));
      component.onKeyDown(new KeyboardEvent('keydown', { key: 'z' }));

      // MentionDirective still searches and stops the Escape.
      const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      escape.preventDefault();
      escape.stopImmediatePropagation();
      component.onKeyDown(escape);

      expect(emitted).toEqual(['#', 'z', 'Escape']);
    });

    it('should close the editor on Escape after composing text no tag matches', () => {
      const emitted: string[] = [];
      component.keyPressed.subscribe((ev) => emitted.push(ev.key));
      component.onMentionListShownChange(true);
      component.onKeyDown(new KeyboardEvent('keydown', { key: '#' }));

      // An IME composes "zzz": onKeyDown skips the keydown, and MentionDirective
      // hides the list in the input event that follows.
      component.onKeyDown(new KeyboardEvent('keydown', { key: 'z', keyCode: 229 }));
      component.onMentionListShownChange(false);
      fixture.nativeElement.querySelector('input').dispatchEvent(new Event('input'));

      const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
      escape.preventDefault();
      escape.stopImmediatePropagation();
      component.onKeyDown(escape);

      expect(emitted).toEqual(['#', 'Escape']);
    });
  });
});
