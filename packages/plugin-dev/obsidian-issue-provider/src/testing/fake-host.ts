import type { IssueProviderPluginDefinition } from '@super-productivity/plugin-api';
import { vi } from 'vitest';
import { runScript } from './run-script';

type Hook = (payload: unknown) => unknown;

export interface HostOptions {
  isDesktop: boolean;
  getTasks: () => unknown[];
  /** Called before each script that the plugin runs. */
  onScript?: (script: string) => void;
}

/** The part of the app that a plugin talks to. */
export interface Host {
  api: object;
  hooks: Map<string, Hook>;
}

export const createHost = ({ isDesktop, getTasks, onScript }: HostOptions): Host => {
  const hooks = new Map<string, Hook>();
  const api = {
    Hooks: { FINISH_DAY: 'finishDay', ACTION: 'action' },
    registerHook: (name: string, hook: Hook) => hooks.set(name, hook),
    translate: (key: string) => key,
    getTasks: async () => structuredClone(getTasks()),
    executeNodeScript: async ({ script, args }: { script: string; args: unknown[] }) => {
      if (!isDesktop) {
        return { success: false, error: 'Only in the desktop app' };
      }
      onScript?.(script);
      try {
        const result = await runScript(script, args);
        return { success: true, result, executionTime: 1 };
      } catch (error) {
        return { success: false, error: String(error), executionTime: 1 };
      }
    },
  };
  return { api, hooks };
};

/** A fresh copy of the plugin, as after a start of the app. */
export const loadPlugin = async (api: object): Promise<IssueProviderPluginDefinition> => {
  let definition: IssueProviderPluginDefinition | undefined;
  vi.resetModules();
  vi.stubGlobal('PluginAPI', {
    ...api,
    registerIssueProvider: (registered: IssueProviderPluginDefinition) => {
      definition = registered;
    },
  });
  await import('../plugin');
  if (!definition) {
    throw new Error('The plugin did not register a provider');
  }
  return definition;
};
