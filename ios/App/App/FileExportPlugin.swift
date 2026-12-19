import Capacitor
import UIKit

@objc(FileExportPlugin)
public class FileExportPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "FileExportPlugin"
    public let jsName = "FileExport"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise)
    ]

    private var pendingExport: (call: CAPPluginCall, directory: URL)?

    @objc func save(_ call: CAPPluginCall) {
        guard let filename = call.getString("filename"),
              !filename.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              filename != ".", filename != "..",
              filename.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\:\u{0000}")) == nil,
              let encoded = call.getString("base64Data"),
              let data = Data(base64Encoded: encoded) else {
            call.reject("A file name and valid file data are required")
            return
        }

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let file = directory.appendingPathComponent(filename, isDirectory: false)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
            try data.write(to: file)
        } catch {
            try? FileManager.default.removeItem(at: directory)
            call.reject("Could not prepare the file")
            return
        }

        DispatchQueue.main.async {
            guard self.pendingExport == nil,
                  let host = self.bridge?.viewController,
                  host.viewIfLoaded?.window != nil,
                  host.presentedViewController == nil else {
                try? FileManager.default.removeItem(at: directory)
                call.reject("The system file picker could not be opened")
                return
            }
            let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
            picker.delegate = self
            self.pendingExport = (call, directory)
            host.present(picker, animated: true)
        }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(saved: !urls.isEmpty)
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish(saved: false)
    }

    private func finish(saved: Bool) {
        guard let pending = pendingExport else { return }
        pendingExport = nil
        try? FileManager.default.removeItem(at: pending.directory)
        pending.call.resolve(["saved": saved])
    }
}
