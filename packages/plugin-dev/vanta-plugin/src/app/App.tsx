import { createSignal, For, onMount } from 'solid-js';
import type { VantaManagerItem, VantaSeverity } from '../domain/vanta-item';
import { TaskImportService } from '../services/task-import.service';
import { VantaSyncService } from '../services/vanta-sync.service';
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  savePreferences,
  type VantaPluginPreferences,
} from '../storage/plugin-state';
import { getVantaCredentials } from '../storage/credentials';
import { Settings } from './components/Settings';
import { SyncStatus } from './components/SyncStatus';
import { VantaItemList } from './components/VantaItemList';
import './App.css';

const severities: VantaSeverity[] = ['critical', 'high', 'medium', 'low', 'info', 'unknown'];

function App() {
  const [items, setItems] = createSignal<VantaManagerItem[]>([]);
  const [preferences, setPreferences] = createSignal<VantaPluginPreferences>(DEFAULT_PREFERENCES);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [connected, setConnected] = createSignal(false);
  const [fetchedAt, setFetchedAt] = createSignal<string | null>(null);
  const [creatingSourceKey, setCreatingSourceKey] = createSignal<string | null>(null);

  const refresh = async (prefs = preferences()) => {
    setLoading(true);
    setError(null);

    try {
      const snapshot = await new VantaSyncService(window.PluginAPI, prefs).fetchSnapshot();
      setItems(snapshot.items);
      setFetchedAt(snapshot.fetchedAt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch Vanta.');
    } finally {
      setLoading(false);
    }
  };

  onMount(async () => {
    const loadedPreferences = await loadPreferences();
    setPreferences(loadedPreferences);

    const isConnected = Boolean(await getVantaCredentials());
    setConnected(isConnected);
    if (isConnected) {
      await refresh(loadedPreferences);
    }
  });

  const updatePreferences = async (next: VantaPluginPreferences) => {
    setPreferences(next);
    await savePreferences(next);
  };

  const toggleSeverity = async (severity: VantaSeverity) => {
    const current = preferences();
    const includeSeverities = current.includeSeverities.includes(severity)
      ? current.includeSeverities.filter((value) => value !== severity)
      : [...current.includeSeverities, severity];

    await updatePreferences({ ...current, includeSeverities });
  };

  const createTask = async (item: VantaManagerItem) => {
    const sourceKey = `${item.kind}:${item.externalId}`;
    setCreatingSourceKey(sourceKey);
    try {
      await new TaskImportService(window.PluginAPI).createTaskFromVantaItem(item);
    } catch (err) {
      window.PluginAPI.showSnack({
        msg: err instanceof Error ? err.message : 'Unable to create Vanta task.',
        type: 'ERROR',
      });
    } finally {
      setCreatingSourceKey(null);
    }
  };

  return (
    <div class="app">
      <header class="app-header">
        <div>
          <h1>Vanta</h1>
          <p>Tests ready for focused remediation.</p>
        </div>
        <button onClick={() => refresh()} disabled={loading() || !connected()}>
          {loading() ? 'Refreshing...' : 'Refresh'}
        </button>
      </header>

      <main class="app-main">
        <Settings
          preferences={preferences()}
          onConnectionChanged={setConnected}
          onPreferencesChanged={updatePreferences}
          onTestConnection={(config) =>
            new VantaSyncService(window.PluginAPI, preferences()).testConnection(config)
          }
        />

        <section class="panel">
          <div class="panel-title-row">
            <h2>Filters</h2>
          </div>

          <div class="toggle-grid">
            <label>
              <input
                type="checkbox"
                checked={preferences().onlyApproachingSla}
                onChange={(event) =>
                  updatePreferences({
                    ...preferences(),
                    onlyApproachingSla: event.currentTarget.checked,
                  })
                }
              />
              SLA window
            </label>
            <label>
              <span>Days</span>
              <input
                type="number"
                min="1"
                value={preferences().slaWindowDays}
                onChange={(event) =>
                  updatePreferences({
                    ...preferences(),
                    slaWindowDays: Number(event.currentTarget.value),
                  })
                }
              />
            </label>
          </div>

          <div class="severity-row">
            <For each={severities}>
              {(severity) => (
                <button
                  classList={{
                    selected: preferences().includeSeverities.includes(severity),
                  }}
                  onClick={() => toggleSeverity(severity)}
                >
                  {severity}
                </button>
              )}
            </For>
          </div>
        </section>

        <SyncStatus
          fetchedAt={fetchedAt()}
          itemCount={items().length}
          loading={loading()}
          error={error()}
        />

        <VantaItemList
          items={items()}
          creatingSourceKey={creatingSourceKey()}
          onCreateTask={createTask}
        />
      </main>
    </div>
  );
}

export default App;
