import UIKit
import Capacitor

class CustomViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(WebDavHttpPlugin())
        bridge?.registerPluginInstance(StoreReviewPlugin())
        bridge?.registerPluginInstance(ShareInboxPlugin())
        bridge?.registerPluginInstance(WidgetBridgePlugin())
        bridge?.registerPluginInstance(HapticFeedbackPlugin())
        bridge?.registerPluginInstance(BackgroundRefreshPlugin())
    }
}
