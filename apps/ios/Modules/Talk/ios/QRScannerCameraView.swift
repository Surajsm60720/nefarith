import AVFoundation
import UIKit

/// A camera preview that reads QR codes with AVFoundation's metadata output. The session runs
/// only while `active` and in a window, on its own queue (starting a session blocks).
final class QRScannerCameraView: UIView, AVCaptureMetadataOutputObjectsDelegate {
    var onScan: ((String) -> Void)?
    var onStatus: ((String, String) -> Void)?

    var active = true {
        didSet { if active != oldValue { update() } }
    }

    private let sessionQueue = DispatchQueue(label: "nefarith.qr-scanner")
    private var session: AVCaptureSession?
    private var configured = false
    private var lastValue: String?
    private var lastSeen = Date.distantPast
    private let feedback = UINotificationFeedbackGenerator()

    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    private var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .black
        previewLayer.videoGravity = .resizeAspectFill
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        update()
    }

    private func update() {
        if active && window != nil {
            start()
        } else {
            stop()
        }
    }

    private func start() {
        guard AVCaptureDevice.default(for: .video) != nil else {
            return report("unavailable", "no camera")
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            break
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted { self?.update() } else { self?.report("denied", "not allowed") }
                }
            }
            return
        default:
            return report("denied", "camera turned off in Settings")
        }
        report("starting", "")
        feedback.prepare()
        if !configured {
            configured = true
            let session = AVCaptureSession()
            self.session = session
            previewLayer.session = session
            sessionQueue.async { [weak self] in self?.configure(session) }
        }
        sessionQueue.async { [weak self] in
            guard let session = self?.session, !session.isRunning, !session.inputs.isEmpty else { return }
            session.startRunning()
            DispatchQueue.main.async { self?.report("running", "") }
        }
    }

    private func stop() {
        sessionQueue.async { [weak self] in
            guard let session = self?.session, session.isRunning else { return }
            session.stopRunning()
        }
    }

    private func configure(_ session: AVCaptureSession) {
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        guard
            let device = AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device),
            session.canAddInput(input)
        else {
            DispatchQueue.main.async { [weak self] in self?.report("error", "camera input failed") }
            return
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else {
            DispatchQueue.main.async { [weak self] in self?.report("error", "metadata output failed") }
            return
        }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = output.availableMetadataObjectTypes.contains(.qr) ? [.qr] : []
        if device.isFocusModeSupported(.continuousAutoFocus), (try? device.lockForConfiguration()) != nil {
            device.focusMode = .continuousAutoFocus
            if device.isAutoFocusRangeRestrictionSupported { device.autoFocusRangeRestriction = .near }
            device.unlockForConfiguration()
        }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard active else { return }
        for case let code as AVMetadataMachineReadableCodeObject in metadataObjects where code.type == .qr {
            guard let value = code.stringValue, !value.isEmpty else { continue }
            let now = Date()
            // The same code stays in view for many frames: report it once until it has been away a while.
            defer { lastSeen = now }
            if value == lastValue, now.timeIntervalSince(lastSeen) < 2 { continue }
            lastValue = value
            feedback.notificationOccurred(.success)
            onScan?(value)
        }
    }

    private func report(_ status: String, _ detail: String) {
        onStatus?(status, detail)
    }

    deinit {
        let session = session
        sessionQueue.async { if session?.isRunning == true { session?.stopRunning() } }
    }
}
