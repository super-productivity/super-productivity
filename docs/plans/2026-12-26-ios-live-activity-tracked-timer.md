# iOS Live Activity for the tracked task timer

**Status:** Implemented; native build and device verification pending, 2026-12-26. Related issues: [#8398](https://github.com/super-productivity/super-productivity/issues/8398), [#7828](https://github.com/super-productivity/super-productivity/issues/7828), and [#7826](https://github.com/super-productivity/super-productivity/issues/7826).

## 1. Problem and fit

On iOS, the WebView's JavaScript is suspended after the app backgrounds. The existing resume path reconciles tracked time when the app returns, with a cap; it does not keep the app process or JavaScript timer running. Issue #7828 separates this accounting behavior from the user-facing need to see an elapsed timer while the app is backgrounded.

The running-task pointer is local to each device. A Live Activity should reflect the timer started on this iPhone or iPad, not imply that another device's running timer has synced. This is a focused, temporary glance surface while tracking is active, requested directly for implementation; it adds no always-visible app UI or new setting. Live Activities remain subject to the user's iOS per-app setting.

## 2. Prior art

Checked 2026-12-26. Sources are vendor documentation, not hands-on testing.

| App         | Live Activity content                                                      | Controls and scope                                                                                  | Source                                                                                                                       |
| ----------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Toggl Track | Current time entry and elapsed time on the Lock Screen and Dynamic Island. | Focuses on the active entry; availability is controlled in iOS Settings.                            | [Toggl Track iOS timer guide](https://support.toggl.com/en-us/article/toggl-track-timer-for-ios-8ew1yp), updated 2026-11-02. |
| Timery      | Current time entry on the Lock Screen and Dynamic Island.                  | Offers an interactive stop action and Shortcuts actions.                                            | [Timery press kit](https://timeryapp.com/presskit.html) and [Timery](https://timeryapp.com/).                                |
| Timesheet   | Current task and elapsed time on the Lock Screen and Dynamic Island.       | Offers pause, resume, and stop controls; its own settings can hide controls or the entire activity. | [Timesheet Live Activity guide](https://docs.timesheet.io/applications/ios-app/live-activity).                               |

**Take:** Show the local task title and a system-rendered elapsed timer; let tapping the activity open the app. **Deliberately don't:** add lock-screen start/stop controls, a new in-app preference, remote-device updates, or push-notification plumbing in this first version. This keeps the feature useful without duplicating timer controls or changing the app's per-device tracking model.

## 3. Design

- Add an ActivityKit timer activity to the existing `SupWidget` WidgetKit extension rather than creating another extension target. It is already embedded in the app, and a widget extension can provide both ordinary widgets and an `ActivityConfiguration`.
- The app currently targets iOS 16.0; ActivityKit Live Activities start at iOS 16.1. Lower the `SupWidget` target from iOS 17.0 to iOS 16.1 and availability-gate the existing interactive task-list widget (which uses iOS 17 APIs). Keep the app's iOS 16.0 deployment target and make the app-side bridge a no-op below iOS 16.1.
- Share a small `ActivityAttributes` type between the app and `SupWidget`. The activity carries only the task id, title, and start date; it adds no persisted model fields, operation-log data, or cross-device state.
- A local Capacitor bridge synchronizes the current local task when it starts, stops, changes, or is reconciled on app launch/resume. Native code starts, updates, or ends the one activity for the local timer. Use local ActivityKit requests (`pushType: nil`); no APNs token, server endpoint, App Group, or new entitlement is needed. Use the iOS 16.1 `contentState` APIs on 16.1 and the `ActivityContent` APIs on 16.2 and later.
- Store the start date in the activity content and use SwiftUI's `Text(timerInterval:)` for the Lock Screen and Dynamic Island. iOS advances that display without JS ticks or per-second ActivityKit updates. A task rename updates the displayed title without resetting the start date.
- Mark the task title privacy-sensitive in the activity UI. Don't add custom stop/pause buttons; the app remains the owner of timer actions. If Live Activities are disabled by the person or unsupported by the OS, timer tracking continues normally without an activity.
- Keep timer accounting unchanged. A Live Activity does not keep the app alive, repair time if iOS terminates the app, remove the existing resume cap, or show a timer started on another device.

## 4. Verification

`npm run checkFile` passes for all changed TypeScript files, the focused Live Activity spec and `npm run test:affected` pass, and `npm run docs:public:check` passes. The host has no Xcode or Swift toolchain, so the iOS `SupWidgetTests` scheme, app/extension build, and real-device checks below remain unrun.

- Unit-test the app-side synchronization decision: start on a local task, retain the activity across ordinary task-time ticks, update on title change, switch/end cleanly, and do not send a remote task as the local timer.
- Run the existing iOS `SupWidgetTests` scheme and build the app/extension. On real iOS 16.1+ hardware, start a timer, background/lock the app, and confirm the Lock Screen elapsed display advances while the app is suspended; also verify title changes, task switching, stop dismissal, and disabled Live Activities.
- Check a non-Dynamic-Island iPhone or iPad Lock Screen and a Dynamic-Island iPhone. Confirm the pre-existing interactive Home Screen widget still works on iOS 17+ and that unsupported iOS 16.0 devices do not crash or call ActivityKit.

## 5. User documentation

Add a public how-to page explaining where the activity appears, how to enable it in iOS Settings, and that it reflects only this device's running task. State explicitly that seeing a timer in a Live Activity does not keep JavaScript or the app process alive; time accounting remains governed by the existing iOS resume behavior.

## References

- [Apple ActivityKit `Activity`](https://developer.apple.com/documentation/activitykit/activity) — local request and update API.
- [Apple Human Interface Guidelines: Live Activities](https://developer.apple.com/design/human-interface-guidelines/live-activities) — Lock Screen and Dynamic Island design guidance.
- [Issue #7826](https://github.com/super-productivity/super-productivity/issues/7826) — existing capped resume reconciliation and separate accounting scope.
