import Capacitor
import UIKit

/// Short tactile confirmation for touch gestures, the iOS counterpart of
/// `SUPAndroid.performHapticFeedback` (`JavaScriptInterface.kt`).
///
/// Called from `src/app/util/haptic-feedback.ts` with the same three types.
/// `UIFeedbackGenerator` follows the system "System Haptics" setting and plays
/// nothing on devices without a Taptic Engine, so there is no in-app setting.
/// Unknown types resolve without feedback, so a newer bundle cannot fail on an
/// older mapping. Every type is one short pulse, like Android's constants: the
/// done toggle fires often, so it gets no celebratory double tap.
@objc(HapticFeedbackPlugin)
public class HapticFeedbackPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "HapticFeedbackPlugin"
    public let jsName = "HapticFeedback"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "perform", returnType: CAPPluginReturnPromise)
    ]

    // Kept for the plugin's lifetime and only touched on the main thread:
    // UIKit's feedback generators are main-thread-only.
    private lazy var confirmGenerator = UIImpactFeedbackGenerator(style: .light)
    private lazy var thresholdGenerator = UISelectionFeedbackGenerator()
    private lazy var longPressGenerator = UIImpactFeedbackGenerator(style: .medium)

    @objc func perform(_ call: CAPPluginCall) {
        let type = call.getString("type") ?? ""
        DispatchQueue.main.async {
            switch type {
            // Done toggle tapped to complete a task.
            case "confirm":
                self.confirmGenerator.impactOccurred()
            // A swipe crossing its action point.
            case "threshold":
                self.thresholdGenerator.selectionChanged()
            // A long-press picking up an item or opening a menu.
            case "longPress":
                self.longPressGenerator.impactOccurred()
            default:
                break
            }
            call.resolve()
        }
    }
}
