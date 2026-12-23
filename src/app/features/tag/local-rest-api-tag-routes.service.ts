import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import typia from 'typia';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';
import { parseLocalRestApiBody } from '../../core/electron/local-rest-api-body';
import { LocalRestApiFeatureRoutes } from '../../core/electron/local-rest-api-feature-routes';
import {
  createErrorResponse,
  createSuccessResponse,
} from '../../core/electron/local-rest-api-response';
import { TagService } from './tag.service';

interface CreateTagFields {
  title: string;
  color?: string;
}

/** Only these fields may be set on a tag through the REST API. */
const WRITABLE_KEYS: ReadonlySet<string> = new Set(['title', 'color']);

/** What the color picker writes; the value ends up in inline styles. */
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const getQueryParam = (
  query: Record<string, string | string[]>,
  key: string,
): string | undefined => {
  const value = query[key];
  return Array.isArray(value) ? value[0] : value;
};

/** Local REST API routes under `/tags`. */
@Injectable()
export class LocalRestApiTagRoutesService implements LocalRestApiFeatureRoutes {
  private readonly _tagService = inject(TagService);

  async handle(
    request: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload | undefined> {
    const { method, requestId, query, body } = request;
    const segments = request.path.split('/').filter(Boolean);
    if (segments.length !== 1 || segments[0] !== 'tags') {
      return undefined;
    }
    if (method === 'GET') {
      return this._handleList(requestId, query);
    }
    if (method === 'POST') {
      return this._handleCreate(requestId, body);
    }
    return undefined;
  }

  private async _handleList(
    requestId: string,
    query: Record<string, string | string[]>,
  ): Promise<LocalRestApiResponsePayload> {
    const queryText = getQueryParam(query, 'query');

    let tags = await firstValueFrom(this._tagService.tags$);

    if (queryText) {
      const lowerQuery = queryText.toLowerCase();
      tags = tags.filter((t) => t.title.toLowerCase().includes(lowerQuery));
    }

    return createSuccessResponse(requestId, 200, tags);
  }

  private async _handleCreate(
    requestId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    const parsed = parseLocalRestApiBody(
      requestId,
      body,
      WRITABLE_KEYS,
      (b) => typia.validate<CreateTagFields>(b),
      'tag',
    );
    if (!parsed.ok) {
      return parsed.response;
    }
    const { color } = parsed.value;
    // `#work` means the tag `work`, as it does when typed in the app.
    const title = parsed.value.title.trim().replace(/^#/, '').trim();

    if (!title) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'title must be a non-empty string',
      );
    }
    if (color !== undefined && !HEX_COLOR.test(color)) {
      return createErrorResponse(
        requestId,
        400,
        'INVALID_INPUT',
        'color must be a hex color such as #42a5f5',
      );
    }

    // Short syntax matches tags by title ignoring case, so a second one with
    // the same title could never be typed. The id lets a script use the first.
    const existing = (await firstValueFrom(this._tagService.tags$)).find(
      (tag) => tag.title.toLowerCase() === title.toLowerCase(),
    );
    if (existing) {
      return createErrorResponse(
        requestId,
        409,
        'TAG_ALREADY_EXISTS',
        'A tag with this title already exists',
        { id: existing.id },
      );
    }

    const id = this._tagService.addTag({ title, ...(color ? { color } : {}) });
    const tags = await firstValueFrom(this._tagService.tags$);

    return createSuccessResponse(
      requestId,
      201,
      tags.find((tag) => tag.id === id),
    );
  }
}
