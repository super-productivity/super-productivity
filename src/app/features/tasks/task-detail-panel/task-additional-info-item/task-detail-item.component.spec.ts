import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TaskDetailItemComponent } from './task-detail-item.component';

describe('TaskDetailItemComponent', () => {
  let fixture: ComponentFixture<TaskDetailItemComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TaskDetailItemComponent, NoopAnimationsModule],
    }).compileComponents();
    fixture = TestBed.createComponent(TaskDetailItemComponent);
    fixture.detectChanges();
  });

  // A positive tabindex would put every detail item ahead of the rest of the
  // page in the Tab order (#8688).
  it('is focusable in document order', () => {
    expect((fixture.nativeElement as HTMLElement).tabIndex).toBe(0);
  });

  describe('chip', () => {
    let editSpy: jasmine.Spy;

    beforeEach(() => {
      fixture.componentRef.setInput('type', 'chip');
      fixture.detectChanges();
      editSpy = jasmine.createSpy('editActionTriggered');
      fixture.componentInstance.editActionTriggered.subscribe(editSpy);
    });

    it('renders a compact chip instead of a full-width row', () => {
      const el = fixture.nativeElement as HTMLElement;
      expect(el.querySelector('.chip')).not.toBeNull();
      expect(el.querySelector('.input-item')).toBeNull();
    });

    it('triggers its edit action on click', () => {
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.chip')!.click();
      expect(editSpy).toHaveBeenCalledTimes(1);
    });

    it('triggers its edit action on Enter, like a row', () => {
      (fixture.nativeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter' }),
      );
      expect(editSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('Enter key', () => {
    const pressEnter = (el: HTMLElement): void => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    };
    let editCount: number;

    beforeEach(() => {
      fixture.componentRef.setInput('inputIcon', 'edit');
      fixture.detectChanges();
      editCount = 0;
      fixture.componentInstance.editActionTriggered.subscribe(() => editCount++);
    });

    it('triggers the edit action when the row itself is focused', () => {
      pressEnter(fixture.nativeElement);
      expect(editCount).toBe(1);
    });

    // Enter on a nested button (e.g. the deadline's remove X) must only press
    // that button, not also open the row's editor.
    it('leaves Enter on a nested button to that button', () => {
      const btn = (fixture.nativeElement as HTMLElement).querySelector('button');
      expect(btn).toBeTruthy();
      pressEnter(btn as HTMLElement);
      expect(editCount).toBe(0);
    });

    // ArrowUp/Down row navigation runs through keyPress, so it must keep firing
    // from nested controls while the row's own arrow actions stay off.
    it('still reports keys from a nested button for row navigation', () => {
      const btn = (fixture.nativeElement as HTMLElement).querySelector('button');
      const keys: string[] = [];
      let collapseCount = 0;
      fixture.componentInstance.keyPress.subscribe((ev) => keys.push(ev.key));
      fixture.componentInstance.collapseParent.subscribe(() => collapseCount++);
      for (const key of ['ArrowDown', 'ArrowLeft']) {
        btn?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      }
      expect(keys).toEqual(['ArrowDown', 'ArrowLeft']);
      expect(collapseCount).toBe(0);
    });
  });
});
