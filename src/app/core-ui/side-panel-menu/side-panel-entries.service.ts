import { computed, inject, Injectable } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { LayoutService } from '../layout/layout.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { PluginBridgeService } from '../../plugins/plugin-bridge.service';
import { PluginSidePanelBtnCfg } from '../../plugins/plugin-api.model';
import { togglePluginPanel } from '../layout/store/layout.actions';
import {
  selectActivePluginId,
  selectIsShowPluginPanel,
} from '../layout/store/layout.reducer';

/**
 * The right-panel toggles -- plugin side panels, schedule, issues, notes -- as
 * one list for every surface that offers them: the desktop header and the
 * phone bottom nav. One list, so a panel cannot reach one surface and miss the
 * other (schedule was once missing from the phone menu and unreachable there).
 *
 * The panels are mutually exclusive (every toggle hides the others in the
 * layout reducer), which is what lets both surfaces show them as one control.
 */
@Injectable({ providedIn: 'root' })
export class SidePanelEntriesService {
  private readonly _layoutService = inject(LayoutService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _pluginBridge = inject(PluginBridgeService);
  private readonly _store = inject(Store);

  readonly pluginButtons = this._pluginBridge.sidePanelButtons;
  readonly activePluginId = toSignal(this._store.select(selectActivePluginId));
  readonly isShowPluginPanel = toSignal(this._store.select(selectIsShowPluginPanel));

  readonly isShowNotes = this._layoutService.isShowNotes;
  readonly isShowIssuePanel = this._layoutService.isShowIssuePanel;
  readonly isShowScheduleDayPanel = this._layoutService.isShowScheduleDayPanel;

  readonly isScheduleDayPanelEnabled = computed(
    () => this._globalConfigService.appFeatures().isSchedulerEnabled,
  );
  readonly isIssuesPanelEnabled = computed(
    () => this._globalConfigService.appFeatures().isIssuesPanelEnabled,
  );
  readonly isProjectNotesEnabled = computed(
    () => this._globalConfigService.appFeatures().isProjectNotesEnabled,
  );

  /** With exactly one entry a surface shows that entry instead of a menu. */
  readonly itemCount = computed(
    () =>
      this.pluginButtons().length +
      (this.isScheduleDayPanelEnabled() ? 1 : 0) +
      (this.isIssuesPanelEnabled() ? 1 : 0) +
      (this.isProjectNotesEnabled() ? 1 : 0),
  );

  /** The plugin whose panel is the one shown, if any. */
  readonly activePluginButton = computed<PluginSidePanelBtnCfg | null>(() => {
    if (!this.isShowPluginPanel()) {
      return null;
    }
    const id = this.activePluginId();
    return this.pluginButtons().find((btn) => btn.pluginId === id) ?? null;
  });

  togglePlugin(button: PluginSidePanelBtnCfg): void {
    this._store.dispatch(togglePluginPanel(button.pluginId));
    if (button.onClick) {
      button.onClick();
    }
  }

  toggleScheduleDayPanel(): void {
    this._layoutService.toggleScheduleDayPanel();
  }

  toggleIssuePanel(): void {
    this._layoutService.toggleAddTaskPanel();
  }

  toggleNotes(): void {
    this._layoutService.toggleNotes();
  }
}
