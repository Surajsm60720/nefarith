import Foundation
import Security

/// The paired hub, kept in the Keychain so the Action button can reach it with the app
/// closed. Readable after the first unlock, never synced to iCloud or other devices.
struct StoredHub: Codable, Equatable {
    var id: String
    var name: String
    var urls: [String]
    var token: String
    var deviceId: String
}

enum HubStore {
    private static let service = "com.nefarith.ios.hub"
    private static let account = "current"
    private static let defaults = UserDefaults.standard

    static func load() -> StoredHub? {
        #if targetEnvironment(simulator)
        // The NitroUI CLI builds for the simulator unsigned, and the Keychain refuses unsigned
        // apps (-34018). Simulator builds keep the hub in a file in the app's own container.
        if let saved = (try? Data(contentsOf: simulatorFile)).flatMap({ try? JSONDecoder().decode(StoredHub.self, from: $0) }) { return saved }
        // `-NefDevHub http://127.0.0.1:8787`: the simulator talks to this Mac's hub as "this machine",
        // which needs no token, so screens can be tested without pairing.
        if let url = defaults.string(forKey: "NefDevHub") {
            return StoredHub(id: "dev", name: "This Mac", urls: [url], token: "dev", deviceId: "dev")
        }
        return nil
        #else
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(StoredHub.self, from: data)
        #endif
    }

    #if targetEnvironment(simulator)
    private static var simulatorFile: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("hub.json")
    }
    #endif

    static func save(_ hub: StoredHub?) {
        // A chat id belongs to one hub; the Action button must not reuse it after re-pairing.
        if hub?.id != load()?.id { threadId = nil }
        #if targetEnvironment(simulator)
        if let hub, let data = try? JSONEncoder().encode(hub) {
            try? FileManager.default.createDirectory(at: simulatorFile.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: simulatorFile, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } else {
            try? FileManager.default.removeItem(at: simulatorFile)
            defaults.removeObject(forKey: "nef.preferredUrl")
        }
        return
        #else
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(base as CFDictionary)
        guard let hub, let data = try? JSONEncoder().encode(hub) else {
            defaults.removeObject(forKey: "nef.preferredUrl")
            return
        }
        var add = base
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(add as CFDictionary, nil)
        if status != errSecSuccess { NSLog("[nef] keychain save failed: %d", status) }
        #endif
    }

    /// The address that answered last.
    static var preferredUrl: String? {
        get { defaults.string(forKey: "nef.preferredUrl") }
        set { defaults.set(newValue, forKey: "nef.preferredUrl") }
    }

    /// The chat voice turns go to.
    static var threadId: String? {
        get { defaults.string(forKey: "nef.threadId") }
        set { defaults.set(newValue, forKey: "nef.threadId") }
    }
}
