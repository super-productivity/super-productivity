import UIKit
import Capacitor

/// The app uses the UIScene life cycle (`UIApplicationSceneManifest` in
/// Info.plist). The window comes from the scene's `UISceneStoryboardFile`;
/// URL opens, universal links and Home Screen quick actions are handled in
/// `SceneDelegate.swift`. iOS does not call the app delegate's versions of
/// those callbacks for a scene-based app.
@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Override point for customization after application launch.
        return true
    }

}
