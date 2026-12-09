import UIKit

/// The system share sheet for a file the app made (the Logs' CSV export): written to the
/// temporary folder, offered to Save to Files, AirDrop, Mail and the rest, then removed.
@MainActor
enum ShareSheet {
    enum Failure: Error { case write, noScreen }

    /// True when it was shared or saved, false when the sheet was closed. Throws when the file
    /// couldn't be written or there was nothing on screen to show the sheet from.
    static func share(fileName: String, text: String) async throws -> Bool {
        let safeName = fileName.replacingOccurrences(of: "/", with: "-")
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("share", isDirectory: true)
        let url = folder.appendingPathComponent(safeName.isEmpty ? "export.txt" : safeName)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try text.write(to: url, atomically: true, encoding: .utf8)
        } catch {
            throw Failure.write
        }
        // A controller on its way out can't present: the sheet would never show, nor finish.
        guard let presenter = topViewController(), !presenter.isBeingDismissed, presenter.viewIfLoaded?.window != nil else {
            try? FileManager.default.removeItem(at: url)
            throw Failure.noScreen
        }
        return await withCheckedContinuation { continuation in
            var finished = false
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.completionWithItemsHandler = { activity, completed, _, _ in
                // Cancelling a picked action (Mail, Save to Files) calls this with that action and
                // the sheet stays open: only the sheet closing, or an action done, ends it.
                guard activity == nil || completed, !finished else { return }
                finished = true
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
        while let presented = top?.presentedViewController, !presented.isBeingDismissed { top = presented }
        return top
    }
}
