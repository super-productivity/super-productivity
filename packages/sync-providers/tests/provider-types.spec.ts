import { describe, expect, it, vi } from 'vitest';
import { type SyncProviderBase } from '../src/provider-types';
import type { SyncCredentialStorePort } from '../src/credential-store';
import { createMockCredentialStore } from './helpers/credential-store';

type ProviderId = 'file' | 'ops';
interface ProviderPrivateCfg {
  token?: string;
}

const createCredentialStore = (): SyncCredentialStorePort<
  ProviderId,
  ProviderPrivateCfg
> => {
  const store = createMockCredentialStore<ProviderId, ProviderPrivateCfg>();
  (store.load as ReturnType<typeof vi.fn>).mockResolvedValue({ token: 'test-token' });
  (store.setComplete as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  (store.updatePartial as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  (store.upsertPartial as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  (store.clear as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  return store;
};

describe('sync provider contracts', () => {
  it('keeps provider IDs and private config host-owned', async () => {
    const provider: SyncProviderBase<ProviderId, ProviderPrivateCfg> = {
      id: 'ops',
      maxConcurrentRequests: 4,
      privateCfg: createCredentialStore(),
      isReady: vi.fn().mockResolvedValue(true),
      setPrivateCfg: vi.fn().mockResolvedValue(undefined),
    };

    await expect(provider.privateCfg.load()).resolves.toEqual({
      token: 'test-token',
    });
    expect(provider.id).toBe('ops');
  });
});
