import AppKit
import AVFoundation
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

/// One picture when the owner asks a companion "what's on my screen?" or "how do I look?"
/// (apps/hub/capture.ts decides; CaptureBridge.swift holds the rules). Answers the hub's `capture`
/// requests on `/api/mac/replies` and keeps nothing: no file, no log, no copy in memory after the
/// reply is sent.
///
/// - Screen: one ScreenCaptureKit frame of the display with the frontmost window, with every
///   Nefarith window left out, scaled to 1568 px on its longest side.
/// - Camera: one still from the default camera; the session starts for it and is torn down at once.
///
/// Both need the owner's look switch on in Settings › Permissions. macOS's own permission prompt
/// appears the first time (Screen Recording, or Camera): until the owner allows it, the reply is
/// `needs_access` and she says so.
@MainActor
final class MacCapture {
    private let model: AppModel
    private var captionTask: Task<Void, Never>?
    /// One picture at a time.
    private var busy = false

    init(model: AppModel) { self.model = model }

    /// Answers one request and posts the reply. Never throws: a failure is the reply.
    func handle(_ request: CaptureRequest) async {
        let prefs = model.prefs
        let capability: Capability = request.kind == .screen ? .screenRecording : .camera
        let reply: [String: Any]
        if !CaptureRules.allowed(request.kind, lookScreen: prefs.lookScreen, lookCamera: prefs.lookCamera, capabilityOn: prefs.isEnabled(capability)) {
            reply = CaptureReply.off(request.id, request.kind)
        } else if busy || !CaptureRules.recentTurn(sentAt: model.turnSentAt, now: Date()) {
            // The hub's word alone isn't enough: the owner must have just asked on this Mac.
            NativeTalk.log("capture \(request.kind.rawValue) refused: \(busy ? "one already running" : "no message sent from this Mac just now")")
            reply = CaptureReply.notNow(request.id)
        } else if !Self.hasAccess(request.kind) {
            // macOS shows its own prompt the first time; the owner answers it. She says to ask again.
            Self.askAccess(request.kind)
            reply = CaptureReply.needsAccess(request.id, request.kind)
        } else {
            busy = true
            model.looking = request.kind
            captionTask?.cancel()
            do {
                let picture = request.kind == .screen
                    ? try await Self.screen(maxEdge: request.maxEdge, ownPID: ProcessInfo.processInfo.processIdentifier)
                    : try await Self.within(CaptureRules.cameraSeconds) { try await Self.camera(maxEdge: request.maxEdge) }
                reply = CaptureReply.image(request.id, jpeg: picture.jpeg, width: picture.width, height: picture.height)
            } catch {
                NativeTalk.log("capture \(request.kind.rawValue) failed: \((error as NSError).code)")
                reply = CaptureReply.failed(request.id, "The Mac couldn't take the picture just now.")
            }
            busy = false
            // Taken: the pill stays a moment while her answer comes. Not taken: it goes now.
            if reply["ok"] as? Bool == true { keepCaption(request.kind) } else { model.looking = nil }
            model.permissions.refresh()
        }
        guard let body = try? JSONSerialization.data(withJSONObject: reply) else { return }
        await MacReplies.post(body)
    }

    /// The pill says she's looking while it happens and for a moment after it's taken, while her answer comes.
    private func keepCaption(_ kind: CaptureKind) {
        captionTask?.cancel()
        captionTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(CaptureRules.captionSeconds))
            guard !Task.isCancelled, let self, self.model.looking == kind else { return }
            self.model.looking = nil
        }
    }

    // MARK: Access

    nonisolated static func hasAccess(_ kind: CaptureKind) -> Bool {
        switch kind {
        case .screen: CGPreflightScreenCaptureAccess()
        case .camera: AVCaptureDevice.authorizationStatus(for: .video) == .authorized
        }
    }

    /// Shows macOS's prompt when it hasn't been answered; once answered, macOS keeps the answer in
    /// System Settings and this shows nothing.
    nonisolated static func askAccess(_ kind: CaptureKind) {
        switch kind {
        case .screen:
            _ = CGRequestScreenCaptureAccess()
        case .camera:
            if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
                AVCaptureDevice.requestAccess(for: .video) { _ in }
            }
        }
    }

    // MARK: Screen

    struct Picture: Sendable {
        var jpeg: Data
        var width: Int
        var height: Int
    }

    struct CaptureFailure: Error {}

    /// One frame of the display showing the frontmost window that isn't Nefarith's, with Nefarith's
    /// own windows left out.
    nonisolated static func screen(maxEdge: Int, ownPID: Int32) async throws -> Picture {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let listed = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [])
            .compactMap(ListedWindow.init(info:))
        let displays = content.displays.map { (id: $0.displayID, frame: CGDisplayBounds($0.displayID)) }
        let chosen = CaptureRules.display(forFrontOf: listed, ownPID: ownPID, displays: displays) ?? CGMainDisplayID()
        guard let display = content.displays.first(where: { $0.displayID == chosen }) ?? content.displays.first else { throw CaptureFailure() }
        let own = content.applications.filter { $0.processID == ownPID }
        let filter = SCContentFilter(display: display, excludingApplications: own, exceptingWindows: [])
        let scale = Double(filter.pointPixelScale)
        let size = CaptureRules.fitted(width: Int(Double(display.width) * scale), height: Int(Double(display.height) * scale), maxEdge: maxEdge)
        let config = SCStreamConfiguration()
        config.width = size.width
        config.height = size.height
        config.showsCursor = false
        config.capturesAudio = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        return try picture(from: image, maxEdge: maxEdge)
    }

    // MARK: Camera

    /// One still from the default camera. The session runs only for this, and is stopped and
    /// emptied before returning, whatever happens.
    nonisolated static func camera(maxEdge: Int) async throws -> Picture {
        guard let device = AVCaptureDevice.default(for: .video) else { throw CaptureFailure() }
        let box = SessionBox()
        defer { box.tearDown() }
        let input = try AVCaptureDeviceInput(device: device)
        let output = AVCapturePhotoOutput()
        box.session.beginConfiguration()
        box.session.sessionPreset = .photo
        guard box.session.canAddInput(input), box.session.canAddOutput(output) else {
            box.session.commitConfiguration()
            throw CaptureFailure()
        }
        box.session.addInput(input)
        box.session.addOutput(output)
        box.session.commitConfiguration()
        await box.start()
        // A moment for exposure and white balance to settle, or the photo comes out dark.
        try await Task.sleep(for: .milliseconds(600))
        // capturePhoto raises (a crash, not an error) without a running session and a live video connection.
        guard box.session.isRunning, let connection = output.connection(with: .video), connection.isActive, connection.isEnabled else {
            throw CaptureFailure()
        }
        let grab = PhotoGrab()
        let cgImage = try await grab.take(from: output, seconds: 3)
        return try picture(from: cgImage, maxEdge: maxEdge)
    }

    /// `work`, or a failure after `seconds`, whichever comes first. The work goes on by itself if it's
    /// late (the camera session still tears itself down when it ends); its result is dropped.
    nonisolated static func within<T: Sendable>(_ seconds: Double, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
        let once = Once<T>()
        return try await withCheckedThrowingContinuation { continuation in
            once.set(continuation)
            Task.detached {
                do { once.finish(.success(try await work())) } catch { once.finish(.failure(error)) }
            }
            DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { once.finish(.failure(CaptureFailure())) }
        }
    }

    /// A continuation resumed exactly once, from whichever side gets there first.
    private final class Once<T: Sendable>: @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<T, Error>?
        private var early: Result<T, Error>?

        func set(_ continuation: CheckedContinuation<T, Error>) {
            let ready: Result<T, Error>? = lock.withLock {
                if let early { return early }
                self.continuation = continuation
                return nil
            }
            if let ready { continuation.resume(with: ready) }
        }

        func finish(_ result: Result<T, Error>) {
            let waiting: CheckedContinuation<T, Error>? = lock.withLock {
                if let current = continuation {
                    continuation = nil
                    early = result
                    return current
                }
                if early == nil { early = result }
                return nil
            }
            waiting?.resume(with: result)
        }
    }

    /// An AVCaptureSession handed between threads: started off the main thread, torn down after.
    private final class SessionBox: @unchecked Sendable {
        let session = AVCaptureSession()

        func start() async {
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                DispatchQueue.global(qos: .userInitiated).async { [self] in
                    session.startRunning()
                    done.resume()
                }
            }
        }

        func tearDown() {
            session.stopRunning()
            session.beginConfiguration()
            for input in session.inputs { session.removeInput(input) }
            for output in session.outputs { session.removeOutput(output) }
            session.commitConfiguration()
        }
    }

    /// Waits for one photo from the output, at most `seconds`: a photo that never comes can't keep
    /// the camera on (the session is torn down as soon as this returns).
    private final class PhotoGrab: NSObject, AVCapturePhotoCaptureDelegate, @unchecked Sendable {
        private let lock = NSLock()
        private var continuation: CheckedContinuation<CGImage, Error>?

        func take(from output: AVCapturePhotoOutput, seconds: Double = 4) async throws -> CGImage {
            try await withCheckedThrowingContinuation { continuation in
                lock.withLock { self.continuation = continuation }
                output.capturePhoto(with: AVCapturePhotoSettings(), delegate: self)
                DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { [self] in finish(.failure(CaptureFailure())) }
            }
        }

        private func finish(_ result: Result<CGImage, Error>) {
            let waiting = lock.withLock {
                let current = continuation
                continuation = nil
                return current
            }
            waiting?.resume(with: result)
        }

        func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: (any Error)?) {
            if error == nil, let image = photo.cgImageRepresentation() {
                finish(.success(image))
            } else {
                finish(.failure(error ?? CaptureFailure()))
            }
        }
    }

    // MARK: JPEG

    /// The picture scaled to fit `maxEdge` and encoded as JPEG under `CaptureRules.maxBytes`.
    nonisolated static func picture(from image: CGImage, maxEdge: Int) throws -> Picture {
        let size = CaptureRules.fitted(width: image.width, height: image.height, maxEdge: maxEdge)
        let scaled = size.width == image.width && size.height == image.height ? image : try resized(image, to: size)
        for quality in CaptureRules.qualities {
            let jpeg = try encode(scaled, quality: quality)
            if jpeg.count <= CaptureRules.maxBytes { return Picture(jpeg: jpeg, width: scaled.width, height: scaled.height) }
        }
        throw CaptureFailure()
    }

    nonisolated static func resized(_ image: CGImage, to size: (width: Int, height: Int)) throws -> CGImage {
        guard let context = CGContext(
            data: nil, width: size.width, height: size.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { throw CaptureFailure() }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: size.width, height: size.height))
        guard let out = context.makeImage() else { throw CaptureFailure() }
        return out
    }

    nonisolated static func encode(_ image: CGImage, quality: Double) throws -> Data {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { throw CaptureFailure() }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw CaptureFailure() }
        return data as Data
    }
}
