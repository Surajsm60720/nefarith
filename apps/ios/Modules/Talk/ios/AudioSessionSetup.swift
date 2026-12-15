import AVFoundation
import UIKit

/// One audio session for talking: record and play together, out of the speaker (or
/// headphones and AirPods), and keep going when the screen locks mid-reply.
///
/// Activated once per conversation and then reused (`SessionPlan` in ActionButtonPure.swift):
/// from the background iOS accepts one activation of a mixable session and refused the engine's
/// second one ('!int'), so nothing re-activates a session that already does the job.
@MainActor
enum AudioSessionSetup {
    enum Permission { case granted, denied, undetermined }

    /// The session this app has active, nil when none (or after an interruption took it).
    private(set) static var current: SessionShape?

    /// The app is on screen (non-mixable sessions are allowed).
    static var foreground: Bool { UIApplication.shared.applicationState == .active }

    /// `recording: false` is playback only (a typed message read out loud, or the test feed),
    /// which never needs the microphone and keeps a recording session that's already up.
    /// `idle`: no audio engine of ours is running on the session (a mixable one may be upgraded).
    static func activate(recording: Bool = true, idle: Bool = false) throws {
        // Its category changed under us (WebKit's audio can do that): set it up again.
        if current?.recording == true, AVAudioSession.sharedInstance().category != .playAndRecord { current = nil }
        let step = SessionPlan.next(current: current, wantRecording: recording, foreground: foreground, idle: idle)
        guard case .activate(let shape) = step else { return }
        do {
            try apply(shape)
        } catch {
            // An upgrade to the full session failed in front: the mixable one is still up and works.
            if let current, current.recording, shape.recording, !shape.mixable {
                TalkDiagnostics.log("audio session: full session refused (\(BackgroundRefusal.fourCC((error as NSError).code))), staying mixable")
                return
            }
            throw error
        }
        if current?.mixable == true, !shape.mixable { TalkDiagnostics.log("audio session: upgraded to the full session") }
        current = shape
    }

    private static func apply(_ shape: SessionShape) throws {
        let session = AVAudioSession.sharedInstance()
        // A call shown as a banner doesn't cut her off unless it's answered.
        try? session.setPrefersNoInterruptionsFromSystemAlerts(true)
        guard shape.recording else {
            if session.category != .playAndRecord { try session.setCategory(.playback, mode: .spokenAudio) }
            try session.setActive(true)
            return
        }
        var options: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP]
        // From the background: mix (iOS refuses anything else there) and duck what's playing.
        if shape.mixable { options.formUnion([.mixWithOthers, .duckOthers]) }
        // AirPods and the like support both HFP and A2DP, and with both allowed iOS routes them
        // as HFP (the call profile: narrow-band, her voice sounds like a phone call) for the
        // whole conversation, mic open or not. Full-bandwidth recording (iOS 26, AirPods with
        // H2) keeps both directions full quality where the headphones support it; HFP stays
        // the fallback. Refused (older route, unusual hardware): set up without it.
        // Kept for every recording session, not only talk-over: any spoken turn opens the mic,
        // so without it every conversation with AirPods is call quality. On the speaker and
        // wired headphones it changes nothing. Not tried from the background, where a refused
        // first try would cost the one activation iOS allows.
        if #available(iOS 26.0, *), !shape.mixable {
            do {
                try session.setCategory(.playAndRecord, mode: .default, options: options.union(.bluetoothHighQualityRecording))
                try session.setActive(true)
                return
            } catch {
                TalkDiagnostics.log("full-bandwidth Bluetooth refused: \((error as NSError).code)")
            }
        }
        try session.setCategory(.playAndRecord, mode: .default, options: options)
        try session.setActive(true)
    }

    /// The Action button's start from the background: the Live Activity is already up; this is
    /// the conversation's one activation, mixable. Two quick tries, since the audio server can
    /// refuse the first while the activity is still coming up. Nil when it started, else the
    /// last error code.
    static func activateForBackgroundStart() -> Int? {
        var code = 0
        for attempt in 1...2 {
            do {
                try activate(recording: true, idle: true)
                let session = AVAudioSession.sharedInstance()
                let route = session.currentRoute.outputs.map(\.portType.rawValue).joined(separator: ",")
                TalkDiagnostics.log("background mic on (try \(attempt), \(current?.mixable == true ? "mixable" : "full"), out=\(route), otherAudio=\(session.isOtherAudioPlaying))")
                return nil
            } catch {
                code = (error as NSError).code
                TalkDiagnostics.log("background mic start \(attempt) refused: \(BackgroundRefusal.fourCC(code)) \(code)")
                if attempt < 2 { usleep(150_000) }
            }
        }
        return code
    }

    static func deactivate() {
        current = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    /// An interruption (a call, Siri, an alarm) or a media services reset took the session.
    static func lost() {
        current = nil
    }

    nonisolated static var permission: Permission {
        if #available(iOS 17.0, *) {
            switch AVAudioApplication.shared.recordPermission {
            case .granted: return .granted
            case .denied: return .denied
            default: return .undetermined
            }
        }
        switch AVAudioSession.sharedInstance().recordPermission {
        case .granted: return .granted
        case .denied: return .denied
        default: return .undetermined
        }
    }

    nonisolated static func requestPermission() async -> Bool {
        if #available(iOS 17.0, *) { return await AVAudioApplication.requestRecordPermission() }
        return await withCheckedContinuation { done in
            AVAudioSession.sharedInstance().requestRecordPermission { done.resume(returning: $0) }
        }
    }
}
