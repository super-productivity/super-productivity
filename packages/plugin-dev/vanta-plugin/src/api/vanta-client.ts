import type { UnknownRecord, VantaTest } from '../domain/vanta-item';
import { errorMessage, stringifyForError, VantaApiError } from './vanta-errors';

export interface VantaClientOptions {
  oauthConfig: VantaOAuthConfig;
  baseUrl?: string;
  requestJson?: VantaRequestJson;
}

export interface VantaOAuthConfig {
  clientId: string;
  clientSecret: string;
  tokenScope: string;
  tokenUrl: string;
}

export interface VantaPageOptions {
  maxPages?: number;
  pageSize?: number;
}

export type VantaRequestJson = <T>(url: string, options: VantaRequestOptions) => Promise<T>;

export interface VantaRequestOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  responseType?: 'json' | 'text';
}

type NextPageReference = {
  kind: 'cursor' | 'url';
  value: string;
};

const DEFAULT_BASE_URL = 'https://api.vanta.com';
export const DEFAULT_VANTA_TOKEN_SCOPE = 'vanta-api.all:read';
export const DEFAULT_VANTA_TOKEN_URL = 'https://api.vanta.com/oauth/token';
export const ALLOWED_VANTA_HOSTS = ['api.vanta.com'] as const;
const DEFAULT_MAX_PAGES = 20;
const DEFAULT_PAGE_SIZE = 100;
const TEST_STATUS_QUERY_PARAM = 'status';
const TEST_STATUS = 'NEEDS_ATTENTION';
const TEST_FRAMEWORK_QUERY_PARAM = 'frameworkFilter';
const TEST_FRAMEWORK = 'soc2';
const CURSOR_QUERY_PARAM = 'pageCursor';

export class VantaClient {
  private accessToken: string | null = null;
  private accessTokenPromise: Promise<string> | null = null;
  private readonly oauthConfig: VantaOAuthConfig;
  private readonly baseUrl: string;
  private readonly requestJson: VantaRequestJson;

  constructor(options: VantaClientOptions) {
    this.oauthConfig = options.oauthConfig;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.requestJson = options.requestJson ?? fetchJson;
  }

  async testConnection(): Promise<void> {
    await this.getTests({ maxPages: 1, pageSize: 1 });
  }

  async getTests(options: VantaPageOptions = {}): Promise<VantaTest[]> {
    const records = await this.fetchPages(
      buildTestsUrl(this.baseUrl, options.pageSize ?? DEFAULT_PAGE_SIZE),
      options,
      ['tests', 'resources', 'results', 'data', 'items', 'records'],
    );

    return records.filter(isRecord) as VantaTest[];
  }

  private async fetchPages(
    firstUrl: string,
    options: VantaPageOptions,
    recordKeys: string[],
  ): Promise<unknown[]> {
    const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
    const records: unknown[] = [];
    const token = await this.getAccessToken();
    let pageUrl = firstUrl;

    for (let page = 0; page < maxPages; page += 1) {
      const body = await this.requestJson<unknown>(pageUrl, {
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token}`,
        },
      });

      records.push(...extractRecords(body, recordKeys));

      const next = extractNextPage(body);
      if (!next) {
        break;
      }

      pageUrl = toNextPageUrl(pageUrl, next);
    }

    return records;
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken) {
      return this.accessToken;
    }

    if (!this.accessTokenPromise) {
      this.accessTokenPromise = getVantaOAuthToken(this.oauthConfig, this.requestJson)
        .then((token) => {
          this.accessToken = token;
          return token;
        })
        .catch((error: unknown) => {
          this.accessTokenPromise = null;
          throw error;
        });
    }

    return this.accessTokenPromise;
  }
}

export const getVantaOAuthToken = async (
  config: VantaOAuthConfig,
  requestJson: VantaRequestJson = fetchJson,
): Promise<string> => {
  console.log('Getting Vanta OAuth token');

  const normalized = normalizeOAuthConfig(config);
  if (!normalized.clientId || !normalized.clientSecret) {
    throw new Error('Missing VANTA_CLIENT_ID or VANTA_CLIENT_SECRET');
  }

  assertAllowedVantaTokenUrl(normalized.tokenUrl);

  let body: unknown;
  try {
    body = await requestJson<unknown>(normalized.tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: {
        client_id: normalized.clientId,
        client_secret: normalized.clientSecret,
        scope: normalized.tokenScope,
        grant_type: 'client_credentials',
      },
    });
  } catch (error) {
    throw new Error(`Vanta OAuth token request failed: ${errorMessage(error)}`);
  }

  const token = getString(body, 'access_token');
  if (!token) {
    throw new Error(
      `Vanta OAuth response did not include access_token: ${stringifyForError(body)}`,
    );
  }

  console.log('Vanta OAuth token obtained successfully');
  return token;
};

const fetchJson: VantaRequestJson = async <T>(
  url: string,
  options: VantaRequestOptions,
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: options.headers,
      body: toFetchBody(options.body),
    });
  } catch (error) {
    throw new Error(`Vanta request failed: ${errorMessage(error)}`);
  }

  const body = await parseJsonResponse(response);
  if (!response.ok) {
    throw new VantaApiError(
      `Vanta request failed with HTTP ${response.status}: ${stringifyForError(body)}`,
      response.status,
      body,
    );
  }

  return body as T;
};

const normalizeOAuthConfig = (config: VantaOAuthConfig): VantaOAuthConfig => ({
  clientId: config.clientId.trim(),
  clientSecret: config.clientSecret.trim(),
  tokenScope: config.tokenScope.trim() || DEFAULT_VANTA_TOKEN_SCOPE,
  tokenUrl: config.tokenUrl.trim() || DEFAULT_VANTA_TOKEN_URL,
});

const assertAllowedVantaTokenUrl = (tokenUrl: string): void => {
  let hostname: string;
  try {
    hostname = new URL(tokenUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    throw new Error(`Invalid VANTA_TOKEN_URL: ${tokenUrl}`);
  }

  if (!ALLOWED_VANTA_HOSTS.includes(hostname as (typeof ALLOWED_VANTA_HOSTS)[number])) {
    throw new Error(
      `VANTA_TOKEN_URL host "${hostname}" is not allowed by this plugin. Use ${ALLOWED_VANTA_HOSTS.join(
        ', ',
      )}.`,
    );
  }
};

const toFetchBody = (body: unknown): BodyInit | undefined => {
  if (body == null) {
    return undefined;
  }

  return typeof body === 'string' ? body : JSON.stringify(body);
};

const buildTestsUrl = (baseUrl: string, pageSize: number): string => {
  const url = new URL('/v1/tests', trimTrailingSlash(baseUrl));
  url.searchParams.set('pageSize', String(pageSize));
  url.searchParams.set(TEST_STATUS_QUERY_PARAM, TEST_STATUS);
  url.searchParams.set(TEST_FRAMEWORK_QUERY_PARAM, TEST_FRAMEWORK);
  return url.toString();
};

const parseJsonResponse = async (response: Response): Promise<unknown> => {
  const text = await response.text();
  if (!text) {
    return {};
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { raw: text };
  }
};

const extractRecords = (body: unknown, recordKeys: string[]): unknown[] => {
  if (Array.isArray(body)) {
    return body;
  }

  if (!isRecord(body)) {
    return [];
  }

  for (const key of recordKeys) {
    const value = body[key];
    if (Array.isArray(value)) {
      return value;
    }
  }

  if (isRecord(body.results)) {
    return extractRecords(body.results, recordKeys);
  }

  if (isRecord(body.data)) {
    return extractRecords(body.data, recordKeys);
  }

  return [];
};

const extractNextPage = (body: unknown): NextPageReference | null => {
  if (!isRecord(body)) {
    return null;
  }

  const pageInfo = firstRecord(body, ['pageInfo', 'results.pageInfo', 'data.pageInfo']);
  if (pageInfo) {
    const hasNextPage = getPath(pageInfo, 'hasNextPage');
    if (hasNextPage === false) {
      return null;
    }

    const endCursor = firstString(pageInfo, ['endCursor', 'nextCursor']);
    if (hasNextPage === true && endCursor) {
      return { kind: 'cursor', value: endCursor };
    }
  }

  const nextUrl = firstString(body, [
    'next',
    'nextPage',
    'pagination.next',
    'meta.next',
    'links.next',
  ]);
  if (nextUrl) {
    return { kind: looksLikeUrl(nextUrl) ? 'url' : 'cursor', value: nextUrl };
  }

  const nextCursor = firstString(body, [
    'nextPageToken',
    'nextCursor',
    'pageInfo.nextCursor',
    'pageInfo.endCursor',
    'pagination.nextCursor',
    'pagination.next_page_token',
    'meta.nextCursor',
  ]);

  return nextCursor ? { kind: 'cursor', value: nextCursor } : null;
};

const toNextPageUrl = (currentUrl: string, next: NextPageReference): string => {
  if (next.kind === 'url') {
    return new URL(next.value, currentUrl).toString();
  }

  const url = new URL(currentUrl);
  url.searchParams.set(CURSOR_QUERY_PARAM, next.value);
  return url.toString();
};

const firstString = (record: UnknownRecord, paths: string[]): string | null => {
  for (const path of paths) {
    const value = getPath(record, path);
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }

  return null;
};

const getString = (value: unknown, path: string): string | null =>
  isRecord(value) ? firstString(value, [path]) : null;

const firstRecord = (record: UnknownRecord, paths: string[]): UnknownRecord | null => {
  for (const path of paths) {
    const value = getPath(record, path);
    if (isRecord(value)) {
      return value;
    }
  }

  return null;
};

const getPath = (record: UnknownRecord, path: string): unknown => {
  let current: unknown = record;
  for (const part of path.split('.')) {
    if (!isRecord(current)) {
      return undefined;
    }

    current = current[part];
  }

  return current;
};

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const looksLikeUrl = (value: string): boolean =>
  /^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith('/') || value.startsWith('?');

const trimTrailingSlash = (value: string): string =>
  value.endsWith('/') ? value.slice(0, -1) : value;
