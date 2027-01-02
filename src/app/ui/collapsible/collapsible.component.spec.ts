import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { MatIconModule } from '@angular/material/icon';
import { CollapsibleComponent } from './collapsible.component';

@Component({
  standalone: true,
  template: `
    <collapsible
      [title]="'Group One'"
      [isGroup]="true"
    >
      <button
        actions
        class="header-action"
      ></button>
    </collapsible>
    <collapsible
      [title]="'Group Two'"
      [count]="0"
      [isGroup]="true"
    ></collapsible>
    <collapsible
      [title]="'Non-Group'"
      [isGroup]="false"
    ></collapsible>
    <collapsible
      class="header-actions-on-hover"
      [title]="'Hover Actions'"
    >
      <button
        actions
        mat-icon-button
        class="hover-action-btn"
      ></button>
    </collapsible>
    <collapsible
      class="card-section"
      [title]="'Card Section'"
      [isExpanded]="true"
    >
      <div class="card-body">Body</div>
    </collapsible>
  `,
  imports: [CollapsibleComponent],
})
class TestHostComponent {}

describe('CollapsibleComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let headerElements: HTMLElement[];
  let collapsibleInstances: CollapsibleComponent[];

  beforeEach(async () => {
    CollapsibleComponent['_groupCollapsibles'].clear();
    await TestBed.configureTestingModule({
      imports: [TestHostComponent, MatIconModule, NoopAnimationsModule],
    }).compileComponents();

    fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();

    headerElements = Array.from(
      fixture.nativeElement.querySelectorAll('.collapsible-header'),
    );
    collapsibleInstances = fixture.debugElement
      .queryAll(By.directive(CollapsibleComponent))
      .map((de) => de.componentInstance as CollapsibleComponent);
  });

  afterEach(() => {
    fixture.destroy();
  });

  it('should toggle the current group with ArrowLeft and ArrowRight', () => {
    const header = headerElements[0];

    expect(collapsibleInstances[0].isExpanded).toBe(false);

    header.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();

    expect(collapsibleInstances[0].isExpanded).toBe(true);

    header.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
    );
    fixture.detectChanges();

    expect(collapsibleInstances[0].isExpanded).toBe(false);
  });

  it('should expand and collapse all groups with Shift+ArrowRight / Shift+ArrowLeft', () => {
    const header = headerElements[0];
    const groupCollapsibles = collapsibleInstances.slice(0, 2);

    header.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        shiftKey: true,
        bubbles: true,
      }),
    );
    fixture.detectChanges();

    expect(groupCollapsibles.every((c) => c.isExpanded)).toBe(true);

    header.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        shiftKey: true,
        bubbles: true,
      }),
    );
    fixture.detectChanges();

    expect(groupCollapsibles.every((c) => c.isExpanded)).toBe(false);
  });

  it('should toggle the group with Enter and Space', () => {
    const header = headerElements[0];
    const collapsible = collapsibleInstances[0];

    expect(collapsible.isExpanded).toBe(false);

    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();

    expect(collapsible.isExpanded).toBe(true);

    header.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    fixture.detectChanges();

    expect(collapsible.isExpanded).toBe(false);
  });

  it('should leave keys from a header action to that action', () => {
    const actionBtn: HTMLElement = fixture.nativeElement.querySelector('.header-action');
    const collapsible = collapsibleInstances[0];
    const ev = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });

    actionBtn.dispatchEvent(ev);
    fixture.detectChanges();

    expect(collapsible.isExpanded).toBe(false);
    expect(ev.defaultPrevented).toBe(false);
  });

  it('toggles on a header click, but not on one a header action handled', () => {
    const collapsible = collapsibleInstances[0];
    headerElements[0].click();
    expect(collapsible.isExpanded).toBe(true);

    const actionBtn: HTMLElement = fixture.nativeElement.querySelector('.header-action');
    const handled = (ev: Event): void => ev.preventDefault();
    actionBtn.addEventListener('click', handled);
    let isSeenByDocument = false;
    const onDocumentClick = (): void => {
      isSeenByDocument = true;
    };
    document.addEventListener('click', onDocumentClick);
    try {
      // TestBed attaches the fixture to the document.
      expect(actionBtn.isConnected).toBe(true);
      actionBtn.click();
    } finally {
      document.removeEventListener('click', onDocumentClick);
      actionBtn.removeEventListener('click', handled);
    }
    expect(collapsible.isExpanded).toBe(true);
    expect(isSeenByDocument).toBe(true);

    actionBtn.click();
    expect(collapsible.isExpanded).toBe(false);
  });

  it('shows a count after the title only when given, zero included', () => {
    const counts = fixture.debugElement
      .queryAll(By.css('.collapsible-count'))
      .map((el) => (el.nativeElement as HTMLElement).textContent?.trim());
    expect(counts).toEqual(['0']);
  });

  it('makes every header a keyboard button, groups or not', () => {
    headerElements.slice(0, 3).forEach((header) => {
      expect(header.getAttribute('tabindex')).toBe('0');
      expect(header.getAttribute('role')).toBe('button');
      expect(header.getAttribute('aria-expanded')).toBe('false');
    });
    expect(headerElements[4].getAttribute('aria-expanded')).toBe('true');
  });

  it('hides projected mat-icon-button actions until hovered or focused, unless touch-only', () => {
    const hoverActionBtn: HTMLElement =
      fixture.nativeElement.querySelector('.hover-action-btn');

    expect(getComputedStyle(hoverActionBtn).opacity).toBe('0');

    document.body.classList.add('isTouchOnly');
    try {
      expect(getComputedStyle(hoverActionBtn).opacity).toBe('1');
    } finally {
      document.body.classList.remove('isTouchOnly');
    }
  });

  it('applies card-section header weight and projected body inline padding', () => {
    const cardHost: HTMLElement = fixture.nativeElement.querySelector(
      'collapsible.card-section',
    );
    const cardHeader: HTMLElement = cardHost.querySelector('.collapsible-header')!;
    const cardBody: HTMLElement = cardHost.querySelector('.card-body')!;

    expect(getComputedStyle(cardHeader).fontWeight).toBe('600');
    expect(getComputedStyle(cardHeader).paddingLeft).toBe('16px');
    expect(getComputedStyle(cardBody).paddingLeft).toBe('16px');

    cardHost.classList.remove('card-section');
    try {
      expect(getComputedStyle(cardHeader).fontWeight).toBe('400');
      expect(getComputedStyle(cardHeader).paddingLeft).toBe('0px');
      expect(getComputedStyle(cardBody).paddingLeft).toBe('0px');
    } finally {
      cardHost.classList.add('card-section');
    }
  });

  it('should toggle a non-group collapsible with Enter and Space', () => {
    const header = headerElements[2];
    const collapsible = collapsibleInstances[2];

    header.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();
    expect(collapsible.isExpanded).toBe(true);
    expect(header.getAttribute('aria-expanded')).toBe('true');

    header.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    fixture.detectChanges();
    expect(collapsible.isExpanded).toBe(false);
  });

  it('should not toggle a non-group collapsible with Arrow keys', () => {
    const nonGroupHeader = headerElements[2];
    const nonGroupCollapsible = collapsibleInstances[2];

    expect(nonGroupCollapsible.isExpanded).toBe(false);

    nonGroupHeader.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    );
    fixture.detectChanges();

    expect(nonGroupCollapsible.isExpanded).toBe(false);
  });

  it('should not affect group collapsibles when Shift+Arrow on a non-group', () => {
    const nonGroupHeader = headerElements[2];
    const groupCollapsibles = collapsibleInstances.slice(0, 2);

    // First expand all groups
    headerElements[0].dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        shiftKey: true,
        bubbles: true,
      }),
    );
    fixture.detectChanges();

    expect(groupCollapsibles.every((c) => c.isExpanded)).toBe(true);

    // Now Shift+Arrow on non-group should not affect groups
    nonGroupHeader.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        shiftKey: true,
        bubbles: true,
      }),
    );
    fixture.detectChanges();

    expect(groupCollapsibles.every((c) => c.isExpanded)).toBe(true);
  });
});

let nrOfCostlyContentCreated = 0;

@Component({ selector: 'costly-content', template: '' })
class CostlyContentComponent {
  constructor() {
    nrOfCostlyContentCreated++;
  }
}

@Component({
  template: `
    <collapsible
      #panel
      title="Lazy"
      [isExpanded]="isExpanded()"
    >
      @if (panel.wasExpanded()) {
        <costly-content />
      }
    </collapsible>
  `,
  imports: [CollapsibleComponent, CostlyContentComponent],
})
class LazyContentHostComponent {
  readonly isExpanded = signal(false);
}

describe('CollapsibleComponent wasExpanded', () => {
  let fixture: ComponentFixture<LazyContentHostComponent>;

  const isContentShown = (): boolean =>
    !!fixture.nativeElement.querySelector('costly-content');

  beforeEach(() => {
    nrOfCostlyContentCreated = 0;
    TestBed.configureTestingModule({
      imports: [LazyContentHostComponent, NoopAnimationsModule],
    });
    fixture = TestBed.createComponent(LazyContentHostComponent);
  });

  it('creates gated content on the first expand and keeps it', () => {
    fixture.detectChanges();
    expect(nrOfCostlyContentCreated).toBe(0);

    const header = fixture.nativeElement.querySelector('.collapsible-header');
    for (const isExpanded of [true, false, true]) {
      header.click();
      fixture.detectChanges();
      expect(header.getAttribute('aria-expanded')).toBe(`${isExpanded}`);
      expect(nrOfCostlyContentCreated).toBe(1);
    }
    expect(isContentShown()).toBe(true);
  });

  it('creates gated content when the parent expands the panel', () => {
    fixture.detectChanges();

    fixture.componentInstance.isExpanded.set(true);
    fixture.detectChanges();

    expect(isContentShown()).toBe(true);
    expect(nrOfCostlyContentCreated).toBe(1);
  });

  it('creates gated content right away when the panel starts expanded', () => {
    fixture.componentInstance.isExpanded.set(true);
    fixture.detectChanges();

    expect(isContentShown()).toBe(true);
    expect(nrOfCostlyContentCreated).toBe(1);
  });
});
