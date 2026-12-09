import UIKit

/// The system share sheet for a file the app made (the Logs' CSV export): written to the
/// temporary folder, offered to Save to Files, AirDrop, Mail and the rest, then removed.
@MainActor
enum ShareSheet {
    static func share(fileName: String, text: String) async -> Bool {
        let safeName = fileName.replacingOccurrences(of: "/", with: "-")
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("share", isDirectory: true)
        let url = folder.appendingPathComponent(safeName.isEmpty ? "export.txt" : safeName)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try text.write(to: url, atomically: true, encoding: .utf8)
        } catch {
            return false
        }
        guard let presenter = topViewController() else {
            try? FileManager.default.removeItem(at: url)
            return false
        }
        return await withCheckedContinuation { continuation in
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.completionWithItemsHandler = { _, completed, _, _ in
                // The receiving app has its own copy by now.
                try? FileManager.default.removeItem(at: url)
                continuation.resume(returning: completed)
            }
            // iPad: anchor the popover to the middle of the screen.
            if let popover = sheet.popoverPresentationController {
                popover.sourceView = presenter.view
                popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
                popover.permittedArrowDirections = []
            }
            presenter.present(sheet, animated: true)
        }
    }

    private static func topViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.flatMap(\.windows).first { $0.isKeyWindow } ?? scenes.first?.windows.first
        var top = window?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}
