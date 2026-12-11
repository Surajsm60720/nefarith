import AVFoundation

/// One audio session for talking: record and play together, out of the speaker (or
/// headphones and AirPods), and keep going when the screen locks mid-reply.
/// (The app targets iOS 18; NitroUI's app package declares iOS 16, hence the checks.)
enum AudioSessionSetup {
    enum Permission { case granted, denied, undetermined }

    /// `recording: false` is playback only (a typed message read out loud, or the test feed),
    /// which never needs the microphone.
    /// Set for a conversation started from the Action button while the app is in the background:
    /// iOS refuses a non-mixable session there ('!int', cannotInterruptOthers), so it mixes.
    nonisolated(unsafe) static var mixable = false

    static func activate(recording: Bool = true) throws {
        let session = AVAudioSession.sharedInstance()
        if recording {
            var options: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP]
            if mixable { options.insert(.mixWithOthers) }
            // AirPods and the like support both HFP and A2DP, and with both allowed iOS routes them
            // as HFP (the call profile: narrow-band, her voice sounds like a phone call) for the
            // whole conversation, mic open or not. Full-bandwidth recording (iOS 26, AirPods with
            // H2) keeps both directions full quality where the headphones support it; HFP stays
            // the fallback. Refused (older route, unusual hardware): set up without it.
            // Kept for every recording session, not only talk-over: any spoken turn opens the mic,
            // so without it every conversation with AirPods is call quality. On the speaker and
            // wired headphones it changes nothing.
            if #available(iOS 26.0, *), !mixable {
                do {
                    try session.setCategory(.playAndRecord, mode: .default, options: options.union(.bluetoothHighQualityRecording))
                    try session.setActive(true)
                    return
                } catch {
                    TalkDiagnostics.log("full-bandwidth Bluetooth refused: \((error as NSError).code)")
                }
            }
            try session.setCategory(.playAndRecord, mode: .default, options: options)
        } else if session.category != .playAndRecord {
            try session.setCategory(.playback, mode: .spokenAudio)
        }
        try session.setActive(true)
    }

    /// The Action button's start in the background: a few quick tries, since the audio server can
    /// refuse the first one while the Live Activity is still coming up.
    static func activateForBackgroundStart() -> Bool {
        mixable = true
        for attempt in 1...4 {
            do {
                try activate(recording: true)
                return true
            } catch {
                TalkDiagnostics.log("background mic start \(attempt) refused: \((error as NSError).code)")
                if attempt < 4 { usleep(120_000) }
            }
        }
        mixable = false
        return false
    }

    static func deactivate() {
        mixable = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    static var permission: Permission {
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

    static func requestPermission() async -> Bool {
        if #available(iOS 17.0, *) { return await AVAudioApplication.requestRecordPermission() }
        return await withCheckedContinuation { done in
            AVAudioSession.sharedInstance().requestRecordPermission { done.resume(returning: $0) }
        }
    }
}
