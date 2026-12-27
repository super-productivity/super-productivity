import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { LocalRestApiRequestPayload } from '../../../../../electron/shared-with-frontend/local-rest-api.model';
import { selectUndoneOverdue } from '../store/task.selectors';
import { Task } from '../task.model';
import { AssistantChangeService } from './assistant-change.service';
import { LocalRestApiAssistantChangeRoutesService } from './local-rest-api-assistant-change-routes.service';

describe('LocalRestApiAssistantChangeRoutesService', () => {
  let service: LocalRestApiAssistantChangeRoutesService;
  let changeSpy: jasmine.Spy;
  const overdue = [{ id: 'late' } as Task];

  const request = (
    overrides: Partial<LocalRestApiRequestPayload>,
  ): LocalRestApiRequestPayload => ({
    requestId: 'r',
    method: 'POST',
    path: '/assistant/change',
    query: {},
    source: 'mcp',
    ...overrides,
  });

  beforeEach(() => {
    changeSpy = jasmine.createSpy().and.resolveTo({ status: 'ok', changed: ['title'] });
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({
          selectors: [{ selector: selectUndoneOverdue, value: overdue }],
        }),
        { provide: AssistantChangeService, useValue: { change: changeSpy } },
      ],
    });
    service = TestBed.inject(LocalRestApiAssistantChangeRoutesService);
  });

  it('does not exist for plain REST requests', async () => {
    const body = { id: 'a', title: 'x' };
    expect(await service.handle(request({ source: undefined, body }))).toBeUndefined();
    const list = { method: 'GET', path: '/assistant/overdue', source: undefined };
    expect(await service.handle(request(list))).toBeUndefined();
    expect(changeSpy).not.toHaveBeenCalled();
  });

  it('passes on a valid change and rejects an invalid one', async () => {
    const res = await service.handle(request({ body: { id: 'a', title: 'x' } }));
    expect(res?.body).toEqual({ ok: true, data: { status: 'ok', changed: ['title'] } });
    const bad = await service.handle(request({ body: { id: 'a', notes: 'x' } }));
    expect(bad?.status).toBe(400);
    expect(changeSpy).toHaveBeenCalledOnceWith({ id: 'a', title: 'x' });
  });

  it('lists overdue tasks', async () => {
    const res = await service.handle(
      request({ method: 'GET', path: '/assistant/overdue' }),
    );
    expect(res?.body).toEqual({ ok: true, data: overdue });
  });

  it('leaves other routes alone', async () => {
    expect(await service.handle(request({ path: '/tasks' }))).toBeUndefined();
  });
});
