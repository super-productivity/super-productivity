import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormlyModule } from '@ngx-formly/core';
import { TranslateModule } from '@ngx-translate/core';
import {
  canUseClaudeDesktopExtension,
  CLAUDE_DESKTOP_EXTENSION_URL,
  FormlyAssistantAccessSettingsComponent,
} from './formly-assistant-access-settings.component';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { AssistantAccessState } from '../../../../electron/shared-with-frontend/assistant-access.model';

describe('FormlyAssistantAccessSettingsComponent', () => {
  let fixture: ComponentFixture<FormlyAssistantAccessSettingsComponent>;
  let component: FormlyAssistantAccessSettingsComponent;
  let snackServiceSpy: jasmine.SpyObj<SnackService>;

  const state = (
    overrides: Partial<AssistantAccessState> = {},
  ): AssistantAccessState => ({
    isEnabled: true,
    scopes: [],
    hasCredential: false,
    isListening: true,
    port: 3876,
    ...overrides,
  });

  const setEa = (api: Record<string, unknown>): void => {
    (window as unknown as { ea: unknown }).ea = {
      getAssistantAccessState: jasmine.createSpy().and.resolveTo(state()),
      ...api,
    };
  };

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    snackServiceSpy = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    await TestBed.configureTestingModule({
      imports: [
        FormlyAssistantAccessSettingsComponent,
        FormlyModule.forRoot(),
        TranslateModule.forRoot(),
      ],
      providers: [{ provide: SnackService, useValue: snackServiceSpy }],
    }).compileComponents();

    fixture = TestBed.createComponent(FormlyAssistantAccessSettingsComponent);
    component = fixture.componentInstance;
    component.field = { props: {}, templateOptions: {} } as never;
  });

  afterEach(() => {
    delete (window as unknown as { ea?: unknown }).ea;
  });

  it('hides everything but the switch while access is off', async () => {
    setEa({
      getAssistantAccessState: jasmine
        .createSpy()
        .and.resolveTo(state({ isEnabled: false, isListening: false })),
    });
    fixture.detectChanges();
    await settle();

    expect(component.isEnabled()).toBe(false);
    expect(fixture.nativeElement.querySelector('.scope')).toBeNull();
    expect(fixture.nativeElement.querySelector('.snippet')).toBeNull();
  });

  it('switches access on over IPC', async () => {
    const setAssistantAccessEnabled = jasmine
      .createSpy()
      .and.resolveTo(state({ isEnabled: true }));
    setEa({
      getAssistantAccessState: jasmine
        .createSpy()
        .and.resolveTo(state({ isEnabled: false })),
      setAssistantAccessEnabled,
    });
    fixture.detectChanges();
    await settle();

    await component.toggle(true);

    expect(setAssistantAccessEnabled).toHaveBeenCalledOnceWith(true);
    expect(component.isEnabled()).toBe(true);
  });

  it('revoking read access also revokes notes access', async () => {
    const setAssistantAccessScopes = jasmine
      .createSpy()
      .and.callFake(async (scopes) => state({ scopes }));
    setEa({
      getAssistantAccessState: jasmine
        .createSpy()
        .and.resolveTo(
          state({ scopes: ['tasks:read', 'tasks:read_notes', 'tasks:capture'] }),
        ),
      setAssistantAccessScopes,
    });
    fixture.detectChanges();
    await settle();

    await component.setScope('tasks:read', false);

    expect(setAssistantAccessScopes).toHaveBeenCalledOnceWith(['tasks:capture']);
  });

  it('grants time tracking from its own checkbox, without read access', async () => {
    const setAssistantAccessScopes = jasmine
      .createSpy()
      .and.callFake(async (scopes) => state({ scopes }));
    setEa({
      getAssistantAccessState: jasmine
        .createSpy()
        .and.resolveTo(state({ scopes: ['tasks:capture'] })),
      setAssistantAccessScopes,
    });
    fixture.detectChanges();
    await settle();

    const checkbox = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll('mat-checkbox'),
    ).find((el) => el.textContent?.includes(T.GCF.MISC.ASSISTANT_ACCESS_SCOPE_TRACK));
    expect(checkbox).toBeDefined();
    checkbox?.querySelector('input')?.click();
    await settle();

    expect(setAssistantAccessScopes).toHaveBeenCalledOnceWith([
      'tasks:capture',
      'tasks:track',
    ]);
  });

  it('shows a generated key once and puts it into the setup snippets', async () => {
    setEa({
      rotateAssistantAccessCredential: jasmine.createSpy().and.resolveTo({
        credential: 'sp_mcp_NEWKEY',
        state: state({ hasCredential: true }),
      }),
    });
    fixture.detectChanges();
    await settle();
    expect(component.claudeCodeSnippet()).toContain('<ACCESS_KEY>');

    await component.generateKey();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.key-value').value).toBe('sp_mcp_NEWKEY');
    expect(component.claudeCodeSnippet()).toContain(
      'http://127.0.0.1:3876/mcp --header "Authorization: Bearer sp_mcp_NEWKEY"',
    );
    expect(JSON.parse(component.jsonSnippet())).toEqual({
      mcpServers: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'super-productivity': {
          type: 'http',
          url: 'http://127.0.0.1:3876/mcp',
          headers: { Authorization: 'Bearer sp_mcp_NEWKEY' },
        },
      },
    });
  });

  it('uses the port main reports in the setup snippets', async () => {
    // The default until the state arrives.
    expect(component.url()).toBe('http://127.0.0.1:3876/mcp');

    setEa({
      getAssistantAccessState: jasmine.createSpy().and.resolveTo(state({ port: 3877 })),
    });
    fixture.detectChanges();
    await settle();

    expect(component.url()).toBe('http://127.0.0.1:3877/mcp');
    expect(component.claudeCodeSnippet()).toContain('http://127.0.0.1:3877/mcp --header');
    expect(JSON.parse(component.jsonSnippet()).mcpServers['super-productivity'].url).toBe(
      'http://127.0.0.1:3877/mcp',
    );
  });

  it('reports a change that could not be saved', async () => {
    setEa({
      setAssistantAccessEnabled: jasmine.createSpy().and.rejectWith(new Error('EACCES')),
    });
    fixture.detectChanges();
    await settle();

    await component.toggle(false);

    expect(snackServiceSpy.open).toHaveBeenCalledWith({
      type: 'ERROR',
      msg: T.GCF.MISC.ASSISTANT_ACCESS_SAVE_ERROR,
    });
    expect(component.isBusy()).toBe(false);
  });

  it('puts the switch and a permission back when the change could not be saved', async () => {
    setEa({
      setAssistantAccessEnabled: jasmine.createSpy().and.rejectWith(new Error('EACCES')),
      setAssistantAccessScopes: jasmine.createSpy().and.rejectWith(new Error('EACCES')),
    });
    fixture.detectChanges();
    await settle();
    const inputs: HTMLInputElement[] = Array.from(
      fixture.nativeElement.querySelectorAll('mat-checkbox input'),
    );
    const [enabledInput, readInput] = inputs;

    // The app renders after every click; without that the boxes' own bindings
    // never see the clicked state and resetting them would write nothing.
    readInput.click();
    fixture.detectChanges();
    await settle();
    enabledInput.click();
    fixture.detectChanges();
    await settle();

    expect(readInput.checked).toBe(false);
    expect(enabledInput.checked).toBe(true);
  });

  it('offers the Claude Desktop extension only where Claude Desktop can use it', () => {
    for (const channel of ['win-nsis', 'win-portable', 'win-store', 'mac-dmg'] as const) {
      expect(canUseClaudeDesktopExtension(channel)).withContext(channel).toBe(true);
    }
    for (const channel of [
      'mac-store',
      'linux-appimage',
      'linux-snap',
      'linux-flatpak',
      'linux-native',
      null,
      undefined,
    ] as const) {
      expect(canUseClaudeDesktopExtension(channel))
        .withContext(String(channel))
        .toBe(false);
    }
  });

  it('links the Claude Desktop extension from the setup section', async () => {
    const extensionLink = async (
      channel: string,
      port = 3876,
    ): Promise<HTMLAnchorElement | null> => {
      setEa({
        getDistChannel: () => channel,
        getAssistantAccessState: jasmine.createSpy().and.resolveTo(state({ port })),
      });
      // The channel is read once, when the component is created.
      fixture = TestBed.createComponent(FormlyAssistantAccessSettingsComponent);
      fixture.componentInstance.field = { props: {}, templateOptions: {} } as never;
      fixture.detectChanges();
      await settle();
      return fixture.nativeElement.querySelector(
        `a[href="${CLAUDE_DESKTOP_EXTENSION_URL}"]`,
      );
    };

    const link = await extensionLink('mac-dmg');
    expect(link?.target).toBe('_blank');
    expect(link?.textContent).toContain(T.GCF.MISC.ASSISTANT_ACCESS_SETUP_CLAUDE_DESKTOP);
    expect(await extensionLink('linux-native')).toBeNull();
    // The extension only reaches the default port.
    expect(await extensionLink('mac-dmg', 3877)).toBeNull();
  });

  it('shows no setup snippets before main has reported the state', async () => {
    setEa({ getAssistantAccessState: () => new Promise(() => undefined) });
    fixture.detectChanges();
    await settle();

    expect(component.state()).toBeNull();
    expect(fixture.nativeElement.querySelector('.snippet')).toBeNull();
  });

  it('shows no setup snippets when the state could not be read', async () => {
    setEa({
      getAssistantAccessState: jasmine.createSpy().and.rejectWith(new Error('IPC')),
    });
    fixture.detectChanges();
    await settle();

    expect(component.state()).toBeNull();
    expect(fixture.nativeElement.querySelector('.snippet')).toBeNull();
  });

  it('does not throw when the Electron bridge is unavailable', async () => {
    fixture.detectChanges();
    await settle();
    await component.toggle(true);
    expect(component.state()).toBeNull();
  });
});
