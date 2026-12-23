import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { LocalRestApiTagRoutesService } from './local-rest-api-tag-routes.service';
import { DEFAULT_TAG } from './tag.const';
import { Tag } from './tag.model';
import { TagService } from './tag.service';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';

describe('LocalRestApiTagRoutesService', () => {
  let service: LocalRestApiTagRoutesService;
  let tagServiceMock: jasmine.SpyObj<TagService>;
  let tags$: BehaviorSubject<Tag[]>;

  const createTag = (id: string, title: string): Tag => ({ ...DEFAULT_TAG, id, title });

  const request = (
    method: string,
    path: string,
    body?: unknown,
    query: Record<string, string> = {},
  ): LocalRestApiRequestPayload => ({
    requestId: 'test-request-id',
    method,
    path,
    query,
    body,
  });

  const handle = async (
    req: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload> => {
    const response = await service.handle(req);
    if (!response) {
      throw new Error(`Route not handled: ${req.method} ${req.path}`);
    }
    return response;
  };

  const data = <T>(response: LocalRestApiResponsePayload): T => {
    if (!response.body.ok) {
      throw new Error(`Expected success, got ${response.body.error.code}`);
    }
    return response.body.data as T;
  };

  const errorOf = (
    response: LocalRestApiResponsePayload,
  ): { code: string; details?: unknown } | undefined =>
    response.body.ok ? undefined : response.body.error;

  beforeEach(() => {
    tags$ = new BehaviorSubject<Tag[]>([
      createTag('t1', 'Urgent'),
      createTag('t2', 'Important'),
    ]);
    tagServiceMock = jasmine.createSpyObj<TagService>('TagService', ['addTag'], {
      tags$,
    });
    tagServiceMock.addTag.and.callFake((tag: Partial<Tag>) => {
      tags$.next([...tags$.value, { ...createTag('new', ''), ...tag }]);
      return 'new';
    });
    TestBed.configureTestingModule({
      providers: [
        LocalRestApiTagRoutesService,
        { provide: TagService, useValue: tagServiceMock },
      ],
    });
    service = TestBed.inject(LocalRestApiTagRoutesService);
  });

  it('should leave other routes and methods alone', async () => {
    expect(await service.handle(request('GET', '/tasks'))).toBeUndefined();
    expect(await service.handle(request('GET', '/tags/t1'))).toBeUndefined();
    expect(await service.handle(request('DELETE', '/tags'))).toBeUndefined();
  });

  describe('GET /tags', () => {
    it('should return all tags', async () => {
      const response = await handle(request('GET', '/tags'));

      expect(response.status).toBe(200);
      expect(data<Tag[]>(response).map((t) => t.id)).toEqual(['t1', 't2']);
    });

    it('should filter tags by query', async () => {
      const response = await handle(
        request('GET', '/tags', undefined, { query: 'urgent' }),
      );

      expect(data<Tag[]>(response).map((t) => t.id)).toEqual(['t1']);
    });
  });

  describe('POST /tags', () => {
    it('should create a tag and return it', async () => {
      const response = await handle(
        request('POST', '/tags', { title: ' Deep Work ', color: '#42A5F5' }),
      );

      expect(response.status).toBe(201);
      expect(tagServiceMock.addTag).toHaveBeenCalledOnceWith({
        title: 'Deep Work',
        color: '#42A5F5',
      });
      expect(data<Tag>(response)).toEqual(
        jasmine.objectContaining({ id: 'new', title: 'Deep Work' }),
      );
    });

    it('should leave the color to the app when there is none', async () => {
      await handle(request('POST', '/tags', { title: 'Bugfix' }));

      expect(tagServiceMock.addTag).toHaveBeenCalledOnceWith({ title: 'Bugfix' });
    });

    it('should read a leading # as in short syntax', async () => {
      await handle(request('POST', '/tags', { title: '#bugfix' }));

      expect(tagServiceMock.addTag).toHaveBeenCalledOnceWith({ title: 'bugfix' });
    });

    it('should reject a title that exists in any case and name the tag', async () => {
      const response = await handle(request('POST', '/tags', { title: 'uRGENT' }));

      expect(response.status).toBe(409);
      expect(errorOf(response)).toEqual(
        jasmine.objectContaining({
          code: 'TAG_ALREADY_EXISTS',
          details: { id: 't1' },
        }),
      );
      expect(tagServiceMock.addTag).not.toHaveBeenCalled();
    });

    const invalid: [string, unknown, string][] = [
      ['no body', undefined, 'INVALID_INPUT'],
      ['no title', {}, 'INVALID_INPUT'],
      ['an empty title', { title: ' # ' }, 'INVALID_INPUT'],
      ['a title of another type', { title: 1 }, 'INVALID_INPUT'],
      ['a color that is no hex color', { title: 'A', color: 'url(x)' }, 'INVALID_INPUT'],
      ['an unknown field', { title: 'A', taskIds: ['x'] }, 'UNSUPPORTED_FIELD'],
    ];
    invalid.forEach(([name, body, code]) => {
      it(`should reject ${name}`, async () => {
        const response = await handle(request('POST', '/tags', body));

        expect(response.status).toBe(400);
        expect(errorOf(response)?.code).toBe(code);
        expect(tagServiceMock.addTag).not.toHaveBeenCalled();
      });
    });
  });
});
