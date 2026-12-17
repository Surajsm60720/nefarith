import Foundation
import Security

/// API keys live in the login keychain, never in UserDefaults, logs or the web view.
/// The hub gets them as environment variables when this app starts it. Under `RenderSandbox`
/// (debug screenshots) it answers as if empty and changes nothing. Connector tokens
/// use their own service (`ConnectorTokens.service`) and reach the hub over a write-only route.
enum Keychain {
    static let keysService = "com.nefarith.mac.keys"

    static func read(_ account: String, service: String = keysService) -> String? {
        guard !RenderSandbox.isOn else { return nil }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        let value = String(decoding: data, as: UTF8.self)
        return value.isEmpty ? nil : value
    }

    /// Whether an item is there, without reading its value (attributes only, no data).
    static func exists(_ account: String, service: String = keysService) -> Bool {
        guard !RenderSandbox.isOn else { return false }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        return SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess
    }

    /// Every account name kept under `service` (attributes only, never the values).
    static func accounts(service: String) -> [String] {
        guard !RenderSandbox.isOn else { return [] }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var items: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &items) == errSecSuccess, let list = items as? [[String: Any]] else { return [] }
        return list.compactMap { $0[kSecAttrAccount as String] as? String }
    }

    @discardableResult
    static func write(_ value: String, for account: String, service: String = keysService) -> Bool {
        guard !RenderSandbox.isOn else { return false }
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return delete(account, service: service) }
        let base: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let data = Data(trimmed.utf8)
        let update = SecItemUpdate(base as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if update == errSecSuccess { return true }
        var add = base
        add[kSecValueData as String] = data
        add[kSecAttrLabel as String] = "Nefarith: \(account)"
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        return SecItemAdd(add as CFDictionary, nil) == errSecSuccess
    }

    @discardableResult
    static func delete(_ account: String, service: String = keysService) -> Bool {
        guard !RenderSandbox.isOn else { return false }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }

    /// "sk-ant-…9f2a": enough to recognise a key without showing it.
    static func masked(_ value: String) -> String {
        guard value.count > 8 else { return String(repeating: "•", count: value.count) }
        return "\(value.prefix(6))…\(value.suffix(4))"
    }
}
