import SwiftUI
import WidgetKit

// Styling matching the Android v1 widget, light and dark like its
// res/values/colors.xml and res/values-night/colors.xml:
//               light       dark
// widget_bg     #F5F8F8F7   #F5131314
// widget_ink    #DE000000   #E6E6E6
// widget_muted  #8A000000   #A6EBEBEB
// widget_sep    #1F000000   #1AFFFFFF
// widget_brand  #8B4A9D     #A05DB1
// Picked from the view's `colorScheme`: WidgetKit renders each appearance
// with its own environment, so the widget follows the system as it switches.
private struct WidgetStyle {
    let bg: Color
    let ink: Color
    let inkMuted: Color
    let separator: Color
    let brand: Color

    private static let light = WidgetStyle(
        bg: Color(red: 0xF8 / 255, green: 0xF8 / 255, blue: 0xF7 / 255)
            .opacity(0xF5 / 255),
        ink: Color.black.opacity(0xDE / 255),
        inkMuted: Color.black.opacity(0x8A / 255),
        separator: Color.black.opacity(0x1F / 255),
        brand: Color(red: 0x8B / 255, green: 0x4A / 255, blue: 0x9D / 255)
    )

    private static let dark = WidgetStyle(
        bg: Color(red: 0x13 / 255, green: 0x13 / 255, blue: 0x14 / 255)
            .opacity(0xF5 / 255),
        ink: Color(red: 0xE6 / 255, green: 0xE6 / 255, blue: 0xE6 / 255),
        inkMuted: Color(red: 0xEB / 255, green: 0xEB / 255, blue: 0xEB / 255)
            .opacity(0xA6 / 255),
        separator: Color.white.opacity(0x1A / 255),
        brand: Color(red: 0xA0 / 255, green: 0x5D / 255, blue: 0xB1 / 255)
    )

    static func of(_ colorScheme: ColorScheme) -> WidgetStyle {
        colorScheme == .dark ? dark : light
    }
}

struct TaskListEntry: TimelineEntry {
    let date: Date
    let tasks: [WidgetTask]
    let totalTaskCount: Int
    let validUntil: Date?
    let isExpired: Bool
}

struct TaskListProvider: TimelineProvider {
    func placeholder(in context: Context) -> TaskListEntry {
        TaskListEntry(
            date: Date(),
            tasks: [
                WidgetTask(
                    id: "ph-1",
                    title: WidgetStrings.placeholderPlanDay,
                    isDone: false,
                    projectColor: nil
                ),
                WidgetTask(
                    id: "ph-2",
                    title: WidgetStrings.placeholderDeepWork,
                    isDone: false,
                    projectColor: nil
                ),
                WidgetTask(
                    id: "ph-3",
                    title: WidgetStrings.placeholderInboxReview,
                    isDone: true,
                    projectColor: nil
                ),
            ],
            totalTaskCount: 3,
            validUntil: nil,
            isExpired: false
        )
    }

    func getSnapshot(in context: Context, completion: @escaping (TaskListEntry) -> Void) {
        completion(loadEntry())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TaskListEntry>) -> Void) {
        let entry = loadEntry()
        var entries = [entry]
        let policy: TimelineReloadPolicy
        if let validUntil = entry.validUntil, validUntil > entry.date {
            // WidgetKit may delay the requested reload. Supplying the boundary
            // entry guarantees yesterday's tasks disappear on time even when
            // the provider is not called again immediately.
            entries.append(
                TaskListEntry(
                    date: validUntil,
                    tasks: [],
                    totalTaskCount: 0,
                    validUntil: nil,
                    isExpired: true
                )
            )
            policy = .after(validUntil)
        } else {
            policy = .never
        }
        completion(Timeline(entries: entries, policy: policy))
    }

    private func loadEntry(at now: Date = Date()) -> TaskListEntry {
        let json = UserDefaults(suiteName: WidgetShared.appGroupId)?
            .string(forKey: WidgetShared.widgetDataKey) ?? "{}"
        let snapshot = WidgetData.parseSnapshot(json, pendingDoneTargets: DoneQueue.peek())
        let isExpired = !snapshot.isValid(at: now)
        let tasks = isExpired ? [] : snapshot.tasks
        return TaskListEntry(
            date: now,
            tasks: Array(tasks.prefix(WidgetShared.maxTasks)),
            totalTaskCount: tasks.count,
            validUntil: snapshot.validUntil,
            isExpired: isExpired
        )
    }
}

@available(iOS 17.0, *)
struct TaskListWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var colorScheme

    let entry: TaskListEntry

    private var style: WidgetStyle { WidgetStyle.of(colorScheme) }

    // Unlike the Android ListView the widget cannot scroll; cap rows to what
    // the family fits and summarize the rest as "+N more".
    private var maxRows: Int {
        family == .systemLarge ? 7 : 2
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            header
            Rectangle()
                .fill(style.separator)
                .frame(height: 1)
            if entry.tasks.isEmpty {
                emptyState
            } else {
                taskList
            }
        }
        .containerBackground(for: .widget) { style.bg }
        // Tap anywhere outside a checkbox opens the app (no per-task
        // navigation, matching Android v1).
        .widgetURL(URL(string: "com.super-productivity.app://widget"))
    }

    private var header: some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 15, weight: .bold))
                .foregroundStyle(style.brand)
            Text(WidgetStrings.today)
                .font(.system(size: 16, weight: .bold))
                .foregroundStyle(style.ink)
            Spacer()
            // Own tap target: opens the app's add task bar, not just the app.
            Link(destination: WidgetLinks.addTask) {
                Image(systemName: "plus")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(style.brand)
                    .frame(
                        width: WidgetLayout.addTaskHitTarget,
                        height: WidgetLayout.addTaskHitTarget
                    )
                    .contentShape(Rectangle())
            }
            .accessibilityLabel(Text(WidgetStrings.addTask))
            // Let the tap target reach into the widget's margins, so the header
            // keeps its height and no task row is lost.
            .padding(-WidgetLayout.addTaskHitTargetOverlap)
        }
    }

    private var emptyState: some View {
        VStack {
            Spacer()
            HStack {
                Spacer()
                Text(entry.isExpired ? WidgetStrings.expired : WidgetStrings.empty)
                    .font(.system(size: 14))
                    .foregroundStyle(style.inkMuted)
                Spacer()
            }
            Spacer()
        }
    }

    private var taskList: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(entry.tasks.prefix(maxRows), id: \.id) { task in
                TaskRowView(task: task, style: style)
            }
            if entry.totalTaskCount > maxRows {
                Text(WidgetStrings.more(entry.totalTaskCount - maxRows))
                    .font(.system(size: 12))
                    .foregroundStyle(style.inkMuted)
                    .padding(.leading, 30)
            }
            Spacer(minLength: 0)
        }
        .privacySensitive()
    }
}

@available(iOS 17.0, *)
private struct TaskRowView: View {
    let task: WidgetTask
    let style: WidgetStyle

    var body: some View {
        HStack(spacing: 8) {
            // Checkbox toggles to the opposite of the DISPLAYED state (which
            // already includes the pending-done overlay).
            Button(intent: ToggleDoneIntent(taskId: task.id, setDone: !task.isDone)) {
                Image(systemName: task.isDone ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 18))
                    .foregroundStyle(task.isDone ? style.brand : style.inkMuted)
                    .frame(
                        width: WidgetLayout.taskToggleHitTarget,
                        height: WidgetLayout.taskToggleHitTarget
                    )
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(
                Text(
                    task.isDone
                        ? WidgetStrings.markUndone(task.title)
                        : WidgetStrings.markDone(task.title)
                )
            )

            // Project dot: tinted with the project color, hidden entirely for
            // project-less tasks instead of showing a meaningless default.
            if let color = WidgetColor.parse(task.projectColor) {
                Circle()
                    .fill(
                        Color(red: color.red, green: color.green, blue: color.blue)
                            .opacity(color.alpha)
                    )
                    .frame(width: 8, height: 8)
            }

            Text(task.title)
                .font(.system(size: 14))
                .foregroundStyle(task.isDone ? style.inkMuted : style.ink)
                .lineLimit(1)

            Spacer(minLength: 0)
        }
    }
}

@available(iOS 17.0, *)
struct TaskListWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(
            kind: WidgetShared.widgetKind,
            provider: TaskListProvider()
        ) { entry in
            TaskListWidgetView(entry: entry)
        }
        .configurationDisplayName("WIDGET.IOS.TITLE")
        .description("WIDGET.IOS.DESCRIPTION")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}

@main
struct SupWidgetBundle: WidgetBundle {
    @WidgetBundleBuilder
    var body: some Widget {
        TrackedTaskLiveActivity()
        if #available(iOS 17.0, *) {
            TaskListWidget()
        }
    }
}
