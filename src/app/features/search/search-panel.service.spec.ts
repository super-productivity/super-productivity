import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Subject } from 'rxjs';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { selectIsOverlayShown } from '../focus-mode/store/focus-mode.selectors';
import { SearchPanelResult, SearchPanelService } from './search-panel.service';

describe('SearchPanelService', () => {
  let service: SearchPanelService;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let store: MockStore;
  let afterClosed$: Subject<SearchPanelResult>;
  let button: HTMLButtonElement;

  beforeEach(() => {
    afterClosed$ = new Subject();
    matDialog = jasmine.createSpyObj('MatDialog', ['open']);
    matDialog.open.and.returnValue({
      afterClosed: () => afterClosed$,
    } as unknown as ReturnType<MatDialog['open']>);

    TestBed.configureTestingModule({
      providers: [
        SearchPanelService,
        provideMockStore({
          selectors: [{ selector: selectIsOverlayShown, value: false }],
        }),
        { provide: MatDialog, useValue: matDialog },
        { provide: LayoutService, useValue: { isXs: signal(false) } },
      ],
    });
    service = TestBed.inject(SearchPanelService);
    store = TestBed.inject(MockStore);

    button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
  });

  afterEach(() => button.remove());

  // Real async: the panel component is loaded with a dynamic import.
  it('opens one panel, also when asked again while it loads or is open', async () => {
    await Promise.all([service.open(), service.open()]);
    await service.open();

    expect(matDialog.open).toHaveBeenCalledTimes(1);
  });

  it('opens again once the panel has closed', async () => {
    await service.open();
    afterClosed$.next(false);
    afterClosed$ = new Subject();
    await service.open();

    expect(matDialog.open).toHaveBeenCalledTimes(2);
  });

  it('does not open over the focus mode overlay', async () => {
    store.overrideSelector(selectIsOverlayShown, true);
    store.refreshState();

    await service.open();

    expect(matDialog.open).not.toHaveBeenCalled();
  });

  it('gives focus back when closed without a pick', async () => {
    await service.open();
    button.blur();

    afterClosed$.next(false);

    expect(document.activeElement).toBe(button);
  });

  it('leaves focus to the revealed task after a pick', async () => {
    await service.open();
    button.blur();

    afterClosed$.next(true);

    expect(document.activeElement).not.toBe(button);
  });
});
