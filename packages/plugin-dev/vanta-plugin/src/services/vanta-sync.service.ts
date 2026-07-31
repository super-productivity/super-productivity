import type { PluginAPI } from '@super-productivity/plugin-api';
import { VantaClient, type VantaOAuthConfig } from '../api/vanta-client';
import { compareVantaItems, type VantaManagerItem } from '../domain/vanta-item';
import { mapVantaTest } from '../mapping/vanta-item-mapper';
import { getVantaCredentials } from '../storage/credentials';
import type { VantaPluginPreferences } from '../storage/plugin-state';

export interface VantaSnapshot {
  fetchedAt: string;
  items: VantaManagerItem[];
}

export class VantaSyncService {
  constructor(
    private readonly api: PluginAPI,
    private readonly preferences: VantaPluginPreferences,
  ) {}

  async testConnection(config?: Partial<VantaOAuthConfig>): Promise<void> {
    await this.createClient(await this.resolveOAuthConfig(config)).testConnection();
  }

  async fetchSnapshot(): Promise<VantaSnapshot> {
    const client = this.createClient(await this.resolveOAuthConfig());
    const tests = await client.getTests();

    const items = tests
      .map(mapVantaTest)
      .filter((item): item is VantaManagerItem => item !== null)
      .filter((item) => item.isOpen)
      .filter((item) => this.preferences.includeSeverities.includes(item.severity))
      .filter((item) => this.isInsideSlaWindow(item))
      .sort(compareVantaItems);

    return {
      fetchedAt: new Date().toISOString(),
      items,
    };
  }

  private createClient(oauthConfig: VantaOAuthConfig): VantaClient {
    return new VantaClient({
      oauthConfig,
      requestJson: (url, options) => this.api.request(url, options),
    });
  }

  private async resolveOAuthConfig(
    overrides: Partial<VantaOAuthConfig> = {},
  ): Promise<VantaOAuthConfig> {
    const storedCredentials = await getVantaCredentials();
    return {
      clientId: overrides.clientId?.trim() || storedCredentials?.clientId || '',
      clientSecret: overrides.clientSecret?.trim() || storedCredentials?.clientSecret || '',
      tokenScope: overrides.tokenScope?.trim() || this.preferences.tokenScope,
      tokenUrl: overrides.tokenUrl?.trim() || this.preferences.tokenUrl,
    };
  }

  private isInsideSlaWindow(item: VantaManagerItem): boolean {
    if (!this.preferences.onlyApproachingSla) {
      return true;
    }

    if (!item.dueAt) {
      return false;
    }

    const dueAt = new Date(item.dueAt).getTime();
    if (Number.isNaN(dueAt)) {
      return false;
    }

    const now = Date.now();
    const windowEnd = now + this.preferences.slaWindowDays * 24 * 60 * 60 * 1000;
    return dueAt <= windowEnd;
  }
}
