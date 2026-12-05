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
});
