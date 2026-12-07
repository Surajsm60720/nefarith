import Foundation

/// Holds a listener's id until the main thread has registered it, so `remove` can find it.
final class IDBox: @unchecked Sendable {
    var id: UUID?
}
