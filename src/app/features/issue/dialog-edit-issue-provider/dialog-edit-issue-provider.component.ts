import { mirrorLegacyProviderFields } from '../mirror-legacy-provider-fields.util';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  DestroyRef,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { Store } from '@ngrx/store';
import { T } from '../../../t.const';
import {
  IssueIntegrationCfg,
  IssueProvider,
  IssueProviderKey,
  IssueProviderTypeMap,
  BuiltInIssueProviderKey,
  MigratedIssueProviderKey,
} from '../issue.model';
import {
  DEFAULT_ISSUE_PROVIDER_CFGS,
  ICAL_TYPE,
  ISSUE_PROVIDER_DEFAULT_COMMON_CFG,
  MIGRATED_PROVIDER_LEGACY_FIELDS,
  ISSUE_PROVIDER_FORM_CFGS_MAP,
  ISSUE_PROVIDER_HUMANIZED,
} from '../issue.const';
import { FormGroup, FormsModule, ReactiveFormsModule } from '@angular/forms';
import {
  ConfigFormSection,
  LimitedFormlyFieldConfig,
} from '../../config/global-config.model';
import { IssueProviderActions } from '../store/issue-provider.actions';
import { NgClass } from '@angular/common';
import { nanoid } from 'nanoid';
import { HelperClasses, IS_ELECTRON, IS_WEB_BROWSER } from '../../../app.constants';
import { MatInputModule } from '@angular/material/input';
import { IssueService } from '../issue.service';
import { SnackService } from '../../../core/snack/snack.service';
import { CalendarContextInfoTarget } from '../providers/calendar/calendar.model';
import { IssueIconPipe } from '../issue-icon/issue-icon.pipe';
import { JiraAdditionalCfgComponent } from '../providers/jira/jira-view-components/jira-cfg/jira-additional-cfg.component';
import { JiraCfg } from '../providers/jira/jira.model';
import { HelpSectionComponent } from '../../../ui/help-section/help-section.component';
import { HelpToggleBtnComponent } from '../../../ui/help-section/help-toggle-btn.component';
import { TranslatePipe } from '@ngx-translate/core';
import { MatSlideToggle } from '@angular/material/slide-toggle';
import { FormlyFieldConfig, FormlyModule } from '@ngx-formly/core';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';
import { IssueLog } from '../../../core/log';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import {
  getSyncDirectionMapping,
  isPushableMapping,
} from '../../../plugins/issue-provider/plugin-sync-direction.util';
import { PluginBridgeService } from '../../../plugins/plugin-bridge.service';
import { PluginService } from '../../../plugins/plugin.service';
import { BUNDLED_PLUGIN_IDS } from '../../../plugins/bundled-plugins.const';
import { renderDataSharingHtml } from '../../../plugins/util/plugin-data-sharing.util';
import { TranslateService } from '@ngx-translate/core';
import { PluginHttpService } from '../../../plugins/issue-provider/plugin-http.service';
import { OAuthFlowConfig, PluginSyncDirection } from '@super-productivity/plugin-api';
import { applyPluginOAuthOverrides } from './plugin-oauth-config-overrides.util';
import { IS_NATIVE_PLATFORM } from '../../../util/is-native-platform';
// Trello is now a plugin — board selection is a dynamic `loadOptions` select field
// ClickUp is now a plugin — no built-in config component needed
import { IssueProviderService } from '../issue-provider.service';
import { ISSUE_PROVIDER_COMMON_FORM_FIELDS } from '../common-issue-form-stuff.const';
import { TagService } from '../../tag/tag.service';
import { ChipListInputComponent } from '../../../ui/chip-list-input/chip-list-input.component';
import { unique } from '../../../util/unique';
import { getErrorTxt } from '../../../util/get-error-text';
import { mergeIssueProviderModelUpdates } from './issue-provider-model-merge.util';
import { CertTrustService } from '../cert-trust.service';
import { withPluginOptionLabels } from '../mapping-helper/plugin-option-labels';
import {
  PLUGIN_OAUTH_TOKEN_KEY_CFG_KEY,
  shouldScopePluginOAuth,
} from '../../../plugins/oauth/plugin-oauth-token-key.util';

type OptionsLoadState = 'idle' | 'loading' | 'loaded' | 'empty' | 'failed';

@Component({
  selector: 'dialog-edit-issue-provider',
  imports: [
    FormsModule,
    MatInputModule,
    NgClass,
    IssueIconPipe,
    JiraAdditionalCfgComponent,
    ReactiveFormsModule,
    MatDialogContent,
    HelpSectionComponent,
    HelpToggleBtnComponent,
    TranslatePipe,
    MatSlideToggle,
    FormlyModule,
    MatDialogActions,
    MatButton,
    MatIcon,
    MatDialogTitle,
    ChipListInputComponent,
  ],
  templateUrl: './dialog-edit-issue-provider.component.html',
  styleUrl: './dialog-edit-issue-provider.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DialogEditIssueProviderComponent {
  readonly T: typeof T = T;
  readonly HelperClasses = HelperClasses;
  readonly d = inject<{
    issueProvider?: IssueProvider;
    issueProviderKey?: IssueProviderKey;
    calendarContextInfoTarget?: CalendarContextInfoTarget;
    isDuplicate?: boolean;
  }>(MAT_DIALOG_DATA);

  isConnectionWorks = signal(false);
  readonly isShowHelp = signal(false);
  isOAuthConnected = signal(false);
  isOAuthConnecting = signal(false);
  optionsLoadState = signal<OptionsLoadState>('idle');
  form = new FormGroup({});
  showLoadOptionsButton = false;

  private _pluginRegistry = inject(PluginIssueProviderRegistryService);
  private _pluginBridge = inject(PluginBridgeService);
  private _pluginHttp = inject(PluginHttpService);
  private _cdr = inject(ChangeDetectorRef);

  issueProviderKey: IssueProviderKey = (this.d.issueProvider?.issueProviderKey ||
    this.d.issueProviderKey) as IssueProviderKey;
  issueProvider?: IssueProvider = this.d.issueProvider;
  isEdit: boolean = !!this.issueProvider && !this.d.isDuplicate;
  private _pluginService = inject(PluginService);
  private _translateService = inject(TranslateService);
  // Shown when the user connects an account: that is the moment they agree to send it data.
  readonly dataSharingHtml: string = this.isEdit ? '' : this._getDataSharingHtml();

  model: Partial<IssueProvider> = this.isEdit
    ? this._migratePluginConfigForEdit({ ...this.issueProvider })
    : this.d.isDuplicate && this.issueProvider
      ? this._migratePluginConfigForEdit({
          ...this.issueProvider,
          id: nanoid(),
          migratedFromProjectId: undefined,
        })
      : ({
          ...ISSUE_PROVIDER_DEFAULT_COMMON_CFG,
          ...(this._pluginRegistry.hasProvider(this.issueProviderKey)
            ? {
                ...MIGRATED_PROVIDER_LEGACY_FIELDS[
                  this.issueProviderKey as MigratedIssueProviderKey
                ],
                pluginId:
                  this._pluginRegistry.getProvider(this.issueProviderKey)?.pluginId ??
                  this.issueProviderKey.replace('plugin:', ''),
                pluginConfig: this._getDefaultPluginConfig(),
                isAutoAddToBacklog:
                  this._pluginRegistry.getProvider(this.issueProviderKey)
                    ?.defaultAutoAddToBacklog ?? false,
              }
            : DEFAULT_ISSUE_PROVIDER_CFGS[
                this.issueProviderKey as BuiltInIssueProviderKey
              ]),
          id: nanoid(),
          isEnabled: true,
          issueProviderKey: this.issueProviderKey,
        } as IssueProviderTypeMap<IssueProviderKey>);

  title: string = this._pluginRegistry.hasProvider(this.issueProviderKey)
    ? this._pluginRegistry.getName(this.issueProviderKey) || this.issueProviderKey
    : ISSUE_PROVIDER_HUMANIZED[this.issueProviderKey as BuiltInIssueProviderKey];

  isAgendaView = this._pluginRegistry.getUseAgendaView(this.issueProviderKey);

  configFormSection: ConfigFormSection<IssueIntegrationCfg> | undefined =
    this._pluginRegistry.hasProvider(this.issueProviderKey)
      ? this._getPluginFormSection()
      : ISSUE_PROVIDER_FORM_CFGS_MAP[this.issueProviderKey as BuiltInIssueProviderKey];

  fields = this.configFormSection?.items ?? [];

  oauthButtons = this._getOAuthButtons();

  private _matDialogRef: MatDialogRef<DialogEditIssueProviderComponent> =
    inject(MatDialogRef);

  private _matDialog = inject(MatDialog);
  private _store = inject(Store);
  private _issueService = inject(IssueService);
  private _snackService = inject(SnackService);
  private _destroyRef = inject(DestroyRef);
  private _issueProviderService = inject(IssueProviderService);
  private _tagService = inject(TagService);
  private _certTrustService = inject(CertTrustService);

  private _isSubmitSuccessful = false;
  private _isClosedOrDestroyed = false;
  tagSuggestions = toSignal(this._tagService.tagsNoMyDayAndNoList$, { initialValue: [] });

  addTag(id: string): void {
    this.model = {
      ...this.model,
      defaultTagIds: unique([...(this.model.defaultTagIds || []), id]),
    };
  }

  addNewTag(title: string): void {
    const id = this._tagService.addTag({ title });
    this.model = {
      ...this.model,
      defaultTagIds: unique([...(this.model.defaultTagIds || []), id]),
    };
  }

  removeTag(id: string): void {
    this.model = {
      ...this.model,
      defaultTagIds: (this.model.defaultTagIds || []).filter((tagId) => tagId !== id),
    };
  }

  constructor() {
    this._initOAuthAndOptions().catch((err) => {
      IssueLog.err(
        '[DialogEditIssueProvider] OAuth init failed',
        getSafeErrorLogMeta(err),
      );
    });
    const onClose = (): void => {
      this._isClosedOrDestroyed = true;
      void this._certTrustService.setPendingConfig(this, null);
      this._cleanupUnsavedOAuthToken().catch((err) => {
        IssueLog.err(
          '[DialogEditIssueProvider] OAuth cleanup failed',
          getSafeErrorLogMeta(err),
        );
      });
    };
    this._matDialogRef
      .beforeClosed()
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe(onClose);
    this._destroyRef.onDestroy(onClose);
  }

  submit(isSkipClose = false): void {
    if (this.form.valid) {
      this.model = this._withSelectedOptionLabels(this.model);
      if (this.isEdit) {
        this._store.dispatch(
          IssueProviderActions.updateIssueProvider({
            issueProvider: {
              id: this.issueProvider!.id,
              changes: mirrorLegacyProviderFields(this.model) as IssueProvider,
            },
          }),
        );
      } else {
        this._store.dispatch(
          IssueProviderActions.addIssueProvider({
            issueProvider: mirrorLegacyProviderFields(this.model) as IssueProvider,
          }),
        );
      }
      this._isSubmitSuccessful = true;
      if (!isSkipClose) {
        this._matDialogRef.close(this.model);
      }
    }
  }

  cancel(): void {
    this._matDialogRef.close();
  }

  duplicate(): void {
    const providerData = structuredClone(this.model) as IssueProvider;
    this._matDialogRef.close();
    this._matDialog.open(DialogEditIssueProviderComponent, {
      restoreFocus: true,
      data: {
        issueProvider: providerData,
        isDuplicate: true,
      },
    });
  }

  formlyModelChange(model: Partial<IssueProvider>): void {
    // Assign Formly's emitted model by reference. Formly runs in immutable mode
    // and emits a clone of the full model, short-circuiting its own rebuild only
    // when it receives that exact reference back (`_modelChangeValue === model`).
    // Running it through mergeIssueProviderModelUpdates() would create a new
    // object, defeat that guard, and — because immutable mode re-clones array
    // field values on every rebuild — spin an infinite
    // rebuild→patchValue→modelChange loop that freezes the app whenever a
    // multiSelect field (e.g. "Calendars to display") holds an array value (#8777).
    // Partial updates from custom cfg components still go through updateModel().
    this.model = model;
    this.isConnectionWorks.set(false);
  }

  customCfgCmpSave(cfgUpdates: IssueIntegrationCfg): void {
    IssueLog.log('Issue provider config component saved updates', {
      issueProviderKey: this.issueProviderKey,
      issueProviderId: this.model.id,
      ...getSafeCfgUpdateLogMeta(cfgUpdates),
    });
    this.updateModel(cfgUpdates);
  }

  updateModel(model: Partial<IssueProvider>): void {
    this.model = mergeIssueProviderModelUpdates(this.model, model);
    this.isConnectionWorks.set(false);
  }

  async testConnection(): Promise<void> {
    try {
      await this._trustModelHosts();
      const isSuccess = await this._issueService.testConnection(
        this.model as IssueProvider,
      );
      this.isConnectionWorks.set(isSuccess);
      if (isSuccess) {
        this._snackService.open({
          type: 'SUCCESS',
          msg: T.F.ISSUE.S.CONNECTION_SUCCESS,
        });
        // Reload dynamic options (e.g. calendar lists) after successful connection
        await this._loadAndSetDynamicOptionsState();
      } else {
        this._snackService.open({
          type: 'ERROR',
          msg: T.F.ISSUE.S.CONNECTION_FAILED,
        });
      }
    } catch (error) {
      this.isConnectionWorks.set(false);
      // Two keys, not one with an "Unknown error" placeholder: the else branch
      // above genuinely has nothing to add, while here there is a real reason to
      // show (#9635, #9636).
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.ISSUE.S.CONNECTION_FAILED_WITH_ERROR,
        translateParams: { errorMsg: this._connectionErrorTxt(error) },
      });
    }
  }

  /** Self-signed hosts must be testable before the provider is saved or enabled (#11097). */
  private _trustModelHosts(): Promise<void> {
    return this._isClosedOrDestroyed
      ? Promise.resolve()
      : this._certTrustService.setPendingConfig(this, this.model);
  }

  /**
   * The status the user asked for in #9635, minus the request URL Angular bakes
   * into `HttpErrorResponse.message`. iCal and CalDAV URLs regularly carry a
   * secret token and are masked on export (`privacy-export.ts`), so they have no
   * business in a toast that ends up in bug-report screenshots — and the URL is
   * the one thing the user already knows, having just typed it in this dialog.
   *
   * Masked via the error's own `url` rather than by matching Angular's wording,
   * so a reworded message still can't leak it.
   */
  private _connectionErrorTxt(error: unknown): string {
    const txt = getErrorTxt(error);
    return error instanceof HttpErrorResponse && error.url
      ? txt.split(error.url).join('…')
      : txt;
  }

  async remove(): Promise<void> {
    if (await this._issueProviderService.confirmAndDelete(this.issueProvider!.id)) {
      this._matDialogRef.close();
    }
  }

  changeEnabled(isEnabled: boolean): void {
    // this.model.isEnabled = isEnabled;
    this.model = {
      ...this.model,
      isEnabled,
    };
    this.submit(true);
    this.isConnectionWorks.set(false);
  }

  async connectOAuth(oauthConfig: OAuthFlowConfig): Promise<void> {
    if (this.isOAuthUnavailableInWeb(oauthConfig)) {
      return;
    }
    const pluginId = this._pluginRegistry.getProvider(this.issueProviderKey)?.pluginId;
    if (!pluginId) {
      return;
    }
    const effectiveOAuthConfig = this._withPluginOAuthOverrides(oauthConfig);
    const tokenKey = shouldScopePluginOAuth(pluginId)
      ? this._getOAuthTokenKey()
      : undefined;
    this.isOAuthConnecting.set(true);
    try {
      await this._pluginBridge.startOAuthFlow(pluginId, effectiveOAuthConfig, tokenKey);
    } catch (e) {
      const detail = (e instanceof Error ? e.message : String(e))
        .replace(/\s+/g, ' ')
        .slice(0, 200);
      IssueLog.err('OAuth connect failed', getSafeErrorLogMeta(e));
      this._snackService.open({
        type: 'ERROR',
        msg: detail ? T.F.ISSUE.S.OAUTH_FAILED_WITH_DETAIL : T.F.ISSUE.S.OAUTH_FAILED,
        translateParams: { detail },
      });
      return;
    } finally {
      if (!this._isClosedOrDestroyed) {
        this.isOAuthConnecting.set(false);
      }
    }
    if (this._isClosedOrDestroyed) {
      await this._cleanupUnsavedOAuthToken();
      return;
    }
    this.isOAuthConnected.set(true);
    this._snackService.open({
      type: 'SUCCESS',
      msg: T.F.ISSUE.S.OAUTH_CONNECTED,
    });
    // _loadDynamicOptions surfaces its own per-field error snacks; failures
    // here must not be reported as OAuth failures (the connection succeeded).
    await this._loadAndSetDynamicOptionsState();
  }

  async disconnectOAuth(): Promise<void> {
    const pluginId = this._pluginRegistry.getProvider(this.issueProviderKey)?.pluginId;
    if (!pluginId) {
      return;
    }
    const tokenKey = shouldScopePluginOAuth(pluginId)
      ? this._getOAuthTokenKey()
      : undefined;
    await this._pluginBridge.clearOAuthToken(pluginId, tokenKey);
    this.isOAuthConnected.set(false);
  }

  protected readonly ICAL_TYPE = ICAL_TYPE;
  protected readonly IS_ANDROID_WEB_VIEW = IS_ANDROID_WEB_VIEW;
  protected readonly IS_ELECTRON = IS_ELECTRON;
  protected readonly IS_WEB_EXTENSION_REQUIRED_FOR_JIRA = IS_WEB_BROWSER;

  protected get isJiraDirectFetchEnabled(): boolean {
    return !!(this.model as Partial<JiraCfg>).allowFetchFallback;
  }

  protected isOAuthUnavailableInWeb(oauthConfig: OAuthFlowConfig): boolean {
    return !IS_ELECTRON && !IS_NATIVE_PLATFORM && !oauthConfig.webClientId;
  }

  /**
   * @returns whether all fields loaded successfully and at least one field has options
   */
  private async _loadDynamicOptions(isQuiet = false): Promise<{
    isSuccess: boolean;
    hasOptions: boolean;
  }> {
    const provider = this._pluginRegistry.getProvider(this.issueProviderKey);
    if (!provider) {
      return { isSuccess: false, hasOptions: false };
    }
    const configFields = this._pluginRegistry.getConfigFields(this.issueProviderKey);
    const dynamicFields = configFields.filter((f) => typeof f.loadOptions === 'function');
    if (!dynamicFields.length) {
      return { isSuccess: true, hasOptions: true };
    }

    await this._trustModelHosts();
    const pluginConfig = this._getPluginConfigForOAuth();
    const http = this._pluginHttp.createHttpHelper(
      () => provider.definition.getHeaders(pluginConfig),
      { allowPrivateNetwork: provider.allowPrivateNetwork },
    );

    let anyFailed = false;
    let hasOptions = false;
    for (const field of dynamicFields) {
      try {
        const options = await field.loadOptions!(
          pluginConfig as Record<string, unknown>,
          http,
        );
        if (options.length > 0) {
          hasOptions = true;
        }
        if (field.allowCustomValue) {
          this._setCustomValueFieldOptions(field.key, options);
        } else {
          const formlyField = this._findFormlyField(
            this.fields as FormlyFieldConfig[],
            'pluginConfig.' + field.key,
          );
          if (formlyField?.templateOptions) {
            formlyField.templateOptions.options = options;
          }
        }
      } catch (e) {
        anyFailed = true;
        IssueLog.err('[DialogEditIssueProvider] loadOptions failed', {
          issueProviderKey: this.issueProviderKey,
          hasFieldKey: !!field.key,
          ...getSafeErrorLogMeta(e),
        });
        if (field.allowCustomValue) {
          this._setCustomValueFieldOptions(field.key, []);
        }
        if (!isQuiet) {
          this._snackService.open({
            type: 'ERROR',
            msg: T.F.ISSUE.S.LOAD_OPTIONS_FAILED,
            translateParams: { fieldKey: field.key },
          });
        }
      }
    }
    // Trigger formly refresh — reassign both fields and model so mat-select
    // re-evaluates display labels for already-selected values.
    this.fields = [...this.fields];
    const currentPluginCfg = (this.model as Record<string, unknown>)['pluginConfig'];
    this.model = currentPluginCfg
      ? {
          ...this.model,
          pluginConfig: { ...(currentPluginCfg as Record<string, unknown>) },
        }
      : { ...this.model };
    return { isSuccess: !anyFailed, hasOptions };
  }

  /**
   * A field with `allowCustomValue` is a select while options exist, with the
   * saved value kept as one of them, and a text input otherwise, so a value
   * the source does not list can still be entered.
   */
  private _setCustomValueFieldOptions(
    key: string,
    options: { label: string; value: string }[],
  ): void {
    const saved = this._getPluginConfigForOAuth()[key];
    const savedOption =
      typeof saved === 'string' && saved && !options.some((o) => o.value === saved)
        ? [{ label: saved, value: saved }]
        : [];
    this.fields = this._replaceFormlyField(
      this.fields as FormlyFieldConfig[],
      'pluginConfig.' + key,
      (f) =>
        options.length
          ? {
              ...f,
              type: 'select',
              templateOptions: {
                ...f.templateOptions,
                options: [...options, ...savedOption],
              },
            }
          : {
              ...f,
              type: 'input',
              templateOptions: {
                ...f.templateOptions,
                options: undefined,
                placeholder: undefined,
                disabled: false,
              },
            },
    ) as typeof this.fields;
  }

  // A new field object: formly renders a changed type only for a new config.
  private _replaceFormlyField(
    fields: FormlyFieldConfig[],
    key: string,
    update: (field: FormlyFieldConfig) => FormlyFieldConfig,
  ): FormlyFieldConfig[] {
    return fields.map((f) =>
      f.key === key
        ? update(f)
        : f.fieldGroup
          ? { ...f, fieldGroup: this._replaceFormlyField(f.fieldGroup, key, update) }
          : f,
    );
  }

  private async _loadAndSetDynamicOptionsState(isQuiet = false): Promise<void> {
    this._setOptionsLoadState('loading');
    const result = await this._loadDynamicOptions(isQuiet);
    this._setOptionsLoadState(
      result.isSuccess ? (result.hasOptions ? 'loaded' : 'empty') : 'failed',
    );
  }

  private _setOptionsLoadState(state: OptionsLoadState): void {
    this.optionsLoadState.set(state);
    this._refreshDynamicOptionFieldStates(state);
    // Use detectChanges() instead of markForCheck() because plugin bridge
    // async calls may resolve outside Zone.js (e.g. Electron IPC).
    this._cdr.detectChanges();
  }

  private _refreshDynamicOptionFieldStates(state: OptionsLoadState): void {
    const configFields = this._pluginRegistry.getConfigFields(this.issueProviderKey);
    const dynamicFields = configFields.filter((f) => typeof f.loadOptions === 'function');
    for (const field of dynamicFields) {
      const formlyField = this._findFormlyField(
        this.fields as FormlyFieldConfig[],
        'pluginConfig.' + field.key,
      );
      if (!formlyField) {
        continue;
      }
      const templateOptions = formlyField.templateOptions;
      // A custom-value field that is a text input takes typed values.
      if (!templateOptions || formlyField.type === 'input') {
        continue;
      }
      const options = templateOptions.options ?? [];
      const hasOptions = Array.isArray(options) && options.length > 0;
      const isDisabled = state === 'loading' || state === 'empty' || !hasOptions;

      templateOptions.disabled = isDisabled;
    }
  }

  private _withSelectedOptionLabels(
    model: Partial<IssueProvider>,
  ): Partial<IssueProvider> {
    const pluginConfig = (model as { pluginConfig?: Record<string, unknown> })
      .pluginConfig;
    if (!pluginConfig) {
      return model;
    }
    const loadedSelects = this._pluginRegistry
      .getConfigFields(this.issueProviderKey)
      .filter((f) => f.type === 'select' && typeof f.loadOptions === 'function')
      .map((f) => ({
        key: f.key,
        options: this._findFormlyField(
          this.fields as FormlyFieldConfig[],
          'pluginConfig.' + f.key,
        )?.templateOptions?.options,
      }));
    if (!loadedSelects.length) {
      return model;
    }
    return {
      ...model,
      pluginConfig: withPluginOptionLabels(pluginConfig, loadedSelects),
    } as Partial<IssueProvider>;
  }

  private _findFormlyField(
    fields: FormlyFieldConfig[],
    key: string,
  ): FormlyFieldConfig | undefined {
    for (const f of fields) {
      if (f.key === key) {
        return f;
      }
      if (f.fieldGroup) {
        const found = this._findFormlyField(f.fieldGroup, key);
        if (found) {
          return found;
        }
      }
    }
    return undefined;
  }

  /**
   * For plugin providers, run any necessary config migrations so the edit dialog
   * displays migrated values instead of showing empty required fields.
   */
  private _migratePluginConfigForEdit(
    model: Partial<IssueProvider>,
  ): Partial<IssueProvider> {
    const pluginConfig = (model as { pluginConfig?: Record<string, unknown> })
      .pluginConfig;
    if (!pluginConfig) return model;
    // Shallow-clone pluginConfig to avoid mutating store state
    const migrated = { ...pluginConfig };
    // Migrate old single-calendar calendarId to multi-calendar config shape
    if (
      migrated['calendarId'] &&
      !((migrated['readCalendarIds'] as string[])?.length > 0)
    ) {
      migrated['readCalendarIds'] = [migrated['calendarId'] as string];
      migrated['writeCalendarId'] = migrated['writeCalendarId'] || migrated['calendarId'];
    }
    const defaultPluginConfig = this._getDefaultPluginConfig();
    const defaultTwoWaySync = defaultPluginConfig['twoWaySync'] as
      | Record<string, PluginSyncDirection>
      | undefined;
    if (defaultTwoWaySync) {
      const provider = this._pluginRegistry.getProvider(this.issueProviderKey);
      const isPushSupported = !!provider?.definition.updateIssue;
      const currentTwoWaySync =
        (migrated['twoWaySync'] as Record<string, PluginSyncDirection> | undefined) ?? {};
      const pullOnlyFields = new Set(
        (provider?.definition.fieldMappings ?? [])
          .filter((m) => !isPushableMapping(m))
          .map((m) => m.taskField as string),
      );
      const normalizedCurrentTwoWaySync = Object.fromEntries(
        Object.entries(currentTwoWaySync).map(([field, direction]) => [
          field,
          this._normalizeSyncDirectionForCapabilities(
            direction,
            isPushSupported && !pullOnlyFields.has(field),
          ),
        ]),
      );
      migrated['twoWaySync'] = {
        ...defaultTwoWaySync,
        ...normalizedCurrentTwoWaySync,
      };
    }
    return { ...model, pluginConfig: migrated } as Partial<IssueProvider>;
  }

  private _getDefaultPluginConfig(): Record<string, unknown> {
    if (!this._pluginRegistry.hasProvider(this.issueProviderKey)) {
      return {};
    }
    const provider = this._pluginRegistry.getProvider(this.issueProviderKey);
    const isPushSupported = !!provider?.definition.updateIssue;
    const fieldMappings = this._pluginRegistry.getFieldMappings(this.issueProviderKey);
    if (!fieldMappings?.length) {
      return {};
    }
    const twoWaySync: Record<string, string> = {};
    for (const m of fieldMappings) {
      twoWaySync[m.taskField] = this._normalizeSyncDirectionForCapabilities(
        m.defaultDirection as PluginSyncDirection,
        isPushSupported && isPushableMapping(m),
      );
    }
    return { twoWaySync };
  }

  private _normalizeSyncDirectionForCapabilities(
    direction: PluginSyncDirection,
    isPushSupported: boolean,
  ): PluginSyncDirection {
    if (!isPushSupported && (direction === 'pushOnly' || direction === 'both')) {
      return 'pullOnly';
    }
    return direction;
  }

  private _getPluginFormSection(): ConfigFormSection<IssueIntegrationCfg> | undefined {
    const pluginKey = this.issueProviderKey;
    const configFields = this._pluginRegistry.getConfigFields(pluginKey);
    const fieldMappings = this._pluginRegistry.getFieldMappings(pluginKey);
    if (!configFields?.length && !fieldMappings?.length) {
      return undefined;
    }

    const isAgendaView = this._pluginRegistry.getUseAgendaView(pluginKey);

    const regularFields = configFields.filter(
      (f) => !f.advanced && f.type !== 'oauthButton',
    );
    const advancedFields = configFields.filter(
      (f) => f.advanced && f.type !== 'oauthButton',
    );

    const items = regularFields.map((f) =>
      this._mapPluginConfigField(f),
    ) as LimitedFormlyFieldConfig<IssueIntegrationCfg>[];

    // For agenda-view providers (e.g. Google Calendar), skip generic issue provider
    // fields (auto-import, polling, default note) and two-way sync config — the
    // ownership model makes them unnecessary.
    const advancedFieldGroup = isAgendaView
      ? advancedFields.map((f) => this._mapPluginConfigField(f))
      : [
          ...(ISSUE_PROVIDER_COMMON_FORM_FIELDS as any[]),
          ...advancedFields.map((f) => this._mapPluginConfigField(f)),
        ];

    if (advancedFieldGroup.length) {
      items.push({
        type: 'collapsible' as any,
        props: { label: T.F.ISSUE.DIALOG.ADVANCED_CONFIG },
        fieldGroup: advancedFieldGroup,
      } as any);
    }

    if (!isAgendaView && fieldMappings?.length) {
      items.push(this._buildTwoWaySyncSection(pluginKey, fieldMappings) as any);
    }

    return {
      title: this.title,
      key: 'EMPTY' as ConfigFormSection<IssueIntegrationCfg>['key'],
      items,
    };
  }

  private _mapPluginConfigField(f: {
    key: string;
    type: string;
    label: string;
    required?: boolean;
    description?: string;
    url?: string;
    pattern?: string;
    options?: { value: string; label: string }[];
    showIf?: string;
    loadOptions?: unknown;
    allowCustomValue?: boolean;
  }): unknown {
    if (f.type === 'link') {
      return {
        type: 'link',
        props: { url: f.url ?? f.key, txt: f.label },
      };
    }
    const formlyType =
      f.type === 'checkbox'
        ? 'checkbox'
        : f.type === 'select' || f.type === 'multiSelect'
          ? 'select'
          : f.type === 'textarea'
            ? 'textarea'
            : 'input';
    return {
      key: ('pluginConfig.' + f.key) as keyof IssueIntegrationCfg,
      type: formlyType,
      ...(f.showIf
        ? {
            hideExpression: (m: Record<string, unknown>) =>
              !(m['pluginConfig'] as Record<string, unknown> | undefined)?.[f.showIf!],
          }
        : {}),
      templateOptions: {
        label: f.label,
        required: f.required ?? false,
        ...(f.description ? { description: f.description } : {}),
        ...(f.type === 'password' ? { type: 'password' } : {}),
        ...(f.type === 'select' || f.type === 'multiSelect'
          ? {
              options: f.options,
              ...(f.loadOptions
                ? {
                    disabled: true,
                    placeholder: T.F.ISSUE.DIALOG.LOAD_OPTIONS_FIRST,
                  }
                : {}),
            }
          : {}),
        ...(f.type === 'multiSelect' ? { multiple: true } : {}),
        ...(f.pattern ? { pattern: f.pattern } : {}),
      },
    };
  }

  private _buildTwoWaySyncSection(
    pluginKey: IssueProviderKey,
    fieldMappings: {
      taskField: string;
      issueField: string;
      defaultDirection: string;
      isPullOnly?: boolean;
      isDirectEditPush?: boolean;
    }[],
  ): unknown {
    const provider = this._pluginRegistry.getProvider(pluginKey);
    const isPushSupported = !!provider?.definition.updateIssue;
    const pullDirectionOptions = [
      { value: 'off', label: T.F.ISSUE.TWO_WAY_SYNC.OFF },
      { value: 'pullOnly', label: T.F.ISSUE.TWO_WAY_SYNC.PULL_ONLY },
    ];
    const syncDirectionOptions = [
      ...pullDirectionOptions,
      ...(isPushSupported
        ? [
            { value: 'pushOnly', label: T.F.ISSUE.TWO_WAY_SYNC.PUSH_ONLY },
            { value: 'both', label: T.F.ISSUE.TWO_WAY_SYNC.BOTH },
          ]
        : []),
    ];
    const TASK_FIELD_LABELS: Record<string, string> = {
      isDone: T.F.ISSUE.TWO_WAY_SYNC.STATUS,
      title: T.F.ISSUE.TWO_WAY_SYNC.TITLE,
      notes: T.F.ISSUE.TWO_WAY_SYNC.NOTES,
      dueDay: T.F.ISSUE.TWO_WAY_SYNC.DUE_DAY,
      dueWithTime: T.F.ISSUE.TWO_WAY_SYNC.DUE_WITH_TIME,
      timeEstimate: T.F.ISSUE.TWO_WAY_SYNC.TIME_ESTIMATE,
      tagIds: T.F.ISSUE.TWO_WAY_SYNC.TAGS,
      deadlineDay: T.F.ISSUE.TWO_WAY_SYNC.DEADLINE_DAY,
      deadlineWithTime: T.F.ISSUE.TWO_WAY_SYNC.DEADLINE_WITH_TIME,
    };
    // A pull-only date pair shares the first mapping's direction: one select.
    const directionMappings = fieldMappings.filter(
      (m) => getSyncDirectionMapping(m, fieldMappings) === m,
    );
    const syncFields: any[] = directionMappings.map((m) => ({
      key: ('pluginConfig.twoWaySync.' + m.taskField) as keyof IssueIntegrationCfg,
      type: 'select' as const,
      props: {
        label: TASK_FIELD_LABELS[m.taskField] ?? m.taskField,
        options: isPushableMapping(m) ? syncDirectionOptions : pullDirectionOptions,
        ...(m.isDirectEditPush && isPushSupported
          ? { description: T.F.ISSUE.TWO_WAY_SYNC.DIRECT_EDIT_PUSH_DESCRIPTION }
          : {}),
      },
    }));
    if (provider?.definition.createIssue) {
      syncFields.push({
        key: 'pluginConfig.isAutoCreateIssues',
        type: 'checkbox',
        expressions: {
          // eslint-disable-next-line @typescript-eslint/naming-convention
          'props.disabled': '!model.defaultProjectId',
        },
        props: {
          label: T.F.ISSUE.TWO_WAY_SYNC.AUTO_CREATE_ISSUES,
          description: T.F.ISSUE.TWO_WAY_SYNC.AUTO_CREATE_ISSUES_DESCRIPTION,
        },
      });
    }
    if (provider?.definition.fieldMappings?.some((m) => m.taskField === 'tagIds')) {
      syncFields.push({
        key: 'pluginConfig.isAutoCreateTags',
        type: 'checkbox',
        props: {
          label: T.F.ISSUE.TWO_WAY_SYNC.AUTO_CREATE_TAGS,
          description: T.F.ISSUE.TWO_WAY_SYNC.AUTO_CREATE_TAGS_DESCRIPTION,
        },
      });
    }
    return {
      type: 'collapsible',
      props: { label: T.F.ISSUE.TWO_WAY_SYNC.SECTION },
      fieldGroup: syncFields,
    };
  }

  private _getPluginConfigForOAuth(): Record<string, unknown> {
    const pluginConfig = ((this.model as Record<string, unknown>)['pluginConfig'] ||
      {}) as Record<string, unknown>;
    const provider = this._pluginRegistry.getProvider(this.issueProviderKey);
    const tokenKey =
      provider && shouldScopePluginOAuth(provider.pluginId)
        ? this._getOAuthTokenKey()
        : undefined;
    return tokenKey
      ? { ...pluginConfig, [PLUGIN_OAUTH_TOKEN_KEY_CFG_KEY]: tokenKey }
      : pluginConfig;
  }

  private _getOAuthTokenKey(): string | undefined {
    return this.oauthButtons.length ? this.model.id : undefined;
  }

  private _withPluginOAuthOverrides(oauthConfig: OAuthFlowConfig): OAuthFlowConfig {
    return applyPluginOAuthOverrides(
      oauthConfig,
      ((this.model as Record<string, unknown>)['pluginConfig'] || {}) as Record<
        string,
        unknown
      >,
      IS_ELECTRON,
    );
  }

  private _getOAuthButtons(): {
    label: string;
    oauthConfig: OAuthFlowConfig;
  }[] {
    if (!this._pluginRegistry.hasProvider(this.issueProviderKey)) {
      return [];
    }
    const configFields = this._pluginRegistry.getConfigFields(this.issueProviderKey);
    return configFields
      .filter((f) => f.type === 'oauthButton' && f.oauthConfig)
      .map((f) => ({ label: f.label, oauthConfig: f.oauthConfig! }));
  }

  private async _initOAuthAndOptions(): Promise<void> {
    const provider = this._pluginRegistry.getProvider(this.issueProviderKey);
    if (!provider) {
      return;
    }
    const tokenKey = shouldScopePluginOAuth(provider.pluginId)
      ? this._getOAuthTokenKey()
      : undefined;
    const hasTokens = await this._pluginBridge.restoreAndCheckOAuthTokens(
      provider.pluginId,
      tokenKey,
    );
    if (this._isClosedOrDestroyed) {
      return;
    }
    this.isOAuthConnected.set(hasTokens);
    if (hasTokens) {
      await this._loadAndSetDynamicOptionsState();
    } else {
      // For non-OAuth plugins (e.g. CalDAV with Basic Auth), show a "Load Calendars"
      // button and attempt to load dynamic options if credentials are already saved.
      const configFields = this._pluginRegistry.getConfigFields(this.issueProviderKey);
      const hasLoadOptions = configFields.some(
        (f) => typeof f.loadOptions === 'function',
      );
      const hasNoOAuth = !configFields.some((f) => f.type === 'oauthButton');
      if (hasLoadOptions && hasNoOAuth) {
        this.showLoadOptionsButton = true;
        if (this.isEdit) {
          // Not asked for by the user: a failure shows only the inline status.
          await this._loadAndSetDynamicOptionsState(true);
        }
      }
    }
  }

  private async _cleanupUnsavedOAuthToken(): Promise<void> {
    const provider = this._pluginRegistry.getProvider(this.issueProviderKey);
    if (
      this.isEdit ||
      this._isSubmitSuccessful ||
      !provider ||
      !shouldScopePluginOAuth(provider.pluginId)
    ) {
      return;
    }
    const tokenKey = this._getOAuthTokenKey();
    if (!tokenKey) {
      return;
    }
    await this._pluginBridge.clearOAuthToken(provider.pluginId, tokenKey);
    this.isOAuthConnected.set(false);
  }

  async loadDynamicOptions(): Promise<void> {
    await this._loadAndSetDynamicOptionsState();
  }

  private _getDataSharingHtml(): string {
    const pluginId = this._pluginRegistry.getProvider(this.issueProviderKey)?.pluginId;
    const manifest =
      pluginId && this._pluginService.pluginStates().get(pluginId)?.manifest;
    if (!manifest) {
      return '';
    }
    return renderDataSharingHtml(
      manifest,
      { isBundled: BUNDLED_PLUGIN_IDS.has(manifest.id) },
      (key, params) => this._translateService.instant(key, params),
    );
  }
}

const CREDENTIAL_LIKE_CFG_KEY_RE = /token|secret|key|password|auth|credential/i;

const getSafeCfgUpdateLogMeta = (
  cfgUpdates: IssueIntegrationCfg,
): {
  updateCount: number;
  hasCredentialLikeUpdate: boolean;
  hasPluginConfigUpdate: boolean;
  hasDefaultNoteUpdate: boolean;
  hasDefaultProjectUpdate: boolean;
  defaultTagUpdateCount: number;
} => {
  const cfgUpdateRecord = cfgUpdates as unknown as Record<string, unknown>;
  const updateKeys = Object.keys(cfgUpdateRecord);
  const defaultTagIds = cfgUpdateRecord['defaultTagIds'];

  return {
    updateCount: updateKeys.length,
    hasCredentialLikeUpdate: hasCredentialLikeCfgKey(cfgUpdateRecord, new WeakSet()),
    hasPluginConfigUpdate: updateKeys.includes('pluginConfig'),
    hasDefaultNoteUpdate: updateKeys.includes('defaultNote'),
    hasDefaultProjectUpdate: updateKeys.includes('defaultProjectId'),
    defaultTagUpdateCount: Array.isArray(defaultTagIds) ? defaultTagIds.length : 0,
  };
};

const hasCredentialLikeCfgKey = (value: unknown, seen: WeakSet<object>): boolean => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);

  return Object.entries(value as Record<string, unknown>).some(
    ([key, nestedValue]) =>
      CREDENTIAL_LIKE_CFG_KEY_RE.test(key) || hasCredentialLikeCfgKey(nestedValue, seen),
  );
};

const getSafeErrorLogMeta = (
  e: unknown,
): {
  errorName: string;
  errorCode?: string | number;
} => {
  const errorName =
    e instanceof Error
      ? e.name
      : typeof e === 'object' && e !== null && 'name' in e && typeof e.name === 'string'
        ? e.name
        : 'UnknownError';
  const errorCode =
    typeof e === 'object' &&
    e !== null &&
    'code' in e &&
    (typeof e.code === 'string' || typeof e.code === 'number')
      ? e.code
      : undefined;

  return errorCode === undefined ? { errorName } : { errorName, errorCode };
};
