import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { selectSyncConfig } from '../config/store/global-config.reducer';
import { SyncProviderId } from '../../op-log/sync-exports';
import { fetchAdvertisedPlainspaceUrl } from '../../imex/sync/super-sync-connect/super-sync-connect.api';
import { SuperSyncConnectService } from '../../imex/sync/super-sync-connect/super-sync-connect.service';
import { DEFAULT_PLAINSPACE_CFG } from '../issue/providers/plainspace/plainspace-cfg-form.const';

// The user is waiting on a click; an unresponsive sync server must not hold
// up signing in to plainspace.org.
const LOOKUP_TIMEOUT_MS = 5000;

/**
 * Picks the Plainspace server a new sign-in goes to: the one a self-hosted
 * SuperSync server runs next to it (it advertises it), else plainspace.org.
 * Only the SuperSync server the user already syncs with is asked.
 */
@Injectable({ providedIn: 'root' })
export class PlainspaceDefaultHostService {
  private _store = inject(Store);
  private _superSyncConnect = inject(SuperSyncConnectService);

  async getDefaultHost(): Promise<string> {
    const fallback = DEFAULT_PLAINSPACE_CFG.host as string;
    const sync = await firstValueFrom(this._store.select(selectSyncConfig));
    if (!sync?.isEnabled || sync.syncProvider !== SyncProviderId.SuperSync) {
      return fallback;
    }
    // The address lives in the provider's private config; the global config
    // only ever holds the default.
    const baseUrl = (await this._superSyncConnect.savedBaseUrl()).replace(/\/+$/, '');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), LOOKUP_TIMEOUT_MS);
    });
    try {
      const advertised = await Promise.race([
        fetchAdvertisedPlainspaceUrl(baseUrl),
        timeout,
      ]);
      return advertised ?? fallback;
    } finally {
      clearTimeout(timer);
    }
  }
}
