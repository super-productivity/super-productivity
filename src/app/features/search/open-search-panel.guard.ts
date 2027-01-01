import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { concatMap, map, take } from 'rxjs/operators';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { GlobalConfigService } from '../config/global-config.service';
import { SearchPanelService } from './search-panel.service';

/**
 * `/search` opens the search panel over the current view instead of a page,
 * so the side nav, the bottom nav and old bookmarks keep working. The
 * navigation itself is cancelled; on a fresh load it goes to the start page,
 * with the panel over it.
 */
export const openSearchPanelGuard: CanActivateFn = () => {
  const router = inject(Router);
  const searchPanelService = inject(SearchPanelService);
  const configService = inject(GlobalConfigService);
  return inject(DataInitStateService).isAllDataLoadedInitially$.pipe(
    concatMap(() => configService.appFeatures$),
    take(1),
    map((features) => {
      if (features.isSearchEnabled) {
        void searchPanelService.open();
      }
      return router.navigated ? false : router.parseUrl('/');
    }),
  );
};
