import ActivityKit
import Foundation

@available(iOS 16.1, *)
struct TrackedTaskActivityAttributes: ActivityAttributes {
    let taskId: String
    let startedAt: Date

    struct ContentState: Codable, Hashable {
        let title: String
    }
}