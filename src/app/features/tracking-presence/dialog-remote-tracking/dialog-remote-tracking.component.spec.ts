import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatDialogRef } from '@angular/material/dialog';
import { provideMockStore } from '@ngrx/store/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { TaskService } from '../../tasks/task.service';
import { selectTaskEntities } from '../../tasks/store/task.selectors';
import { TrackingPresenceService } from '../tracking-presence.service';
import { RemoteSessionView } from '../tracking-presence.model';
import { DialogRemoteTrackingComponent } from './dialog-remote-tracking.component';

const view = (
  taskId: string | null,
  showStop = true,
  reason?: 'idle',
): RemoteSessionView =>
  ({
    session: {
      payload: {
        deviceLabel: 'Pixel 8',
        taskId,
        sinceTs: 0,
        ...(reason ? { reason } : {}),
      },
    },
    showStop,
  }) as unknown as RemoteSessionView;

describe('DialogRemoteTrackingComponent', () => {
  let taskService: jasmine.SpyObj<TaskService>;
  let presence: {
    remoteSessionView: ReturnType<typeof signal<RemoteSessionView | null>>;
  };
  let presenceStop: jasmine.Spy;
  let dialogRef: jasmine.SpyObj<MatDialogRef<DialogRemoteTrackingComponent>>;

  const createFixture = (
    v: RemoteSessionView,
    entities: Record<string, unknown> = {},
  ): ComponentFixture<DialogRemoteTrackingComponent> => {
    taskService = jasmine.createSpyObj<TaskService>('TaskService', [
      'setCurrentId',
      'toggleStartTask',
    ]);
    presenceStop = jasmine.createSpy('requestRemoteStop');
    presence = { remoteSessionView: signal<RemoteSessionView | null>(v) };
    dialogRef = jasmine.createSpyObj('MatDialogRef', ['close']);
    TestBed.configureTestingModule({
      imports: [DialogRemoteTrackingComponent],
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
        { provide: MatDialogRef, useValue: dialogRef },
      ],
    });
    const fixture = TestBed.createComponent(DialogRemoteTrackingComponent);
    fixture.detectChanges();
    return fixture;
  };

  const create = (
    v: RemoteSessionView,
    entities: Record<string, unknown> = {},
  ): DialogRemoteTrackingComponent => createFixture(v, entities).componentInstance;

  it('continues the remotely tracked task here', () => {
    const cmp = create(view('t1'), { t1: { id: 't1', title: 'Write', isDone: false } });
    cmp.continueHere();

    expect(taskService.setCurrentId).toHaveBeenCalledOnceWith('t1');
    expect(taskService.toggleStartTask).not.toHaveBeenCalled();
    expect(dialogRef.close).toHaveBeenCalled();
  });

  it('hides Continue here and prevents takeover while idle detection is paused', () => {
    const fixture = createFixture(view('t1', true, 'idle'), {
      t1: { id: 't1', title: 'Write', isDone: false },
    });

    expect(fixture.nativeElement.querySelector('button[color="primary"]')).toBeNull();

    fixture.componentInstance.continueHere();
    expect(taskService.setCurrentId).not.toHaveBeenCalled();
    expect(taskService.toggleStartTask).not.toHaveBeenCalled();
  });

  it('continues the task the other device switched to while the dialog was open', () => {
    const cmp = create(view('t1'), {
      t1: { id: 't1', title: 'Write', isDone: false },
      t2: { id: 't2', title: 'Review', isDone: false },
    });
    presence.remoteSessionView.set(view('t2'));
    cmp.continueHere();

    expect(taskService.setCurrentId).toHaveBeenCalledOnceWith('t2');
  });

  it('falls back to the normal start when the task has not synced here yet', () => {
    const cmp = create(view('unknown'));
    cmp.continueHere();

    expect(taskService.setCurrentId).not.toHaveBeenCalled();
    expect(taskService.toggleStartTask).toHaveBeenCalledTimes(1);
  });

  it('continues the same task even when it is done here', () => {
    const cmp = create(view('t1'), { t1: { id: 't1', title: 'Write', isDone: true } });
    cmp.continueHere();

    expect(taskService.setCurrentId).toHaveBeenCalledOnceWith('t1');
    expect(taskService.toggleStartTask).not.toHaveBeenCalled();
  });

  it('does not switch tasks when this device started tracking meanwhile', () => {
    const cmp = create(view('t1'), { t1: { id: 't1', title: 'Write', isDone: false } });
    presence.remoteSessionView.set(null);
    cmp.continueHere();

    expect(taskService.setCurrentId).not.toHaveBeenCalled();
    expect(taskService.toggleStartTask).not.toHaveBeenCalled();
    expect(dialogRef.close).toHaveBeenCalled();
  });

  it('stops tracking on the other device', () => {
    const cmp = create(view('t1'));
    cmp.stopRemote();

    expect(presenceStop).toHaveBeenCalledTimes(1);
    expect(taskService.setCurrentId).not.toHaveBeenCalled();
    expect(dialogRef.close).toHaveBeenCalled();
  });

  it('drops the stop action once the remote session is no longer live', () => {
    const cmp = create(view('t1'));
    expect(cmp.canStop()).toBe(true);

    presence.remoteSessionView.set(null);
    expect(cmp.canStop()).toBe(false);
  });
});
