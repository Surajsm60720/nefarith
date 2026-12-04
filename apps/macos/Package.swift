// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "NefarithMac",
    platforms: [.macOS(.v26)],
    products: [
        .executable(name: "Nefarith", targets: ["NefarithMac"]),
    ],
    targets: [
        .executableTarget(
            name: "NefarithMac",
            path: "Sources/NefarithMac",
            exclude: ["Design/Pieces/LICENSE-SwiftPieces.txt"],
            swiftSettings: [.swiftLanguageMode(.v6)],
            linkerSettings: [
                .linkedFramework("Carbon"),
                .linkedFramework("WebKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("ServiceManagement"),
                .linkedFramework("UserNotifications"),
            ]
        ),
        .testTarget(
            name: "NefarithMacTests",
            dependencies: ["NefarithMac"],
            path: "Tests/NefarithMacTests"
        ),
    ]
)
