import { inject, Injectable } from '@angular/core';
import { SyncProviderId } from './provider.const';
import { OperationSyncCapable, SyncProviderBase } from './provider.interface';
import { SyncProviderManager } from './provider-manager.service';
import { isOperationSyncCapable } from '../sync/operation-sync.util';

@Injectable({ providedIn: 'root' })
export class WrappedProviderService {
  private _providerManager = inject(SyncProviderManager);

  /** With an epoch, every call throws once the account or the provider is another one. */
  async getOperationSyncCapable(
    provider: SyncProviderBase<SyncProviderId> | null,
    opts?: { fenceEpoch?: number },
  ): Promise<OperationSyncCapable | null> {
    if (!provider) return null;
    if (!isOperationSyncCapable(provider))
      throw new Error('Files are not supported with field sync yet');
    const epoch = opts?.fenceEpoch;
    if (epoch === undefined) return provider;
    return new Proxy(provider as OperationSyncCapable, {
      get: (target, prop) => {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]): unknown => {
          this._providerManager.assertSyncEpochUnchanged(epoch, String(prop));
          return value.apply(target, args);
        };
      },
    });
  }
}
