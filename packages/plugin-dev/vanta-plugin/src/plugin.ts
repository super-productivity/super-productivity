import { PluginAPI } from '@super-productivity/plugin-api';

declare const plugin: PluginAPI;

const openVantaManager = (): void => {
  plugin.showIndexHtmlAsView();
};

plugin.onReady?.(() => {
  plugin.log.info('Vanta Manager plugin initialized');

  plugin.registerMenuEntry({
    label: 'Vanta Manager',
    icon: 'shield',
    onClick: openVantaManager,
  });

  plugin.registerShortcut({
    id: 'open-vanta-manager',
    label: 'Open Vanta Manager',
    onExec: openVantaManager,
  });
});
