import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, importProvidersFrom } from '@angular/core';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { FieldType, provideFormlyConfig } from '@ngx-formly/core';
import { defer, of } from 'rxjs';
import { FormlyConfigModule } from '../../../ui/formly-config.module';
import { DialogSyncCfgComponent } from './dialog-sync-cfg.component';
import { SyncConfigService } from '../sync-config.service';
import { SyncWrapperService } from '../sync-wrapper.service';
import { SyncProviderManager } from '../../../op-log/sync-providers/provider-manager.service';
import { GlobalConfigService } from '../../../features/config/global-config.service';
import { SyncProviderId } from '../../../op-log/sync-providers/provider.const';
import { SyncConfig } from '../../../features/config/global-config.model';
import { DEFAULT_GLOBAL_CONFIG } from '../../../features/config/default-global-config.const';
import { SnackService } from '../../../core/snack/snack.service';
import { SyncLocalStateService } from '../../../op-log/sync/sync-local-state.service';
import { CertTrustService } from '../../../features/issue/cert-trust.service';

type Section = Record<string, unknown>;

/** The real block needs the task and op-log services; it holds no form values. */
@Component({ selector: 'agent-capture-settings-stub', template: '' })
class AgentCaptureSettingsStubComponent extends FieldType {}

/**
 * Renders the real sync form: whether a loaded value reaches the user, and
 * survives save(), is decided by Formly and not by the component's model.
 */
describe('DialogSyncCfgComponent provider switch (real form)', () => {
  let fixture: ComponentFixture<DialogSyncCfgComponent>;
  let component: DialogSyncCfgComponent;
  let updateSettings: jasmine.Spy;
  /** What the dialog is opened with. */
  let formCfg: SyncConfig;
  let stored: Partial<Record<SyncProviderId, Section>>;

  const WEBDAV: Section = {
    baseUrl: 'https://dav.example.com/',
    userName: 'dav-user',
    password: 'dav-pass',
    syncFolderPath: 'dav-folder',
  };
  const NEXTCLOUD: Section = {
    serverUrl: 'https://cloud.example.com',
    userName: 'cloud-user',
    loginName: 'cloud-login',
    password: 'cloud-pass',
    syncFolderPath: 'cloud-folder',
  };
  const SUPER_SYNC: Section = {
    baseUrl: 'https://sync.example.com',
    accessToken: 'stored-token',
  };
  // `useCustomApp` is only rendered in builds with an official client id.
  const ONE_DRIVE: Section = {
    clientId: 'stored-client',
    tenantId: 'stored-tenant',
    syncFolderPath: 'one-folder',
  };
  const LOCAL_FILE: Section = { safFolderUri: 'content://stored-folder' };

  const GLOBAL_CFG = {
    isEnabled: true,
    syncProvider: SyncProviderId.WebDAV,
    syncInterval: 900000,
    isManualSyncOnly: false,
    isCompressionEnabled: true,
  } as SyncConfig;

  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
  };

  const pick = async (providerId: SyncProviderId): Promise<void> => {
    component.form.get('syncProvider')?.setValue(providerId as never);
    fixture.detectChanges();
    await settle();
  };

  const edit = (path: string, value: unknown): void => {
    const control = component.form.get(path);
    if (!control) throw new Error(`${path} is not shown`);
    control.setValue(value as never);
    control.markAsDirty();
  };

  // Formly only tracks rendered fields. The section remembers its state across
  // dialogs, so a blind click could collapse it again.
  const expandAdvanced = async (): Promise<void> => {
    const section = fixture.nativeElement.querySelector('formly-collapsible');
    if (!section.classList.contains('isExpanded')) {
      section.querySelector('.collapsible-header').click();
      await settle();
    }
  };

  const saved = async (): Promise<SyncConfig> => {
    await component.save();
    return updateSettings.calls.mostRecent().args[0];
  };

  const openDialog = async (): Promise<void> => {
    fixture = TestBed.createComponent(DialogSyncCfgComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await settle();
  };

  beforeEach(async () => {
    formCfg = {
      ...DEFAULT_GLOBAL_CONFIG.sync,
      ...GLOBAL_CFG,
      webDav: WEBDAV,
    } as SyncConfig;
    stored = {
      [SyncProviderId.WebDAV]: WEBDAV,
      [SyncProviderId.Nextcloud]: NEXTCLOUD,
      [SyncProviderId.SuperSync]: SUPER_SYNC,
      [SyncProviderId.OneDrive]: ONE_DRIVE,
      [SyncProviderId.LocalFile]: LOCAL_FILE,
    };
    updateSettings = jasmine.createSpy('updateSettingsFromForm').and.resolveTo();
    const wrapper = jasmine.createSpyObj('SyncWrapperService', [
      'configuredAuthForSyncProviderIfNecessary',
      'sync',
      'markPromptEncryptionAfterSetupSync',
      'forceUpload',
    ]);
    wrapper.configuredAuthForSyncProviderIfNecessary.and.resolveTo({
      wasConfigured: false,
    });
    wrapper.sync.and.resolveTo();
    const certTrust = jasmine.createSpyObj('CertTrustService', ['setPendingConfig']);
    certTrust.setPendingConfig.and.resolveTo();

    await TestBed.configureTestingModule({
      imports: [DialogSyncCfgComponent],
      providers: [
        provideTranslateService(),
        provideNoopAnimations(),
        importProvidersFrom(FormlyConfigModule),
        provideFormlyConfig({
          types: [
            {
              name: 'agent-capture-settings',
              component: AgentCaptureSettingsStubComponent,
            },
          ],
        }),
        {
          provide: MatDialogRef,
          useValue: jasmine.createSpyObj('MatDialogRef', ['close']),
        },
        {
          provide: MatDialog,
          useValue: { open: () => ({ afterClosed: () => of(undefined) }) },
        },
        {
          provide: SyncConfigService,
          useValue: {
            updateSettingsFromForm: updateSettings,
            syncSettingsForm$: defer(() => of(formCfg)),
          },
        },
        { provide: SyncWrapperService, useValue: wrapper },
        {
          provide: SyncProviderManager,
          useValue: {
            getProviderById: async (id: SyncProviderId) => ({
              id,
              isReady: async () => true,
              privateCfg: {
                load: async () => stored[id] ?? null,
                setComplete: async () => undefined,
              },
            }),
            notifyProviderTargetChanged: () => undefined,
          },
        },
        { provide: GlobalConfigService, useValue: { sync$: of(GLOBAL_CFG) } },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        {
          provide: SyncLocalStateService,
          useValue: { confirmOverwriteOfUndecryptableRemoteOps: () => true },
        },
        { provide: CertTrustService, useValue: certTrust },
      ],
    }).compileComponents();

    await openDialog();
  });

  const CASES: [SyncProviderId, keyof SyncConfig, Section][] = [
    [SyncProviderId.Nextcloud, 'nextcloud', NEXTCLOUD],
    [SyncProviderId.SuperSync, 'superSync', SUPER_SYNC],
    [SyncProviderId.OneDrive, 'oneDrive', ONE_DRIVE],
  ];
  CASES.forEach(([providerId, prop, section]) => {
    it(`shows and saves the stored ${providerId} settings`, async () => {
      await pick(providerId);

      expect(component.form.get(prop as string)?.value as unknown).toEqual(
        jasmine.objectContaining(section),
      );
      expect((await saved())[prop] as unknown as Section).toEqual(
        jasmine.objectContaining(section),
      );
    });
  });

  it('hands the stored LocalFile folder to the form', async () => {
    await pick(SyncProviderId.LocalFile);

    // Its only stored form field is rendered on Android alone, so this covers
    // the model that Formly receives.
    expect(component._tmpUpdatedCfg.localFileSync as unknown).toEqual(LOCAL_FILE);
  });

  it('keeps unsaved SuperSync edits when switching away and back', async () => {
    await pick(SyncProviderId.SuperSync);
    edit('superSync.accessToken', 'edited-token');
    await pick(SyncProviderId.WebDAV);
    await pick(SyncProviderId.SuperSync);

    expect((await saved()).superSync as unknown as Section).toEqual(
      jasmine.objectContaining({ ...SUPER_SYNC, accessToken: 'edited-token' }),
    );
  });

  it('keeps unsaved shared settings on a detour through SuperSync', async () => {
    await expandAdvanced();
    edit('isManualSyncOnly', true);
    edit('isCompressionEnabled', false);
    await pick(SyncProviderId.SuperSync);
    await pick(SyncProviderId.Nextcloud);

    const cfg = await saved();
    expect(cfg.isManualSyncOnly).toBeTrue();
    expect(cfg.isCompressionEnabled).toBeFalse();
    expect(cfg.nextcloud as unknown as Section).toEqual(
      jasmine.objectContaining(NEXTCLOUD),
    );
  });

  it('does not save an unsaved shared edit with SuperSync, which hides it', async () => {
    await expandAdvanced();
    edit('isCompressionEnabled', false);
    // No detectChanges: the load can finish before Formly hides the field.
    component.form.get('syncProvider')?.setValue(SyncProviderId.SuperSync as never);
    await new Promise((resolve) => setTimeout(resolve));

    expect((await saved()).isCompressionEnabled).toBeTrue();
  });

  // Turning this on starts a one-way migration of the sync folder. The stored
  // config has no value for it until the user sets one.
  it('does not save an unsaved split-file edit with SuperSync', async () => {
    await expandAdvanced();
    edit('isUseSplitSyncFiles', true);
    await pick(SyncProviderId.SuperSync);

    expect((await saved()).isUseSplitSyncFiles).toBeUndefined();
  });

  it('keeps an unsaved split-file edit on a detour through SuperSync', async () => {
    await expandAdvanced();
    edit('isUseSplitSyncFiles', true);
    await pick(SyncProviderId.SuperSync);
    await pick(SyncProviderId.Nextcloud);

    expect((await saved()).isUseSplitSyncFiles).toBeTrue();
  });

  it('keeps the shared settings when saving Dropbox, which has no own fields', async () => {
    await pick(SyncProviderId.Dropbox);

    const cfg = await saved();
    expect(cfg.syncProvider).toBe(SyncProviderId.Dropbox);
    expect(cfg.syncInterval).toBe(900000);
    expect(cfg.isCompressionEnabled).toBeTrue();
  });

  it('shows the encryption controls again after switching away and back', async () => {
    fixture.destroy();
    stored[SyncProviderId.WebDAV] = {
      ...WEBDAV,
      encryptKey: 'dav-key',
      isEncryptionEnabled: true,
    };
    formCfg = {
      ...formCfg,
      encryptKey: 'dav-key',
      isEncryptionEnabled: true,
    } as SyncConfig;
    await openDialog();
    const changePassword = (): HTMLElement | null =>
      fixture.nativeElement.querySelector('.e2e-change-password-btn button');
    expect(changePassword()).not.toBeNull();

    await pick(SyncProviderId.Nextcloud);
    expect(changePassword()).toBeNull();
    expect(component._tmpUpdatedCfg.encryptKey).toBe('');

    await pick(SyncProviderId.WebDAV);
    expect(changePassword()).not.toBeNull();
    expect((await saved()).encryptKey).toBe('dav-key');
  });

  it('keeps the stored sync interval when saving SuperSync', async () => {
    await pick(SyncProviderId.SuperSync);

    expect((await saved()).syncInterval).toBe(900000);
  });

  it('keeps what is typed while the stored settings load', async () => {
    component.form.get('syncProvider')?.setValue(SyncProviderId.Nextcloud as never);
    fixture.detectChanges();
    edit('nextcloud.password', 'typed-pass');
    await settle();

    expect((await saved()).nextcloud as unknown as Section).toEqual(
      jasmine.objectContaining({ ...NEXTCLOUD, password: 'typed-pass' }),
    );
  });

  it('keeps focus and caret when the stored settings arrive', async () => {
    document.body.appendChild(fixture.nativeElement);
    component.form.get('syncProvider')?.setValue(SyncProviderId.Nextcloud as never);
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector(
      'input[id*="_serverUrl_"]',
    );
    input.focus();
    input.value = 'https://new';
    input.dispatchEvent(new Event('input'));
    input.setSelectionRange(5, 5);
    await settle();

    const active = document.activeElement as HTMLInputElement;
    expect(active.id).toBe(input.id);
    expect(active.value).toBe('https://new');
    expect(active.selectionStart).toBe(5);
  });

  it('keeps focus on the provider select, e.g. when changed by arrow key', async () => {
    document.body.appendChild(fixture.nativeElement);
    const select: HTMLElement = fixture.nativeElement.querySelector('mat-select');
    select.focus();
    await pick(SyncProviderId.Nextcloud);

    expect(document.activeElement?.id).toBe(select.id);
  });

  it('keeps shared settings edited while the stored settings load', async () => {
    await expandAdvanced();
    component.form.get('syncProvider')?.setValue(SyncProviderId.Nextcloud as never);
    fixture.detectChanges();
    edit('isManualSyncOnly', true);
    await settle();

    expect((await saved()).isManualSyncOnly).toBeTrue();
  });

  it('restores the stored shared settings when SuperSync was active', async () => {
    fixture.destroy();
    formCfg = {
      ...formCfg,
      syncProvider: SyncProviderId.SuperSync,
      superSync: SUPER_SYNC,
    } as SyncConfig;
    await openDialog();
    await pick(SyncProviderId.Nextcloud);

    const cfg = await saved();
    expect(cfg.syncInterval).toBe(900000);
    expect(cfg.isCompressionEnabled).toBeTrue();
  });

  it('keeps the defaults for a provider that was never configured', async () => {
    stored = { [SyncProviderId.WebDAV]: WEBDAV };
    await pick(SyncProviderId.Nextcloud);

    expect(component.form.get('nextcloud.syncFolderPath')?.value as unknown).toBe(
      'super-productivity',
    );
    expect(component.form.get('nextcloud.serverUrl')?.value as unknown).toBeFalsy();
  });
});
