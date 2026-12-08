import { inject, Injectable } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import { EMPTY, from, Observable, of, timer } from 'rxjs';
import {
  catchError,
  concatMap,
  distinctUntilChanged,
  filter,
  map,
  take,
} from 'rxjs/operators';
import { issueProvidersFeature } from '../../features/issue/store/issue-provider.reducer';
import { isPluginIssueProvider } from '../../features/issue/issue.model';
import { HydrationStateService } from '../../op-log/apply/hydration-state.service';
import { waitForSyncWindow } from '../../util/wait-for-sync-window.operator';
import { PluginLog } from '../../core/log';
import { PluginService } from '../plugin.service';
import { PluginMetaPersistenceService } from '../plugin-meta-persistence.service';

const INIT_POLL_MS = 500;

/**
 * Enables the bundled plugin that now serves a formerly built-in issue provider
 * key (e.g. OPEN_PROJECT) when a provider of that key appears while the app
 * runs: a first sync on a new device, a backup import, a provider synced from
 * another device. `PluginService` does this for providers present at startup;
 * without this effect the others stayed unserved until a restart. A plugin the
 * user disabled (metadata with `isEnabled: false`) stays disabled.
 */
@Injectable()
export class MigratedProviderPluginEnableEffects {
  private readonly _store = inject(Store);
  private readonly _pluginService = inject(PluginService);
  private readonly _pluginMeta = inject(PluginMetaPersistenceService);
  private readonly _hydrationState = inject(HydrationStateService);

  enablePluginForNewProviderKey$ = createEffect(
    () =>
      this._store.select(issueProvidersFeature.selectAll).pipe(
        map((providers) =>
          [
            ...new Set(
              providers
                .map((p) => p.issueProviderKey)
                .filter((key) => !!key && !isPluginIssueProvider(key)),
            ),
          ]
            .sort()
            .join(','),
        ),
        distinctUntilChanged(),
        // defer, not drop: providers arrive exactly while sync applies them
        waitForSyncWindow(this._hydrationState, 'enablePluginForNewProviderKey$'),
        concatMap((keys) =>
          this._whenPluginsInitialized$().pipe(
            concatMap(() => from(this._enablePluginsFor(keys ? keys.split(',') : []))),
            catchError((e) => {
              PluginLog.err('[MigratedProviderPluginEnable] failed', e);
              return EMPTY;
            }),
          ),
        ),
      ),
    { dispatch: false },
  );

  /**
   * Startup's own auto-enable decides first. A provider arriving while it still
   * loads plugins is handled once it is done, not dropped: the key set may
   * never change again before a restart.
   */
  private _whenPluginsInitialized$(): Observable<unknown> {
    return this._pluginService.isInitialized()
      ? of(true)
      : timer(INIT_POLL_MS, INIT_POLL_MS).pipe(
          filter(() => this._pluginService.isInitialized()),
          take(1),
        );
  }

  private async _enablePluginsFor(providerKeys: string[]): Promise<void> {
    if (!providerKeys.length) {
      return;
    }
    for (const plugin of this._pluginService.getDisabledIssueProviderPlugins()) {
      if (!providerKeys.includes(plugin.issueProviderKey)) {
        continue;
      }
      const isDisabledByUser =
        (await this._pluginMeta.hasPluginMetadata(plugin.pluginId)) &&
        !(await this._pluginMeta.isPluginEnabled(plugin.pluginId));
      if (isDisabledByUser) {
        continue;
      }
      PluginLog.log(
        `Enabling bundled plugin '${plugin.pluginId}' for a ${plugin.issueProviderKey} provider`,
      );
      await this._pluginService.enableAndActivatePlugin(plugin.pluginId);
    }
  }
}
