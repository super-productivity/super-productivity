import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, DebugElement } from '@angular/core';
import { By } from '@angular/platform-browser';
import { MentionDirective } from './mention.directive';
import { MentionConfig } from './mention-config';
import { Log } from '../../core/log';
import { MentionEvent } from './mention-types';

@Component({
  template: `<input [mentionConfig]="mentionConfig" />`,
  standalone: true,
  imports: [MentionDirective],
})
class TestComponent {
  mentionConfig: MentionConfig = {
    items: [],
  };
}

describe('MentionDirective', () => {
  let fixture: ComponentFixture<TestComponent>;
  let directive: MentionDirective;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TestComponent, MentionDirective],
    }).compileComponents();

    fixture = TestBed.createComponent(TestComponent);

    const debugElement: DebugElement = fixture.debugElement.query(
      By.directive(MentionDirective),
    );
    directive = debugElement.injector.get(MentionDirective);

    fixture.detectChanges();
  });

  // Chromium on Android turns autocomplete="off" into TYPE_TEXT_FLAG_NO_SUGGESTIONS,
  // which keyboards read as "no predictions, no autocorrect" (#12392).
  it('should not switch off the keyboard suggestions of its host field', () => {
    const input = fixture.nativeElement.querySelector('input');

    expect(input.getAttribute('autocomplete')).toBeNull();
  });

  describe('DEFAULT_CONFIG mentionSelect', () => {
    let mentionSelect: (item: any, triggerChar?: string) => string;
    let logWarnSpy: jasmine.Spy;

    beforeEach(() => {
      // Access private DEFAULT_CONFIG for testing
      const defaultConfig = (directive as any).DEFAULT_CONFIG;
      mentionSelect = defaultConfig.mentionSelect.bind(directive);
      logWarnSpy = spyOn(Log, 'warn');
    });

    it('should handle undefined item gracefully', () => {
      const result = mentionSelect(undefined);

      expect(result).toBe('');
      expect(logWarnSpy).toHaveBeenCalledWith(
        'MentionDirective: mentionSelect called with undefined/null item',
      );
    });

    it('should handle null item gracefully', () => {
      const result = mentionSelect(null);

      expect(result).toBe('');
      expect(logWarnSpy).toHaveBeenCalledWith(
        'MentionDirective: mentionSelect called with undefined/null item',
      );
    });

    it('should handle item missing labelKey property', () => {
      const itemWithoutLabel = { id: '1', name: 'test' };
      const result = mentionSelect(itemWithoutLabel);

      expect(result).toBe('');
      expect(logWarnSpy).toHaveBeenCalledWith(
        "MentionDirective: item missing required property 'label'",
      );
    });

    it('should handle item with null labelKey property', () => {
      const itemWithNullLabel = { label: null, id: '1' };
      const result = mentionSelect(itemWithNullLabel);

      expect(result).toBe('');
      expect(logWarnSpy).toHaveBeenCalledWith(
        "MentionDirective: item missing required property 'label'",
      );
    });

    it('should return correct value for valid item', () => {
      // Set activeConfig to match DEFAULT_CONFIG
      (directive as any).activeConfig = {
        triggerChar: '@',
        labelKey: 'label',
      };

      const validItem = { label: 'test-tag', id: '1' };
      const result = mentionSelect(validItem);

      expect(result).toBe('@test-tag ');
      expect(logWarnSpy).not.toHaveBeenCalled();
    });

    it('should use custom labelKey when configured', () => {
      // Set custom activeConfig
      (directive as any).activeConfig = {
        labelKey: 'title',
        triggerChar: '#',
      };

      const validItem = { title: 'custom-tag', id: '1' };
      const result = mentionSelect(validItem);

      expect(result).toBe('#custom-tag ');
      expect(logWarnSpy).not.toHaveBeenCalled();
    });

    it('should handle item with missing custom labelKey', () => {
      (directive as any).activeConfig = {
        labelKey: 'title',
        triggerChar: '#',
      };

      const itemWithoutTitle = { label: 'test', id: '1' };
      const result = mentionSelect(itemWithoutTitle);

      expect(result).toBe('#');
      expect(logWarnSpy).toHaveBeenCalledWith(
        "MentionDirective: item missing required property 'title'",
      );
    });
  });

  describe('DEFAULT_CONFIG mentionFilter', () => {
    let mentionFilter: (searchString: string, items: any[]) => any[];
    let logWarnSpy: jasmine.Spy;

    beforeEach(() => {
      const defaultConfig = (directive as any).DEFAULT_CONFIG;
      mentionFilter = defaultConfig.mentionFilter.bind(directive);
      logWarnSpy = spyOn(Log, 'warn');
    });

    it('should handle undefined items array', () => {
      const result = mentionFilter('test', undefined as any);

      expect(result).toEqual([]);
      expect(logWarnSpy).toHaveBeenCalledWith(
        'MentionDirective: mentionFilter called with invalid items array',
      );
    });

    it('should handle null items array', () => {
      const result = mentionFilter('test', null as any);

      expect(result).toEqual([]);
      expect(logWarnSpy).toHaveBeenCalledWith(
        'MentionDirective: mentionFilter called with invalid items array',
      );
    });

    it('should handle non-array items parameter', () => {
      const result = mentionFilter('test', 'not-an-array' as any);

      expect(result).toEqual([]);
      expect(logWarnSpy).toHaveBeenCalledWith(
        'MentionDirective: mentionFilter called with invalid items array',
      );
    });

    it('should filter out undefined items', () => {
      const items = [{ label: 'test1' }, undefined, { label: 'test2' }, null];

      const result = mentionFilter('test', items);

      expect(result).toEqual([{ label: 'test1' }, { label: 'test2' }]);
    });

    it('should filter out items with invalid label property', () => {
      const items = [
        { label: 'test1' },
        { label: null },
        { label: undefined },
        { label: 123 }, // not a string
        { id: '1' }, // missing label
        { label: 'test2' },
      ];

      const result = mentionFilter('test', items);

      expect(result).toEqual([{ label: 'test1' }, { label: 'test2' }]);
    });

    it('should filter items by search string', () => {
      const items = [
        { label: 'apple' },
        { label: 'application' },
        { label: 'banana' },
        { label: 'app' },
      ];

      const result = mentionFilter('app', items);

      expect(result).toEqual([
        { label: 'apple' },
        { label: 'application' },
        { label: 'app' },
      ]);
    });

    it('should be case insensitive', () => {
      const items = [{ label: 'Apple' }, { label: 'APPLICATION' }, { label: 'banana' }];

      const result = mentionFilter('app', items);

      expect(result).toEqual([{ label: 'Apple' }, { label: 'APPLICATION' }]);
    });

    it('should use custom labelKey when configured', () => {
      (directive as any).activeConfig = {
        labelKey: 'title',
      };

      const items = [
        { title: 'test-tag', label: 'wrong' },
        { title: 'other-tag', label: 'test' },
      ];

      const result = mentionFilter('test', items);

      expect(result).toEqual([{ title: 'test-tag', label: 'wrong' }]);
    });

    it('should handle empty search string', () => {
      const items = [{ label: 'test1' }, { label: 'test2' }];

      const result = mentionFilter('', items);

      expect(result).toEqual(items);
    });

    it('should match substrings, not just prefixes', () => {
      const items = [
        { label: 'xxaaxx' },
        { label: 'aabb' },
        { label: 'bbaa' },
        { label: 'cccc' },
      ];

      const result = mentionFilter('aa', items);

      // Prefix match comes first; remaining mid-string matches preserve input order.
      expect(result).toEqual([{ label: 'aabb' }, { label: 'xxaaxx' }, { label: 'bbaa' }]);
    });

    it('should match substrings for plain string items', () => {
      const items = ['xxaaxx', 'aabb', 'bbaa', 'cccc'];

      const result = mentionFilter('aa', items);

      expect(result).toEqual(['aabb', 'xxaaxx', 'bbaa']);
    });

    it('should rank prefix matches above mid-string matches', () => {
      // Input order is intentionally non-alphabetical so we can prove the
      // sort is by match position, not by label or input order.
      const items = [
        { label: 'ccbb' }, // 'bb' at index 2
        { label: 'aabb' }, // 'bb' at index 2
        { label: 'bbcc' }, // 'bb' at index 0  ← should rank first
      ];

      const result = mentionFilter('bb', items);

      expect(result).toEqual([{ label: 'bbcc' }, { label: 'ccbb' }, { label: 'aabb' }]);
    });
  });

  describe('stopEvent', () => {
    it('should handle standard event with all methods', () => {
      const mockEvent: MentionEvent = {
        wasClick: false,
        preventDefault: jasmine.createSpy('preventDefault'),
        stopPropagation: jasmine.createSpy('stopPropagation'),
        stopImmediatePropagation: jasmine.createSpy('stopImmediatePropagation'),
      };

      directive.stopEvent(mockEvent);

      expect(mockEvent.preventDefault).toHaveBeenCalled();
      expect(mockEvent.stopPropagation).toHaveBeenCalled();
      expect(mockEvent.stopImmediatePropagation).toHaveBeenCalled();
    });

    it('should handle event with missing preventDefault method', () => {
      const mockEvent: MentionEvent = {
        wasClick: false,
        stopPropagation: jasmine.createSpy('stopPropagation'),
        stopImmediatePropagation: jasmine.createSpy('stopImmediatePropagation'),
      };

      // Should not throw error
      expect(() => directive.stopEvent(mockEvent)).not.toThrow();
      expect(mockEvent.stopPropagation).toHaveBeenCalled();
      expect(mockEvent.stopImmediatePropagation).toHaveBeenCalled();
    });

    it('should handle event with missing stopPropagation method', () => {
      const mockEvent: MentionEvent = {
        wasClick: false,
        preventDefault: jasmine.createSpy('preventDefault'),
        stopImmediatePropagation: jasmine.createSpy('stopImmediatePropagation'),
      };

      expect(() => directive.stopEvent(mockEvent)).not.toThrow();
      expect(mockEvent.preventDefault).toHaveBeenCalled();
      expect(mockEvent.stopImmediatePropagation).toHaveBeenCalled();
    });

    it('should handle event with missing stopImmediatePropagation method', () => {
      const mockEvent: MentionEvent = {
        wasClick: false,
        preventDefault: jasmine.createSpy('preventDefault'),
        stopPropagation: jasmine.createSpy('stopPropagation'),
      };

      expect(() => directive.stopEvent(mockEvent)).not.toThrow();
      expect(mockEvent.preventDefault).toHaveBeenCalled();
      expect(mockEvent.stopPropagation).toHaveBeenCalled();
    });

    it('should handle event with all methods missing', () => {
      const mockEvent: MentionEvent = {
        wasClick: false,
      };

      // Should not throw error
      expect(() => directive.stopEvent(mockEvent)).not.toThrow();
    });

    it('should handle event with non-function preventDefault property', () => {
      const mockEvent: MentionEvent = {
        wasClick: false,
        preventDefault: 'not-a-function' as any, // intentionally invalid for test
        stopPropagation: jasmine.createSpy('stopPropagation'),
        stopImmediatePropagation: jasmine.createSpy('stopImmediatePropagation'),
      };

      expect(() => directive.stopEvent(mockEvent)).not.toThrow();
      expect(mockEvent.stopPropagation).toHaveBeenCalled();
      expect(mockEvent.stopImmediatePropagation).toHaveBeenCalled();
    });

    it('should not stop event when wasClick is true', () => {
      const mockEvent: MentionEvent = {
        wasClick: true,
        preventDefault: jasmine.createSpy('preventDefault'),
        stopPropagation: jasmine.createSpy('stopPropagation'),
        stopImmediatePropagation: jasmine.createSpy('stopImmediatePropagation'),
      };

      directive.stopEvent(mockEvent);

      expect(mockEvent.preventDefault).not.toHaveBeenCalled();
      expect(mockEvent.stopPropagation).not.toHaveBeenCalled();
      expect(mockEvent.stopImmediatePropagation).not.toHaveBeenCalled();
    });

    it('should handle null event gracefully', () => {
      expect(() => directive.stopEvent(null)).not.toThrow();
    });

    it('should handle undefined event gracefully', () => {
      expect(() => directive.stopEvent(undefined as any)).not.toThrow();
    });
  });

  describe('keyboard selection while typing', () => {
    let input: HTMLInputElement;

    // keydown fires before the browser inserts the character, so each step
    // hands the directive the field as it is when the key goes down
    const pressKey = (key: string, keyCode: number): void => {
      directive.keyHandler({ key, keyCode } as MentionEvent, input);
      if (key.length === 1) {
        input.value += key;
        input.setSelectionRange(input.value.length, input.value.length);
      }
    };

    const setLabels = (labels: string[]): void => {
      directive.mention = labels.map((label) => ({ label }));
      directive.mentionConfig = { triggerChar: '#', labelKey: 'label' };
      directive.updateConfig();
    };

    beforeEach(() => {
      input = fixture.nativeElement.querySelector('input');
      input.focus();
    });

    it('should insert the first match when the highlighted one is filtered out', () => {
      setLabels(['errands', 'email']);
      pressKey('#', 51);
      pressKey('e', 69);
      pressKey('ArrowDown', 40);
      pressKey('r', 82);
      pressKey('Enter', 13);

      expect(input.value).toBe('#errands ');
    });

    it('should keep the highlighted item while the matches stay the same', () => {
      setLabels(['email', 'emails']);
      pressKey('#', 51);
      pressKey('e', 69);
      pressKey('ArrowDown', 40);
      pressKey('m', 77);
      pressKey('Enter', 13);

      expect(input.value).toBe('#emails ');
    });

    // items are handed over again as new objects when tags, projects or the
    // short-syntax settings change while the list is open
    it('should keep the highlighted item when the items are handed over again', () => {
      setLabels(['errands', 'email']);
      pressKey('#', 51);
      pressKey('e', 69);
      pressKey('ArrowDown', 40);
      setLabels(['errands', 'email']);
      pressKey('Enter', 13);

      expect(input.value).toBe('#errands ');
    });
  });
});
