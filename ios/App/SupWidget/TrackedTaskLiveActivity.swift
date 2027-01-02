import ActivityKit
import SwiftUI
import WidgetKit

struct TrackedTaskLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TrackedTaskActivityAttributes.self) { context in
            HStack(spacing: 12) {
                Image(systemName: "timer")
                    .font(.title2)
                    .foregroundStyle(Color.accentColor)
                VStack(alignment: .leading, spacing: 4) {
                    Text(context.state.title)
                        .font(.headline)
                        .lineLimit(1)
                        .privacySensitive()
                    ActivityTimerText(startedAt: context.attributes.startedAt)
                        .font(.title3)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 8)
            .activityBackgroundTint(Color.secondary.opacity(0.1))
            .activitySystemActionForegroundColor(Color.accentColor)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "timer")
                        .foregroundStyle(Color.accentColor)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ActivityTimerText(startedAt: context.attributes.startedAt)
                        .font(.caption)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(context.state.title)
                        .lineLimit(1)
                        .privacySensitive()
                }
            } compactLeading: {
                Image(systemName: "timer")
            } compactTrailing: {
                ActivityTimerText(startedAt: context.attributes.startedAt)
                    .font(.caption2)
                    .frame(width: 50, alignment: .trailing)
            } minimal: {
                Image(systemName: "timer")
            }
            .keylineTint(Color.accentColor)
        }
    }
}

private struct ActivityTimerText: View {
    let startedAt: Date

    var body: some View {
        Text(
            timerInterval: startedAt...Date.distantFuture,
            countsDown: false,
            showsHours: true
        )
        .monospacedDigit()
    }
}