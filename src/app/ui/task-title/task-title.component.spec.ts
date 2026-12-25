import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TaskTitleComponent } from './task-title.component';
import { provideTranslateService } from '@ngx-translate/core';
import { EMPTY } from 'rxjs';
import { MentionConfigService } from '../../features/tasks/mention-config.service';

describe('TaskTitleComponent', () => {
  let component: TaskTitleComponent;
  let fixture: ComponentFixture<TaskTitleComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TaskTitleComponent],
      providers: [
        provideTranslateService(),
        { provide: MentionConfigService, useValue: { mentionConfig$: EMPTY } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TaskTitleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('readonly mode', () => {
    it('should not enter editing mode when clicked in readonly mode', () => {
      fixture.componentRef.setInput('readonly', true);
      component.tmpValue.set('Test task with https://example.com');
      fixture.detectChanges();

      const clickEvent = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(clickEvent, 'target', {
        value: document.createElement('span'),
        enumerable: true,
      });

      component.onClick(clickEvent);

      expect(component.isEditing()).toBe(false);
    });

    it('should not allow focusInput in readonly mode', () => {
      fixture.componentRef.setInput('readonly', true);
      component.tmpValue.set('Test task');
      fixture.detectChanges();

      component.focusInput();

      expect(component.isEditing()).toBe(false);
    });

    it('should still render links in readonly mode', () => {
      fixture.componentRef.setInput('readonly', true);
      component.tmpValue.set('Check https://example.com for details');
      fixture.detectChanges();

      const displayEl = fixture.nativeElement.querySelector(
        '.display-value',
      ) as HTMLElement | null;
      expect(displayEl).toBeTruthy();
      expect(displayEl?.innerHTML).toContain('href="https://example.com"');
    });

    it('should allow clicking links in readonly mode without entering edit mode', () => {
      fixture.componentRef.setInput('readonly', true);
      component.tmpValue.set('Visit https://example.com');
      fixture.detectChanges();

      const clickEvent = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(clickEvent, 'target', {
        value: document.createElement('a'),
        enumerable: true,
      });

      component.onClick(clickEvent);

      expect(component.isEditing()).toBe(false);
    });

    it('should end an ongoing edit when readonly becomes true', () => {
      fixture.componentRef.setInput('readonly', false);
      component.tmpValue.set('Test task');
      fixture.detectChanges();
      const clickEvent = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(clickEvent, 'target', {
        value: document.createElement('span'),
        enumerable: true,
      });
      component.onClick(clickEvent);
      expect(component.isEditing()).toBe(true);

      fixture.componentRef.setInput('readonly', true);
      fixture.detectChanges();

      expect(component.isEditing()).toBe(false);
    });

    it('should allow editing when readonly is false', () => {
      fixture.componentRef.setInput('readonly', false);
      component.tmpValue.set('Test task');
      fixture.detectChanges();

      const clickEvent = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(clickEvent, 'target', {
        value: document.createElement('span'),
        enumerable: true,
      });

      component.onClick(clickEvent);

      expect(component.isEditing()).toBe(true);
    });

    it('should not stop click propagation in readonly mode', () => {
      fixture.componentRef.setInput('readonly', true);
      component.tmpValue.set('Test task');
      fixture.detectChanges();

      const clickEvent = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(clickEvent, 'target', {
        value: document.createElement('span'),
        enumerable: true,
      });

      const stopPropagationSpy = spyOn(clickEvent, 'stopPropagation');
      component.onClick(clickEvent);

      expect(stopPropagationSpy).not.toHaveBeenCalled();
    });

    it('should stop click propagation when entering edit mode', () => {
      fixture.componentRef.setInput('readonly', false);
      component.tmpValue.set('Test task');
      fixture.detectChanges();

      const clickEvent = new MouseEvent('click', { bubbles: true });
      Object.defineProperty(clickEvent, 'target', {
        value: document.createElement('span'),
        enumerable: true,
      });

      const stopPropagationSpy = spyOn(clickEvent, 'stopPropagation');
      component.onClick(clickEvent);

      expect(stopPropagationSpy).toHaveBeenCalled();
      expect(component.isEditing()).toBe(true);
    });
  });

  describe('link click propagation', () => {
    it('should stop click propagation when clicking on a link', () => {
      component.tmpValue.set('Visit https://example.com for info');
      fixture.detectChanges();

      const link = document.createElement('a');
      link.href = 'https://example.com';

      const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
      Object.defineProperty(clickEvent, 'target', {
        value: link,
        enumerable: true,
      });

      const stopPropagationSpy = spyOn(clickEvent, 'stopPropagation');
      component.onClick(clickEvent);

      expect(stopPropagationSpy).toHaveBeenCalled();
    });

    it('should stop click propagation when clicking inside a link', () => {
      component.tmpValue.set('Check [documentation](https://docs.example.com)');
      fixture.detectChanges();

      const link = document.createElement('a');
      link.href = 'https://docs.example.com';
      const span = document.createElement('span');
      span.textContent = 'documentation';
      link.appendChild(span);

      const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
      Object.defineProperty(clickEvent, 'target', {
        value: span,
        enumerable: true,
      });
      spyOn(span, 'closest').and.returnValue(link);

      const stopPropagationSpy = spyOn(clickEvent, 'stopPropagation');
      component.onClick(clickEvent);

      expect(stopPropagationSpy).toHaveBeenCalled();
    });

    it('should enter edit mode and stop click propagation when clicking on non-link text', () => {
      component.tmpValue.set('Just plain text task');
      fixture.detectChanges();

      const span = document.createElement('span');
      span.textContent = 'plain text';

      const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
      Object.defineProperty(clickEvent, 'target', {
        value: span,
        enumerable: true,
      });
      spyOn(span, 'closest').and.returnValue(null);

      const stopPropagationSpy = spyOn(clickEvent, 'stopPropagation');
      component.onClick(clickEvent);

      expect(stopPropagationSpy).toHaveBeenCalled();
      expect(component.isEditing()).toBe(true);
    });
  });

  describe('edit box measurement (#9641)', () => {
    // The invisible .height-measure span is what gives the wrapper its height
    // while editing, and the textarea is absolutely positioned into that box
    // with overflow:hidden. Any text metric that differs between the two layers
    // (or between the display text and the editor) changes where lines wrap, so
    // the textarea ends up taller than the box it is clipped to and the first
    // line scrolls out of reach once the caret jumps to the end.
    const TEXT_METRIC_PROPS = [
      'fontWeight',
      'fontSize',
      'fontFamily',
      'fontStyle',
      'letterSpacing',
      'wordSpacing',
      'lineHeight',
      'textTransform',
      'overflowWrap',
    ] as const;

    const textMetricsOf = (el: HTMLElement): Record<string, string> => {
      const computed = getComputedStyle(el);
      const metrics: Record<string, string> = {};
      TEXT_METRIC_PROPS.forEach((prop) => (metrics[prop] = computed[prop]));
      return metrics;
    };

    const queryEl = (selector: string): HTMLElement => {
      const el = fixture.nativeElement.querySelector(selector) as HTMLElement | null;
      expect(el).withContext(selector).toBeTruthy();
      return el as HTMLElement;
    };

    it('renders display text, measurer and textarea with identical text metrics', () => {
      // Consumers set the weight on the host (the task detail panel uses bold);
      // all three layers must follow it, or the box size and the rendered text
      // disagree.
      fixture.nativeElement.style.fontWeight = '700';
      component.tmpValue.set('Test1 Test2 Test3 Test4 Test Test Test Test Test');
      fixture.detectChanges();

      const displayMetrics = textMetricsOf(queryEl('.display-value'));

      component.focusInput();
      fixture.detectChanges();

      expect(textMetricsOf(queryEl('.height-measure'))).toEqual(displayMetrics);
      expect(textMetricsOf(queryEl('textarea'))).toEqual(displayMetrics);
    });
  });

  describe('clearing the title', () => {
    let valueEditedSpy: jasmine.Spy;

    // Types into the rendered textarea and leaves it, as a user would.
    const editAndBlur = (text: string): void => {
      component.focusInput();
      fixture.detectChanges();
      const textarea = fixture.nativeElement.querySelector(
        'textarea',
      ) as HTMLTextAreaElement;
      textarea.value = text;
      textarea.dispatchEvent(new Event('input'));
      textarea.dispatchEvent(new FocusEvent('blur'));
      fixture.detectChanges();
    };

    const displayedTitle = (): string | undefined =>
      (
        fixture.nativeElement.querySelector('.display-value') as HTMLElement | null
      )?.textContent?.trim();

    beforeEach(() => {
      fixture.componentRef.setInput('value', 'Write report');
      valueEditedSpy = jasmine.createSpy('valueEdited');
      component.valueEdited.subscribe(valueEditedSpy);
    });

    it('keeps the previous title when the title is cleared', () => {
      editAndBlur('');

      expect(valueEditedSpy).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ newVal: 'Write report', wasChanged: false }),
      );
      expect(displayedTitle()).toBe('Write report');
    });

    it('keeps the previous title when only whitespace is left', () => {
      editAndBlur('   ');

      expect(valueEditedSpy).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ newVal: 'Write report', wasChanged: false }),
      );
      expect(displayedTitle()).toBe('Write report');
    });

    it('still saves a trimmed non-empty edit', () => {
      editAndBlur('  Write summary  ');

      expect(valueEditedSpy).toHaveBeenCalledOnceWith(
        jasmine.objectContaining({ newVal: 'Write summary', wasChanged: true }),
      );
      expect(displayedTitle()).toBe('Write summary');
    });
  });

  describe('handleKeyDown trigger routing', () => {
    const buildKey = (key: string, opts: KeyboardEventInit = {}): KeyboardEvent =>
      new KeyboardEvent('keydown', { key, ...opts });

    it('routes Escape to a blur with submitTrigger=escape', () => {
      const blurSpy = spyOn<any>(component, '_forceBlur');
      component.handleKeyDown(buildKey('Escape'));
      expect(blurSpy).toHaveBeenCalledTimes(1);
      expect((component as any)._submitTrigger).toBe('escape');
    });

    it('routes plain Enter to a blur with submitTrigger=enter', () => {
      const blurSpy = spyOn<any>(component, '_forceBlur');
      component.handleKeyDown(buildKey('Enter'));
      expect(blurSpy).toHaveBeenCalledTimes(1);
      expect((component as any)._submitTrigger).toBe('enter');
    });

    it('routes Ctrl+Enter to a blur with submitTrigger=modEnter', () => {
      const blurSpy = spyOn<any>(component, '_forceBlur');
      component.handleKeyDown(buildKey('Enter', { ctrlKey: true }));
      expect(blurSpy).toHaveBeenCalledTimes(1);
      expect((component as any)._submitTrigger).toBe('modEnter');
    });

    it('leaves Enter/Escape to the IME (no blur) while a candidate is composed', () => {
      const blurSpy = spyOn<any>(component, '_forceBlur');

      component.handleKeyDown(buildKey('Enter', { isComposing: true }));
      component.handleKeyDown(buildKey('Escape', { isComposing: true }));
      // Some browsers report IME keys as keyCode 229 without isComposing.
      component.handleKeyDown(buildKey('Enter', { keyCode: 229 }));

      expect(blurSpy).not.toHaveBeenCalled();
    });

    it('swallows Enter/Escape (no blur) while the mention list is shown', () => {
      const blurSpy = spyOn<any>(component, '_forceBlur');
      // Set the gating signal directly to bypass the setTimeout in updateMentionListShown.
      (component as any)._isMentionListShown.set(true);

      component.handleKeyDown(buildKey('Enter'));
      component.handleKeyDown(buildKey('Escape'));
      component.handleKeyDown(buildKey('Enter', { metaKey: true }));

      expect(blurSpy).not.toHaveBeenCalled();
    });
  });
});
