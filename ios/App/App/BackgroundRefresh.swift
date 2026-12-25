import BackgroundTasks
import Capacitor
import UIKit
import UserNotifications

/// Asks iOS for background time and lets the web part sync in it, so reminders
/// set on another device reach this one without opening the app (#10756).
///
/// iOS alone decides when, how often and whether it grants that time. To learn
/// that, every wake-up is written to a local log, shown on top of the app's log
/// (Settings). The log holds times and counts only, never task content.
final class BackgroundRefresh {
    static let shared = BackgroundRefresh()
    /// Also listed under `BGTaskSchedulerPermittedIdentifiers` in Info.plist.
    static let taskId = "com.super-productivity.app.refresh"

    private static let logKey = "background_refresh_log"
    private static let maxLogEntries = 300
    private static let minInterval: TimeInterval = 15 * 60
    /// A launch into the background may still connect a scene and its web view.
    private static let webPartTimeout: TimeInterval = 8

    private struct Run {
        let id = UUID().uuidString
        let task: BGAppRefreshTask
        let startedAt = Date()
        var details: [String: Any]
        var remindersBefore: [String: TimeInterval]?
    }

    // Everything below is touched on the main thread only.
    private var run: Run?
    private weak var plugin: BackgroundRefreshPlugin?
    private let launchedAt = Date()

    /// Must run before the app finishes launching; iOS rejects later calls.
    func start() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.taskId, using: .main) { task in
            guard let task = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            self.handle(task)
        }
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            self.log("closed", self.schedule())
        }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            self.log("opened", [:])
        }
    }

    func attach(_ plugin: BackgroundRefreshPlugin) {
        self.plugin = plugin
        if let run {
            plugin.requestRefresh(id: run.id)
        }
    }

    func webPartAnswered(id: String) {
        guard let current = run, current.id == id else { return }
        run?.details["answeredAfterMs"] = Self.ms(since: current.startedAt)
    }

    func webPartFinished(id: String, result: String) {
        // Not the current run: iOS ended it before the web part was done.
        guard run?.id == id else { return }
        run?.details["sync"] = result
        end(outcome: "finished", success: true)
    }

    func readLog() -> [[String: Any]] {
        defaults?.array(forKey: Self.logKey) as? [[String: Any]] ?? []
    }

    private func handle(_ task: BGAppRefreshTask) {
        // Ask for the next one first, so it does not depend on this one ending well.
        let request = schedule()
        run = Run(task: task, details: [
            "scheduled": request["scheduled"] ?? "",
            // The app was removed from memory and iOS started it for this.
            "coldStart": Date().timeIntervalSince(launchedAt) < 10,
            "hadWebPart": plugin != nil,
            "scenes": UIApplication.shared.connectedScenes.count,
            "lowPower": ProcessInfo.processInfo.isLowPowerModeEnabled
        ])
        guard let id = run?.id else { return }
        task.expirationHandler = {
            DispatchQueue.main.async {
                if self.run?.id == id {
                    self.end(outcome: "timeUp", success: false)
                }
            }
        }
        Self.pendingReminders { reminders in
            guard self.run?.id == id else { return }
            self.run?.remindersBefore = reminders
            self.plugin?.requestRefresh(id: id)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.webPartTimeout) {
            if self.run?.id == id, self.plugin == nil {
                self.end(outcome: "noWebPart", success: false)
            }
        }
    }

    private func end(outcome: String, success: Bool) {
        guard let ended = run else { return }
        run = nil
        var details = ended.details
        details["outcome"] = outcome
        details["tookMs"] = Self.ms(since: ended.startedAt)

        // Written before the count below: iOS may suspend the app when time is up.
        guard success, let before = ended.remindersBefore else {
            log("woken", details)
            ended.task.setTaskCompleted(success: success)
            return
        }
        Self.pendingReminders { after in
            details["reminders"] = after.count
            details["remindersAdded"] = after.keys.filter { before[$0] == nil }.count
            details["remindersRemoved"] = before.keys.filter { after[$0] == nil }.count
            details["remindersChanged"] = after.filter { before[$0.key] != nil && before[$0.key] != $0.value }.count
            self.log("woken", details)
            ended.task.setTaskCompleted(success: true)
        }
    }

    private func schedule() -> [String: Any] {
        let request = BGAppRefreshTaskRequest(identifier: Self.taskId)
        request.earliestBeginDate = Date(timeIntervalSinceNow: Self.minInterval)
        do {
            try BGTaskScheduler.shared.submit(request)
            return ["scheduled": "yes"]
        } catch {
            return ["scheduled": "no: \((error as NSError).domain) \((error as NSError).code)"]
        }
    }

    private func log(_ event: String, _ details: [String: Any]) {
        var entry = details
        entry["event"] = event
        entry["at"] = ISO8601DateFormatter().string(from: Date())
        entry["backgroundRefresh"] = Self.refreshSetting()
        defaults?.set(Array((readLog() + [entry]).suffix(Self.maxLogEntries)), forKey: Self.logKey)
    }

    private var defaults: UserDefaults? {
        UserDefaults(suiteName: WidgetShared.appGroupId)
    }

    private static func refreshSetting() -> String {
        switch UIApplication.shared.backgroundRefreshStatus {
        case .available: return "on"
        case .denied: return "off"
        case .restricted: return "restricted"
        @unknown default: return "unknown"
        }
    }

    /// Notification id to its delay as scheduled. The plugin schedules by delay,
    /// so a moved reminder has another one, while an untouched one keeps it.
    private static func pendingReminders(_ completion: @escaping ([String: TimeInterval]) -> Void) {
        UNUserNotificationCenter.current().getPendingNotificationRequests { requests in
            let delays = requests.map {
                ($0.identifier, ($0.trigger as? UNTimeIntervalNotificationTrigger)?.timeInterval ?? 0)
            }
            DispatchQueue.main.async {
                completion(Dictionary(delays, uniquingKeysWith: { $1 }))
            }
        }
    }

    private static func ms(since date: Date) -> Int {
        Int(Date().timeIntervalSince(date) * 1000)
    }
}

/// Web side: `src/app/features/ios/ios-background-refresh.ts`.
@objc(BackgroundRefreshPlugin)
public class BackgroundRefreshPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BackgroundRefreshPlugin"
    public let jsName = "BackgroundRefresh"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "answer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readLog", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        DispatchQueue.main.async { BackgroundRefresh.shared.attach(self) }
    }

    func requestRefresh(id: String) {
        // Retained: on a cold start the web part starts listening later.
        notifyListeners("refresh", data: ["id": id], retainUntilConsumed: true)
    }

    @objc func answer(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        DispatchQueue.main.async {
            BackgroundRefresh.shared.webPartAnswered(id: id)
            call.resolve()
        }
    }

    @objc func finish(_ call: CAPPluginCall) {
        let id = call.getString("id") ?? ""
        let result = call.getString("result") ?? ""
        DispatchQueue.main.async {
            BackgroundRefresh.shared.webPartFinished(id: id, result: result)
            call.resolve()
        }
    }

    @objc func readLog(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(["entries": BackgroundRefresh.shared.readLog()])
        }
    }
}
