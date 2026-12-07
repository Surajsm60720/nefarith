import AVFoundation
import Foundation
internal import NitroModules

/// Camera access for the QR scanner (`QRScannerAccess` in src/QRScannerAccess.nitro.ts).
final class HybridQRScannerAccess: HybridQRScannerAccessSpec {
    func cameraPermission() throws -> CameraPermission {
        guard AVCaptureDevice.default(for: .video) != nil else { return .unavailable }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return .granted
        case .notDetermined: return .undetermined
        default: return .denied
        }
    }

    func requestCamera() throws -> any Promise<Bool> {
        .async {
            guard AVCaptureDevice.default(for: .video) != nil else { return false }
            return await AVCaptureDevice.requestAccess(for: .video)
        }
    }
}
