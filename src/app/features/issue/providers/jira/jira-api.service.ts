import { inject, Injectable } from '@angular/core';
import { nanoid } from 'nanoid';
import { ChromeExtensionInterfaceService } from '../../../../core/chrome-extension-interface/chrome-extension-interface.service';
import {
  JIRA_ADDITIONAL_ISSUE_FIELDS,
  JIRA_MAX_AUTO_IMPORT_PAGES,
  JIRA_MAX_RESULTS,
  JIRA_REQUEST_TIMEOUT_DURATION,
} from './jira.const';
import {
  mapIssueResponse,
  mapResponse,
  mapToSearchResults,
  mapToSearchResultsForJQL,
  mapTransitionResponse,
} from './jira-issue-map.util';
import {
  JiraApiEnvelope,
  JiraIssueOriginal,
  JiraOriginalStatus,
  JiraOriginalTransition,
  JiraOriginalUser,
} from './jira-api-responses';
import { JiraCfg, JIRA_CLOUD_ID_PATTERN } from './jira.model';
import { SnackService } from '../../../../core/snack/snack.service';
import { HANDLED_ERROR_PROP_STR, IS_ELECTRON } from '../../../../app.constants';
import { from, Observable, of, throwError } from 'rxjs';
import { SearchResultItem } from '../../issue.model';
import {
  catchError,
  concatMap,
  finalize,
  first,
  map,
  mapTo,
  shareReplay,
  take,
  timeoutWith,
} from 'rxjs/operators';
import { JiraIssue, JiraIssueReduced } from './jira-issue.model';
import { BannerService } from '../../../../core/banner/banner.service';
import { BannerId } from '../../../../core/banner/banner.model';
import { T } from '../../../../t.const';
import { getErrorTxt } from '../../../../util/get-error-text';
import { isOnline } from '../../../../util/is-online';
import { GlobalProgressBarService } from '../../../../core-ui/global-progress-bar/global-progress-bar.service';
import { SS } from '../../../../core/persistence/storage-keys.const';
import { MatDialog } from '@angular/material/dialog';
import { DialogPromptComponent } from '../../../../ui/dialog-prompt/dialog-prompt.component';
import { stripTrailing } from '../../../../util/strip-trailing';
import { IS_ANDROID_WEB_VIEW } from '../../../../util/is-android-web-view';
import { formatJiraDate } from '../../../../util/format-jira-date';
import { IssueLog } from '../../../../core/log';
import { JiraElectronBridgeService } from './jira-electron-bridge.service';
import {
  JiraElectronRequestInit,
  JiraRequestMethod,
} from '../../../../../../electron/shared-with-frontend/jira-request.model';
import { toBasicAuthHeader } from '../../../../util/to-basic-auth-header';

const BLOCK_ACCESS_KEY = 'SUP_BLOCK_JIRA_ACCESS';
const API_VERSION = 'latest';
const SCOPED_API_BASE_URL = 'https://api.atlassian.com';

interface JiraCallbackResponse {
  requestId?: string;
  response?: unknown;
  error?: {
    statusCode?: number;
    status?: number;
    message?: string;
  };
}

interface JiraRequestLogItem {
  transform: ((res: any, cfg: JiraCfg) => unknown) | undefined;
  requestInit: RequestInit;
  timeoutId: number;
  jiraCfg: JiraCfg;

  resolve(res: unknown): void;

  reject(reason?: unknown): void;
}

interface JiraRequestCfg {
  pathname: string;
  followAllRedirects?: boolean;
  method?: 'GET' | 'POST' | 'PUT';
  query?: {
    [key: string]: string | boolean | number | string[];
  };
  transform?: (res: any, jiraCfg: JiraCfg) => unknown;
  body?: Record<string, unknown>;
}

type JiraIssueSearchResponse = {
  issues: JiraIssueOriginal[];
  maxResults?: number;
  startAt?: number;
  total?: number;
  isLast?: boolean;
  nextPageToken?: string;
};

@Injectable({
  providedIn: 'root',
})
export class JiraApiService {
  private _chromeExtensionInterfaceService = inject(ChromeExtensionInterfaceService);
  private _globalProgressBarService = inject(GlobalProgressBarService);
  private _snackService = inject(SnackService);
  private _bannerService = inject(BannerService);
  private _matDialog = inject(MatDialog);
  private _jiraElectronBridge = inject(JiraElectronBridgeService);

  private _requestsLog: { [key: string]: JiraRequestLogItem } = {};
  private _isBlockAccess: boolean = !!sessionStorage.getItem(BLOCK_ACCESS_KEY);
  private _isExtension: boolean = false;
  private _extensionReady$: Observable<boolean> =
    this._chromeExtensionInterfaceService.onReady$.pipe(
      mapTo(true),
      shareReplay(1),
      timeoutWith(
        500,
        throwError({
          [HANDLED_ERROR_PROP_STR]: 'Jira: Extension not installed or not ready',
        }),
      ),
    );

  constructor() {
    this._chromeExtensionInterfaceService.onReady$.subscribe(() => {
      this._isExtension = true;
      this._chromeExtensionInterfaceService.addEventListener(
        'SP_JIRA_RESPONSE',
        (ev: unknown, data?: unknown) => {
          this._handleResponse(data as JiraCallbackResponse);
        },
      );
    });
  }

  unblockAccess(): void {
    this._isBlockAccess = false;
    sessionStorage.removeItem(BLOCK_ACCESS_KEY);
  }

  search$(searchTermJQL: string, cfg: JiraCfg): Observable<SearchResultItem[]> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: 'search/jql',
        followAllRedirects: true,
        query: {
          jql: searchTermJQL,
          // fields: [
          //   ...JIRA_ADDITIONAL_ISSUE_FIELDS,
          //   ...(cfg.storyPointFieldId ? [cfg.storyPointFieldId] : []),
          // ],
        },
        transform: mapToSearchResultsForJQL,
        // NOTE: we pass the cfg as well to avoid race conditions
      },
      cfg,
      suppressErrorSnack: true,
    }).pipe(
      // switchMap((res) =>
      //   res.length > 0 ? of(res) : this.issuePicker$(searchTerm, cfg),
      // ),
      catchError((err) => {
        const code = extractHttpStatus(err);
        if (code === 404 && !cfg.cloudId?.trim()) {
          // Fallback for Server/DC: /search?jql=...
          return this._sendRequest$({
            jiraReqCfg: {
              pathname: 'search',
              followAllRedirects: true,
              query: { jql: searchTermJQL },
              transform: mapToSearchResultsForJQL,
            },
            cfg,
          });
        }
        return throwError(() => err);
      }),
    ) as Observable<SearchResultItem[]>;
  }

  issuePicker$(searchTerm: string, cfg: JiraCfg): Observable<SearchResultItem[]> {
    const searchStr = `${searchTerm}`;

    if (cfg.cloudId?.trim()) {
      return this._sendRequest$({
        jiraReqCfg: {
          pathname: 'search/jql',
          method: 'POST',
          body: {
            jql: buildScopedJiraPickerJql(searchStr, cfg.searchJqlQuery),
            maxResults: JIRA_MAX_RESULTS,
            fields: ['summary'],
          },
          transform: mapToSearchResultsForJQL,
        },
        cfg,
      }) as Observable<SearchResultItem[]>;
    }

    return this._sendRequest$({
      jiraReqCfg: {
        pathname: 'issue/picker',
        followAllRedirects: true,
        query: {
          showSubTasks: true,
          showSubTaskParent: true,
          query: searchStr,
          currentJQL: cfg.searchJqlQuery || '',
        },
        transform: mapToSearchResults,
        // NOTE: we pass the cfg as well to avoid race conditions
      },
      cfg,
    })
      .pipe
      // switchMap((res) =>
      //   res.length > 0 ? of(res) : this.fallBackSearch$(searchTerm, cfg),
      // ),
      () as Observable<SearchResultItem[]>;
  }

  listFields$(cfg: JiraCfg): Observable<unknown> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: 'field',
      },
      cfg,
    });
  }

  findAutoImportIssues$(
    cfg: JiraCfg,
    isFetchAdditional?: boolean,
    maxResults: number = JIRA_MAX_RESULTS,
  ): Observable<JiraIssueReduced[]> {
    const options = {
      maxResults,
      fields: [
        ...JIRA_ADDITIONAL_ISSUE_FIELDS,
        ...(cfg.storyPointFieldId ? [cfg.storyPointFieldId] : []),
      ],
    };
    const searchQuery = cfg.autoAddBacklogJqlQuery;

    if (!searchQuery) {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.JIRA.S.NO_AUTO_IMPORT_JQL,
      });
      return throwError({
        [HANDLED_ERROR_PROP_STR]: 'JiraApi: No search query for auto import',
      });
    }

    return this._fetchAllJiraSearchPages$({
      cfg,
      pathname: 'search/jql',
      body: {
        ...options,
        jql: searchQuery,
      },
      isCloudJqlSearch: true,
      suppressErrorSnack: true,
    }).pipe(
      catchError((err) => {
        const code = extractHttpStatus(err);
        if (code === 401 || code === 403 || cfg.cloudId?.trim())
          return throwError(() => err);
        // Fallback for Server/DC: POST /search with jql in body
        return this._fetchAllJiraSearchPages$({
          cfg,
          pathname: 'search',
          body: { ...options, jql: searchQuery },
        });
      }),
      map((issues) => issues.map((issue) => mapIssueResponse({ response: issue }, cfg))),
    ) as Observable<JiraIssueReduced[]>;
  }

  getIssueById$(issueId: string, cfg: JiraCfg): Observable<JiraIssue> {
    return this._getIssueById$(issueId, cfg, true);
  }

  getReducedIssueById$(issueId: string, cfg: JiraCfg): Observable<JiraIssueReduced> {
    return this._getIssueById$(issueId, cfg, false);
  }

  getCurrentUser$(cfg: JiraCfg, isForce: boolean = false): Observable<JiraOriginalUser> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: `myself`,
        transform: mapResponse,
      },
      cfg,
      isForce,
    }) as Observable<JiraOriginalUser>;
  }

  listStatus$(cfg: JiraCfg): Observable<JiraOriginalStatus[]> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: `status`,
        transform: mapResponse,
      },
      cfg,
    }) as Observable<JiraOriginalStatus[]>;
  }

  getTransitionsForIssue$(
    issueId: string,
    cfg: JiraCfg,
  ): Observable<JiraOriginalTransition[]> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: `issue/${issueId}/transitions`,
        method: 'GET',
        query: {
          expand: 'transitions.fields',
        },
        transform: mapTransitionResponse,
      },
      cfg,
    }) as Observable<JiraOriginalTransition[]>;
  }

  transitionIssue$(
    issueId: string,
    transitionId: string,
    cfg: JiraCfg,
  ): Observable<unknown> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: `issue/${issueId}/transitions`,
        method: 'POST',
        body: {
          transition: {
            id: transitionId,
          },
        },
        transform: mapResponse,
      },
      cfg,
    });
  }

  updateAssignee$(issueId: string, accountId: string, cfg: JiraCfg): Observable<unknown> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: `issue/${issueId}/assignee`,
        method: 'PUT',
        body: {
          accountId,
        },
      },
      cfg,
    });
  }

  updateIssueFields$(
    issueId: string,
    fields: Record<string, unknown>,
    cfg: JiraCfg,
  ): Observable<unknown> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: `issue/${issueId}`,
        method: 'PUT',
        body: {
          fields,
        },
      },
      cfg,
    });
  }

  addWorklog$({
    issueId,
    started,
    timeSpent,
    comment,
    cfg,
  }: {
    issueId: string;
    started: string;
    timeSpent: number;
    comment: string;
    cfg: JiraCfg;
  }): Observable<unknown> {
    const worklog = {
      started: formatJiraDate(started),
      timeSpentSeconds: Math.floor(timeSpent / 1000),
      comment,
    };
    return this._sendRequest$({
      jiraReqCfg: {
        pathname: `issue/${issueId}/worklog`,
        method: 'POST',
        body: worklog,
        transform: mapResponse,
      },
      cfg,
    });
  }

  private _getIssueById$(
    issueId: string,
    cfg: JiraCfg,
    isGetChangelog: boolean = false,
  ): Observable<JiraIssue> {
    return this._sendRequest$({
      jiraReqCfg: {
        transform: mapIssueResponse,
        pathname: `issue/${issueId}`,
        query: {
          expand: isGetChangelog ? ['changelog', 'description'] : ['description'],
        },
      },
      cfg,
    }) as Observable<JiraIssue>;
  }

  // Complex Functions

  // --------
  private _fetchAllJiraSearchPages$({
    cfg,
    pathname,
    body,
    isCloudJqlSearch = false,
    suppressErrorSnack = false,
  }: {
    cfg: JiraCfg;
    pathname: string;
    body: Record<string, unknown>;
    isCloudJqlSearch?: boolean;
    suppressErrorSnack?: boolean;
  }): Observable<JiraIssueOriginal[]> {
    return this._fetchJiraSearchPage$({
      cfg,
      pathname,
      body,
      suppressErrorSnack,
    }).pipe(
      concatMap((firstPage) => {
        return this._fetchRemainingJiraSearchPages$({
          cfg,
          pathname,
          baseBody: body,
          previousPage: firstPage,
          isCloudJqlSearch,
          suppressErrorSnack,
          fetchedPages: 1,
        }).pipe(map((issues) => [...(firstPage.issues || []), ...issues]));
      }),
    );
  }

  private _fetchRemainingJiraSearchPages$({
    cfg,
    pathname,
    baseBody,
    previousPage,
    isCloudJqlSearch,
    suppressErrorSnack,
    fetchedPages,
  }: {
    cfg: JiraCfg;
    pathname: string;
    baseBody: Record<string, unknown>;
    previousPage: JiraIssueSearchResponse;
    isCloudJqlSearch: boolean;
    suppressErrorSnack: boolean;
    fetchedPages: number;
  }): Observable<JiraIssueOriginal[]> {
    if (fetchedPages >= JIRA_MAX_AUTO_IMPORT_PAGES) {
      return of([]);
    }

    const nextPageBody = this._getNextJiraSearchPageBody({
      previousPage,
      baseBody,
      isCloudJqlSearch,
    });

    if (!nextPageBody) {
      return of([]);
    }

    return this._fetchJiraSearchPage$({
      cfg,
      pathname,
      body: nextPageBody,
      suppressErrorSnack,
    }).pipe(
      concatMap((page) =>
        this._fetchRemainingJiraSearchPages$({
          cfg,
          pathname,
          baseBody,
          previousPage: page,
          isCloudJqlSearch,
          suppressErrorSnack,
          fetchedPages: fetchedPages + 1,
        }).pipe(map((issues) => [...(page.issues || []), ...issues])),
      ),
    );
  }

  private _fetchJiraSearchPage$({
    cfg,
    pathname,
    body,
    suppressErrorSnack,
  }: {
    cfg: JiraCfg;
    pathname: string;
    body: Record<string, unknown>;
    suppressErrorSnack: boolean;
  }): Observable<JiraIssueSearchResponse> {
    return this._sendRequest$({
      jiraReqCfg: {
        pathname,
        method: 'POST',
        body,
      },
      cfg,
      suppressErrorSnack,
    }).pipe(
      map(
        (res) =>
          ((res as JiraApiEnvelope<JiraIssueSearchResponse>).response ||
            {}) as JiraIssueSearchResponse,
      ),
    );
  }

  private _getNextJiraSearchPageBody({
    previousPage,
    baseBody,
    isCloudJqlSearch,
  }: {
    previousPage: JiraIssueSearchResponse;
    baseBody: Record<string, unknown>;
    isCloudJqlSearch: boolean;
  }): Record<string, unknown> | null {
    const maxResults =
      typeof previousPage.maxResults === 'number'
        ? previousPage.maxResults
        : (baseBody.maxResults as number | undefined);
    const issueCount = previousPage.issues?.length || 0;
    const pageSize = Math.max(maxResults || issueCount || JIRA_MAX_RESULTS, 1);

    if (isCloudJqlSearch) {
      return previousPage.nextPageToken
        ? {
            ...baseBody,
            nextPageToken: previousPage.nextPageToken,
          }
        : null;
    }

    if (
      previousPage.total === undefined ||
      previousPage.startAt === undefined ||
      issueCount === 0
    ) {
      return null;
    }

    const startAt = previousPage.startAt + pageSize;
    return startAt < previousPage.total
      ? {
          ...baseBody,
          startAt,
        }
      : null;
  }

  private _isInterfacesReadyIfNeeded$(cfg: JiraCfg): Observable<boolean> {
    if (IS_ELECTRON || IS_ANDROID_WEB_VIEW || cfg.allowFetchFallback) {
      return of(true);
    }
    return this._extensionReady$;
  }

  private _isMinimalSettings(settings: JiraCfg): boolean {
    return !!(
      settings &&
      settings.host &&
      settings.userName &&
      settings.password &&
      (IS_ELECTRON ||
        IS_ANDROID_WEB_VIEW ||
        this._isExtension ||
        settings.allowFetchFallback)
    );
  }

  private _sendRequest$({
    jiraReqCfg,
    cfg,
    isForce = false,
    suppressErrorSnack = false,
  }: {
    jiraReqCfg: JiraRequestCfg;
    cfg: JiraCfg;
    isForce?: boolean;
    suppressErrorSnack?: boolean;
  }): Observable<any> {
    return this._isInterfacesReadyIfNeeded$(cfg).pipe(
      take(1),
      concatMap(() => {
        // assign uuid to request to know which responsive belongs to which promise
        const requestId = `${jiraReqCfg.pathname}__${
          jiraReqCfg.method || 'GET'
        }__${nanoid()}`;

        if (!isOnline()) {
          this._snackService.open({
            type: 'CUSTOM',
            msg: T.G.NO_CON,
            ico: 'cloud_off',
          });
          return throwError({ [HANDLED_ERROR_PROP_STR]: 'Jira Offline ' + requestId });
        }

        if (!this._isMinimalSettings(cfg)) {
          this._snackService.open({
            type: 'ERROR',
            msg:
              !IS_ELECTRON && !this._isExtension && !IS_ANDROID_WEB_VIEW
                ? T.F.JIRA.S.EXTENSION_NOT_LOADED
                : T.F.JIRA.S.INSUFFICIENT_SETTINGS,
          });
          return throwError({
            [HANDLED_ERROR_PROP_STR]: 'Insufficient Settings for Jira ' + requestId,
          });
        }

        if (this._isBlockAccess && !isForce) {
          IssueLog.err('Blocked Jira Access to prevent being shut out');
          this._bannerService.open({
            id: BannerId.JiraUnblock,
            msg: T.F.JIRA.BANNER.BLOCK_ACCESS_MSG,
            svgIco: 'jira',
            action: {
              label: T.F.JIRA.BANNER.BLOCK_ACCESS_UNBLOCK,
              fn: () => this.unblockAccess(),
            },
          });
          return throwError({
            [HANDLED_ERROR_PROP_STR]:
              'Blocked access to prevent being shut out ' + requestId,
          });
        }

        // BUILD REQUEST START
        // -------------------
        const requestInit = this._makeRequestInit(jiraReqCfg, cfg);

        const queryStr = jiraReqCfg.query
          ? `?${stringifyQueryParams(jiraReqCfg.query)}`
          : '';
        const base = this._getJiraApiBaseUrl(cfg);
        const url = `${base}/${jiraReqCfg.pathname}${queryStr}`.trim();

        return this._sendRequestToExecutor$(
          requestId,
          url,
          requestInit,
          jiraReqCfg.transform,
          cfg,
          suppressErrorSnack,
        );
        // NOTE: offline is sexier & easier than cache, but in case we change our mind...
        // const args = [requestId, url, requestInit, jiraReqCfg.transform];
        // return this._issueCacheService.cache(url, requestInit, this._sendRequestToExecutor$.bind(this), args);
      }),
    );
  }

  private _sendRequestToExecutor$(
    requestId: string,
    url: string,
    requestInit: RequestInit,
    transform: ((res: any, cfg: JiraCfg) => unknown) | undefined,
    jiraCfg: JiraCfg,
    suppressErrorSnack: boolean,
  ): Observable<any> {
    // direct-fetch path doesn't use _requestsLog / promise plumbing; bail out early
    if (IS_ANDROID_WEB_VIEW || jiraCfg.allowFetchFallback) {
      return this._directFetch$(url, requestInit, transform, jiraCfg, suppressErrorSnack);
    }

    let promiseResolve!: (value: unknown) => void;
    let promiseReject!: (reason?: unknown) => void;
    const promise = new Promise<unknown>((resolve, reject) => {
      promiseResolve = resolve;
      promiseReject = reject;
    });

    // save to request log (also sets up timeout)
    this._requestsLog[requestId] = this._makeJiraRequestLogItem({
      promiseResolve,
      promiseReject,
      requestId,
      requestInit,
      transform,
      jiraCfg,
    });

    const requestToSend = { requestId, requestInit, url };
    if (IS_ELECTRON) {
      // Wrap in Promise.resolve().then so a synchronous throw from
      // _toElectronRequestInit is routed through _handleResponse (which clears
      // the logged request) rather than escaping past the .catch.
      void Promise.resolve()
        .then(() =>
          this._jiraElectronBridge.makeRequest({
            requestId,
            url,
            requestInit: this._toElectronRequestInit(requestInit),
            allowSelfSignedCertificate: jiraCfg.isAllowSelfSignedCertificate === true,
          }),
        )
        .then((response) => this._handleResponse(response))
        .catch((error: unknown) =>
          this._handleResponse({
            requestId,
            error: { message: getErrorTxt(error) },
          }),
        );
    } else if (this._isExtension) {
      this._chromeExtensionInterfaceService.dispatchEvent(
        'SP_JIRA_REQUEST',
        requestToSend,
      );
    } else {
      throw new Error('Jira: No valid interface found');
    }

    this._globalProgressBarService.countUp();
    return from(promise).pipe(
      catchError((err) => {
        const errTxt = `Jira: ${getErrorTxt(err)}`;
        const status = extractHttpStatus(err);
        IssueLog.err('Jira request failed', { status });
        if (!suppressErrorSnack && !(err as { jiraBlocked?: boolean }).jiraBlocked) {
          this._snackService.open({ type: 'ERROR', msg: errTxt });
        }
        return throwError(() => ({ [HANDLED_ERROR_PROP_STR]: errTxt, status }));
      }),
      first(),
      finalize(() => this._globalProgressBarService.countDown()),
    );
  }

  private _directFetch$(
    url: string,
    requestInit: RequestInit,
    transform: ((res: any, cfg: JiraCfg) => unknown) | undefined,
    jiraCfg: JiraCfg,
    suppressErrorSnack: boolean,
  ): Observable<unknown> {
    const abortController = new AbortController();
    const timeoutId = this._scheduleRequestTimeout(() => abortController.abort(), {
      suppressSnack: suppressErrorSnack,
    });

    this._globalProgressBarService.countUp();

    return from(
      fetch(url, { ...requestInit, signal: abortController.signal })
        .then((response) => this._parseFetchResponse(response))
        .then((res) => {
          const resObj = res as Record<string, unknown> | null;
          if (Array.isArray(resObj?.errorMessages)) {
            throw new Error((resObj.errorMessages as string[]).join(', '));
          }
          return transform ? transform({ response: res }, jiraCfg) : { response: res };
        })
        .finally(() => clearTimeout(timeoutId)),
    ).pipe(
      catchError((err) => {
        if ((err as { name?: string })?.name === 'AbortError') {
          return throwError(() => ({
            [HANDLED_ERROR_PROP_STR]: 'Jira: Request timed out',
          }));
        }
        const errTxt = `Jira: ${getErrorTxt(err)}`;
        const status = extractHttpStatus(err);
        IssueLog.err('Jira request failed', { status });
        if (!suppressErrorSnack && !(err as { jiraBlocked?: boolean }).jiraBlocked) {
          this._snackService.open({ type: 'ERROR', msg: errTxt });
        }
        return throwError(() => ({ [HANDLED_ERROR_PROP_STR]: errTxt, status }));
      }),
      first(),
      finalize(() => this._globalProgressBarService.countDown()),
    );
  }

  private _makeRequestInit(jr: JiraRequestCfg, cfg: JiraCfg): RequestInit {
    const isScopedToken = !!cfg.cloudId?.trim();
    return {
      method: jr.method || 'GET',

      ...(jr.body ? { body: JSON.stringify(jr.body) } : {}),

      headers: {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        'Content-Type': 'application/json',
        ...(cfg.usePAT && !isScopedToken
          ? {
              Cookie: '',
              authorization: `Bearer ${cfg.password}`,
            }
          : {
              Cookie: '',
              authorization: toBasicAuthHeader(cfg.userName, cfg.password),
            }),
      },
    };
  }

  private _getJiraApiBaseUrl(cfg: JiraCfg): string {
    const cloudId = cfg.cloudId?.trim();
    if (!cloudId) {
      return `${stripTrailing(cfg.host || 'null', '/')}/rest/api/${API_VERSION}`;
    }

    if (!JIRA_CLOUD_ID_PATTERN.test(cloudId)) {
      throw new Error('Invalid Jira Cloud ID');
    }

    return `${SCOPED_API_BASE_URL}/ex/jira/${cloudId}/rest/api/3`;
  }

  private _toElectronRequestInit(requestInit: RequestInit): JiraElectronRequestInit {
    const method = requestInit.method || 'GET';
    if (method !== 'GET' && method !== 'POST' && method !== 'PUT') {
      throw new Error('Invalid Jira request method');
    }

    return {
      method: method as JiraRequestMethod,
      headers: requestInit.headers as Record<string, string>,
      ...(typeof requestInit.body === 'string' ? { body: requestInit.body } : {}),
    };
  }

  private async _checkSetWonkyCookie(cfg: JiraCfg): Promise<string | null> {
    const ssVal = sessionStorage.getItem(SS.JIRA_WONKY_COOKIE);
    if (ssVal && ssVal.length > 0) {
      return ssVal;
    } else {
      const loginUrl = `${cfg.host}`;
      const apiUrl = `${cfg.host}/rest/api/${API_VERSION}/myself`;

      const val = await this._matDialog
        .open(DialogPromptComponent, {
          data: {
            // TODO add message to translations
            placeholder: 'Insert Cookie String',
            message: `<h3>Jira Wonky Cookie Authentication</h3>
<ol>
  <li><a href="${loginUrl}">Log into Jira from your browser</a></li>
  <li><a href="${apiUrl}" target="_blank">Go to this api url</a></li>
  <li>Open up the dev tools (Ctrl+Shift+i)</li>
  <li>Navigate to the "Network" tab and reload page</li>
  <li>Click the "myself" file on the left side.</li>
  <li>In the "Headers" tab, scroll down and locate the "Request Headers" section.</li>
  <li>Locate the "cookie" header and right click to copy the value</li>
  <li>Fill this form with the cookie as "cookie: {paste-cookie-value}"</li>
</ol>`,
          },
        })
        .afterClosed()
        .toPromise();

      if (typeof val === 'string') {
        sessionStorage.setItem(SS.JIRA_WONKY_COOKIE, val);
        return val;
      }
    }

    this._blockAccess();
    return null;
  }

  private _makeJiraRequestLogItem({
    promiseResolve,
    promiseReject,
    requestId,
    requestInit,
    transform,
    jiraCfg,
  }: {
    promiseResolve: (value: unknown) => void;
    promiseReject: (reason?: unknown) => void;
    requestId: string;
    requestInit: RequestInit;
    transform: ((res: any, cfg: JiraCfg) => unknown) | undefined;
    jiraCfg: JiraCfg;
  }): JiraRequestLogItem {
    return {
      transform,
      resolve: promiseResolve,
      reject: promiseReject,
      // NOTE: only needed for debug
      requestInit,
      jiraCfg,

      timeoutId: this._scheduleRequestTimeout(() => {
        this._requestsLog[requestId].reject('Request timed out');
        delete this._requestsLog[requestId];
      }),
    };
  }

  private _handleResponse(res: JiraCallbackResponse): void {
    // check if proper id is given in callback and if exists in requestLog
    if (res.requestId && this._requestsLog[res.requestId]) {
      const currentRequest = this._requestsLog[res.requestId];
      // cancel timeout for request
      window.clearTimeout(currentRequest.timeoutId);

      // resolve saved promise
      if (!res || res.error) {
        // NOTE: never log `currentRequest` — it holds `jiraCfg` (plaintext
        // password) and `requestInit.headers.authorization`. The log history
        // is exportable, so credentials must never reach it.
        IssueLog.err('JIRA_RESPONSE_ERROR', {
          requestId: res?.requestId,
          status: res?.error?.status,
        });
        // let msg =
        const blocked =
          res?.error && isUnauthorizedError(res.error) ? this._blockAccess() : undefined;

        currentRequest.reject({ ...res, ...blocked });
      } else {
        // IssueLog.log('JIRA_RESPONSE', res);
        if (currentRequest.transform) {
          // data can be invalid, that's why we check
          try {
            currentRequest.resolve(currentRequest.transform(res, currentRequest.jiraCfg));
          } catch {
            // Do not log `currentRequest` (contains jiraCfg + auth header).
            IssueLog.err('JIRA_TRANSFORM_ERROR', { requestId: res?.requestId });
            this._snackService.open({
              type: 'ERROR',
              msg: T.F.JIRA.S.INVALID_RESPONSE,
            });
          }
        } else {
          currentRequest.resolve(res);
        }
      }
      // delete entry for promise afterwards
      delete this._requestsLog[res.requestId];
    } else {
      IssueLog.err('Jira: Response Request ID not existing', res && res.requestId);
    }
  }

  private _scheduleRequestTimeout(
    onTimeout: () => void,
    { suppressSnack = false } = {},
  ): number {
    return window.setTimeout(() => {
      IssueLog.log('ERROR', 'Jira Request timed out');
      if (!suppressSnack)
        this._snackService.open({ msg: T.F.JIRA.S.TIMED_OUT, type: 'ERROR' });
      onTimeout();
    }, JIRA_REQUEST_TIMEOUT_DURATION);
  }

  private async _parseFetchResponse(response: Response): Promise<unknown> {
    if (!response.ok) {
      const blocked = isUnauthorizedError(response) ? this._blockAccess() : undefined;

      const errorBody = response.body
        ? await streamToJsonIfPossible(response.body).catch(() => null)
        : null;

      throw Object.assign(new Error(`HTTP ${response.status}`), {
        status: response.status,
        error: errorBody,
        ...blocked,
      });
    }

    return response.body ? streamToJsonIfPossible(response.body) : null;
  }

  // Called only on auth failures (401/403) to proactively stop further requests before
  // Jira locks out the account or IP due to repeated bad credentials.
  private _blockAccess(): { jiraBlocked: true } {
    // TODO also shut down all existing requests
    this._isBlockAccess = true;
    sessionStorage.setItem(BLOCK_ACCESS_KEY, 'true');
    sessionStorage.removeItem(SS.JIRA_WONKY_COOKIE);
    return { jiraBlocked: true };
  }
}

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
async function streamToString(stream: ReadableStream): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let result = '';
  let done = false;

  while (!done) {
    const { value, done: doneReading } = await reader.read();
    done = doneReading;
    if (value) {
      result += decoder.decode(value, { stream: true });
    }
  }

  result += decoder.decode(); // flush the decoder
  return result;
}

const extractHttpStatus = (err: unknown): number | undefined => {
  if (!err || typeof err !== 'object') return undefined;
  const e = err as { status?: number; error?: { statusCode?: number; status?: number } };
  return e.status ?? e.error?.statusCode ?? e.error?.status;
};

const isUnauthorizedError = ({
  status,
  statusCode,
  message,
}: {
  status?: number;
  statusCode?: number;
  message?: string;
}): boolean => {
  const code = statusCode ?? status;
  return (
    code === 401 || code === 403 || message === 'Forbidden' || message === 'Unauthorized'
  );
};

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
async function streamToJsonIfPossible(stream: ReadableStream): Promise<unknown> {
  const text = await streamToString(stream);
  try {
    return JSON.parse(text);
  } catch {
    IssueLog.err('Jira: Could not parse response');
    return text;
  }
}

// eslint-disable-next-line prefer-arrow/prefer-arrow-functions
function stringifyQueryParams(
  params: Record<string, string | boolean | number | string[]>,
): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) {
      // arrayFormat: 'comma' - join array values with comma
      searchParams.set(key, value.join(','));
    } else if (value !== undefined && value !== null) {
      searchParams.set(key, String(value));
    }
  }
  return searchParams.toString();
}

const buildScopedJiraPickerJql = (searchTerm: string, searchJqlQuery: string): string => {
  const configuredJql = searchJqlQuery.trim();
  const orderByMatch = configuredJql.match(/(?:^|\s+)ORDER\s+BY\s+/i);
  const condition = orderByMatch
    ? configuredJql.slice(0, orderByMatch.index).trim()
    : configuredJql;
  const orderBy = orderByMatch
    ? configuredJql.slice(orderByMatch.index! + orderByMatch[0].length).trim()
    : '';
  const clauses = condition ? [`(${condition})`] : [];
  const normalizedSearchTerm = searchTerm.trim();

  if (normalizedSearchTerm) {
    const escapedSearchTerm = normalizedSearchTerm
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"');
    clauses.push(`(text ~ "${escapedSearchTerm}" OR key = "${escapedSearchTerm}")`);
  }

  const jql = clauses.join(' AND ');
  if (!jql) {
    return orderBy ? `ORDER BY ${orderBy}` : 'ORDER BY updated DESC';
  }

  return `${jql}${orderBy ? ` ORDER BY ${orderBy}` : ''}`;
};
