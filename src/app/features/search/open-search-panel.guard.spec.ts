import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot,
  UrlTree,
} from '@angular/router';
import { firstValueFrom, Observable, of } from 'rxjs';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { GlobalConfigService } from '../config/global-config.service';
import { openSearchPanelGuard } from './open-search-panel.guard';
import { SearchPanelService } from './search-panel.service';

describe('openSearchPanelGuard', () => {
  let searchPanelService: jasmine.SpyObj<SearchPanelService>;
  let router: { navigated: boolean; parseUrl: jasmine.Spy };
  const startPage = {} as UrlTree;

  beforeEach(() => {
    searchPanelService = jasmine.createSpyObj('SearchPanelService', ['open']);
    searchPanelService.open.and.resolveTo();
    router = {
      navigated: true,
      parseUrl: jasmine.createSpy('parseUrl').and.returnValue(startPage),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: SearchPanelService, useValue: searchPanelService },
        { provide: Router, useValue: router },
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: of(true) },
        },
        {
          provide: GlobalConfigService,
          useValue: { appFeatures$: of({ isSearchEnabled: true }) },
        },
      ],
    });
  });

  const run = (): Promise<boolean | UrlTree> =>
    firstValueFrom(
      TestBed.runInInjectionContext(
        () =>
          openSearchPanelGuard(
            {} as ActivatedRouteSnapshot,
            {} as RouterStateSnapshot,
          ) as Observable<boolean | UrlTree>,
      ),
    );

  it('opens the panel over the current view and cancels the navigation', async () => {
    expect(await run()).toBeFalse();
    expect(searchPanelService.open).toHaveBeenCalledTimes(1);
  });

  it('goes to the start page on a fresh load, with the panel over it', async () => {
    router.navigated = false;

    expect(await run()).toBe(startPage);
    expect(router.parseUrl).toHaveBeenCalledWith('/');
    expect(searchPanelService.open).toHaveBeenCalledTimes(1);
  });

  it('opens nothing when search is turned off', async () => {
    TestBed.overrideProvider(GlobalConfigService, {
      useValue: { appFeatures$: of({ isSearchEnabled: false }) },
    });

    expect(await run()).toBeFalse();
    expect(searchPanelService.open).not.toHaveBeenCalled();
  });
});
