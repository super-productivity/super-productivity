import { TestBed } from '@angular/core/testing';
import { ReplaySubject, Subject } from 'rxjs';
import { take } from 'rxjs/operators';
import { JiraApiService } from './jira-api.service';
import { ChromeExtensionInterfaceService } from '../../../../core/chrome-extension-interface/chrome-extension-interface.service';
import { SnackService } from '../../../../core/snack/snack.service';
import { GlobalProgressBarService } from '../../../../core-ui/global-progress-bar/global-progress-bar.service';
import { BannerService } from '../../../../core/banner/banner.service';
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
        useValue: jasmine.createSpyObj('BannerService', ['open']),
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

    it('uses Basic auth for scoped tokens even when legacy PAT auth is enabled', () => {
      expect(
        authorizationFor({
          ...baseCfg,
          cloudId: '01234567-89ab-cdef-0123-456789abcdef',
          usePAT: true,
          password: 'scoped-token',
        }),
      ).toBe('Basic ' + btoa('user:scoped-token'));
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

  describe('scoped token request routing', () => {
    let service: JiraApiService;
    let fetchSpy: jasmine.Spy;
    const scopedCfg: JiraCfg = {
      ...baseCfg,
      allowFetchFallback: true,
      cloudId: '01234567-89ab-cdef-0123-456789abcdef',
      searchJqlQuery: 'project = TEST',
    };

    beforeEach(() => {
      service = setupService(new Subject<boolean>());
      fetchSpy = spyOn(window, 'fetch');
      spyOnProperty(navigator, 'onLine').and.returnValue(true);
    });

    it('uses the scoped REST v3 search endpoint for issue suggestions', (done) => {
      fetchSpy.and.returnValue(
        jsonResponse({
          issues: [
            {
              key: 'TEST-1',
              id: '1',
              fields: { summary: 'Scoped search result' },
            },
          ],
        }),
      );

      service.issuePicker$('needle', scopedCfg).subscribe({
        next: (results) => {
          expect(results[0].title).toContain('Scoped search result');
          expect(String(fetchSpy.calls.mostRecent().args[0])).toBe(
            'https://api.atlassian.com/ex/jira/01234567-89ab-cdef-0123-456789abcdef/rest/api/3/search/jql',
          );
          const requestInit = fetchSpy.calls.mostRecent().args[1] as RequestInit;
          expect(requestInit.method).toBe('POST');
          expect(JSON.parse(requestInit.body as string)).toEqual(
            jasmine.objectContaining({
              jql: '(project = TEST) AND (text ~ "needle" OR key = "needle")',
            }),
          );
          expect((requestInit.headers as Record<string, string>).authorization).toBe(
            'Basic ' + btoa('user:pass'),
          );
          done();
        },
        error: done.fail,
      });
    });

    it('rejects malformed Cloud IDs without making a request', (done) => {
      service.getCurrentUser$({ ...scopedCfg, cloudId: 'not-a-cloud-id' }).subscribe({
        next: () => done.fail('expected an invalid Cloud ID error'),
        error: () => {
          expect(fetchSpy).not.toHaveBeenCalled();
          done();
        },
      });
    });

    it('keeps classic Jira requests on the configured host when Cloud ID is empty', (done) => {
      fetchSpy.and.returnValue(jsonResponse({ sections: [] }));

      service.issuePicker$('needle', { ...baseCfg, allowFetchFallback: true }).subscribe({
        next: () => {
          expect(String(fetchSpy.calls.mostRecent().args[0])).toContain(
            'https://jira.example.com/rest/api/latest/issue/picker',
          );
          done();
        },
        error: done.fail,
      });
    });

    it('does not fall back to the classic search endpoint for scoped tokens', (done) => {
      fetchSpy.and.returnValues(
        jsonResponse({ errorMessages: ['not found'] }, 404),
        jsonResponse({ issues: [] }),
      );

      service.search$('project = TEST', scopedCfg).subscribe({
        next: () => done.fail('expected scoped search to report the 404'),
        error: () => {
          expect(fetchSpy).toHaveBeenCalledTimes(1);
          expect(String(fetchSpy.calls.mostRecent().args[0])).toContain(
            'https://api.atlassian.com/ex/jira/01234567-89ab-cdef-0123-456789abcdef/rest/api/3/search/jql',
          );
          done();
        },
      });
    });

    it('does not fall back to Server/DC auto-import search for scoped tokens', (done) => {
      fetchSpy.and.returnValues(
        jsonResponse({ errorMessages: ['not found'] }, 404),
        jsonResponse({ issues: [] }),
      );

      service.findAutoImportIssues$(scopedCfg).subscribe({
        next: () => done.fail('expected scoped search to report the 404'),
        error: () => {
          expect(fetchSpy).toHaveBeenCalledTimes(1);
          expect(String(fetchSpy.calls.mostRecent().args[0])).toContain(
            'https://api.atlassian.com/ex/jira/01234567-89ab-cdef-0123-456789abcdef/rest/api/3/search/jql',
          );
          done();
        },
      });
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
});
