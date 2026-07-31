import type { PluginAPI } from '@super-productivity/plugin-api';

declare global {
  interface Window {
    PluginAPI: PluginAPI;
  }
}
