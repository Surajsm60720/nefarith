import AppKit
import os

/// Opens an app installed on the Mac by name, for a companion's `open_app` (apps/hub/app-actions.ts).
///
/// Only a name comes in. It is looked up among the `.app` bundles in the usual app folders and,
/// if one fits, that bundle is launched with NSWorkspace. Nothing else is ever opened: no paths,
/// files, URLs or commands. The hub keeps the same folders and matching, so what she says
/// ("not installed") agrees with what happens here.
enum AppLauncher {
    /// Where apps live, in lookup order.
    static func folders(home: URL = FileManager.default.homeDirectoryForCurrentUser) -> [URL] {
        ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities"]
            .map { URL(filePath: $0, directoryHint: .isDirectory) }
            + [home.appending(path: "Applications", directoryHint: .isDirectory)]
    }

    /// Finder lives outside the app folders.
    static let finder = URL(filePath: "/System/Library/CoreServices/Finder.app", directoryHint: .isDirectory)

    /// Installed apps by name ("Google Chrome" → its bundle). The first folder wins a name.
    static func installed(in folders: [URL] = folders(), fileManager: FileManager = .default) -> [String: URL] {
        var apps: [String: URL] = [:]
        for folder in folders {
            guard let entries = try? fileManager.contentsOfDirectory(atPath: folder.path) else { continue }
            for entry in entries where entry.hasSuffix(".app") && !entry.hasPrefix(".") && !entry.contains("/") {
                let name = String(entry.dropLast(4))
                if apps[name] == nil { apps[name] = folder.appending(path: entry, directoryHint: .isDirectory) }
            }
        }
        if !apps.isEmpty, apps["Finder"] == nil, fileManager.fileExists(atPath: finder.path) { apps["Finder"] = finder }
        return apps
    }

    /// The name as given, if it can be an app's name: never a path, URL or command.
    static func cleaned(_ name: String) -> String? {
        var trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.lowercased().hasSuffix(".app") { trimmed = String(trimmed.dropLast(4)).trimmingCharacters(in: .whitespaces) }
        guard (1...80).contains(trimmed.count), !trimmed.contains(".."), let first = trimmed.unicodeScalars.first,
              CharacterSet.alphanumerics.contains(first) else { return nil }
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: " .&+'’()-"))
        guard trimmed.unicodeScalars.allSatisfy(allowed.contains) else { return nil }
        return trimmed
    }

    /// Lowercase words: "Google Chrome" → "google chrome".
    static func words(_ name: String) -> String {
        let folded = name.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
        let parts = folded.components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
        return parts.joined(separator: " ")
    }

    /// "the Chrome app" → "chrome".
    static func queryWords(_ query: String) -> String {
        var parts = words(query).split(separator: " ").map(String.init)
        if parts.count > 1, ["the", "my"].contains(parts[0]) { parts.removeFirst() }
        if parts.count > 1, ["app", "application", "browser"].contains(parts[parts.count - 1]) { parts.removeLast() }
        return parts.joined(separator: " ")
    }

    /// The installed app a spoken name means: the same name, the same letters ("face time" →
    /// FaceTime), its first or last words ("chrome" → Google Chrome), then the words anywhere.
    /// Shortest wins among equals; nil when none fits.
    static func match(_ query: String, among names: [String]) -> String? {
        let q = queryWords(query)
        guard !q.isEmpty else { return nil }
        let compact = { (text: String) in text.replacingOccurrences(of: " ", with: "") }
        let tiers: [(String) -> Bool] = [
            { $0 == q },
            { compact($0) == compact(q) },
            { $0.hasSuffix(" \(q)") || $0.hasPrefix("\(q) ") },
            { " \($0) ".contains(" \(q) ") },
        ]
        for fits in tiers {
            let found = names.filter { fits(words($0)) }.sorted { $0.count != $1.count ? $0.count < $1.count : $0 < $1 }
            if let first = found.first { return first }
        }
        return nil
    }

    /// The bundle to launch for a name, or nil. Only a `.app` directory found in the app folders.
    static func resolve(_ name: String, apps: [String: URL] = installed()) -> URL? {
        guard let wanted = cleaned(name), let found = match(wanted, among: Array(apps.keys)), let url = apps[found] else { return nil }
        guard url.pathExtension == "app" else { return nil }
        return url
    }

    /// What came of opening an app: launched, nothing installed by that name, or the launch failed.
    enum Opened: Equatable, Sendable { case done, notInstalled, failed(String) }

    /// The app bundle to launch for a name, checked; nil (logged) when none fits.
    @MainActor
    private static func bundle(named name: String) -> URL? {
        guard let url = resolve(name) else {
            NativeTalk.log("open app: nothing installed fits \"\(name.prefix(80))\"")
            return nil
        }
        var isDirectory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory), isDirectory.boolValue,
              Bundle(url: url)?.bundleIdentifier != nil else {
            NativeTalk.log("open app: \(url.lastPathComponent) isn't an app bundle")
            return nil
        }
        return url
    }

    /// Opens the app a companion asked for, and says once it has launched (or why not).
    @MainActor
    static func open(named name: String, timeout: Duration = .seconds(10)) async -> Opened {
        guard let url = bundle(named: name) else { return .notInstalled }
        NativeTalk.log("open app \(url.lastPathComponent)")
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        // The Mac runs its actions one at a time: an open whose completion never comes mustn't stall the rest.
        return await firstOf(timeout: timeout, fallback: {
            await MainActor.run {
                NSWorkspace.shared.runningApplications.contains { $0.bundleURL?.standardizedFileURL == url.standardizedFileURL }
                    ? .done
                    : .failed("macOS didn't say it had opened within \(timeout.components.seconds) seconds")
            }
        }) { finish in
            NSWorkspace.shared.openApplication(at: url, configuration: configuration) { app, error in
                if let error {
                    NativeTalk.log("open app failed: \(error.localizedDescription)")
                    finish(.failed(error.localizedDescription))
                } else {
                    NativeTalk.log("opened \(app?.localizedName ?? url.lastPathComponent) (pid \(app?.processIdentifier ?? 0))")
                    finish(.done)
                }
            }
        }
    }

    /// Whichever comes first: the answer `start` gives, or `fallback`'s after `timeout`.
    @MainActor
    static func firstOf<T: Sendable>(
        timeout: Duration,
        fallback: @escaping @Sendable () async -> T,
        _ start: (@escaping @Sendable (T) -> Void) -> Void
    ) async -> T {
        let answered = OSAllocatedUnfairLock(initialState: false)
        return await withCheckedContinuation { continuation in
            let finish: @Sendable (T) -> Void = { value in
                let first = answered.withLock { done in
                    defer { done = true }
                    return !done
                }
                if first { continuation.resume(returning: value) }
            }
            start(finish)
            Task {
                try? await Task.sleep(for: timeout)
                guard !answered.withLock({ $0 }) else { return }
                finish(await fallback())
            }
        }
    }
}
