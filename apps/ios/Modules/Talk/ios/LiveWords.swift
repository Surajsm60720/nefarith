import AVFoundation
import Foundation
import Speech

/// Your words as you say them: Apple's on-device speech recogniser fed the same 16 kHz samples
/// the engine records for the hub, so no second mic or audio session opens. A preview only; the
/// hub's `heard` transcript is the real one. It runs only between `start` and `stop` (the
/// listening phase), never leaves the phone (no server fallback), and stays off when speech
/// recognition is refused, restricted or not on the device for the language.
@MainActor
final class LiveWords {
    /// (text, final). Final comes once, when listening ends, with the last text.
    var onWords: ((String, Bool) -> Void)?

    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    /// The recogniser of the last language used, kept: making one loads its model.
    private var recognizer: SFSpeechRecognizer?
    private var last = ""
    /// Bumped by every start and stop: late results from an earlier listen are dropped.
    private var serial = 0
    private static let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
    /// `-NefLiveWordsServer YES` (simulator checks only, whose on-device models often fail to
    /// load): use Apple's server instead.
    private static let allowServer = UserDefaults.standard.bool(forKey: "NefLiveWordsServer")

    // MARK: Language

    nonisolated private static let languageKey = "nef.liveWordsLanguage"
    nonisolated private static let lastJapaneseKey = "nef.lastHeardJapanese"

    /// The reply-language setting's id: auto, en or jp.
    nonisolated static var language: String {
        get { UserDefaults.standard.string(forKey: languageKey) ?? "auto" }
        set { UserDefaults.standard.set(newValue, forKey: languageKey) }
    }

    /// The hub heard you (its `heard` event, with the language it detected when it knows):
    /// `auto` listens next time in the language you spoke.
    nonisolated static func heard(_ text: String, lang: String?) {
        let japanese: Bool
        switch lang {
        case "ja"?: japanese = true
        case "en"?: japanese = false
        default:
            guard !text.isEmpty else { return }
            japanese = containsJapanese(text)
        }
        UserDefaults.standard.set(japanese, forKey: lastJapaneseKey)
    }

    nonisolated static func containsJapanese(_ text: String) -> Bool {
        text.unicodeScalars.contains { scalar in
            switch scalar.value {
            case 0x3040...0x30FF, 0x4E00...0x9FFF, 0xFF66...0xFF9F: true
            default: false
            }
        }
    }

    nonisolated static var locale: Locale {
        switch language {
        case "jp": return Locale(identifier: "ja-JP")
        case "en": return Locale(identifier: "en-US")
        default:
            let defaults = UserDefaults.standard
            let japanese = defaults.object(forKey: lastJapaneseKey) != nil
                ? defaults.bool(forKey: lastJapaneseKey)
                : Locale.preferredLanguages.first?.hasPrefix("ja") == true
            return Locale(identifier: japanese ? "ja-JP" : "en-US")
        }
    }

    // MARK: Listening

    func start() {
        stop(final: false)
        serial += 1
        let token = serial
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            begin()
        case .notDetermined:
            // Asked once, the first time you talk; this listen catches up if it's still going.
            SFSpeechRecognizer.requestAuthorization { status in
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        guard status == .authorized, token == self.serial, self.onWords != nil else { return }
                        self.begin()
                    }
                }
            }
        default:
            break
        }
    }

    private func begin() {
        let locale = Self.locale
        let made = recognizer?.locale.identifier == locale.identifier ? recognizer : SFSpeechRecognizer(locale: locale)
        guard let made, made.isAvailable else { return }
        let onDevice = made.supportsOnDeviceRecognition && !Self.allowServer
        guard onDevice || Self.allowServer else {
            TalkDiagnostics.log("live words: no on-device model for \(locale.identifier)")
            return
        }
        recognizer = made
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = onDevice
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        if #available(iOS 16, *) { request.addsPunctuation = true }
        self.request = request
        last = ""
        let token = serial
        task = made.recognitionTask(with: request) { [weak self] result, error in
            if let error = error as NSError?, error.code != 216, error.code != 301 {
                // 216/301: cancelled by `stop`. Anything else: say why, never what was said.
                TalkDiagnostics.log("live words stopped: \(error.domain) \(error.code)")
            }
            guard let text = result?.bestTranscription.formattedString else { return }
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self, token == self.serial, self.request != nil, text != self.last else { return }
                    self.last = text
                    self.onWords?(text, false)
                }
            }
        }
        TalkDiagnostics.log("live words on (\(locale.identifier), \(onDevice ? "on device" : "server"))")
    }

    /// The engine's 16 kHz mono samples, as they're recorded.
    func append(_ samples: [Float]) {
        guard let request, !samples.isEmpty,
              let buffer = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: AVAudioFrameCount(samples.count)),
              let channel = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { channel.update(from: $0.baseAddress!, count: samples.count) }
        request.append(buffer)
    }

    /// Listening ended: the recogniser stops now (no waiting for its final pass) and the last
    /// text is sent once as final, when there was any.
    func stop(final: Bool = true) {
        serial += 1
        guard request != nil || task != nil else { return }
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        if final, !last.isEmpty { onWords?(last, true) }
        last = ""
    }
}
