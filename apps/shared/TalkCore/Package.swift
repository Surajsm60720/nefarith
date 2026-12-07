// swift-tools-version: 6.2
import PackageDescription

/// The voice core both apps share: the WAV the hub wants, end-of-speech detection, the SSE
/// reader, and the mic and reply-playback ends. No UI, no hub URLs.
let package = Package(
    name: "TalkCore",
    platforms: [.macOS(.v26), .iOS(.v16)],
    products: [.library(name: "TalkCore", targets: ["TalkCore"])],
    targets: [
        .target(name: "TalkCore", swiftSettings: [.swiftLanguageMode(.v6)]),
        .testTarget(name: "TalkCoreTests", dependencies: ["TalkCore"]),
    ]
)
