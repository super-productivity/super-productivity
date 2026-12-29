import { inject, Injectable } from '@angular/core';
import type { SuperSyncPrivateCfg } from '@sp/sync-providers/super-sync';
import { FieldSyncService } from '../../field-sync/field-sync.service';
import type { FieldSyncProvider } from '../../field-sync/field-sync-transport';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';

/** Encrypts everything with another password and replaces what is on the server. */
@Injectable({ providedIn: 'root' })
export class SnapshotUploadService {
  private readonly _manager = inject(SyncProviderManager);
  private readonly _sync = inject(FieldSyncService);

  async replaceWithNewPassword(encryptKey: string | undefined): Promise<void> {
    if (!encryptKey) throw new Error('Field sync sends nothing without encryption');
    const provider = this._manager.getActiveProvider();
    if (provider?.id !== SyncProviderId.SuperSync)
      throw new Error('This is only possible with SuperSync');
    const existingCfg = (await provider.privateCfg.load()) as SuperSyncPrivateCfg | null;
    // First the server, then the note here: if the app is closed in between, it asks for
    // the password. The other way round it would take its own rows for somebody else's.
    await this._sync.replaceRemote(provider as unknown as FieldSyncProvider, encryptKey);
    await this._manager.setProviderConfig(SyncProviderId.SuperSync, {
      ...existingCfg,
      encryptKey,
      isEncryptionEnabled: true,
    } as SuperSyncPrivateCfg);
  }
}
