import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { selectSyncConfig } from '../config/store/global-config.reducer';
import { SyncProviderId } from '../../op-log/sync-exports';
import {
  AdvertisedPlainspace,
  fetchAdvertisedPlainspaceUrl,
  toPublicHttpsOrigin,
} from '../../imex/sync/super-sync-connect/super-sync-connect.api';
import { SuperSyncConnectService } from '../../imex/sync/super-sync-connect/super-sync-connect.service';
import { DEFAULT_PLAINSPACE_CFG } from '../issue/providers/plainspace/plainspace-cfg-form.const';
import { LS } from '../../core/persistence/storage-keys.const';

// The user is waiting on a click; an unresponsive sync server must not hold
// up signing in to plainspace.org.
const LOOKUP_TIMEOUT_MS = 5000;

interface RememberedHost {
  baseUrl: string;
  host: string;
}

/**
 * Picks the Plainspace server a new sign-in goes to: the one a self-hosted
 * SuperSync server runs next to it (it advertises it), else plainspace.org.
 * Only the SuperSync server the user already syncs with is asked. While that
 * server is unreachable, the address it last advertised to this device is
 * used, so a short outage doesn't send a repeat sign-in to plainspace.org.
 * A device that never got an answer still falls back to plainspace.org.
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
    const answer = await lookUpWithTimeout(baseUrl);
    if (answer.kind === 'advertised') {
      const remembered: RememberedHost = { baseUrl, host: answer.url };
      localStorage.setItem(LS.PLAINSPACE_ADVERTISED_HOST, JSON.stringify(remembered));
      return answer.url;
    }
    if (answer.kind === 'none') {
      localStorage.removeItem(LS.PLAINSPACE_ADVERTISED_HOST);
      return fallback;
    }
    return readRememberedHost(baseUrl) ?? fallback;
  }
}

const lookUpWithTimeout = async (baseUrl: string): Promise<AdvertisedPlainspace> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<AdvertisedPlainspace>((resolve) => {
    timer = setTimeout(() => resolve({ kind: 'unreachable' }), LOOKUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([fetchAdvertisedPlainspaceUrl(baseUrl), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

// Only trust an address remembered for the server the user syncs with now.
const readRememberedHost = (baseUrl: string): string | null => {
  const raw = localStorage.getItem(LS.PLAINSPACE_ADVERTISED_HOST);
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<RememberedHost> | null;
    // Re-checked because localStorage is writable by anything on this origin.
    return parsed?.baseUrl === baseUrl ? toPublicHttpsOrigin(parsed.host) : null;
  } catch {
    // Corrupt entry: treat as nothing remembered; the next answer rewrites it.
    return null;
  }
};
