import UIKit
import Capacitor

/// UIScene life-cycle entry point.
///
/// Apps built with the iOS 27 SDK must adopt the scene life cycle or iOS 27
/// terminates them at launch (Apple TN3187). 20.3.0 was the first build made
/// with Xcode 27 and App Review rejected it for crashing on launch.
///
/// The window and its `CustomViewController` come from `Main.storyboard` via
/// `UISceneStoryboardFile` in Info.plist, so UIKit has set `window` before
/// `scene(_:willConnectTo:options:)` runs. Do not create a window here:
/// Capacitor's template does that with a bare `CAPBridgeViewController`, which
/// would skip the in-app plugin registrations in `CustomViewController`.
///
/// With scenes, iOS no longer calls the app delegate's open-URL, user-activity
/// or quick-action callbacks; they arrive here instead.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    private var launchShortcutObserver: NSObjectProtocol?

    func scene(_ scene: UIScene,
               willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        // Delivers cold-launch URLs and universal links once plugins are loaded.
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)

        // A Home Screen quick action that cold-launches the app arrives only
        // here; `windowScene(_:performActionFor:)` is not called for it. The
        // `App` plugin starts observing `.capacitorOpenURL` in `load()`, which
        // runs during the root view controller's `loadView()`, i.e. after this
        // method returns, and Foundation does not retain notifications. So wait
        // for the first `capacitorViewDidAppear`, as `SceneDelegateProxy` does
        // for URLs. From there Capacitor's `retainUntilConsumed: true` holds
        // the event until the JS listener in `src/main.ts` registers.
        if let shortcutItem = connectionOptions.shortcutItem {
            launchShortcutObserver = NotificationCenter.default.addObserver(
                forName: .capacitorViewDidAppear,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                if let observer = self?.launchShortcutObserver {
                    NotificationCenter.default.removeObserver(observer)
                    self?.launchShortcutObserver = nil
                }
                _ = SceneDelegate.openQuickAction(shortcutItem)
            }
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    /// Handles a Home Screen quick action (long-press the app icon) while the
    /// app is running. The target URL is not mapped here: it is stored
    /// declaratively in each shortcut item's `UIApplicationShortcutItemUserInfo`
    /// in `Info.plist`, so this just opens it and the whole mapping lives in the
    /// shared URL-scheme parser
    /// (`src/app/core/app-uri-actions/parse-app-uri-quick-action.ts`).
    /// `tools/verify-ios-quick-actions.test.js` binds the two together.
    ///
    /// Reusing the URL scheme means quick actions ride the app's existing
    /// `appUrlOpen` pipeline instead of adding a second native channel.
    func windowScene(_ windowScene: UIWindowScene,
                     performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        completionHandler(SceneDelegate.openQuickAction(shortcutItem))
    }

    private static func openQuickAction(_ shortcutItem: UIApplicationShortcutItem) -> Bool {
        guard let raw = shortcutItem.userInfo?["url"] as? String,
              let url = URL(string: raw) else {
            // Only reachable if Info.plist and this file disagree.
            return false
        }
        return ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
    }
}
