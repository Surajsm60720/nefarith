import Foundation
import LocalAuthentication
import Security

/// Face ID for the hub's lock. The hub only takes a passcode from a phone, so after the owner
/// types theirs once, the phone keeps it in its Keychain behind Face ID (`.biometryCurrentSet`:
/// re-enrolling a face, or adding one, throws it away) and sends it after Face ID succeeds.
/// One per paired hub; never synced (`ThisDeviceOnly`), never readable without Face ID.
enum BiometricPasscode {
    private static let service = "app.nefarith.lock-passcode"

    /// "faceID", "touchID", "opticID", or "none" (no biometrics, or none enrolled).
    static func kind() -> String {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) else { return "none" }
        switch context.biometryType {
        case .faceID: return "faceID"
        case .touchID: return "touchID"
        case .opticID: return "opticID"
        default: return "none"
        }
    }

    /// Keeps `passcode` for this hub behind Face ID. Adding doesn't ask for Face ID; reading does.
    static func save(_ passcode: String, account: String) -> Bool {
        forget(account: account)
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, &error) else {
            TalkDiagnostics.log("face id: no access control")
            return false
        }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: Data(passcode.utf8),
            kSecAttrAccessControl as String: access,
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        if status != errSecSuccess { TalkDiagnostics.log("face id: couldn't keep the passcode (\(status))") }
        return status == errSecSuccess
    }

    /// Whether one is kept for this hub, without asking for Face ID.
    static func has(account: String) -> Bool {
        let context = LAContext()
        context.interactionNotAllowed = true
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecUseAuthenticationContext as String: context,
        ]
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        return status == errSecSuccess || status == errSecInteractionNotAllowed
    }

    /// Asks for Face ID and gives back the passcode; nil when cancelled, failed, or not kept.
    /// The Keychain blocks while Face ID shows, so this runs off the main thread.
    static func read(account: String, reason: String) async -> String? {
        await Task.detached(priority: .userInitiated) { () -> String? in
            let context = LAContext()
            context.localizedReason = reason
            context.localizedFallbackTitle = "Use Passcode"
            let query: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: service,
                kSecAttrAccount as String: account,
                kSecReturnData as String: true,
                kSecMatchLimit as String: kSecMatchLimitOne,
                kSecUseAuthenticationContext as String: context,
            ]
            var item: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &item)
            guard status == errSecSuccess, let data = item as? Data else {
                if status != errSecUserCanceled { TalkDiagnostics.log("face id: no passcode (\(status))") }
                return nil
            }
            return String(decoding: data, as: UTF8.self)
        }.value
    }

    static func forget(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}
