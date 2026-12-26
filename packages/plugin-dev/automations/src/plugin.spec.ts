import { describe, it, expect, vi } from 'vitest';
import { PluginAPI } from '@super-productivity/plugin-api';
import { RuleRegistry } from './core/rule-registry';

describe('plugin', () => {
  it('stops checking time-based rules once the plugin unloads', async () => {
    vi.useFakeTimers();
    const getEnabledRules = vi.spyOn(RuleRegistry.prototype, 'getEnabledRules');
    let unload: (() => void | Promise<void>) | undefined;
    (globalThis as unknown as { plugin: PluginAPI }).plugin = {
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      registerHook: vi.fn(),
      loadSyncedData: vi.fn().mockResolvedValue(null),
      onUnload: (fn: () => void | Promise<void>) => (unload = fn),
    } as unknown as PluginAPI;

    await import('./plugin');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getEnabledRules).toHaveBeenCalledTimes(1);

    await unload?.();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(getEnabledRules).toHaveBeenCalledTimes(1);
  });

  it('reloads rules and shortcuts before answering the persistedDataChanged hook', async () => {
    vi.resetModules();
    const loadSyncedData = vi.fn().mockResolvedValue(null);
    const registerHook = vi.fn();
    const registerShortcut = vi.fn();
    const unregisterShortcut = vi.fn();
    let onMessage: ((message: unknown) => Promise<unknown>) | undefined;
    let unload: (() => void | Promise<void>) | undefined;
    (globalThis as unknown as { plugin: PluginAPI }).plugin = {
      log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      registerHook,
      registerShortcut,
      unregisterShortcut,
      loadSyncedData,
      onMessage: (fn: (message: unknown) => Promise<unknown>) => (onMessage = fn),
      onUnload: (fn: () => void | Promise<void>) => (unload = fn),
    } as unknown as PluginAPI;
    await import('./plugin');
    expect(await onMessage?.({ type: 'getRules' })).toEqual([]);

    const synced = {
      id: 'synced',
      name: 'Synced',
      isEnabled: true,
      trigger: { type: 'shortcut' },
      conditions: [],
      actions: [],
    };
    loadSyncedData.mockResolvedValue(JSON.stringify([synced]));
    const hook = registerHook.mock.calls.find(([name]) => name === 'persistedDataChanged');
    await hook?.[1]();

    expect(await onMessage?.({ type: 'getRules' })).toEqual([synced]);
    expect(registerShortcut).toHaveBeenCalledWith(expect.objectContaining({ id: 'synced' }));

    loadSyncedData.mockResolvedValue(JSON.stringify([]));
    await hook?.[1]();

    expect(unregisterShortcut).toHaveBeenCalledWith('synced');
    await unload?.();
  });
});
