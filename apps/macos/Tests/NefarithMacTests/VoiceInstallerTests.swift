import Foundation
import Testing
@testable import NefarithMac

/// The app reads `services/voice/models.py`'s JSON; these keep the two in step.
@Suite struct VoiceCLIParsing {
    static let statusJSON = """
    {"root": "/r/tmp/kokoro", "hubCache": "/r/tmp/kokoro/hf-home/hub", "manifest": "/r/tmp/kokoro/voice-models.json", "python": "/r/tmp/kokoro/venv/bin/python", "venv": true, "diskFree": 142823292928, "items": [{"key": "irodori", "kind": "model", "title": "Japanese voices (Irodori-TTS)", "role": "Japanese replies.", "repo": "mlx-community/Irodori-TTS-v4.1-Small-MF-8bit", "revision": "76e6b18f9889e4cf50d90f7df91d9b6f56e23c3f", "pinned": true, "state": "installed", "reason": null, "bytesDone": 1466863177, "bytesTotal": 1466863177, "sizeKnown": true, "installedRevisions": ["76e6b18f9889e4cf50d90f7df91d9b6f56e23c3f"], "path": "/r/x", "check": {"at": "2026-12-05T01:52:57Z", "loaded": true, "ok": true, "reason": null, "revision": "76e6b18f9889e4cf50d90f7df91d9b6f56e23c3f", "seconds": 3.2}}, {"key": "qwen-clone", "kind": "model", "title": "English voices (Qwen3-TTS)", "role": "Replies.", "repo": "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit", "revision": "0d6bb6fe33f92d47a507e23b9148940e8366ab5b", "pinned": true, "state": "partial", "reason": "A download didn't finish (1 file).", "bytesDone": 28200000, "bytesTotal": 1711326079, "sizeKnown": true, "installedRevisions": [], "path": "/r/y", "check": null}, {"key": "qwen-asr", "kind": "model", "title": "Speech recognition (Qwen3-ASR)", "role": "Turns what you say into text.", "repo": "mlx-community/Qwen3-ASR-0.6B-8bit", "revision": "89e96d92ba34aca20b3e29fb10cc284097d1219f", "pinned": true, "state": "missing", "reason": "Not downloaded.", "bytesDone": 0, "bytesTotal": 1010771234, "sizeKnown": true, "installedRevisions": [], "path": "/r/z", "check": null}], "references": {"path": "/r/tmp/voices", "exact": true, "present": 4, "expected": 5, "missing": ["yuri"], "items": []}}
    """

    @Test func readsStatusAmongOtherOutput() throws {
        let output = "Warning: something on stderr\n" + Self.statusJSON + "\n"
        let status = try #require(VoiceStatus.parse(output))
        #expect(status.root == "/r/tmp/kokoro")
        #expect(status.diskFree == 142_823_292_928)
        #expect(status.items.map(\.key) == ["irodori", "qwen-clone", "qwen-asr"])
        #expect(status.items[0].check?.loaded == true)
        #expect(status.items[2].state == "missing")
        #expect(status.references.missing == ["yuri"])
        #expect(VoiceStatus.parse("not json") == nil)
    }

    @Test func readsDownloadLines() {
        let line = #"{"event": "progress", "model": "irodori", "repo": "mlx-community/Irodori-TTS-v4.1-Small-MF-8bit", "phase": "downloading", "bytesDone": 327115152, "bytesTotal": 1466863177}"#
        guard case .progress(let p) = VoiceCLIEvent.parse(line) else { Issue.record("not progress"); return }
        #expect(p.key == "irodori" && p.done == 327_115_152 && p.total == 1_466_863_177 && p.isActive)
        #expect(abs(p.fraction - 0.223) < 0.001)

        let done = #"{"event": "progress", "model": "irodori", "phase": "done", "bytesDone": 1, "bytesTotal": 1, "reason": null}"#
        guard case .progress(let d) = VoiceCLIEvent.parse(done) else { Issue.record("not progress"); return }
        #expect(!d.isActive)

        let result = #"{"event": "result", "root": "/r", "ok": false, "items": [{"key": "irodori", "repo": "x", "revision": "a", "ok": false, "state": "partial", "reason": "model.safetensors is 100 MB but should be 327 MB.", "note": null, "sizeKnown": true, "bytesDone": 1, "bytesTotal": 2, "problems": [], "load": {"ok": true, "seconds": 3.7, "loadSeconds": 0.3, "detail": "made 1.2 s of audio"}}]}"#
        guard case .result(let ok, let items) = VoiceCLIEvent.parse(result) else { Issue.record("not result"); return }
        #expect(!ok)
        #expect(items.first?.reason?.contains("327 MB") == true)
        #expect(items.first?.load?.seconds == 3.7)

        #expect(VoiceCLIEvent.parse("Fetching 56 files: 2%") == nil)
        #expect(VoiceCLIEvent.parse(#"{"event": "other"}"#) == nil)
    }
}

@Suite struct VoiceRowStates {
    func item(_ state: String, check: VoiceItem.Check? = nil, reason: String? = nil) -> VoiceItem {
        VoiceItem(key: "k", kind: "model", title: "T", role: "R", repo: "r", state: state, reason: reason,
                  bytesDone: 10, bytesTotal: 100, check: check)
    }

    @Test func mapsDiskStateToWhatTheRowSays() {
        #expect(VoiceRowState.of(item("installed", check: .init(ok: true)), progress: nil, checking: false, lastCheck: nil) == .checked)
        #expect(VoiceRowState.of(item("installed"), progress: nil, checking: false, lastCheck: nil) == .installed)
        #expect(VoiceRowState.of(item("installed", check: .init(ok: false, reason: "Didn't load")), progress: nil, checking: false, lastCheck: nil) == .failed("Didn't load"))
        #expect(VoiceRowState.of(item("partial"), progress: nil, checking: false, lastCheck: nil) == .partial(done: 10, total: 100))
        #expect(VoiceRowState.of(item("missing"), progress: nil, checking: false, lastCheck: nil) == .missing(total: 100))
        #expect(VoiceRowState.of(item("different", reason: "Old"), progress: nil, checking: false, lastCheck: nil) == .different("Old"))
    }

    @Test func liveWorkWins() {
        let p = VoiceCLIEvent.Progress(key: "k", phase: "downloading", done: 5, total: 100)
        #expect(VoiceRowState.of(item("partial"), progress: p, checking: false, lastCheck: nil) == .downloading(done: 5, total: 100, phase: "downloading"))
        let finished = VoiceCLIEvent.Progress(key: "k", phase: "done", done: 100, total: 100)
        #expect(VoiceRowState.of(item("installed"), progress: finished, checking: false, lastCheck: nil) == .installed)
        #expect(VoiceRowState.of(item("installed"), progress: nil, checking: true, lastCheck: nil) == .checking)
        #expect(VoiceRowState.of(item("missing"), progress: nil, checking: true, lastCheck: nil) == .missing(total: 100))
        let failed = VoiceCheckResult(key: "k", ok: false, state: "partial", reason: "Missing config.json.")
        #expect(VoiceRowState.of(item("installed"), progress: nil, checking: false, lastCheck: failed) == .failed("Missing config.json."))
    }

    @Test func actions() {
        #expect(VoiceRowState.partial(done: 1, total: 2).action == "Resume")
        #expect(VoiceRowState.missing(total: 2).action == "Download")
        #expect(VoiceRowState.failed("x").action == "Repair")
        #expect(VoiceRowState.different("x").action == "Repair")
        #expect(VoiceRowState.checked.action == nil)
        #expect(VoiceRowState.checked.isReady && VoiceRowState.installed.isReady)
        #expect(!VoiceRowState.failed("x").isReady)
    }
}

@Suite struct VoiceModelList {
    /// The repo root, from this file's path (apps/macos/Tests/NefarithMacTests/…).
    static let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    @Test func fallbackMatchesTheCLIList() throws {
        let source = try String(contentsOf: Self.repo.appending(path: "services/voice/models.py"), encoding: .utf8)
        for model in VoiceModel.allCases {
            #expect(source.contains("key=\"\(model.rawValue)\""), "models.py has no \(model.rawValue)")
        }
        let lock = try JSONSerialization.jsonObject(with: Data(contentsOf: Self.repo.appending(path: "services/voice/models.lock.json"))) as? [String: Any]
        let models = try #require(lock?["models"] as? [String: [String: Any]])
        let sizes = models.values.map { entry in
            ((entry["files"] as? [String: [String: Any]]) ?? [:]).values.reduce(Int64(0)) { $0 + (($1["size"] as? NSNumber)?.int64Value ?? 0) }
        }
        for model in VoiceModel.allCases {
            #expect(sizes.contains(model.approxBytes), "\(model.rawValue)'s size isn't in models.lock.json")
        }
    }

    @Test func fallbackListsTheOneSetOfModels() {
        let fallback = VoiceStatus.fallback(repo: URL(fileURLWithPath: "/r"))
        #expect(fallback.items.map(\.key) == ["qwen-design", "qwen-clone", "irodori", "qwen-asr", "speaker"])
        #expect(fallback.items.allSatisfy { $0.isModel && $0.state == "missing" })
        #expect(fallback.root == "/r/tmp/kokoro")
    }
}
