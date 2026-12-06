import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { SyncLog } from '../../../core/log';
import { T } from '../../../t.const';
import {
  ConnectHttpError,
  ConnectRequest,
  ConnectUnsupportedError,
  SignInOutcome,
} from '../super-sync-connect/super-sync-connect.api';
import {
  normalizeSuperSyncBaseUrl,
  SuperSyncConnectService,
} from '../super-sync-connect/super-sync-connect.service';
import { DialogSyncCfgComponent } from '../dialog-sync-cfg/dialog-sync-cfg.component';
import { DialogSyncSetupComponent } from './dialog-sync-setup.component';
import { CertTrustService } from '../../../features/issue/cert-trust.service';

const BASE = 'https://sync.example.com';
const REQUEST: ConnectRequest = {
  requestId: 'a'.repeat(22),
  pollSecret: 's'.repeat(43),
  matchCode: 'ABC-DEF',
  pollIntervalMs: 3000,
};

describe('DialogSyncSetupComponent', () => {
  let fixture: ComponentFixture<DialogSyncSetupComponent>;
  let component: DialogSyncSetupComponent;
  let connect: jasmine.SpyObj<SuperSyncConnectService>;
  let dialogRef: jasmine.SpyObj<MatDialogRef<DialogSyncSetupComponent>>;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let certTrust: jasmine.SpyObj<CertTrustService>;
  // The pending wait: the test decides when and how the browser answers.
  let answer: (outcome: SignInOutcome) => void;
  let isCancelled: () => boolean;

  const text = (): string => fixture.nativeElement.textContent;
  const expectStartWarning = (
    stage: string,
    status: number | null,
    reason?: string,
  ): void => {
    expect(SyncLog.warn).toHaveBeenCalledOnceWith(
      `SuperSync sign-in failed during ${stage}`,
      {
        status,
        reason,
      },
    );
  };
  const settle = async (): Promise<void> => {
    await fixture.whenStable();
    fixture.detectChanges();
  };

  beforeEach(async () => {
    connect = jasmine.createSpyObj('SuperSyncConnectService', [
      'savedBaseUrl',
      'start',
      'waitForApproval',
      'openBlankTab',
      'openInBrowser',
      'returnToApp',
      'applyToken',
    ]);
    connect.savedBaseUrl.and.resolveTo(BASE);
    connect.start.and.resolveTo(REQUEST);
    connect.openBlankTab.and.returnValue(null);
    connect.applyToken.and.resolveTo();
    connect.waitForApproval.and.callFake((_url, _req, cancelled) => {
      isCancelled = cancelled;
      return new Promise((resolve) => (answer = resolve));
    });
    dialogRef = jasmine.createSpyObj('MatDialogRef', ['close']);
    matDialog = jasmine.createSpyObj('MatDialog', ['open']);
    certTrust = jasmine.createSpyObj<CertTrustService>('CertTrustService', [
      'setPendingConfig',
    ]);
    certTrust.setPendingConfig.and.resolveTo();
    spyOn(SyncLog, 'warn');

    await TestBed.configureTestingModule({
      imports: [
        DialogSyncSetupComponent,
        NoopAnimationsModule,
        TranslateModule.forRoot(),
      ],
      providers: [
        { provide: SuperSyncConnectService, useValue: connect },
        { provide: MatDialogRef, useValue: dialogRef },
        { provide: MatDialog, useValue: matDialog },
        { provide: CertTrustService, useValue: certTrust },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(DialogSyncSetupComponent);
    component = fixture.componentInstance;
    await settle();
  });

  it('starts at the saved server', () => {
    expect(component.baseUrl()).toBe(BASE);
    expect(component.host()).toBe('sync.example.com');
  });

  it('names the server under the button only when it is not the default', async () => {
    const serverName = (): string =>
      fixture.nativeElement.querySelector('.e2e-sign-in-server-name')?.textContent ?? '';
    // BASE is not this build's default server.
    expect(serverName()).toContain(T.F.SYNC.D_SIGN_IN.SERVER);

    connect.savedBaseUrl.and.resolveTo(normalizeSuperSyncBaseUrl('')!);
    fixture = TestBed.createComponent(DialogSyncSetupComponent);
    await settle();
    expect(serverName()).toBe('');
  });

  it('keeps Sign in focusable while the saved server loads, and ignores a click until then', async () => {
    // The dialog focuses its first enabled button on open; a disabled Sign in
    // hands that focus to the other-providers button.
    connect.savedBaseUrl.and.returnValue(new Promise(() => {}));
    fixture = TestBed.createComponent(DialogSyncSetupComponent);
    await settle();
    const signIn: HTMLButtonElement = fixture.nativeElement.querySelector('.e2e-sign-in');
    expect(signIn.disabled).toBe(false);

    signIn.click();
    await settle();
    expect(connect.start).not.toHaveBeenCalled();
  });

  it('opens the browser at the request and shows the match code', async () => {
    const tab = {} as Window;
    connect.openBlankTab.and.returnValue(tab);
    void component.signIn();
    await settle();
    expect(connect.start).toHaveBeenCalledWith(BASE);
    expect(connect.openInBrowser).toHaveBeenCalledWith(
      `${BASE}/?r=${REQUEST.requestId}`,
      tab,
    );
    expect(component.step()).toBe('waiting');
    expect(text()).toContain('ABC-DEF');
  });

  it('saves the token and closes once the browser approves', async () => {
    const done = component.signIn();
    await settle();
    answer({ kind: 'approved', token: 'jwt' });
    await done;
    expect(connect.returnToApp).toHaveBeenCalled();
    expect(connect.applyToken).toHaveBeenCalledWith('jwt', BASE);
    expect(dialogRef.close).toHaveBeenCalledWith(true);
  });

  for (const kind of ['denied', 'expired'] as const) {
    it(`shows the timed-out step when the request is ${kind}`, async () => {
      const done = component.signIn();
      await settle();
      answer({ kind });
      await done;
      expect(component.step()).toBe('timed-out');
      expect(connect.applyToken).not.toHaveBeenCalled();
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.e2e-sign-in-try-again')).toBeTruthy();
    });
  }

  it('ends the wait on Cancel and on closing the dialog', async () => {
    void component.signIn();
    await settle();
    component.cancelWaiting();
    expect(isCancelled()).toBe(true);
    expect(component.step()).toBe('choose');

    void component.signIn();
    await settle();
    expect(isCancelled()).toBe(false);
    fixture.destroy();
    expect(isCancelled()).toBe(true);
  });

  it('falls back to manual setup on a server without browser sign-in', async () => {
    const tab = jasmine.createSpyObj<Window>('Window', ['close']);
    connect.openBlankTab.and.returnValue(tab);
    connect.start.and.rejectWith(new ConnectUnsupportedError('HTTP 404'));
    await component.signIn();
    expect(tab.close).toHaveBeenCalled();
    expect(component.step()).toBe('manual');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.e2e-sign-in-access-token')).toBeTruthy();

    component.accessToken = '  pasted-token ';
    await component.saveAccessToken();
    expect(connect.applyToken).toHaveBeenCalledWith('pasted-token', BASE);
    expect(dialogRef.close).toHaveBeenCalledWith(true);
  });

  it('logs why Chromium rejected the request without copying its URL', async () => {
    component.editServer();
    component.serverInput = 'https://user:pass@sync.example/private?token=secret';
    connect.start.and.callFake(async (baseUrl) => {
      // Constructing a Request with credentials throws before anything is sent.
      new Request(baseUrl);
      throw new Error('Expected a credential-bearing URL to be rejected');
    });
    await component.signIn();
    expect(component.step()).toBe('choose');
    expect(component.errorKey()).toBe(T.F.SYNC.D_SIGN_IN.START_FAILED);
    expect(connect.waitForApproval).not.toHaveBeenCalled();
    expectStartWarning('request', null, 'URL contains credentials');
  });

  it('keeps the native diagnostic code without logging its message', async () => {
    connect.start.and.rejectWith(
      Object.assign(new Error('Unable to resolve host "private.example"'), {
        code: 'UnknownHostException',
      }),
    );
    await component.signIn();
    expectStartWarning('request', null, 'UnknownHostException');
  });

  it('identifies a certificate setup failure without exporting arbitrary error details', async () => {
    certTrust.setPendingConfig.and.rejectWith(
      Object.assign(new Error('private certificate path'), {
        code: 'private-code',
        name: 'private-name',
      }),
    );
    await component.signIn();
    certTrust.setPendingConfig.and.resolveTo();
    expect(connect.start).not.toHaveBeenCalled();
    expectStartWarning('certificate setup', null);
  });

  // #12218: a server whose certificate isn't issued yet fails the TLS handshake
  ['SSLHandshakeException', 'SSLPeerUnverifiedException', 'SSLProtocolException'].forEach(
    (code) => {
      it(`names the secure connection as the problem for Android's ${code}`, async () => {
        connect.start.and.rejectWith(
          Object.assign(new Error('handshake failed for private.example'), { code }),
        );
        await component.signIn();
        expect(component.step()).toBe('choose');
        expect(component.errorKey()).toBe(T.F.SYNC.D_SIGN_IN.START_FAILED_TLS);
      });
    },
  );

  it('keeps "couldn\'t reach" when the server refuses the connection', async () => {
    connect.start.and.rejectWith(
      Object.assign(new Error('failed to connect'), { code: 'ConnectException' }),
    );
    await component.signIn();
    expect(component.errorKey()).toBe(T.F.SYNC.D_SIGN_IN.START_FAILED);
  });

  it('keeps the generic fetch diagnostic a browser can report', async () => {
    connect.start.and.rejectWith(new TypeError('Failed to fetch'));
    await component.signIn();
    expectStartWarning('request', null, 'Failed to fetch');
  });

  it('says the server answered, with the HTTP status, when it refuses the request', async () => {
    const translate = TestBed.inject(TranslateService);
    translate.setTranslation('en', {
      [T.F.SYNC.D_SIGN_IN.START_FAILED_HTTP]: '{{host}} answered HTTP {{status}}',
    });
    translate.use('en');
    connect.start.and.rejectWith(new ConnectHttpError(403));
    await component.signIn();
    fixture.detectChanges();
    expect(component.step()).toBe('choose');
    expect(component.errorKey()).toBe(T.F.SYNC.D_SIGN_IN.START_FAILED_HTTP);
    expect(text()).toContain('sync.example.com answered HTTP 403');
    expect(connect.waitForApproval).not.toHaveBeenCalled();
    expectStartWarning('request', 403);
  });

  it('signs in to a changed server, and refuses an invalid address', async () => {
    component.editServer();
    component.serverInput = 'not a server';
    await component.signIn();
    expect(component.errorKey()).toBe(T.F.SYNC.D_SIGN_IN.INVALID_SERVER);
    expect(connect.start).not.toHaveBeenCalled();

    component.serverInput = 'https://own.example.com/';
    void component.signIn();
    await settle();
    expect(connect.start).toHaveBeenCalledWith('https://own.example.com');
    expect(component.host()).toBe('own.example.com');
  });

  it('trusts the chosen server before the first request, until the dialog closes (#11097)', async () => {
    let resolveTrust!: () => void;
    certTrust.setPendingConfig.and.returnValue(
      new Promise<void>((resolve) => (resolveTrust = resolve)),
    );
    component.editServer();
    component.serverInput = 'https://own.example.com/';
    void component.signIn();
    await Promise.resolve();

    expect(certTrust.setPendingConfig).toHaveBeenCalledWith(component, {
      baseUrl: 'https://own.example.com',
    });
    expect(connect.start).not.toHaveBeenCalled();
    resolveTrust();
    await settle();
    expect(connect.start).toHaveBeenCalledWith('https://own.example.com');

    fixture.destroy();
    expect(certTrust.setPendingConfig).toHaveBeenCalledWith(component, null);
  });

  it('leads to the settings for other providers', async () => {
    await component.openOtherOptions();
    expect(dialogRef.close).toHaveBeenCalled();
    expect(matDialog.open).toHaveBeenCalledWith(DialogSyncCfgComponent);
  });
});
