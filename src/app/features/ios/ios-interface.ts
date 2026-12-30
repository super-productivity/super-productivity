import { BehaviorSubject, Subject } from 'rxjs';
import { App as CapacitorApp } from '@capacitor/app';
import { IS_IOS_NATIVE } from '../../util/is-native-platform';

export interface IosInterface {
  onResume$: Subject<void>;
  /** willEnterForeground only; onResume$ also fires after Control Center. */
  onWillEnterForeground$: Subject<void>;
  onPause$: Subject<void>;
  /**
   * From didEnterBackground until the app is active again. iOS may wake the
   * suspended app in between (see ios-background-refresh.ts).
   */
  isInBackground$: BehaviorSubject<boolean>;
}

// Plain Subjects (not ReplaySubjects): unlike androidInterface, the producer is
// a JS appStateChange listener registered at app bootstrap, so a resume/pause
// can never be delivered before the effects have subscribed. Note that
// appStateChange only fires on transitions — there is no emission at cold
// start. Pause-time persistence is handled in main.ts inside the
// BackgroundTask.beforeExit budget, not here; onPause$ only feeds fast,
// non-critical side effects like the widget snapshot push.
export const iosInterface: IosInterface = {
  onResume$: new Subject<void>(),
  onWillEnterForeground$: new Subject<void>(),
  onPause$: new Subject<void>(),
  isInBackground$: new BehaviorSubject<boolean>(false),
};

if (IS_IOS_NATIVE) {
  CapacitorApp.addListener('appStateChange', ({ isActive }) => {
    if (isActive) {
      iosInterface.isInBackground$.next(false);
      iosInterface.onResume$.next();
    } else {
      iosInterface.onPause$.next();
    }
  });
  CapacitorApp.addListener('pause', () => {
    iosInterface.isInBackground$.next(true);
  });
  CapacitorApp.addListener('resume', () => {
    iosInterface.onWillEnterForeground$.next();
  });
}
