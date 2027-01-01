import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  OnInit,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { getChangedConfigFields } from '../../features/config/get-changed-config-fields.util';
import { NEW_INSTALL_CONFIG_SECTION_KEYS } from '../../features/config/new-install-config.const';
import { TaskWidgetSettingsService } from '../../features/config/task-widget-settings.service';
import { FocusModeLocalSettingsService } from '../../features/config/focus-mode-local-settings.service';
import { ReminderLocalSettingsService } from '../../core/persistence/reminder-local-settings.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../features/config/default-global-config.const';
import {
  FocusModeLocalConfig,
  ReminderConfig,
  ReminderLocalConfig,
  TaskWidgetConfig,
} from '../../features/config/global-config.model';
import {
  GLOBAL_GENERAL_FORM_CONFIG,
  GLOBAL_IMEX_FORM_CONFIG,
  GLOBAL_PLUGINS_FORM_CONFIG,
  GLOBAL_PRODUCTIVITY_FORM_CONFIG,
  GLOBAL_TIME_TRACKING_FORM_CONFIG,
  GLOBAL_TASKS_FORM_CONFIG,
} from '../../features/config/global-config-form-config.const';
import {
  ConfigFormConfig,
  GenericConfigFormSection,
  GlobalConfigFormSectionKey,
  GlobalConfigSectionKey,
  GlobalConfigState,
  GlobalSectionConfig,
} from '../../features/config/global-config.model';
import { from, of } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ProjectCfgFormKey } from '../../features/project/project.model';
import { T } from '../../t.const';
import { versions } from '../../../environments/versions';
import { IS_ELECTRON } from '../../app.constants';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { getAutomaticBackUpFormCfg } from '../../features/config/form-cfgs/automatic-backups-form.const';
import { getAppVersionStr } from '../../util/get-app-version-str';
import { UpdateCheckService } from '../../core/update-check/update-check.service';
import { isUpdateCheckPossible } from '../../core/update-check/is-update-check-possible.util';
import { ConfigSectionComponent } from '../../features/config/config-section/config-section.component';
import { ConfigFormComponent } from '../../features/config/config-form/config-form.component';
import {
  FOCUS_MODE_SWITCH_FORM_ITEM,
  TIME_TRACKING_SWITCH_FORM_ITEM,
} from '../../features/config/form-cfgs/app-features-form.const';
import { FormlyFieldConfig } from '@ngx-formly/core';
import { ConfigSoundFormComponent } from '../../features/config/config-sound-form/config-sound-form.component';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { SyncProviderManager } from '../../op-log/sync-providers/provider-manager.service';
import { SyncConfigService } from '../../imex/sync/sync-config.service';
import { PluginManagementComponent } from '../../plugins/ui/plugin-management/plugin-management.component';
import { PluginBridgeService } from '../../plugins/plugin-bridge.service';
import { createPluginShortcutFormItems } from '../../features/config/form-cfgs/plugin-keyboard-shortcuts';
import { PluginShortcutCfg } from '../../plugins/plugin-api.model';
import { ThemeSelectorComponent } from '../../core/theme/theme-selector/theme-selector.component';
import { Log } from '../../core/log';
import { DialogLogsComponent } from '../../ui/dialog-logs/dialog-logs.component';
import { SnackService } from '../../core/snack/snack.service';
import { requestBrowserNotificationPermission } from '../../core/notify/browser-notification-permission';
import { ShareService } from '../../core/share/share.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { MatDialog } from '@angular/material/dialog';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';
import { MatTab, MatTabGroup, MatTabLabel } from '@angular/material/tabs';
import { TabHeaderWheelScrollDirective } from '../../ui/tab-header-wheel-scroll/tab-header-wheel-scroll.directive';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { MatButton, MatIconButton } from '@angular/material/button';
import { NgTemplateOutlet } from '@angular/common';
import { LocalBackupService } from '../../imex/local-backup/local-backup.service';
import { StoragePersistenceService } from '../../imex/storage-persistence/storage-persistence.service';
import { FormsModule } from '@angular/forms';
import { MatFormField, MatPrefix, MatSuffix } from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatAutocomplete, MatAutocompleteTrigger } from '@angular/material/autocomplete';
import { MatOption } from '@angular/material/core';
import {
  searchSettings,
  SETTINGS_PLUGINS_TAB_INDEX,
  SETTINGS_SYNC_BACKUP_TAB_INDEX,
  SettingsSearchTarget,
} from '../../features/config/settings-search.util';
import { openSyncSettingsDialog } from '../../imex/sync/open-sync-settings-dialog';

/**
 * Starts expanded so the feature toggles are visible on opening Settings —
 * the point of leading the default tab with them. Collapsing it sticks until
 * the page is left.
 */
const OPEN_BY_DEFAULT_SECTION_KEY = 'appFeatures';

/** Kept in sync with `animationDuration` on the settings `mat-tab-group`. */
const TAB_ANIMATION_DURATION_MS = 200;

/** Two beats of the 2s `onboarding-pulse`, then it fades. */
const LINKED_SECTION_HIGHLIGHT_MS = 4000;

@Component({
  selector: 'config-page',
  templateUrl: './config-page.component.html',
  styleUrls: ['./config-page.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ThemeSelectorComponent,
    ConfigSectionComponent,
    ConfigFormComponent,
    ConfigSoundFormComponent,
    TranslatePipe,
    PluginManagementComponent,
    MatTabGroup,
    TabHeaderWheelScrollDirective,
    MatTab,
    MatTabLabel,
    MatIcon,
    MatTooltip,
    MatButton,
    MatIconButton,
    NgTemplateOutlet,
    FormsModule,
    MatFormField,
    MatInput,
    MatPrefix,
    MatSuffix,
    MatAutocomplete,
    MatAutocompleteTrigger,
    MatOption,
  ],
})
export class ConfigPageComponent implements OnInit {
  private readonly _cd = inject(ChangeDetectorRef);
  private readonly _elRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _route = inject(ActivatedRoute);
  private readonly _providerManager = inject(SyncProviderManager);
  private readonly _syncWrapperService = inject(SyncWrapperService);
  private readonly _pluginBridgeService = inject(PluginBridgeService);
  private readonly _snackService = inject(SnackService);
  private readonly _shareService = inject(ShareService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _localBackupService = inject(LocalBackupService);
  private readonly _translateService = inject(TranslateService);
  private readonly _isAndroidWebView = inject(IS_ANDROID_WEB_VIEW_TOKEN);
  private readonly _updateCheckService = inject(UpdateCheckService);

  readonly configService = inject(GlobalConfigService);
  readonly syncSettingsService = inject(SyncConfigService);
  readonly taskWidgetSettingsService = inject(TaskWidgetSettingsService);
  readonly focusModeLocalSettingsService = inject(FocusModeLocalSettingsService);
  readonly reminderLocalSettingsService = inject(ReminderLocalSettingsService);
  readonly reminderSectionCfg = computed(() => ({
    ...(this.configService.cfg()?.reminder ?? DEFAULT_GLOBAL_CONFIG.reminder),
    ...this.reminderLocalSettingsService.settings(),
  }));

  T: typeof T = T;

  selectedTabIndex = 0;
  expandedSection: string | null = null;
  /** A section opened by link (`?section=`) glows briefly so it is found. */
  readonly highlightedSection = signal<string | null>(null);
  private _isDefaultSectionCollapsed = false;

  searchQuery = '';
  /** Flat, cross-tab search hits in tab order. Empty while not searching. */
  searchResults: SettingsSearchTarget[] = [];

  // @todo - find better names for tabs configs forms
  // Tab-specific form configurations
  generalFormCfg: ConfigFormConfig;
  globalTasksFormCfg: ConfigFormConfig;
  timeTrackingFormCfg: ConfigFormConfig;
  /** The App Features time tracking switch, repeated atop the Time Tracking tab. */
  readonly timeTrackingSwitchFormCfg: FormlyFieldConfig[] = [
    TIME_TRACKING_SWITCH_FORM_ITEM,
  ];
  /** The App Features Focus mode switch, repeated above the Focus mode settings. */
  readonly focusModeSwitchFormCfg: FormlyFieldConfig[] = [FOCUS_MODE_SWITCH_FORM_ITEM];
  pluginsShortcutsFormCfg: ConfigFormConfig;
  globalImexFormCfg: ConfigFormConfig;
  globalProductivityConfigFormCfg: ConfigFormConfig;
  globalCfg?: GlobalConfigState;

  // `providerId === null` ⇒ empty state (sync disabled or no provider chosen).
  // switchMap drops stale signal writes if a new sync-config emission arrives
  // before the previous provider probe resolves — the underlying probe promise
  // still runs to completion in the background; only the result is ignored.
  // try/catch keeps the stream alive when isReady() rejects (otherwise the
  // observable error would kill the subscription and freeze the status).
  syncStatus = toSignal(
    this.syncSettingsService.syncSettingsForm$.pipe(
      switchMap((sync) => {
        const providerId = sync.isEnabled
          ? (sync.syncProvider as SyncProviderId | null)
          : null;
        const isEncrypted = !!sync.isEncryptionEnabled;
        if (!providerId) {
          return of({ providerId: null, needsAuth: false, isEncrypted });
        }
        return from(
          (async () => {
            const provider = await this._providerManager.getProviderById(providerId);
            const requiresAuth = !!provider?.getAuthHelper;
            try {
              const isAuthed = !!(await provider?.isReady());
              return { providerId, needsAuth: requiresAuth && !isAuthed, isEncrypted };
            } catch {
              // Don't claim a non-OAuth provider needs auth — only surface
              // the auth pill if the provider could plausibly require it.
              return { providerId, needsAuth: requiresAuth, isEncrypted };
            }
          })(),
        );
      }),
    ),
    { initialValue: { providerId: null, needsAuth: false, isEncrypted: false } },
  );

  /** Browser version only: the browser has not agreed to keep the app's data. */
  readonly isBrowserStorageAtRisk = toSignal(
    from(inject(StoragePersistenceService).isBrowserStorageAtRisk()),
    { initialValue: false },
  );

  appVersion: string = getAppVersionStr();
  versions?: typeof versions = versions;
  isUpdateCheckPossible: boolean = isUpdateCheckPossible();

  private readonly _destroyRef = inject(DestroyRef);
  private readonly _tabGroup = viewChild(MatTabGroup);

  constructor() {
    // Initialize tab-specific form configurations
    // The pointer to plugins sits inside App Features, below its switches.
    this.generalFormCfg = GLOBAL_GENERAL_FORM_CONFIG.map((section) =>
      section.key === 'appFeatures'
        ? {
            ...section,
            actions: [
              ...(section.actions ?? []),
              {
                label: T.GCF.APP_FEATURES.EXTEND_WITH_PLUGINS,
                icon: 'extension',
                isRow: true,
                onClick: () => this.goToPluginsTab(),
              },
            ],
          }
        : section,
    );
    this.timeTrackingFormCfg = GLOBAL_TIME_TRACKING_FORM_CONFIG.slice();
    this.pluginsShortcutsFormCfg = GLOBAL_PLUGINS_FORM_CONFIG.slice();
    this.globalImexFormCfg = GLOBAL_IMEX_FORM_CONFIG.slice();
    this.globalProductivityConfigFormCfg = GLOBAL_PRODUCTIVITY_FORM_CONFIG.slice();
    this.globalTasksFormCfg = GLOBAL_TASKS_FORM_CONFIG.slice();

    // NOTE: needs special handling cause of the async stuff
    if (this._isAndroidWebView) {
      this.globalImexFormCfg = [
        ...this.globalImexFormCfg,
        getAutomaticBackUpFormCfg(
          undefined,
          [
            {
              label: T.GCF.AUTO_BACKUPS.RESTORE_LATEST,
              icon: 'settings_backup_restore',
              onClick: () =>
                this._localBackupService.restoreLatestMobileBackupFromSettings(),
            },
          ],
          this._lastBackupInfo(),
        ),
      ];
    } else if (IS_ELECTRON) {
      window.ea.getBackupPath().then((backupPath) => {
        this.globalImexFormCfg = [
          ...this.globalImexFormCfg,
          getAutomaticBackUpFormCfg(backupPath),
        ];
        this._cd.detectChanges();
      });
    }

    // Use effect to react to plugin shortcuts changes for live updates
    effect(() => {
      const shortcuts = this._pluginBridgeService.shortcuts();
      // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
      Log.log('Plugin shortcuts changed:', { shortcuts });
      this._updateKeyboardFormWithPluginShortcuts(shortcuts);
    });
  }

  /**
   * Pre-formatted "Last backup: <date>" line for the mobile auto-backups section
   * (#7901), or undefined when no local backup has run yet. Reflects the time as
   * of opening Settings — good enough for a "you're protected" indicator without
   * wiring a live subscription. Uses toLocaleString() to match the Electron
   * restore prompt's date formatting.
   */
  private _lastBackupInfo(): string | undefined {
    const ts = this._localBackupService.getLastBackupTime();
    if (ts === null) {
      return undefined;
    }
    return this._translateService.instant(T.GCF.AUTO_BACKUPS.LAST_BACKUP_INFO, {
      date: new Date(ts).toLocaleString(),
    });
  }

  ngOnInit(): void {
    this.configService.cfg$
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((cfg) => {
        this.globalCfg = cfg;
      });

    // Check for tab query parameter and set selected tab
    this._route.queryParams
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe((params) => {
        if (params['tab'] !== undefined) {
          const tabIndex = parseInt(params['tab'], 10);
          if (
            !isNaN(tabIndex) &&
            tabIndex >= 0 &&
            tabIndex <= SETTINGS_SYNC_BACKUP_TAB_INDEX
          ) {
            this.selectedTabIndex = tabIndex;
            this._cd.detectChanges();
          }
        }
        if (params['section'] !== undefined) {
          this.expandedSection = params['section'];
          this._cd.detectChanges();
          this._revealLinkedSection(params['section']);
        }
      });
  }

  private _updateKeyboardFormWithPluginShortcuts(shortcuts: PluginShortcutCfg[]): void {
    // @todo - make separate core shortcuts and plugins shortcuts settings
    // Find keyboard form section in general tab configuration
    const keyboardFormIndex = this.generalFormCfg.findIndex(
      (section) => section.key === 'keyboard',
    );

    if (keyboardFormIndex === -1) {
      Log.err('Keyboard form section not found');
      return;
    }

    const keyboardSection = this.generalFormCfg[keyboardFormIndex];

    // Remove existing plugin shortcuts and header from the form
    const filteredItems = (keyboardSection.items || []).filter((item) => {
      // Remove plugin shortcut items
      if (item.key?.toString().startsWith('plugin_')) {
        return false;
      }
      // Remove plugin shortcuts header
      if (
        item.type === 'tpl' &&
        item.templateOptions?.text ===
          (T.GCF.KEYBOARD.PLUGIN_SHORTCUTS || 'Plugin Shortcuts')
      ) {
        return false;
      }
      return true;
    });

    // Add current plugin shortcuts to the form
    let newItems = [...filteredItems];
    if (shortcuts.length > 0) {
      const pluginShortcutItems = createPluginShortcutFormItems(shortcuts);
      newItems = [...filteredItems, ...pluginShortcutItems];
      Log.log(`Updated keyboard form with ${shortcuts.length} plugin shortcuts`);
    } else {
      Log.log('No plugin shortcuts to add to keyboard form');
    }

    // Create a new keyboard section object to trigger change detection
    const newKeyboardSection = {
      ...keyboardSection,
      items: newItems,
    };

    // Create a new config array to ensure Angular detects the change
    this.generalFormCfg = [
      ...this.generalFormCfg.slice(0, keyboardFormIndex),
      newKeyboardSection,
      ...this.generalFormCfg.slice(keyboardFormIndex + 1),
    ];

    // Trigger change detection
    this._cd.detectChanges();
  }

  async openSyncCfgDialog(): Promise<void> {
    await openSyncSettingsDialog(this._matDialog, this.configService.sync());
  }

  triggerSync(): void {
    this._syncWrapperService.sync(true);
  }

  saveGlobalCfg($event: {
    sectionKey: GlobalConfigFormSectionKey | ProjectCfgFormKey;
    config: Record<string, unknown>;
  }): void {
    const config = $event.config;
    const formSectionKey = $event.sectionKey;

    if (!formSectionKey || !config) {
      throw new Error('Not enough data');
    }

    // taskWidget is per-instance (not synced) — handled by a dedicated service
    if (formSectionKey === 'taskWidget') {
      this.taskWidgetSettingsService.update(config as Partial<TaskWidgetConfig>);
      return;
    }

    // focusModeLocal is per-instance (not synced) — handled by a dedicated service
    if (formSectionKey === 'focusModeLocal') {
      const localCfg = config as Partial<FocusModeLocalConfig>;
      const wasNotifyOn =
        this.focusModeLocalSettingsService.settings().isNotifyOnSessionEnd;
      this.focusModeLocalSettingsService.update(localCfg);
      // Prompt only on the opt-in click: browsers ignore prompts without a gesture
      if (localCfg.isNotifyOnSessionEnd && !wasNotifyOn) {
        void this._ensureFocusNotificationPermission();
      }
      return;
    }

    if (formSectionKey === 'reminder') {
      const { useAlarmStyleReminders, ...reminderCfg } = config as ReminderConfig &
        Partial<ReminderLocalConfig>;
      if (typeof useAlarmStyleReminders === 'boolean') {
        this.reminderLocalSettingsService.update({ useAlarmStyleReminders });
      }

      const currentReminderCfg = this.configService.cfg()?.reminder ?? {};
      const changed = getChangedConfigFields<ReminderConfig>(
        currentReminderCfg,
        reminderCfg,
      );
      if (Object.keys(changed).length > 0) {
        this.configService.updateSection('reminder', changed);
      }
      return;
    }

    // From here on we know it's a real GlobalConfigState section.
    const sectionKey = formSectionKey as GlobalConfigSectionKey;

    if ((NEW_INSTALL_CONFIG_SECTION_KEYS as readonly string[]).includes(sectionKey)) {
      // Sync only the fields that changed, never this device's untouched defaults.
      const changed = getChangedConfigFields<Record<string, unknown>>(
        (this.configService.cfg()?.[sectionKey] as Record<string, unknown>) ?? {},
        config,
      );
      if (Object.keys(changed).length > 0) {
        this.configService.updateSection(sectionKey, changed);
      }
      return;
    }

    this.configService.updateSection(sectionKey, config);
  }

  saveFeatureSwitch($event: { config: unknown }): void {
    this.saveGlobalCfg({
      sectionKey: 'appFeatures',
      config: $event.config as Record<string, unknown>,
    });
  }

  /**
   * Recomputes the result list. Done on input rather than in a `computed()`
   * because the per-tab configs are plain fields reassigned after construction
   * (plugin shortcuts, the Electron backup path).
   */
  onSearchChange(query: unknown): void {
    // Picking an option makes the autocomplete write the result object back
    // into the model — ignore it, `goToSearchResult` clears the field anyway.
    this.searchQuery = typeof query === 'string' ? query : '';
    // Tab order must match the `mat-tab-group` — the index is what we navigate to.
    this.searchResults = searchSettings(
      [
        { labelKey: T.PS.TABS.GENERAL, sections: this.generalFormCfg },
        { labelKey: T.PS.TABS.TASKS, sections: this.globalTasksFormCfg },
        { labelKey: T.PS.TABS.TIME_TRACKING, sections: this.timeTrackingFormCfg },
        {
          labelKey: T.PS.TABS.PRODUCTIVITY,
          sections: this.globalProductivityConfigFormCfg,
        },
        { labelKey: T.PS.TABS.PLUGINS, sections: this.pluginsShortcutsFormCfg },
        { labelKey: T.PS.TABS.SYNC_BACKUP, sections: this.globalImexFormCfg },
      ],
      this.searchQuery,
      (key) => this._translateService.instant(key),
    );
  }

  /**
   * The plugins action inside App Features. Moves focus to the Plugins tab
   * header, since the button itself is detached with the outgoing tab body.
   */
  goToPluginsTab(): void {
    this.selectedTabIndex = SETTINGS_PLUGINS_TAB_INDEX;
    this._tabGroup()?.focusTab(SETTINGS_PLUGINS_TAB_INDEX);
  }

  /** Jumps to a hit: right tab, section expanded, scrolled into view. */
  goToSearchResult(target: SettingsSearchTarget): void {
    this.onSearchChange('');
    this.selectedTabIndex = target.tabIndex;
    this.expandedSection = target.sectionKey ?? null;
    this._cd.detectChanges();
    this._scrollToAfterTabSwitch(target.scrollSelector);
  }

  private _revealLinkedSection(sectionKey: string): void {
    this._scrollToAfterTabSwitch(`.section-${sectionKey}`);
    this.highlightedSection.set(sectionKey);
    // shortcut: an untracked timer, harmless after destroy (it only resets a signal)
    setTimeout(() => this.highlightedSection.set(null), LINKED_SECTION_HIGHLIGHT_MS);
  }

  private _scrollToAfterTabSwitch(selector: string): void {
    // The tab body swaps in over `animationDuration`, so the element doesn't
    // exist yet; wait it out before scrolling.
    // shortcut: a fixed delay, not an animation-done hook. Switch to
    // `MatTabGroup.animationDone` if the duration ever stops being a constant.
    setTimeout(() => {
      this._elRef.nativeElement
        .querySelector(selector)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, TAB_ANIMATION_DURATION_MS);
  }

  /** Shared `[isExpanded]` check for the `config-section` repeated across every tab. */
  isSectionExpanded(section: GenericConfigFormSection): boolean {
    return (
      section.key === this.expandedSection ||
      section.customSection === this.expandedSection ||
      (section.key === OPEN_BY_DEFAULT_SECTION_KEY && !this._isDefaultSectionCollapsed)
    );
  }

  /**
   * Forgets the expanded section once it is collapsed by hand, so selecting its
   * search result again changes `[isExpanded]` and reopens it (#9643).
   */
  onSectionExpandedChange(section: GenericConfigFormSection, isExpanded: boolean): void {
    if (section.key === OPEN_BY_DEFAULT_SECTION_KEY) {
      this._isDefaultSectionCollapsed = !isExpanded;
      // Only drop `expandedSection` if it points here — another section's
      // search-driven expansion must survive collapsing this one.
      if (!isExpanded && this.expandedSection === section.key) {
        this.expandedSection = null;
      }
      return;
    }
    if (!isExpanded && this.isSectionExpanded(section)) {
      this.expandedSection = null;
    }
  }

  getGlobalCfgSection(
    sectionKey: GlobalConfigFormSectionKey | ProjectCfgFormKey,
  ): GlobalSectionConfig {
    if (sectionKey === 'taskWidget') {
      return this.taskWidgetSettingsService.settings() as GlobalSectionConfig;
    }
    if (sectionKey === 'focusModeLocal') {
      return this.focusModeLocalSettingsService.settings() as GlobalSectionConfig;
    }
    if (sectionKey === 'reminder') {
      return this.reminderSectionCfg();
    }
    return (this.globalCfg as unknown as Record<string, GlobalSectionConfig>)[sectionKey];
  }

  showLogs(): void {
    this._matDialog.open(DialogLogsComponent, {
      width: '600px',
      maxWidth: '95vw',
      data: { logs: Log.exportLogHistory() },
    });
  }

  private async _ensureFocusNotificationPermission(): Promise<void> {
    if (await requestBrowserNotificationPermission()) {
      return;
    }
    // Revert so the checkbox reflects that nothing will be shown
    this.focusModeLocalSettingsService.update({ isNotifyOnSessionEnd: false });
    this._snackService.open({
      type: 'ERROR',
      msg: T.GCF.FOCUS_MODE_LOCAL.S_NOTIFICATION_PERMISSION_DENIED,
    });
  }

  checkForUpdates(): void {
    this._updateCheckService.checkForUpdate({ isUserTriggered: true });
  }

  async copyVersionToClipboard(text: string): Promise<void> {
    const result = await this._shareService.copyToClipboard(text);
    if (!result.success) {
      this._snackService.open({
        type: 'ERROR',
        msg: T.PS.FAILED_TO_COPY_TO_CLIPBOARD,
      });
    }
  }
}
