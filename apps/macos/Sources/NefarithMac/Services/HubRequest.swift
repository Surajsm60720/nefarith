import Foundation

/// Every native call to the hub goes out as the Mac app: `x-nef-client: macos`, this launch's
/// secret (LaunchSecrets.swift) and no Origin (URLSession adds none). The hub keeps some routes (connector secrets, settings only this app
/// may change) to the native client, and reads it for where a turn came from.
extension URLRequest {
    nonisolated static let nativeClientHeader = "x-nef-client"
    nonisolated static let nativeClientValue = "macos"

    /// A request to the hub at `path`, marked as the Mac app.
    nonisolated static func hub(_ path: String, timeout: TimeInterval = 5, method: String = "GET", query: [URLQueryItem] = []) -> URLRequest {
        let url = Services.hubURL.appending(path: path)
        var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query), timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue(nativeClientValue, forHTTPHeaderField: nativeClientHeader)
        request.addLocalToken()
        return request
    }

    /// A JSON body.
    nonisolated mutating func json(_ body: [String: Any]) {
        setValue("application/json", forHTTPHeaderField: "Content-Type")
        httpBody = try? JSONSerialization.data(withJSONObject: body)
    }
}

/// Header values the hub reads with `decodeURIComponent`.
enum HeaderText {
    /// The characters `encodeURIComponent` leaves alone.
    nonisolated static let unreserved: CharacterSet = {
        var set = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
        set.insert(charactersIn: "-_.!~*'()")
        return set
    }()

    nonisolated static func encode(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }

    nonisolated static func decode(_ text: String?) -> String? {
        guard let text else { return nil }
        return text.removingPercentEncoding ?? text
    }
}
