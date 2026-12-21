import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideTranslateService } from '@ngx-translate/core';
import { MarkdownModule } from 'ngx-markdown';
import { EMPTY, of, Subject } from 'rxjs';
import { ClipboardImageService } from '../../core/clipboard-image/clipboard-image.service';
import { ClipboardPasteHandlerService } from '../../core/clipboard-image/clipboard-paste-handler.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { TaskAttachmentService } from '../../features/tasks/task-attachment/task-attachment.service';
import { DialogFullscreenMarkdownComponent } from './dialog-fullscreen-markdown.component';
import { MOD, shortcutLabels } from './markdown-shortcuts.const';

describe('DialogFullscreenMarkdownComponent', () => {
  let component: DialogFullscreenMarkdownComponent;
  let fixture: ComponentFixture<DialogFullscreenMarkdownComponent>;
  let dialogData: {
    content: string;
    taskId?: string;
    originalContent?: string;
  };
  let mockClipboardImageService: jasmine.SpyObj<ClipboardImageService>;

  beforeEach(async () => {
    dialogData = {
      content: '- [ ] Task 1\n\n- [ ] Task 2',
    };
    mockClipboardImageService = jasmine.createSpyObj('ClipboardImageService', [
      'resolveMarkdownImages',
    ]);
    mockClipboardImageService.resolveMarkdownImages.and.callFake((content: string) =>
      Promise.resolve(content),
    );

    await TestBed.configureTestingModule({
      imports: [
        DialogFullscreenMarkdownComponent,
        MarkdownModule.forRoot(),
        NoopAnimationsModule,
      ],
      providers: [
        provideTranslateService(),
        {
          provide: MatDialogRef,
          useValue: {
            close: jasmine.createSpy('close'),
            disableClose: false,
            keydownEvents: () => EMPTY,
          },
        },
        { provide: MAT_DIALOG_DATA, useValue: dialogData },
        { provide: ClipboardImageService, useValue: mockClipboardImageService },
        { provide: TaskAttachmentService, useValue: {} },
        { provide: ClipboardPasteHandlerService, useValue: {} },
        // Formatting off keeps these specs on the plain-textarea editor; the
        // live markdown editor (#9910) is covered by its own specs and an e2e.
        {
          provide: GlobalConfigService,
          useValue: {
            misc: jasmine.createSpy().and.returnValue({}),
            tasks: jasmine
              .createSpy()
              .and.returnValue({ isMarkdownFormattingInNotesEnabled: false }),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(DialogFullscreenMarkdownComponent);
    component = fixture.componentInstance;
  });

  describe('clickPreview', () => {
    let mockPreviewEl: { element: { nativeElement: HTMLElement } };

    beforeEach(() => {
      mockPreviewEl = {
        element: {
          nativeElement: document.createElement('div'),
        },
      };
      spyOn(component, 'previewEl').and.returnValue(mockPreviewEl as any);
      spyOn(component.contentChanged, 'emit');
    });

    it('should toggle a gapped checklist item when clicking its label text', fakeAsync(() => {
      const wrapper1 = document.createElement('li');
      wrapper1.className = 'checkbox-wrapper undone';
      wrapper1.appendChild(document.createElement('span')).className =
        'checkbox material-icons';
      wrapper1.appendChild(document.createTextNode('Task 1'));

      const wrapper2 = document.createElement('li');
      wrapper2.className = 'checkbox-wrapper undone';
      const checkbox2 = document.createElement('span');
      checkbox2.className = 'checkbox material-icons';
      const label2 = document.createElement('span');
      label2.textContent = 'Task 2';
      wrapper2.appendChild(checkbox2);
      wrapper2.appendChild(label2);

      mockPreviewEl.element.nativeElement.appendChild(wrapper1);
      mockPreviewEl.element.nativeElement.appendChild(wrapper2);

      component.clickPreview({ target: label2 } as unknown as MouseEvent);
      tick(500);

      expect(component.data.content).toBe('- [ ] Task 1\n\n- [x] Task 2');
      expect(component.contentChanged.emit).toHaveBeenCalledWith(
        '- [ ] Task 1\n\n- [x] Task 2',
      );
    }));

    it('should keep link clicks from toggling the parent checklist item', () => {
      const wrapper = document.createElement('li');
      wrapper.className = 'checkbox-wrapper undone';
      const link = document.createElement('a');
      link.href = 'https://example.com';
      link.textContent = 'link';
      wrapper.appendChild(document.createElement('span')).className =
        'checkbox material-icons';
      wrapper.appendChild(link);
      mockPreviewEl.element.nativeElement.appendChild(wrapper);

      component.clickPreview({ target: link } as unknown as MouseEvent);

      expect(component.data.content).toBe('- [ ] Task 1\n\n- [ ] Task 2');
      expect(component.contentChanged.emit).not.toHaveBeenCalled();
    });
  });

  describe('checkpoint cadence', () => {
    it('emits contentChanged during continuous typing, not only after a pause', fakeAsync(() => {
      // A crash mid-burst must not lose the whole burst: keystrokes 100 ms
      // apart (never a 500 ms pause) still have to checkpoint periodically.
      spyOn(component.contentChanged, 'emit');

      for (let i = 0; i < 20; i++) {
        component.ngModelChange('typed '.repeat(i + 1));
        tick(100);
      }

      expect(component.contentChanged.emit).toHaveBeenCalled();

      tick(500); // drain the trailing window
    }));
  });

  describe('keydownHandler', () => {
    let mockTextarea: HTMLTextAreaElement;

    beforeEach(() => {
      mockTextarea = document.createElement('textarea');
      spyOn(component, 'textareaEl').and.returnValue({
        nativeElement: mockTextarea,
      } as any);
    });

    for (const eventInit of [
      { isComposing: true, keyCode: 13 },
      { isComposing: false, keyCode: 229 },
    ]) {
      it(`keeps a list unchanged during IME confirmation (${eventInit.keyCode})`, () => {
        mockTextarea.value = '- 日本';
        mockTextarea.setSelectionRange(4, 4);
        const event = new KeyboardEvent('keydown', {
          key: 'Enter',
          cancelable: true,
          ...eventInit,
        });
        component.keydownHandler(event);
        expect(mockTextarea.value).toBe('- 日本');
        expect(event.defaultPrevented).toBeFalse();
      });
    }

    it('should call close() on Ctrl+Enter', () => {
      spyOn(component, 'close');
      component.keydownHandler(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }),
      );
      expect(component.close).toHaveBeenCalled();
    });

    it('continues a dated bullet using logical-today from DateService (#8602)', () => {
      // Spy returns a date far from the real "today" so the assertion also fails
      // if a regression sourced the date from `new Date()` instead.
      const dateServiceSpy = spyOn(
        component['_dateService'],
        'getLogicalTodayDate',
      ).and.returnValue(new Date(2020, 0, 15)); // 15 Jan 2020
      mockTextarea.value = '- 18.06.: Phone call';
      mockTextarea.setSelectionRange(
        mockTextarea.value.length,
        mockTextarea.value.length,
      );
      const event = {
        key: 'Enter',
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(dateServiceSpy).toHaveBeenCalled();
      expect(mockTextarea.value).toBe('- 18.06.: Phone call\n- 15.01.: ');
    });

    it('should call onApplyBold and preventDefault on Ctrl+B', () => {
      spyOn(component, 'onApplyBold');
      const event = {
        key: 'b',
        code: 'KeyB',
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onApplyBold).toHaveBeenCalled();
    });

    it('should call onApplyBold on Meta+B (Mac)', () => {
      spyOn(component, 'onApplyBold');
      const event = {
        key: 'b',
        code: 'KeyB',
        ctrlKey: false,
        metaKey: true,
        shiftKey: false,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onApplyBold).toHaveBeenCalled();
    });

    it('should call onApplyItalic on Ctrl+I', () => {
      spyOn(component, 'onApplyItalic');
      const event = {
        key: 'i',
        code: 'KeyI',
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onApplyItalic).toHaveBeenCalled();
    });

    it('should call onInsertLink on Ctrl+K', () => {
      spyOn(component, 'onInsertLink');
      const event = {
        key: 'k',
        code: 'KeyK',
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onInsertLink).toHaveBeenCalled();
    });

    it('should call onApplyStrikethrough on Ctrl+Shift+S', () => {
      spyOn(component, 'onApplyStrikethrough');
      const event = {
        key: 's',
        code: 'KeyS',
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onApplyStrikethrough).toHaveBeenCalled();
    });

    it('should call onApplyInlineCode on Ctrl+E', () => {
      spyOn(component, 'onApplyInlineCode');
      const event = {
        key: 'e',
        code: 'KeyE',
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onApplyInlineCode).toHaveBeenCalled();
    });

    it('should call onApplyBulletList on Ctrl+Shift+8 (code-based)', () => {
      spyOn(component, 'onApplyBulletList');
      const event = {
        key: '*',
        code: 'Digit8',
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onApplyBulletList).toHaveBeenCalled();
    });

    it('should call onApplyNumberedList on Ctrl+Shift+7 (code-based)', () => {
      spyOn(component, 'onApplyNumberedList');
      const event = {
        key: '&',
        code: 'Digit7',
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onApplyNumberedList).toHaveBeenCalled();
    });

    it('should call onApplyQuote on Ctrl+Shift+9 (code-based)', () => {
      spyOn(component, 'onApplyQuote');
      const event = {
        key: '(',
        code: 'Digit9',
        ctrlKey: true,
        metaKey: false,
        shiftKey: true,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).toHaveBeenCalled();
      expect(component.onApplyQuote).toHaveBeenCalled();
    });

    it('should not trigger any shortcut when no modifier key is held', () => {
      spyOn(component, 'onApplyBold');
      const event = {
        key: 'b',
        code: 'KeyB',
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(component.onApplyBold).not.toHaveBeenCalled();
    });

    it('should NOT trigger strikethrough on Ctrl+S without Shift', () => {
      spyOn(component, 'onApplyStrikethrough');
      const event = {
        key: 's',
        code: 'KeyS',
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(component.onApplyStrikethrough).not.toHaveBeenCalled();
    });

    it('should NOT trigger bold on Ctrl+Alt+B', () => {
      spyOn(component, 'onApplyBold');
      const event = {
        key: 'b',
        code: 'KeyB',
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: true,
        preventDefault: jasmine.createSpy('preventDefault'),
      } as unknown as KeyboardEvent;

      component.keydownHandler(event);

      expect(component.onApplyBold).not.toHaveBeenCalled();
    });
  });

  describe('close with discard', () => {
    it('detects changes against the original content, including clearing and reverting', () => {
      const original = component.data.content;
      expect(component.hasUnsavedChanges).toBe(false);

      component.data.content = '';
      expect(component.hasUnsavedChanges).toBe(true);

      component.data.content = original;
      expect(component.hasUnsavedChanges).toBe(false);
    });

    it('treats a recovered draft as unsaved even before further editing', () => {
      dialogData.originalContent = 'Persisted note';
      const recoveredComponent = TestBed.createComponent(
        DialogFullscreenMarkdownComponent,
      ).componentInstance;

      expect(recoveredComponent.hasUnsavedChanges).toBe(true);
    });

    it('closes an already-confirmed discard without opening another confirmation', () => {
      const confirmDialogSpy = spyOn(component['_matDialog'], 'open');
      component.data.content = 'Edited note';

      component.closeAfterConfirmedDiscard();

      expect(confirmDialogSpy).not.toHaveBeenCalled();
      expect(component._matDialogRef.close).toHaveBeenCalledOnceWith({
        action: 'DISCARD',
      });
    });

    it('should close without confirmation when the content is unmodified', () => {
      const confirmDialogSpy = spyOn(component['_matDialog'], 'open');

      component.close(true);

      expect(confirmDialogSpy).not.toHaveBeenCalled();
      // The explicit result lets callers tell a user-confirmed discard from
      // the dialog being disposed some other way (which emits undefined).
      expect(component._matDialogRef.close).toHaveBeenCalledWith({
        action: 'DISCARD',
      });
    });

    it('should ask for confirmation and close when the user confirms discarding', () => {
      const confirmDialogSpy = spyOn(component['_matDialog'], 'open').and.returnValue({
        afterClosed: () => of(true),
      } as any);
      component.data.content = 'changed content';

      component.close(true);

      expect(confirmDialogSpy).toHaveBeenCalled();
      expect(component._matDialogRef.close).toHaveBeenCalledWith({
        action: 'DISCARD',
      });
    });

    it('should keep the dialog open when the user does not confirm discarding', () => {
      spyOn(component['_matDialog'], 'open').and.returnValue({
        afterClosed: () => of(false),
      } as any);
      component.data.content = 'changed content';

      component.close(true);

      expect(component._matDialogRef.close).not.toHaveBeenCalled();
    });

    // The flag external closers read (openFullscreenMarkdownDialog's Location
    // handler) to avoid resolving the opposite of the button the user clicked.
    it('flags the discard confirmation as open while it awaits an answer, and clears it after', () => {
      const confirmClosed$ = new Subject<boolean>();
      spyOn(component['_matDialog'], 'open').and.returnValue({
        afterClosed: () => confirmClosed$.asObservable(),
      } as any);
      component.data.content = 'changed content';

      component.close(true);

      // Drop the flag assignment and this is false while the confirm is up, so
      // an Android back press saves instead of discarding.
      expect(component.isDiscardConfirmOpen).toBe(true);

      confirmClosed$.next(false);

      expect(component.isDiscardConfirmOpen).toBe(false);
    });

    it('leaves the discard-confirm flag down when nothing was modified (no confirm shown)', () => {
      component.close(true);

      expect(component.isDiscardConfirmOpen).toBe(false);
    });

    it('should use originalContent as the modification reference when provided', () => {
      dialogData.originalContent = 'persisted content that differs';
      const recoveredFixture = TestBed.createComponent(DialogFullscreenMarkdownComponent);
      const recoveredComponent = recoveredFixture.componentInstance;
      const confirmDialogSpy = spyOn(
        recoveredComponent['_matDialog'],
        'open',
      ).and.returnValue({
        afterClosed: () => of(false),
      } as any);

      // content is untouched but differs from originalContent (recovered draft)
      recoveredComponent.close(true);

      expect(confirmDialogSpy).toHaveBeenCalled();
      expect(recoveredComponent._matDialogRef.close).not.toHaveBeenCalled();
    });

    it('should confirm before discarding modified content for every caller (task notes / inline markdown included)', () => {
      // The confirm is unconditional: the "Close" action was renamed to the
      // more final "Discard" for all callers of this shared dialog, so all of
      // them confirm before discarding modified content. Task notes and inline
      // markdown keep no crash-safe draft, which is a reason to confirm MORE,
      // not less (#8932).
      const confirmDialogSpy = spyOn(component['_matDialog'], 'open').and.returnValue({
        afterClosed: () => of(true),
      } as any);
      component.data.content = 'changed content';

      component.close(true);

      expect(confirmDialogSpy).toHaveBeenCalled();
      expect(component._matDialogRef.close).toHaveBeenCalledWith({
        action: 'DISCARD',
      });
    });
  });

  describe('close with save', () => {
    it('should close with the final content and NOT emit contentChanged on the close path', () => {
      // The Save path resolves afterClosed with the content; the note's save
      // handler clears its draft synchronously, so a close-path contentChanged
      // emit would only race a redundant write.
      spyOn(component.contentChanged, 'emit');
      component.data.content = 'final content';

      component.close();

      expect(component._matDialogRef.close).toHaveBeenCalledWith('final content');
      expect(component.contentChanged.emit).not.toHaveBeenCalled();
    });
  });

  describe('shortcutLabels', () => {
    it('should format bold label correctly', () => {
      expect(shortcutLabels.bold.tooltip).toBe(` (${MOD}+B)`);
      expect(shortcutLabels.bold.keys).toEqual([MOD, 'B']);
    });

    it('should include Shift for shift-based shortcuts', () => {
      expect(shortcutLabels.strikethrough.tooltip).toBe(` (${MOD}+Shift+S)`);
      expect(shortcutLabels.strikethrough.keys).toEqual([MOD, 'Shift', 'S']);
    });

    it('should use digit number for code-based shortcuts', () => {
      expect(shortcutLabels.bullet.tooltip).toBe(` (${MOD}+Shift+8)`);
      expect(shortcutLabels.bullet.keys).toEqual([MOD, 'Shift', '8']);
    });
  });
});
