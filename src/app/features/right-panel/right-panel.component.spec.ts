import {
  EnvironmentInjector,
  runInInjectionContext,
  signal,
  WritableSignal,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { DomSanitizer } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { InputModalityDetector } from '@angular/cdk/a11y';
import { Store } from '@ngrx/store';
import { EMPTY, of } from 'rxjs';
import { RightPanelComponent } from './right-panel.component';
import { LanguageService } from '../../core/language/language.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { TaskService } from '../tasks/task.service';
import { BottomPanelStateService } from '../../core-ui/bottom-panel-state.service';
import { PanelContentService } from '../panels/panel-content.service';
import { INITIAL_LAYOUT_STATE } from '../../core-ui/layout/store/layout.reducer';
import { LS } from '../../core/persistence/storage-keys.const';

describe('RightPanelComponent resize drag', () => {
  let component: RightPanelComponent;
  let isRtl: WritableSignal<boolean>;

  const pointerEvent = (type: string, props: Partial<PointerEvent> = {}): PointerEvent =>
    new PointerEvent(type, {
      pointerId: 1,
      pointerType: 'mouse',
      bubbles: true,
      cancelable: true,
      ...props,
    });

  beforeEach(() => {
    isRtl = signal(false);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: LayoutService,
          useValue: {
            isXs: signal(false),
            isPanelResizing: signal(false),
            hideNotes: () => {},
            hideAddTaskPanel: () => {},
            hideScheduleDayPanel: () => {},
          },
        },
        {
          provide: DomSanitizer,
          useValue: { bypassSecurityTrustStyle: (style: string) => style },
        },
        { provide: LanguageService, useValue: { isLangRTL: isRtl } },
        { provide: Router, useValue: { url: '/active', events: EMPTY } },
        {
          provide: TaskService,
          useValue: {
            selectedTask$: of(null),
            taskDetailPanelTargetPanel$: of(null),
            selectedTaskId: signal(null),
            setSelectedId: () => {},
          },
        },
        {
          provide: Store,
          useValue: {
            select: () => of(INITIAL_LAYOUT_STATE),
            dispatch: () => {},
          },
        },
        {
          provide: BottomPanelStateService,
          useValue: { isOpen: signal(false) },
        },
        { provide: PanelContentService, useValue: { getCanOpen: () => false } },
        { provide: MatBottomSheet, useValue: { open: () => ({}) } },
        {
          provide: InputModalityDetector,
          useValue: { mostRecentModality: 'mouse' },
        },
      ],
    });

    runInInjectionContext(TestBed.inject(EnvironmentInjector), () => {
      component = new RightPanelComponent();
    });
  });

  afterEach(() => {
    component.ngOnDestroy();
    localStorage.removeItem(LS.RIGHT_PANEL_WIDTH);
  });

  it('grows when dragged away from the content edge in LTR', () => {
    // Panel sits on the right: dragging left grows it.
    component.onResizePointerDown(pointerEvent('pointerdown', { clientX: 500 }));
    document.dispatchEvent(pointerEvent('pointermove', { clientX: 480 }));

    expect(component.currentWidth()).toBe(340);
  });

  it('grows when dragged away from the content edge in RTL', () => {
    isRtl.set(true);
    // Panel sits on the left: dragging right grows it.
    component.onResizePointerDown(pointerEvent('pointerdown', { clientX: 500 }));
    document.dispatchEvent(pointerEvent('pointermove', { clientX: 520 }));

    expect(component.currentWidth()).toBe(340);
  });

  it('shrinks when dragged toward the content edge in LTR', () => {
    component.onResizePointerDown(pointerEvent('pointerdown', { clientX: 500 }));
    document.dispatchEvent(pointerEvent('pointermove', { clientX: 520 }));

    expect(component.currentWidth()).toBe(300);
  });

  it('shrinks when dragged toward the content edge in RTL', () => {
    isRtl.set(true);
    component.onResizePointerDown(pointerEvent('pointerdown', { clientX: 500 }));
    document.dispatchEvent(pointerEvent('pointermove', { clientX: 480 }));

    expect(component.currentWidth()).toBe(300);
  });

  it('closes when collapsed past the threshold in RTL', () => {
    isRtl.set(true);
    const closeSpy = spyOn(component, 'close');
    component.onResizePointerDown(pointerEvent('pointerdown', { clientX: 500 }));
    // Dragging left toward the content edge shrinks the RTL panel.
    document.dispatchEvent(pointerEvent('pointermove', { clientX: 370 }));

    expect(closeSpy).toHaveBeenCalled();
  });
});
