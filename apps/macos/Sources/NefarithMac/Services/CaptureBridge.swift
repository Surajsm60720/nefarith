import CoreGraphics
import Foundation

// Screen and camera questions (owner's plan r22): the rules only. The hub decides, from the owner's
// own message, that she should look, and asks on the Mac app's event stream (`mac_request`, family
// `capture`, op `screen` or `camera`; apps/hub/capture.ts). This app takes one picture and answers
// on `POST /api/mac/replies`. Reading the request, the owner's switches, the picture's size, which
// display to take, and the reply bodies live here with no ScreenCaptureKit or AVFoundation, so all
// of it is unit-tested. The capture itself is MacCapture.swift.

enum CaptureKind: String, Sendable, Equatable {
    case screen, camera

    /// What the pill says while she looks.
    var caption: String {
        switch self {
        case .screen: "Looking at your screen"
        case .camera: "Looking at you"
        }
    }
}

/// One request from the hub for a picture.
struct CaptureRequest: Sendable, Equatable {
    var id: String
    var kind: CaptureKind
    /// The longest side the hub wants, in pixels; never more than `CaptureRules.maxEdge`.
    var maxEdge: Int
    /// Why the hub wants it: one look the owner asked for, the first look of camera mode, or camera
    /// mode's frame for a message.
    var purpose: CapturePurpose

    /// `{id, family: "capture", op: "screen" | "camera", params: {maxEdge, purpose}}`; nil for anything else.
    nonisolated init?(json: [String: Any]) {
        guard let id = json["id"] as? String, UUID(uuidString: id) != nil,
              json["family"] as? String == "capture",
              let op = json["op"] as? String, let kind = CaptureKind(rawValue: op) else { return nil }
        let params = json["params"] as? [String: Any]
        let asked = params?["maxEdge"] as? Int ?? CaptureRules.maxEdge
        self.id = id
        self.kind = kind
        self.maxEdge = min(max(asked, 256), CaptureRules.maxEdge)
        self.purpose = (params?["purpose"] as? String).flatMap(CapturePurpose.init(rawValue:)) ?? .ask
    }

    /// Camera mode's pictures come only from its running session: with none here, the hub and this
    /// Mac disagree, and the request is refused (and the hub told camera mode is off).
    nonisolated func needsLiveCamera() -> Bool {
        kind == .camera && purpose != .ask
    }
}

enum CapturePurpose: String, Sendable {
    case ask, keep, frame
}

/// One on-screen window, as `CGWindowListCopyWindowInfo` lists them (front to back).
struct ListedWindow: Sendable, Equatable {
    var pid: Int32
    var layer: Int
    var bounds: CGRect
    var alpha: Double

    /// One entry of `CGWindowListCopyWindowInfo`, or nil when it lacks what's needed.
    nonisolated init?(info: [String: Any]) {
        guard let pid = info[kCGWindowOwnerPID as String] as? Int32 ?? (info[kCGWindowOwnerPID as String] as? Int).map(Int32.init),
              let layer = info[kCGWindowLayer as String] as? Int,
              let raw = info[kCGWindowBounds as String] as? [String: Any],
              let bounds = CGRect(dictionaryRepresentation: raw as CFDictionary) else { return nil }
        self.init(pid: pid, layer: layer, bounds: bounds, alpha: info[kCGWindowAlpha as String] as? Double ?? 1)
    }

    nonisolated init(pid: Int32, layer: Int, bounds: CGRect, alpha: Double = 1) {
        self.pid = pid
        self.layer = layer
        self.bounds = bounds
        self.alpha = alpha
    }
}

enum CaptureRules {
    /// The longest side of the picture the chat model gets (the hub's LOOK_MAX_EDGE).
    nonisolated static let maxEdge = 1568
    /// JPEG quality, tried in turn until the picture is under `maxBytes`.
    nonisolated static let qualities: [Double] = [0.72, 0.55, 0.4]
    /// Well under the hub's limit (about 2.2 MB): a screen at 1568 px is usually 200–500 KB.
    nonisolated static let maxBytes = 1_500_000
    /// How long the pill keeps saying she's looking after the picture is taken (her answer is coming).
    nonisolated static let captionSeconds: Double = 4
    /// A request is honoured only this soon after a message this app or its stage sent: the hub asks
    /// right after reading it (a spoken one is transcribed first).
    nonisolated static let turnWindowSeconds: Double = 15
    /// The whole camera path, start to photo, inside the hub's 7 s wait.
    nonisolated static let cameraSeconds: Double = 5

    /// The owner sent a message from this Mac (native talk, or the stage) recently enough for a
    /// request now to be about it. Nil: nothing sent since launch.
    nonisolated static func recentTurn(sentAt: Date?, now: Date) -> Bool {
        guard let sentAt else { return false }
        let age = now.timeIntervalSince(sentAt)
        return age >= 0 && age <= turnWindowSeconds
    }

    /// Fits width × height inside `maxEdge`, keeping the shape; never larger than it was.
    nonisolated static func fitted(width: Int, height: Int, maxEdge: Int) -> (width: Int, height: Int) {
        guard width > 0, height > 0 else { return (0, 0) }
        let long = max(width, height)
        guard long > maxEdge else { return (width, height) }
        let scale = Double(maxEdge) / Double(long)
        return (max(1, Int((Double(width) * scale).rounded())), max(1, Int((Double(height) * scale).rounded())))
    }

    /// Which display to take: the one showing the frontmost ordinary window that isn't Nefarith's,
    /// else nil (the caller uses the main display). `windows` front to back; `displays` in the same
    /// global coordinates (`CGDisplayBounds`).
    nonisolated static func display(forFrontOf windows: [ListedWindow], ownPID: Int32, displays: [(id: UInt32, frame: CGRect)]) -> UInt32? {
        let front = windows.first { $0.pid != ownPID && $0.layer == 0 && $0.alpha > 0 && $0.bounds.width >= 40 && $0.bounds.height >= 40 }
        guard let front else { return nil }
        let centre = CGPoint(x: front.bounds.midX, y: front.bounds.midY)
        if let holding = displays.first(where: { $0.frame.contains(centre) }) { return holding.id }
        // Mostly off-screen: the display it overlaps most.
        return displays
            .map { (id: $0.id, overlap: $0.frame.intersection(front.bounds)) }
            .filter { !$0.overlap.isNull }
            .max { $0.overlap.width * $0.overlap.height < $1.overlap.width * $1.overlap.height }?.id
    }

    /// The owner's switches on this Mac: the look switch for that kind (Settings › Permissions, off
    /// by default) and the camera's or screen recording's own "Use in Nefarith" switch.
    nonisolated static func allowed(_ kind: CaptureKind, lookScreen: Bool, lookCamera: Bool, capabilityOn: Bool) -> Bool {
        guard capabilityOn else { return false }
        return kind == .screen ? lookScreen : lookCamera
    }
}

/// The reply bodies, in the hub's shape (`{id, ok, data?, status?, error?}`). Never logged.
enum CaptureReply {
    /// The picture, and for a screen what was read from it: `text` (lines in reading order), `colors`
    /// (`[{hex: "#RRGGBB", share}]`, share rounded to 3 places), and the front window's text fields
    /// (`fields`, FormFields.swift), or `fieldsAccess: false` when Accessibility isn't allowed to list
    /// them. Each is left out when there's none.
    nonisolated static func image(_ id: String, jpeg: Data, width: Int, height: Int, text: String? = nil, colors: [ScreenColor] = [], fields: [String: Any]? = nil, fieldsAccess: Bool = true) -> [String: Any] {
        var data: [String: Any] = [
            "mediaType": "image/jpeg",
            "data": jpeg.base64EncodedString(),
            "width": width,
            "height": height,
        ]
        if let text, !text.isEmpty { data["text"] = text }
        if !colors.isEmpty {
            data["colors"] = colors.map { ["hex": $0.hex, "share": ($0.share * 1000).rounded() / 1000] as [String: Any] }
        }
        if let fields { data["fields"] = fields } else if !fieldsAccess { data["fieldsAccess"] = false }
        return ["id": id, "ok": true, "data": data]
    }

    nonisolated static func needsAccess(_ id: String, _ kind: CaptureKind) -> [String: Any] {
        let what = kind == .screen ? "Screen Recording" : "Camera"
        return ["id": id, "ok": false, "status": "needs_access", "error": "\(what) isn't allowed for Nefarith in System Settings › Privacy & Security."]
    }

    nonisolated static func off(_ id: String, _ kind: CaptureKind) -> [String: Any] {
        let what = kind == .screen ? "Looking at your screen" : "Looking through the camera"
        return ["id": id, "ok": false, "status": "off", "error": "\(what) is off in Nefarith's Settings › Permissions."]
    }

    /// Not now: no message was sent from this Mac just before, or a picture is already being taken.
    nonisolated static func notNow(_ id: String) -> [String: Any] {
        failed(id, "The Mac takes a picture only right after you ask on it, one at a time.")
    }

    nonisolated static func failed(_ id: String, _ message: String) -> [String: Any] {
        ["id": id, "ok": false, "status": "failed", "error": String(message.prefix(400))]
    }
}

extension SharedSettings {
    /// The hub's key for each look switch (apps/hub/settings.ts).
    nonisolated static func lookKey(_ kind: CaptureKind) -> String { kind == .screen ? "lookScreen" : "lookCamera" }

    /// What a reconcile does with a look switch: on only while both this Mac and the hub say on.
    /// Any difference ends off (a page turned it off: this Mac follows; the hub was reset to on
    /// somehow: it's sent off). Turning on happens only from this Mac's switch (`setLook`).
    struct LookPlan: Equatable {
        var local: Bool
        /// Sent to the hub, if anything.
        var push: String?
    }

    nonisolated static func lookPlan(hubValue: String?, local: Bool) -> LookPlan {
        // An older hub has no such setting: it never asks for a picture anyway.
        guard let hubValue else { return LookPlan(local: local, push: nil) }
        let hubOn = hubValue == "on"
        if hubOn == local { return LookPlan(local: local, push: nil) }
        return LookPlan(local: false, push: hubOn ? "off" : nil)
    }
}
