import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TaskDetailItemComponent } from './task-detail-item.component';

// A row as the panel uses it: a name and a value holding its own control.
@Component({
  template: `<task-detail-item label="Deadline">
    <span input-value>May 6</span>
    <button
      input-value
      type="button"
    >
      x
    </button>
  </task-detail-item>`,
  imports: [TaskDetailItemComponent],
})
class RowHostComponent {}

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

  // Rows show only icon and value, so the field name must survive elsewhere.
  describe('label', () => {
    let rowEl: HTMLElement;

    beforeEach(() => {
      const hostFixture = TestBed.createComponent(RowHostComponent);
      hostFixture.detectChanges();
      rowEl = hostFixture.debugElement.query(By.directive(TaskDetailItemComponent))
        .nativeElement as HTMLElement;
    });

    it('shows the name as the tooltip of the icon', () => {
      expect(rowEl.querySelector('.input-item__title')?.getAttribute('title')).toBe(
        'Deadline',
      );
    });

    it('reads the name out before the value', () => {
      expect((rowEl.textContent || '').trim()).toMatch(/^Deadline\s*May 6/);
    });
  });

  describe('Enter key', () => {
    const pressEnter = (el: HTMLElement): void => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    };
    let editCount: number;
    let item: TaskDetailItemComponent;
    let rowEl: HTMLElement;

    beforeEach(() => {
      const hostFixture = TestBed.createComponent(RowHostComponent);
      hostFixture.detectChanges();
      const itemDebugEl = hostFixture.debugElement.query(
        By.directive(TaskDetailItemComponent),
      );
      item = itemDebugEl.componentInstance;
      rowEl = itemDebugEl.nativeElement;
      editCount = 0;
      item.editActionTriggered.subscribe(() => editCount++);
    });

    it('triggers the edit action when the row itself is focused', () => {
      pressEnter(rowEl);
      expect(editCount).toBe(1);
    });

    // Enter on a nested button (e.g. the deadline's remove X) must only press
    // that button, not also open the row's editor.
    it('leaves Enter on a nested button to that button', () => {
      const btn = rowEl.querySelector('button');
      expect(btn).toBeTruthy();
      pressEnter(btn as HTMLElement);
      expect(editCount).toBe(0);
    });

    // ArrowUp/Down row navigation runs through keyPress, so it must keep firing
    // from nested controls while the row's own arrow actions stay off.
    it('still reports keys from a nested button for row navigation', () => {
      const btn = rowEl.querySelector('button');
      const keys: string[] = [];
      let collapseCount = 0;
      item.keyPress.subscribe((ev) => keys.push(ev.key));
      item.collapseParent.subscribe(() => collapseCount++);
      for (const key of ['ArrowDown', 'ArrowLeft']) {
        btn?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      }
      expect(keys).toEqual(['ArrowDown', 'ArrowLeft']);
      expect(collapseCount).toBe(0);
    });
  });
});
