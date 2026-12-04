import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { CaldavSyncAdapterService } from './caldav-sync-adapter.service';
import { CaldavClientService } from './caldav-client.service';
import { CaldavCfg } from './caldav.model';

const BASE_CFG: CaldavCfg = {
  isEnabled: true,
  caldavUrl: 'https://cal.example.com',
  resourceName: 'Personal',
  username: 'user',
  password: 'secret',
  categoryFilter: null,
};

describe('CaldavSyncAdapterService.deleteIssue', () => {
  let adapter: CaldavSyncAdapterService;
  let client: jasmine.SpyObj<CaldavClientService>;

  beforeEach(() => {
    client = jasmine.createSpyObj('CaldavClientService', ['deleteTask$', 'createTask$']);
    client.deleteTask$.and.returnValue(of(undefined));
    TestBed.configureTestingModule({
      providers: [
        CaldavSyncAdapterService,
        { provide: CaldavClientService, useValue: client },
      ],
    });
    adapter = TestBed.inject(CaldavSyncAdapterService);
  });

  // The generic remote-delete path has no gate of its own (#10096): existing
  // providers saved without the key must never delete server data.
  it('does nothing for a provider saved without the setting', async () => {
    await adapter.deleteIssue('uid-1', BASE_CFG);
    await adapter.deleteIssue('uid-1', { ...BASE_CFG, twoWaySync: { isDone: 'both' } });

    expect(client.deleteTask$).not.toHaveBeenCalled();
  });

  it('does nothing when the setting is off', async () => {
    await adapter.deleteIssue('uid-1', {
      ...BASE_CFG,
      twoWaySync: { deleteOnServer: false },
    });

    expect(client.deleteTask$).not.toHaveBeenCalled();
  });

  it('deletes the VTODO when the user opted in', async () => {
    const cfg: CaldavCfg = { ...BASE_CFG, twoWaySync: { deleteOnServer: true } };

    await adapter.deleteIssue('uid-1', cfg);

    expect(client.deleteTask$).toHaveBeenCalledOnceWith(cfg, 'uid-1');
  });
});

describe('CaldavSyncAdapterService.createIssue', () => {
  let adapter: CaldavSyncAdapterService;
  let client: jasmine.SpyObj<CaldavClientService>;

  beforeEach(() => {
    client = jasmine.createSpyObj('CaldavClientService', ['createTask$']);
    client.createTask$.and.returnValue(
      of({
        id: 'sp-todo-task-1@super-productivity',
        completed: false,
        item_url: '',
        summary: 'Buy milk',
        labels: [],
        etag_hash: 5,
      }),
    );
    TestBed.configureTestingModule({
      providers: [
        CaldavSyncAdapterService,
        { provide: CaldavClientService, useValue: client },
      ],
    });
    adapter = TestBed.inject(CaldavSyncAdapterService);
  });

  it('derives the UID from the task id so a repeated create finds the same VTODO', async () => {
    const created = await adapter.createIssue('Buy milk', BASE_CFG, { taskId: 'task-1' });

    expect(client.createTask$).toHaveBeenCalledOnceWith(BASE_CFG, {
      uid: 'sp-todo-task-1@super-productivity',
      summary: 'Buy milk',
    });
    expect(created.issueId).toBe('sp-todo-task-1@super-productivity');
    expect(created.issueData['etag_hash']).toBe(5);
  });

  it('refuses to create without a task id', async () => {
    await expectAsync(adapter.createIssue('Buy milk', BASE_CFG)).toBeRejected();
    expect(client.createTask$).not.toHaveBeenCalled();
  });
});

describe('CaldavSyncAdapterService.fetchIssue', () => {
  let adapter: CaldavSyncAdapterService;
  let client: jasmine.SpyObj<CaldavClientService>;

  beforeEach(() => {
    client = jasmine.createSpyObj('CaldavClientService', ['getById$']);
    TestBed.configureTestingModule({
      providers: [
        CaldavSyncAdapterService,
        { provide: CaldavClientService, useValue: client },
      ],
    });
    adapter = TestBed.inject(CaldavSyncAdapterService);
  });

  it('returns the VTODO', async () => {
    client.getById$.and.returnValue(
      of({
        id: 'uid-1',
        completed: false,
        item_url: 'https://cal.example.com/uid-1.ics',
        summary: 'Buy milk',
        labels: [],
        etag_hash: 7,
      }),
    );

    const issue = await adapter.fetchIssue('uid-1', BASE_CFG);

    expect(issue['summary']).toBe('Buy milk');
  });

  // #11583: the push effect stays silent on an expected skip, so an edit of a
  // task whose VTODO was deleted on the server stands without an error.
  it('skips the push as expected when the VTODO is gone on the server', async () => {
    client.getById$.and.returnValue(of(null));

    await expectAsync(adapter.fetchIssue('uid-1', BASE_CFG)).toBeRejectedWith(
      jasmine.objectContaining({ isExpectedSyncSkip: true }),
    );
  });
});

// Completing a recurring VTODO's master ends the whole series on the server
// (#12104), so completion is never pushed for one; everything else keeps the
// user's directions.
describe('CaldavSyncAdapterService.getSyncConfig – recurring VTODOs', () => {
  let adapter: CaldavSyncAdapterService;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        CaldavSyncAdapterService,
        { provide: CaldavClientService, useValue: {} },
      ],
    });
    adapter = TestBed.inject(CaldavSyncAdapterService);
  });

  const cfgWith = (isDone: 'both' | 'pushOnly' | 'pullOnly'): CaldavCfg => ({
    ...BASE_CFG,
    twoWaySync: { isDone, title: 'both', notes: 'both' },
  });

  it('keeps pulling but stops pushing completion when set to both', () => {
    expect(adapter.getSyncConfig(cfgWith('both'), { isRecurring: true })).toEqual({
      isDone: 'pullOnly',
      title: 'both',
      notes: 'both',
    });
  });

  it('turns completion off when set to push only', () => {
    expect(adapter.getSyncConfig(cfgWith('pushOnly'), { isRecurring: true }).isDone).toBe(
      'off',
    );
  });

  it('leaves pull only alone', () => {
    expect(adapter.getSyncConfig(cfgWith('pullOnly'), { isRecurring: true }).isDone).toBe(
      'pullOnly',
    );
  });

  it('keeps pushing completion for a plain VTODO', () => {
    expect(
      adapter.getSyncConfig(cfgWith('both'), { isRecurring: undefined }).isDone,
    ).toBe('both');
    expect(adapter.getSyncConfig(cfgWith('both')).isDone).toBe('both');
  });
});
