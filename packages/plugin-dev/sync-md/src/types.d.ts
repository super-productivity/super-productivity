import { PluginAPI } from '@super-productivity/plugin-api';

declare global {
  // `var`, unlike `const`, also types it on `globalThis`, where tests mock it.
  var PluginAPI: PluginAPI;
}

export {};
