import AppIntents
import Foundation

struct AddTaskIntent: AppIntent {
    static var title: LocalizedStringResource = "Add Task"
    static var description = IntentDescription("Add a task to your Inbox.")
    static var openAppWhenRun: Bool = true

    @Parameter(title: "Task Title")
    var taskTitle: String

    func perform() async throws -> some IntentResult {
        let title = taskTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else {
            throw AddTaskIntentError.emptyTitle
        }
        guard title.utf16.count <= 300 else {
            throw AddTaskIntentError.titleTooLong
        }

        try ShareInbox.save(title: title, text: "")
        return .result(dialog: "Saved \(title) for your Inbox.")
    }
}

private enum AddTaskIntentError: LocalizedError {
    case emptyTitle
    case titleTooLong

    var errorDescription: String? {
        switch self {
        case .emptyTitle:
            return "Enter a task title."
        case .titleTooLong:
            return "Task titles must be 300 characters or fewer."
        }
    }
}

struct SuperProductivityShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        [
            AppShortcut(
                intent: AddTaskIntent(),
                phrases: [
                    "Add a task in \(.applicationName)",
                    "Capture a task in \(.applicationName)",
                ],
                shortTitle: "Add Task",
                systemImageName: "plus"
            ),
        ]
    }
}