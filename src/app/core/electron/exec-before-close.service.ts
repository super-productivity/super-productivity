import { Injectable } from '@angular/core';
import { EMPTY, Observable } from 'rxjs';
import { IS_ELECTRON } from '../../app.constants';
import { ipcNotifyOnClose$ } from '../ipc-events';
import { BeforeCloseRequest } from '../../../../electron/shared-with-frontend/before-close.model';

@Injectable({ providedIn: 'root' })
export class ExecBeforeCloseService {
  onBeforeClose$: Observable<BeforeCloseRequest> = IS_ELECTRON
    ? ipcNotifyOnClose$
    : EMPTY;

  constructor() {}

  schedule(id: string): void {
    window.ea.scheduleRegisterBeforeClose(id);
  }

  unschedule(id: string): void {
    window.ea.unscheduleRegisterBeforeClose(id);
  }

  setDone(id: string, attemptId: string): void {
    window.ea.setDoneRegisterBeforeClose(id, attemptId);
  }
}
