import ActivityKit
import Capacitor
import Foundation

@objc(TrackedTaskActivityPlugin)
public class TrackedTaskActivityPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TrackedTaskActivityPlugin"
    public let jsName = "TrackedTaskActivity"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "sync", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    @objc func sync(_ call: CAPPluginCall) {
        guard let taskId = call.getString("taskId"),
              let title = call.getString("title") else {
            call.reject("Missing taskId or title parameter")
            return
        }
        guard #available(iOS 16.1, *) else {
            call.resolve()
            return
        }

        Task { @MainActor in
            do {
                try await self.syncActivity(taskId: taskId, title: title)
                call.resolve()
            } catch {
                call.reject("Failed to sync tracked-task Live Activity", nil, error)
            }
        }
    }

    @objc func stop(_ call: CAPPluginCall) {
        guard #available(iOS 16.1, *) else {
            call.resolve()
            return
        }

        Task { @MainActor in
            await Self.endAllActivities()
            call.resolve()
        }
    }

    @available(iOS 16.1, *)
    @MainActor
    private func syncActivity(taskId: String, title: String) async throws {
        let activities = Activity<TrackedTaskActivityAttributes>.activities
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            await Self.endAllActivities()
            return
        }

        let matchingActivities = activities.filter { $0.attributes.taskId == taskId }
        for activity in activities where activity.attributes.taskId != taskId {
            await Self.endActivity(activity)
        }

        let contentState = TrackedTaskActivityAttributes.ContentState(
            title: String(title.prefix(500))
        )
        if let activity = matchingActivities.first {
            await Self.updateActivity(activity, contentState: contentState)
            for duplicate in matchingActivities.dropFirst() {
                await Self.endActivity(duplicate)
            }
            return
        }

        let attributes = TrackedTaskActivityAttributes(taskId: taskId, startedAt: Date())
        if #available(iOS 16.2, *) {
            _ = try Activity.request(
                attributes: attributes,
                content: ActivityContent(state: contentState, staleDate: nil),
                pushType: nil
            )
        } else {
            _ = try Activity.request(
                attributes: attributes,
                contentState: contentState,
                pushType: nil
            )
        }
    }

    @available(iOS 16.1, *)
    @MainActor
    private static func endAllActivities() async {
        for activity in Activity<TrackedTaskActivityAttributes>.activities {
            await endActivity(activity)
        }
    }

    @available(iOS 16.1, *)
    @MainActor
    private static func updateActivity(
        _ activity: Activity<TrackedTaskActivityAttributes>,
        contentState: TrackedTaskActivityAttributes.ContentState
    ) async {
        if #available(iOS 16.2, *) {
            await activity.update(ActivityContent(state: contentState, staleDate: nil))
        } else {
            await activity.update(using: contentState)
        }
    }

    @available(iOS 16.1, *)
    @MainActor
    private static func endActivity(_ activity: Activity<TrackedTaskActivityAttributes>) async {
        if #available(iOS 16.2, *) {
            await activity.end(nil, dismissalPolicy: .immediate)
        } else {
            await activity.end(using: nil, dismissalPolicy: .immediate)
        }
    }
}