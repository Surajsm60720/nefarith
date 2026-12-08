import Foundation
import Testing
@testable import NefarithMac

@Suite struct AppLauncherMatching {
    let names = ["Google Chrome", "Safari", "Notes", "Music", "FaceTime", "Visual Studio Code", "Chrome Remote Desktop", "Activity Monitor", "Pages"]

    @Test func findsAppsTheWayTheyAreSaid() {
        #expect(AppLauncher.match("Chrome", among: names) == "Google Chrome")
        #expect(AppLauncher.match("google chrome", among: names) == "Google Chrome")
        #expect(AppLauncher.match("the Chrome browser", among: names) == "Google Chrome")
        #expect(AppLauncher.match("SAFARI", among: names) == "Safari")
        #expect(AppLauncher.match("the Notes app", among: names) == "Notes")
        #expect(AppLauncher.match("Music", among: names) == "Music")
        #expect(AppLauncher.match("face time", among: names) == "FaceTime")
        #expect(AppLauncher.match("Visual Studio", among: names) == "Visual Studio Code")
        #expect(AppLauncher.match("Activity Monitor.app", among: names) == "Activity Monitor")
    }

    @Test func saysNothingFitsRatherThanGuessing() {
        #expect(AppLauncher.match("Photoshop", among: names) == nil)
        #expect(AppLauncher.match("", among: names) == nil)
        #expect(AppLauncher.match("note", among: names) == nil)
    }

    @Test func takesOnlyANameNeverAPathURLOrCommand() {
        #expect(AppLauncher.cleaned("Google Chrome") == "Google Chrome")
        #expect(AppLauncher.cleaned("  Safari.app ") == "Safari")
        for bad in ["/Applications/Safari.app", "../../bin/sh", "~/Applications/X.app", "https://example.com", "file:///etc", "rm -rf /", "Safari; open -a Terminal", "`whoami`", "$(id)", ""] {
            #expect(AppLauncher.cleaned(bad) == nil, "\(bad)")
        }
    }

    @Test func resolvesOnlyAppBundlesFoundInTheAppFolders() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "nef-apps-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: root) }
        for entry in ["Google Chrome.app", "Notes.app", "notes.txt", "Script.command", ".Hidden.app"] {
            try FileManager.default.createDirectory(at: root.appending(path: entry), withIntermediateDirectories: true)
        }
        let apps = AppLauncher.installed(in: [root])
        #expect(Set(apps.keys).isSuperset(of: ["Google Chrome", "Notes"]))
        #expect(apps["Script"] == nil && apps["notes"] == nil && apps[".Hidden"] == nil)
        #expect(AppLauncher.resolve("chrome", apps: apps)?.lastPathComponent == "Google Chrome.app")
        #expect(AppLauncher.resolve("Script", apps: apps) == nil)
        #expect(AppLauncher.resolve("/bin/sh", apps: apps) == nil)
        #expect(AppLauncher.resolve("Photoshop", apps: apps) == nil)
    }

    @Test func pagePanelsGoToThePage() {
        #expect(TheatreCommand.open(.reminders).json == #"{"type":"open","view":"reminders"}"#)
        #expect(PageView(rawValue: "chats") == .chats)
        #expect(PageView(rawValue: "notes") == .notes)
        #expect(TheatreCommand.open(.notes).json == #"{"type":"open","view":"notes"}"#)
        #expect(PageView(rawValue: "settings") == nil)
    }

    @Test func inviteEveryoneOpensATable() {
        #expect(TheatreCommand.roundtable.json == #"{"type":"roundtable"}"#)
    }
}
