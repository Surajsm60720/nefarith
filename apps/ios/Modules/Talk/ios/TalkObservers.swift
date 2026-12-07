import Foundation

/// Native code that follows a conversation without the app's screens: the Live Activity and
/// the Action button's intent. Called on the main thread with the same (name, JSON) events
/// the screens get.
@MainActor
enum TalkObservers {
    private static var observers: [UUID: (String, String) -> Void] = [:]

    @discardableResult
    static func add(_ observer: @escaping (String, String) -> Void) -> UUID {
        let id = UUID()
        observers[id] = observer
        return id
    }

    static func remove(_ id: UUID) {
        observers[id] = nil
    }

    static func post(_ name: String, _ data: String) {
        for observer in observers.values { observer(name, data) }
    }
}
