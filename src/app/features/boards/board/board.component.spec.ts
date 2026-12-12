import { NO_ERRORS_SCHEMA, signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { BoardComponent } from './board.component';
import { BoardPanelComponent } from '../board-panel/board-panel.component';
import { BoardCfg } from '../boards.model';
import { DEFAULT_BOARDS, DEFAULT_PANEL_CFG } from '../boards.const';
import { BoardsService } from '../boards.service';
import { ViewCriteriaContextService } from '../view-criteria-context.service';
import { addTag } from '../../tag/store/tag.actions';
import { IMPORTANT_TAG, URGENT_TAG } from '../../tag/tag.const';
import { Tag } from '../../tag/tag.model';
import { LayoutService } from '../../../core-ui/layout/layout.service';

describe('BoardComponent', () => {
  let fixture: ComponentFixture<BoardComponent>;
  let dispatch: jasmine.Spy;
  let tagIds: WritableSignal<ReadonlySet<string>>;
  let isXs: WritableSignal<boolean>;

  // One `addTag` per tag; nothing else is dispatched.
  const addedTags = (): Tag[] =>
    dispatch.calls.allArgs().map(([action]) => {
      expect(action.type).toBe(addTag.type);
      return action.tag;
    });

  const eisenhower = DEFAULT_BOARDS.find((board) => board.id === 'EISENHOWER_MATRIX')!;

  const render = async (board: BoardCfg, existing: string[]): Promise<HTMLElement> => {
    dispatch = jasmine.createSpy('dispatch');
    tagIds = signal(new Set(existing));
    isXs = signal(false);
    await TestBed.configureTestingModule({
      imports: [BoardComponent],
      providers: [
        provideTranslateService(),
        provideNoopAnimations(),
        { provide: Store, useValue: { dispatch } },
        { provide: BoardsService, useValue: { editBoard: jasmine.createSpy() } },
        { provide: ViewCriteriaContextService, useValue: { tagIdSet: tagIds } },
        { provide: LayoutService, useValue: { isXs: () => isXs() } },
      ],
    })
      // The columns are covered by the board panel's specs.
      .overrideComponent(BoardComponent, {
        remove: { imports: [BoardPanelComponent] },
        add: { schemas: [NO_ERRORS_SCHEMA] },
      })
      .compileComponents();
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', {
      F: { BOARDS: { V: { MISSING_TAGS_MSG: 'Missing tags: {{tags}}' } } },
    });
    translate.use('en');

    fixture = TestBed.createComponent(BoardComponent);
    fixture.componentRef.setInput('boardCfg', board);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  it('shows the columns together with a callout naming the missing tags', async () => {
    const el = await render(eisenhower, []);

    expect(el.querySelectorAll('board-panel').length).toBe(4);
    expect(el.style.getPropertyValue('--cols')).toBe('2');
    const callout = el.querySelector('.callout')!;
    expect(callout.textContent).toContain('Missing tags: important, urgent');
    // Above the columns.
    expect(el.firstElementChild).toBe(callout);
  });

  it('creates each missing tag with its fixed id, and drops the callout once they exist', async () => {
    const el = await render(eisenhower, []);

    el.querySelector<HTMLButtonElement>('.callout button')!.click();
    expect(addedTags().map((tag) => [tag.id, tag.title])).toEqual([
      [IMPORTANT_TAG.id, IMPORTANT_TAG.title],
      [URGENT_TAG.id, URGENT_TAG.title],
    ]);

    // The store reports them (here, or synced from another device).
    tagIds.set(new Set([IMPORTANT_TAG.id, URGENT_TAG.id]));
    fixture.detectChanges();
    // It collapses on its way out (a no-op animation here).
    await fixture.whenStable();
    expect(el.querySelector('.callout')).toBeNull();
    expect(el.querySelectorAll('board-panel').length).toBe(4);
  });

  it('names an unknown tag by its id and creates it with the fallback title', async () => {
    const el = await render(
      {
        id: 'b',
        title: 'B',
        cols: 1,
        panels: [{ ...DEFAULT_PANEL_CFG, id: 'p', includedTagIds: ['gone'] }],
      },
      [],
    );

    expect(el.querySelector('.callout')!.textContent).toContain('Missing tags: gone');
    el.querySelector<HTMLButtonElement>('.callout button')!.click();
    expect(addedTags().map((tag) => [tag.id, tag.title])).toEqual([
      ['gone', 'some-tag-gone'],
    ]);
  });

  it('has no callout when every tag exists', async () => {
    const el = await render(eisenhower, [IMPORTANT_TAG.id, URGENT_TAG.id]);

    expect(el.querySelector('.callout')).toBeNull();
    expect(el.querySelectorAll('board-panel').length).toBe(4);
  });

  // Cards side by side, rows when stacked.
  it('shows rows on phones, keeping the stored columns', async () => {
    const el = await render(eisenhower, [IMPORTANT_TAG.id, URGENT_TAG.id]);
    expect(fixture.componentInstance.isListLayout()).toBeFalse();
    expect(el.classList).not.toContain('isListLayout');

    isXs.set(true);
    fixture.detectChanges();
    expect(fixture.componentInstance.isListLayout()).toBeTrue();
    expect(fixture.componentInstance.isSectioned()).toBeTrue();
    expect(el.classList).toContain('isListLayout');
    // Still the board's columns: not the list width of a one-column view.
    expect(el.classList).not.toContain('isSingleColumn');
  });

  describe('hidden columns', () => {
    const tags = [IMPORTANT_TAG.id, URGENT_TAG.id];
    const hide = (board: BoardCfg, ...ids: number[]): BoardCfg => ({
      ...board,
      panels: board.panels.map((panel, i) =>
        ids.includes(i) ? { ...panel, isHidden: true } : panel,
      ),
    });
    const row: BoardCfg = {
      id: 'b',
      title: 'B',
      cols: 3,
      panels: ['a', 'b', 'c'].map((id) => ({ ...DEFAULT_PANEL_CFG, id })),
    };

    it("doesn't draw a hidden column", async () => {
      const el = await render(hide(eisenhower, 1), tags);

      expect(el.querySelectorAll('board-panel').length).toBe(3);
      expect(el.style.getPropertyValue('--cols')).toBe('2');
    });

    it('leaves no gap in a one-row board', async () => {
      const el = await render(hide(row, 1), []);

      expect(el.querySelectorAll('board-panel').length).toBe(2);
      expect(el.style.getPropertyValue('--cols')).toBe('2');
    });

    it('draws every column if all are hidden', async () => {
      const el = await render(hide(row, 0, 1, 2), []);

      expect(el.querySelectorAll('board-panel').length).toBe(3);
      expect(el.style.getPropertyValue('--cols')).toBe('3');
      expect(el.querySelector('.empty-board-msg')).toBeNull();
    });

    it("doesn't warn about the missing tags of a hidden column", async () => {
      const el = await render(
        {
          ...row,
          panels: [
            { ...DEFAULT_PANEL_CFG, id: 'a' },
            { ...DEFAULT_PANEL_CFG, id: 'b', includedTagIds: ['gone'], isHidden: true },
          ],
        },
        [],
      );

      expect(el.querySelector('.callout')).toBeNull();
    });
  });
});
