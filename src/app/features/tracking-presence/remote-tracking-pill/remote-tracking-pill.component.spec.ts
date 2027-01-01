import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideMockStore } from '@ngrx/store/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { TaskService } from '../../tasks/task.service';
import { selectTaskEntities } from '../../tasks/store/task.selectors';
import { TrackingPresenceService } from '../tracking-presence.service';
import { RemoteSessionView } from '../tracking-presence.model';
import { RemoteTrackingPillComponent } from './remote-tracking-pill.component';

const makeView = (
  taskId: string | null,
  opts: { showStop?: boolean; isStale?: boolean; reason?: 'idle' } = {},
): RemoteSessionView =>
  ({
    session: {
      payload: {
        deviceLabel: 'Pixel 8',
        taskId,
        sinceTs: 1_700_000_000_000,
        ...(opts.reason ? { reason: opts.reason } : {}),
      },
    },
    isStale: opts.isStale ?? false,
    stateKey: 'F.TRACKING_PRESENCE.CHIP.TRACKING_ON',
    timeKey: 'F.TRACKING_PRESENCE.CHIP.SINCE',
    timeTs: 1_700_000_000_000,
    showStop: opts.showStop ?? true,
  }) as unknown as RemoteSessionView;

describe('RemoteTrackingPillComponent', () => {
  let taskService: jasmine.SpyObj<TaskService>;
  let presence: {
    remoteSessionView: ReturnType<typeof signal<RemoteSessionView | null>>;
  };
  let presenceStop: jasmine.Spy;

  const create = (
    v: RemoteSessionView | null,
    entities: Record<string, unknown> = {},
  ): ComponentFixture<RemoteTrackingPillComponent> => {
    taskService = jasmine.createSpyObj<TaskService>('TaskService', ['setCurrentId']);
    presenceStop = jasmine.createSpy('requestRemoteStop');
    presence = { remoteSessionView: signal<RemoteSessionView | null>(v) };

    TestBed.configureTestingModule({
      imports: [RemoteTrackingPillComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        provideMockStore({
          selectors: [{ selector: selectTaskEntities, value: entities }],
        }),
        { provide: TaskService, useValue: taskService },
        {
          provide: TrackingPresenceService,
          useValue: { ...presence, requestRemoteStop: presenceStop },
        },
      ],
    });
    const fixture = TestBed.createComponent(RemoteTrackingPillComponent);
    fixture.detectChanges();
    return fixture;
  };

  it('renders Continue here and starts the remote task locally when clicked', () => {
    const fixture = create(makeView('t1'), {
      t1: { id: 't1', title: 'Write docs', isDone: false },
    });

    const continueBtn: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('.continue-btn');
    expect(continueBtn).not.toBeNull();

    continueBtn?.click();
    expect(taskService.setCurrentId).toHaveBeenCalledOnceWith('t1');
    expect(presenceStop).not.toHaveBeenCalled();
  });

  it('hides Continue here when the remote task has not synced locally yet', () => {
    const fixture = create(makeView('unsynced-task'), {});

    const continueBtn: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('.continue-btn');
    expect(continueBtn).toBeNull();

    fixture.componentInstance.continueHere();
    expect(taskService.setCurrentId).not.toHaveBeenCalled();
  });

  it('hides Continue here while the remote session is paused by idle detection', () => {
    const fixture = create(makeView('t1', { reason: 'idle' }), {
      t1: { id: 't1', title: 'Write docs', isDone: false },
    });

    expect(fixture.nativeElement.querySelector('.continue-btn')).toBeNull();

    fixture.componentInstance.continueHere();
    expect(taskService.setCurrentId).not.toHaveBeenCalled();
  });

  it('still shows Continue here when the remote session is stale and Stop is hidden', () => {
    const fixture = create(makeView('t1', { showStop: false, isStale: true }), {
      t1: { id: 't1', title: 'Write docs', isDone: false },
    });

    expect(fixture.nativeElement.querySelector('.stop-btn')).toBeNull();
    const continueBtn: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('.continue-btn');
    expect(continueBtn).not.toBeNull();

    continueBtn?.click();
    expect(taskService.setCurrentId).toHaveBeenCalledOnceWith('t1');
  });

  it('stops tracking on the remote device when Stop is clicked', () => {
    const fixture = create(makeView('t1'), {
      t1: { id: 't1', title: 'Write docs', isDone: false },
    });

    const stopBtn: HTMLButtonElement | null =
      fixture.nativeElement.querySelector('.stop-btn');
    expect(stopBtn).not.toBeNull();

    stopBtn?.click();
    expect(presenceStop).toHaveBeenCalledTimes(1);
    expect(taskService.setCurrentId).not.toHaveBeenCalled();
  });
});
