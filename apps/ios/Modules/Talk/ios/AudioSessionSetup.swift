import AVFoundation

/// One audio session for talking: record and play together, out of the speaker (or
/// headphones and AirPods), and keep going when the screen locks mid-reply.
/// (The app targets iOS 18; NitroUI's app package declares iOS 16, hence the checks.)
enum AudioSessionSetup {
    enum Permission { case granted, denied, undetermined }

    /// `recording: false` is playback only (a typed message read out loud, or the test feed),
    /// which never needs the microphone.
    static func activate(recording: Bool = true) throws {
        let session = AVAudioSession.sharedInstance()
        if recording {
            try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP])
        } else if session.category != .playAndRecord {
            try session.setCategory(.playback, mode: .spokenAudio)
        }
        try session.setActive(true)
    }

    static func deactivate() {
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
