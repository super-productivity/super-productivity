import { TestBed } from '@angular/core/testing';
import { ReplaySubject, Subject } from 'rxjs';
import { take } from 'rxjs/operators';
import { JiraApiService } from './jira-api.service';
import { ChromeExtensionInterfaceService } from '../../../../core/chrome-extension-interface/chrome-extension-interface.service';
import { SnackService } from '../../../../core/snack/snack.service';
import { GlobalProgressBarService } from '../../../../core-ui/global-progress-bar/global-progress-bar.service';
import { BannerService } from '../../../../core/banner/banner.service';
import { BannerId } from '../../../../core/banner/banner.model';
import { MatDialog } from '@angular/material/dialog';
import { DEFAULT_JIRA_CFG, JIRA_MAX_AUTO_IMPORT_PAGES } from './jira.const';
import { JiraCfg } from './jira.model';
import { formatJiraDate } from '../../../../util/format-jira-date';
import { JiraIssueOriginal } from './jira-api-responses';

const makeMockExtensionService = (
  onReady$: Subject<boolean> | ReplaySubject<boolean>,
): Partial<ChromeExtensionInterfaceService> => ({
  onReady$: onReady$.asObservable(),
  addEventListener: jasmine.createSpy('addEventListener'),
  dispatchEvent: jasmine.createSpy('dispatchEvent'),
});

const setupService = (
  extensionReady$: Subject<boolean> | ReplaySubject<boolean>,
): JiraApiService => {
  TestBed.configureTestingModule({
    providers: [
      JiraApiService,
      {
        provide: ChromeExtensionInterfaceService,
        useValue: makeMockExtensionService(extensionReady$),
      },
      {
        provide: SnackService,
        useValue: jasmine.createSpyObj('SnackService', ['open']),
      },
      {
        provide: GlobalProgressBarService,
        useValue: jasmine.createSpyObj('GlobalProgressBarService', [
          'countUp',
          'countDown',
        ]),
      },
      {
        provide: BannerService,
        useValue: jasmine.createSpyObj('BannerService', ['open', 'dismiss']),
      },
      { provide: MatDialog, useValue: {} },
    ],
  });
  return TestBed.inject(JiraApiService);
};

const baseCfg: JiraCfg = {
  ...DEFAULT_JIRA_CFG,
  host: 'https://jira.example.com',
  userName: 'user',
  password: 'pass',
};

const makeJiraIssue = (key: string): JiraIssueOriginal => ({
  key,
  id: key.replace(/\D/g, '') || key,
  expand: '',
  self: `https://jira.example.com/rest/api/latest/issue/${key}`,
  fields: {
    summary: `Summary ${key}`,
    components: [],
    attachment: [],
    timeestimate: 0,
    timespent: 0,
    description: null,
    assignee: null as any,
    updated: '2026-06-08T00:00:00.000+0000',
    status: {
      self: '',
      id: '1',
      description: '',
      iconUrl: '',
      name: 'Open',
      statusCategory: {
        self: '',
        id: '1',
        key: 'new',
        colorName: 'blue-gray',
        name: 'To Do',
      },
    },
    issuelinks: [],
  },
});

const jsonResponse = (body: unknown, status = 200): Promise<Response> =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

const requestBodyAt = (fetchSpy: jasmine.Spy, index: number): Record<string, unknown> =>
  JSON.parse((fetchSpy.calls.argsFor(index)[1] as RequestInit).body as string);

describe('JiraApiService', () => {
  describe('addWorklog$ date formatting', () => {
    it('should format date correctly using formatJiraDate', () => {
      const testDate = '2024-01-15T10:30:00.000Z';
      const result = formatJiraDate(testDate);

      // JIRA format: YYYY-MM-DDTHH:mm:ss.SSZZ produces timezone without colon
      expect(result).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{2}[+-]\d{4}$/);
    });

    it('should understand the Jira format ZZ (timezone without colon)', () => {
      const testDate = '2024-01-15T10:30:00.000Z';
      const result = formatJiraDate(testDate);

      expect(result).toMatch(/[+-]\d{4}$/); // Ends with +0100 format (no colon)
    });

    it('should format date for Jira worklog', () => {
      const testDate = '2024-01-15T10:30:00.000Z';
      const result = formatJiraDate(testDate);
      const date = new Date(testDate);

      // Build the format that matches the expected output with ZZ (no colon in timezone)
      const pad = (num: number, length = 2): string => String(num).padStart(length, '0');
      const year = date.getFullYear();
      const month = pad(date.getMonth() + 1);
      const day = pad(date.getDate());
      const hours = pad(date.getHours());
      const minutes = pad(date.getMinutes());
      const seconds = pad(date.getSeconds());
      const milliseconds = String(date.getMilliseconds())
        .padStart(3, '0')
        .substring(0, 2); // Jira uses 2 digits

      // Timezone offset without colon (to match ZZ format)
      const offsetMinutes = date.getTimezoneOffset();
      const offsetHours = Math.abs(Math.floor(offsetMinutes / 60));
      const offsetMinPart = Math.abs(offsetMinutes % 60);
      const offsetSign = offsetMinutes <= 0 ? '+' : '-';
      const offsetFormatted = `${offsetSign}${pad(offsetHours)}${pad(offsetMinPart)}`;

      const expectedResult = `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${milliseconds}${offsetFormatted}`;

      expect(result).toBe(expectedResult);
    });
  });

  describe('_isMinimalSettings (browser, no extension)', () => {
    let service: JiraApiService;

    beforeEach(() => {
      service = setupService(new Subject<boolean>());
    });

    it('returns false when allowFetchFallback is false and extension is not ready', () => {
      expect((service as any)._isMinimalSettings(baseCfg)).toBe(false);
    });

    it('returns true when allowFetchFallback is true', () => {
      expect(
        (service as any)._isMinimalSettings({ ...baseCfg, allowFetchFallback: true }),
      ).toBe(true);
    });

    it('returns true when extension has confirmed ready', () => {
      (service as any)._isExtension = true;
      expect((service as any)._isMinimalSettings(baseCfg)).toBe(true);
    });

    it('returns false when host is missing even if allowFetchFallback is true', () => {
      expect(
        (service as any)._isMinimalSettings({
          ...baseCfg,
          host: null,
          allowFetchFallback: true,
        }),
      ).toBe(false);
    });

    it('returns false when userName is missing even if allowFetchFallback is true', () => {
      expect(
        (service as any)._isMinimalSettings({
          ...baseCfg,
          userName: null,
          allowFetchFallback: true,
        }),
      ).toBe(false);
    });

    it('returns false when password is missing even if allowFetchFallback is true', () => {
      expect(
        (service as any)._isMinimalSettings({
          ...baseCfg,
          password: null,
          allowFetchFallback: true,
        }),
      ).toBe(false);
    });
  });

  describe('_isInterfacesReadyIfNeeded$', () => {
    // jasmine.clock() freezes real timers so 500 ms timeoutWith does not leak
    // across specs and cause spurious "done called twice" failures.
    beforeEach(() => jasmine.clock().install());
    afterEach(() => jasmine.clock().uninstall());

    it('emits true immediately when allowFetchFallback is true', (done) => {
      const service = setupService(new Subject<boolean>());
      (service as any)
        ._isInterfacesReadyIfNeeded$({ ...baseCfg, allowFetchFallback: true })
        .subscribe({
          next: (val: boolean) => {
            expect(val).toBe(true);
            done();
          },
          error: () => done.fail('expected true, got error'),
        });
    });

    // The production ChromeExtensionInterfaceService exposes onReady$ backed by a
    // ReplaySubject(1), so values emitted before _extensionReady$ is first subscribed
    // are buffered and replayed. We mirror that with ReplaySubject here.
    it('emits true when extension fired before the first request (replay cache)', (done) => {
      const replay = new ReplaySubject<boolean>(1);
      replay.next(true); // extension ready before any request is made
      const service = setupService(replay);

      (service as any)._isInterfacesReadyIfNeeded$(baseCfg).subscribe({
        next: (val: boolean) => {
          expect(val).toBe(true);
          done();
        },
        error: () => done.fail('expected true, got error'),
      });
    });

    it('emits true when extension fires after subscription starts', (done) => {
      const subject = new Subject<boolean>();
      const service = setupService(subject);

      (service as any)
        ._isInterfacesReadyIfNeeded$(baseCfg)
        .pipe(take(1))
        .subscribe({
          next: (val: boolean) => {
            expect(val).toBe(true);
            done();
          },
          error: () => done.fail('expected true, got error'),
        });

      subject.next(true);
    });

    it('errors when no extension is available and no fallback is configured', (done) => {
      const service = setupService(new Subject<boolean>());
      (service as any)._isInterfacesReadyIfNeeded$(baseCfg).subscribe({
        next: () => done.fail('expected error, got value'),
        error: (err: unknown) => {
          expect(err).toBeTruthy();
          done();
        },
      });
      jasmine.clock().tick(600);
    });
  });

  describe('_makeRequestInit authorization header', () => {
    let service: JiraApiService;

    beforeEach(() => {
      service = setupService(new Subject<boolean>());
    });

    const authorizationFor = (cfg: JiraCfg): string =>
      (service as any)._makeRequestInit({ pathname: 'myself' }, cfg).headers
        .authorization;

    it('keeps the header for ASCII credentials', () => {
      expect(authorizationFor(baseCfg)).toBe('Basic ' + btoa('user:pass'));
    });

    it('encodes non-ASCII credentials as UTF-8', () => {
      // printf 'user:pw-€' | base64
      expect(authorizationFor({ ...baseCfg, password: 'pw-€' })).toBe(
        'Basic dXNlcjpwdy3igqw=',
      );
    });

    it('still sends a personal access token as Bearer', () => {
      expect(authorizationFor({ ...baseCfg, usePAT: true, password: 'token' })).toBe(
        'Bearer token',
      );
    });
  });

  describe('_sendRequestToExecutor$ fetch fallback path', () => {
    let service: JiraApiService;
    let fetchSpy: jasmine.Spy;

    beforeEach(() => {
      service = setupService(new Subject<boolean>());
      fetchSpy = spyOn(window, 'fetch').and.returnValue(
        Promise.resolve(new Response(JSON.stringify({ issues: [] }), { status: 200 })),
      );
    });

    it('calls fetch() when allowFetchFallback is true and no extension/Electron', (done) => {
      const cfg = { ...baseCfg, allowFetchFallback: true };
      (service as any)
        ._sendRequestToExecutor$(
          'test-id',
          'https://jira.example.com/rest/api/latest/issue/picker',
          { method: 'GET', headers: {} },
          undefined,
          cfg,
          true,
        )
        .subscribe({
          next: () => {
            expect(fetchSpy).toHaveBeenCalledOnceWith(
              'https://jira.example.com/rest/api/latest/issue/picker',
              jasmine.objectContaining({ method: 'GET' }),
            );
            done();
          },
          error: done.fail,
        });
    });

    it('calls fetch() even when extension is active if allowFetchFallback is set', () => {
      (service as any)._isExtension = true;
      const cfg = { ...baseCfg, allowFetchFallback: true };

      (service as any)._sendRequestToExecutor$(
        'test-id',
        'https://jira.example.com/rest/api/latest/issue/picker',
        { method: 'GET', headers: {} },
        undefined,
        cfg,
        true,
      );

      expect(fetchSpy).toHaveBeenCalled();
    });

    it('dispatches via extension when allowFetchFallback is NOT set', () => {
      (service as any)._isExtension = true;
      const cfg = { ...baseCfg, allowFetchFallback: false };

      (service as any)._sendRequestToExecutor$(
        'test-id',
        'https://jira.example.com/rest/api/latest/issue/picker',
        { method: 'GET', headers: {} },
        undefined,
        cfg,
        true,
      );

      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe('findAutoImportIssues$ pagination', () => {
    let service: JiraApiService;
    let fetchSpy: jasmine.Spy;
    const cfg = {
      ...baseCfg,
      allowFetchFallback: true,
      autoAddBacklogJqlQuery: 'project = TEST ORDER BY updated DESC',
    };

    beforeEach(() => {
      service = setupService(new Subject<boolean>());
      fetchSpy = spyOn(window, 'fetch');
      // findAutoImportIssues$ → _sendRequest$ bails out with "Jira Offline" when
      // !isOnline(). These tests assert pagination, not connectivity, so pin the
      // online state instead of depending on the runner's real navigator.onLine
      // (false under headless/offline CI). Jasmine restores the spy per test.
      spyOnProperty(navigator, 'onLine').and.returnValue(true);
    });

    it('fetches all Jira Cloud search/jql pages via nextPageToken', (done) => {
      fetchSpy.and.returnValues(
        jsonResponse({
          issues: [makeJiraIssue('TEST-1')],
          maxResults: 100,
          nextPageToken: 'token-2',
        }),
        jsonResponse({
          issues: [makeJiraIssue('TEST-2')],
          maxResults: 100,
          nextPageToken: 'token-3',
        }),
        jsonResponse({
          issues: [makeJiraIssue('TEST-3')],
          maxResults: 100,
        }),
      );

      service.findAutoImportIssues$(cfg).subscribe({
        next: (issues) => {
          expect(issues.map((issue) => issue.key)).toEqual([
            'TEST-1',
            'TEST-2',
            'TEST-3',
          ]);
          expect(fetchSpy).toHaveBeenCalledTimes(3);
          expect(String(fetchSpy.calls.argsFor(0)[0])).toContain('/search/jql');
          expect(requestBodyAt(fetchSpy, 0)).toEqual(
            jasmine.objectContaining({
              jql: cfg.autoAddBacklogJqlQuery,
              maxResults: 100,
            }),
          );
          expect(requestBodyAt(fetchSpy, 1)).toEqual(
            jasmine.objectContaining({ nextPageToken: 'token-2' }),
          );
          expect(requestBodyAt(fetchSpy, 2)).toEqual(
            jasmine.objectContaining({ nextPageToken: 'token-3' }),
          );
          done();
        },
        error: done.fail,
      });
    });

    it('caps Jira Cloud auto-import pagination', (done) => {
      fetchSpy.and.returnValues(
        ...Array.from({ length: JIRA_MAX_AUTO_IMPORT_PAGES + 1 }, (_, index) =>
          jsonResponse({
            issues: [makeJiraIssue(`TEST-${index + 1}`)],
            maxResults: 100,
            nextPageToken: `token-${index + 2}`,
          }),
        ),
      );

      service.findAutoImportIssues$(cfg).subscribe({
        next: (issues) => {
          expect(issues.map((issue) => issue.key)).toEqual([
            'TEST-1',
            'TEST-2',
            'TEST-3',
            'TEST-4',
            'TEST-5',
          ]);
          expect(fetchSpy).toHaveBeenCalledTimes(JIRA_MAX_AUTO_IMPORT_PAGES);
          expect(requestBodyAt(fetchSpy, JIRA_MAX_AUTO_IMPORT_PAGES - 1)).toEqual(
            jasmine.objectContaining({ nextPageToken: 'token-5' }),
          );
          done();
        },
        error: done.fail,
      });
    });

    it('falls back to Jira Server/DC search pages via startAt', (done) => {
      fetchSpy.and.returnValues(
        jsonResponse({ errorMessages: ['not found'] }, 404),
        jsonResponse({
          issues: [makeJiraIssue('TEST-1')],
          maxResults: 100,
          startAt: 0,
          total: 250,
        }),
        jsonResponse({
          issues: [makeJiraIssue('TEST-101')],
          maxResults: 100,
          startAt: 100,
          total: 250,
        }),
        jsonResponse({
          issues: [makeJiraIssue('TEST-201')],
          maxResults: 100,
          startAt: 200,
          total: 250,
        }),
      );

      service.findAutoImportIssues$(cfg).subscribe({
        next: (issues) => {
          expect(issues.map((issue) => issue.key)).toEqual([
            'TEST-1',
            'TEST-101',
            'TEST-201',
          ]);
          expect(fetchSpy).toHaveBeenCalledTimes(4);
          expect(String(fetchSpy.calls.argsFor(0)[0])).toContain('/search/jql');
          expect(String(fetchSpy.calls.argsFor(1)[0])).toContain('/search');
          expect(requestBodyAt(fetchSpy, 1)).not.toEqual(
            jasmine.objectContaining({ startAt: jasmine.any(Number) }),
          );
          expect(requestBodyAt(fetchSpy, 2)).toEqual(
            jasmine.objectContaining({ startAt: 100 }),
          );
          expect(requestBodyAt(fetchSpy, 3)).toEqual(
            jasmine.objectContaining({ startAt: 200 }),
          );
          done();
        },
        error: done.fail,
      });
    });

    it('caps Jira Server/DC auto-import pagination', (done) => {
      fetchSpy.and.returnValues(
        jsonResponse({ errorMessages: ['not found'] }, 404),
        ...Array.from({ length: JIRA_MAX_AUTO_IMPORT_PAGES + 1 }, (_, index) => {
          const startAt = index * 100;
          const issueNumber = startAt + 1;
          return jsonResponse({
            issues: [makeJiraIssue(`TEST-${issueNumber}`)],
            maxResults: 100,
            startAt,
            total: 1000,
          });
        }),
      );

      service.findAutoImportIssues$(cfg).subscribe({
        next: (issues) => {
          expect(issues.map((issue) => issue.key)).toEqual([
            'TEST-1',
            'TEST-101',
            'TEST-201',
            'TEST-301',
            'TEST-401',
          ]);
          expect(fetchSpy).toHaveBeenCalledTimes(JIRA_MAX_AUTO_IMPORT_PAGES + 1);
          expect(requestBodyAt(fetchSpy, JIRA_MAX_AUTO_IMPORT_PAGES)).toEqual(
            jasmine.objectContaining({ startAt: 400 }),
          );
          done();
        },
        error: done.fail,
      });
    });
  });

  describe('access blocking and unblocking', () => {
    const BLOCK_ACCESS_KEY = 'SUP_BLOCK_JIRA_ACCESS';
    let service: JiraApiService;
    let bannerService: jasmine.SpyObj<BannerService>;
    let fetchSpy: jasmine.Spy;
    const cfg: JiraCfg = {
      ...baseCfg,
      allowFetchFallback: true,
    };

    beforeEach(() => {
      sessionStorage.removeItem(BLOCK_ACCESS_KEY);
      service = setupService(new Subject<boolean>());
      bannerService = TestBed.inject(BannerService) as jasmine.SpyObj<BannerService>;
      fetchSpy = spyOn(window, 'fetch');
      spyOnProperty(navigator, 'onLine').and.returnValue(true);
    });

    afterEach(() => {
      sessionStorage.removeItem(BLOCK_ACCESS_KEY);
    });

    it('does not block subsequent requests after a 403 on fetch', (done) => {
      fetchSpy.and.returnValues(
        jsonResponse({ errorMessages: ['Forbidden'] }, 403),
        jsonResponse({ sections: [] }, 200),
      );

      service.getIssueById$('TEST-1', cfg).subscribe({
        next: () => done.fail('expected 403 error'),
        error: () => {
          expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBeNull();
          expect(bannerService.open).not.toHaveBeenCalled();

          service.issuePicker$('TEST', cfg).subscribe({
            next: (res) => {
              expect(res).toEqual([]);
              expect(fetchSpy).toHaveBeenCalledTimes(2);
              done();
            },
            error: done.fail,
          });
        },
      });
    });

    it('does not block subsequent requests after a 403 or Forbidden callback error', async () => {
      const registerCallbackError = async (error: {
        status?: number;
        statusCode?: number;
        message?: string;
      }): Promise<unknown> => {
        let capturedErr: unknown;
        const promise = new Promise<unknown>((resolve, reject) => {
          (service as any)._requestsLog['req-1'] = {
            resolve,
            reject,
            timeoutId: window.setTimeout(() => {}, 1000),
            jiraCfg: cfg,
            requestInit: { method: 'GET', headers: {} },
          };
        });
        (service as any)._handleResponse({ requestId: 'req-1', error });
        try {
          await promise;
        } catch (err) {
          capturedErr = err;
        }
        return capturedErr;
      };

      const err403 = await registerCallbackError({ status: 403, message: 'HTTP 403' });
      expect((err403 as { jiraBlocked?: boolean }).jiraBlocked).toBeUndefined();
      expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBeNull();

      const errForbidden = await registerCallbackError({ message: 'Forbidden' });
      expect((errForbidden as { jiraBlocked?: boolean }).jiraBlocked).toBeUndefined();
      expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBeNull();
    });

    it('blocks subsequent non-forced requests after a 401 on fetch and opens the unblock banner', (done) => {
      fetchSpy.and.returnValue(jsonResponse({ errorMessages: ['Unauthorized'] }, 401));

      service.getIssueById$('TEST-1', cfg).subscribe({
        next: () => done.fail('expected 401 error'),
        error: () => {
          expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBe('true');

          service.issuePicker$('TEST', cfg).subscribe({
            next: () => done.fail('expected blocked error'),
            error: () => {
              expect(fetchSpy).toHaveBeenCalledTimes(1);
              expect(bannerService.open).toHaveBeenCalledWith(
                jasmine.objectContaining({ id: BannerId.JiraUnblock }),
              );
              done();
            },
          });
        },
      });
    });

    it('blocks subsequent requests on 401 or Unauthorized callback error without status', async () => {
      const invokeCallbackError = async (error: {
        status?: number;
        statusCode?: number;
        message?: string;
      }): Promise<unknown> => {
        let capturedErr: unknown;
        const promise = new Promise<unknown>((resolve, reject) => {
          (service as any)._requestsLog['req-auth'] = {
            resolve,
            reject,
            timeoutId: window.setTimeout(() => {}, 1000),
            jiraCfg: cfg,
            requestInit: { method: 'GET', headers: {} },
          };
        });
        (service as any)._handleResponse({ requestId: 'req-auth', error });
        try {
          await promise;
        } catch (err) {
          capturedErr = err;
        }
        return capturedErr;
      };

      const err401 = await invokeCallbackError({ status: 401, message: 'HTTP 401' });
      expect((err401 as { jiraBlocked?: boolean }).jiraBlocked).toBeTrue();
      expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBe('true');

      service.unblockAccess();
      const errUnauthorized = await invokeCallbackError({ message: 'Unauthorized' });
      expect((errUnauthorized as { jiraBlocked?: boolean }).jiraBlocked).toBeTrue();
      expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBe('true');
    });

    it('does not block when a non-401 status accompanies an Unauthorized message', async () => {
      let capturedErr: unknown;
      const promise = new Promise<unknown>((resolve, reject) => {
        (service as any)._requestsLog['req-status-wins'] = {
          resolve,
          reject,
          timeoutId: window.setTimeout(() => {}, 1000),
          jiraCfg: cfg,
          requestInit: { method: 'GET', headers: {} },
        };
      });
      (service as any)._handleResponse({
        requestId: 'req-status-wins',
        error: { status: 403, message: 'Unauthorized' },
      });
      try {
        await promise;
      } catch (err) {
        capturedErr = err;
      }
      expect((capturedErr as { jiraBlocked?: boolean }).jiraBlocked).toBeUndefined();
      expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBeNull();
    });

    it('allows forced issuePicker$ calls while blocked', (done) => {
      fetchSpy.and.returnValues(
        jsonResponse({ errorMessages: ['Unauthorized'] }, 401),
        jsonResponse({ sections: [] }, 200),
      );

      service.getIssueById$('TEST-1', cfg).subscribe({
        next: () => done.fail('expected 401 error'),
        error: () => {
          expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBe('true');

          service.issuePicker$('', cfg).subscribe({
            next: () => done.fail('expected default issuePicker$ to be blocked'),
            error: () => {
              expect(fetchSpy).toHaveBeenCalledTimes(1);

              service.issuePicker$('', cfg, true).subscribe({
                next: (res) => {
                  expect(res).toEqual([]);
                  expect(fetchSpy).toHaveBeenCalledTimes(2);
                  done();
                },
                error: done.fail,
              });
            },
          });
        },
      });
    });

    it('unblockAccess clears the block, removes sessionStorage key, and dismisses the banner', (done) => {
      fetchSpy.and.returnValues(
        jsonResponse({ errorMessages: ['Unauthorized'] }, 401),
        jsonResponse({ sections: [] }, 200),
      );

      service.getIssueById$('TEST-1', cfg).subscribe({
        next: () => done.fail('expected 401 error'),
        error: () => {
          expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBe('true');

          service.unblockAccess();

          expect(sessionStorage.getItem(BLOCK_ACCESS_KEY)).toBeNull();
          expect(bannerService.dismiss).toHaveBeenCalledWith(BannerId.JiraUnblock);

          service.issuePicker$('', cfg).subscribe({
            next: (res) => {
              expect(res).toEqual([]);
              expect(fetchSpy).toHaveBeenCalledTimes(2);
              done();
            },
            error: done.fail,
          });
        },
      });
    });
  });
});
