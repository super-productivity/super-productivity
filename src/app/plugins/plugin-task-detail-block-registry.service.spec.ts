import { PluginTaskDetailBlockRegistryService } from './plugin-task-detail-block-registry.service';

describe('PluginTaskDetailBlockRegistryService', () => {
  let registry: PluginTaskDetailBlockRegistryService;

  beforeEach(() => {
    registry = new PluginTaskDetailBlockRegistryService();
  });

  it('keeps IDs scoped to each plugin and replaces a registration in place', () => {
    registry.register('plugin-a', { id: 'info', label: 'First' }, true);
    registry.register('plugin-b', { id: 'info', label: 'Second' }, true);
    registry.register('plugin-a', { id: 'info', label: ' Updated ' }, true);
    expect(registry.blocks()).toEqual([
      { pluginId: 'plugin-a', id: 'info', label: 'Updated' },
      { pluginId: 'plugin-b', id: 'info', label: 'Second' },
    ]);

    registry.unregisterPlugin('plugin-a');
    expect(registry.blocks()).toEqual([
      { pluginId: 'plugin-b', id: 'info', label: 'Second' },
    ]);
  });

  it('rejects malformed registrations', () => {
    expect(() =>
      registry.register('plugin-a', { id: '../info', label: 'Info' }, true),
    ).toThrow();
    expect(() =>
      registry.register('plugin-a', { id: 'info', label: '  ' }, true),
    ).toThrow();
    expect(() =>
      registry.register('plugin-a', { id: 'info', label: 'x'.repeat(81) }, true),
    ).toThrow();
    expect(registry.blocks()).toEqual([]);
  });

  it('rejects a block when the plugin has not enabled iframes', () => {
    expect(() =>
      registry.register('plugin-a', { id: 'info', label: 'Info' }, false),
    ).toThrowError('Task detail blocks require iFrame: true in the plugin manifest');
    expect(registry.blocks()).toEqual([]);
  });
});
