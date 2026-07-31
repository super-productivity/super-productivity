import { createEffect, createSignal, onMount, Show } from 'solid-js';
import type { VantaOAuthConfig } from '../../api/vanta-client';
import {
  deleteVantaCredentials,
  getVantaCredentials,
  saveVantaCredentials,
} from '../../storage/credentials';
import type { VantaPluginPreferences } from '../../storage/plugin-state';

interface SettingsProps {
  preferences: VantaPluginPreferences;
  onConnectionChanged: (isConnected: boolean) => void;
  onPreferencesChanged: (preferences: VantaPluginPreferences) => Promise<void>;
  onTestConnection: (config?: Partial<VantaOAuthConfig>) => Promise<void>;
}

export function Settings(props: SettingsProps) {
  const [clientId, setClientId] = createSignal('');
  const [clientSecret, setClientSecret] = createSignal('');
  const [tokenScope, setTokenScope] = createSignal('');
  const [tokenUrl, setTokenUrl] = createSignal('');
  const [connected, setConnected] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [testing, setTesting] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  createEffect(() => {
    setTokenScope(props.preferences.tokenScope);
    setTokenUrl(props.preferences.tokenUrl);
  });

  onMount(async () => {
    const existing = await getVantaCredentials();
    const isConnected = Boolean(existing);
    if (existing) {
      setClientId(existing.clientId);
    }
    setConnected(isConnected);
    props.onConnectionChanged(isConnected);
  });

  const save = async () => {
    setSaving(true);
    setError(null);

    try {
      const credentials = await getCredentialDraft();
      await saveVantaCredentials(credentials);
      await props.onPreferencesChanged({
        ...props.preferences,
        tokenScope: tokenScope(),
        tokenUrl: tokenUrl(),
      });

      setClientId(credentials.clientId);
      setClientSecret('');
      setConnected(true);
      props.onConnectionChanged(true);

      window.PluginAPI.showSnack({
        msg: 'Vanta OAuth settings saved.',
        type: 'SUCCESS',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save OAuth settings.');
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setError(null);

    try {
      await props.onTestConnection(await getOAuthConfigDraft());
      window.PluginAPI.showSnack({
        msg: 'Vanta connection works.',
        type: 'SUCCESS',
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Vanta.');
    } finally {
      setTesting(false);
    }
  };

  const disconnect = async () => {
    await deleteVantaCredentials();
    setConnected(false);
    setClientId('');
    setClientSecret('');
    props.onConnectionChanged(false);
  };

  const getCredentialDraft = async () => {
    const existing = await getVantaCredentials();
    return {
      clientId: clientId().trim() || existing?.clientId || '',
      clientSecret: clientSecret().trim() || existing?.clientSecret || '',
    };
  };

  const getOAuthConfigDraft = async (): Promise<VantaOAuthConfig> => {
    const credentials = await getCredentialDraft();
    return {
      ...credentials,
      tokenScope: tokenScope(),
      tokenUrl: tokenUrl(),
    };
  };

  const canUseCurrentDraft = () =>
    Boolean(tokenScope().trim()) &&
    Boolean(tokenUrl().trim()) &&
    (connected() || Boolean(clientId().trim() && clientSecret().trim()));

  return (
    <section class="panel">
      <div class="panel-title-row">
        <h2>Vanta connection</h2>
        <Show when={connected()}>
          <span class="status-pill">Connected</span>
        </Show>
      </div>

      <div class="settings-grid">
        <label>
          <span>VANTA_CLIENT_ID</span>
          <input
            type="text"
            value={clientId()}
            onInput={(event) => setClientId(event.currentTarget.value)}
            placeholder="Client ID"
            autocomplete="off"
          />
        </label>
        <label>
          <span>VANTA_CLIENT_SECRET</span>
          <input
            type="password"
            value={clientSecret()}
            onInput={(event) => setClientSecret(event.currentTarget.value)}
            placeholder={connected() ? 'Saved locally' : 'Client secret'}
            autocomplete="off"
          />
        </label>
        <label>
          <span>VANTA_TOKEN_SCOPE</span>
          <input
            type="text"
            value={tokenScope()}
            onInput={(event) => setTokenScope(event.currentTarget.value)}
            autocomplete="off"
          />
        </label>
        <label>
          <span>VANTA_TOKEN_URL</span>
          <input
            type="url"
            value={tokenUrl()}
            onInput={(event) => setTokenUrl(event.currentTarget.value)}
            autocomplete="off"
          />
        </label>
      </div>

      <div class="button-row">
        <button disabled={saving() || !canUseCurrentDraft()} onClick={save}>
          {saving() ? 'Saving...' : connected() ? 'Update' : 'Connect'}
        </button>
        <button disabled={testing() || !canUseCurrentDraft()} onClick={testConnection}>
          {testing() ? 'Testing...' : 'Test connection'}
        </button>
        <Show when={connected()}>
          <button onClick={disconnect}>Disconnect</button>
        </Show>
      </div>

      <Show when={error()}>{(message) => <p class="error-text">{message()}</p>}</Show>
    </section>
  );
}
