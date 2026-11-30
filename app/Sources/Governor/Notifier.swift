import Foundation
import UserNotifications
import GovernorCore

/// Posts long-wait and critical-pressure notifications decided by NotificationPolicy.
@MainActor
final class Notifier {
    private let store: Store
    private static let lastCriticalKey = "notify.lastCritical"
    private var policy = NotificationPolicy(
        lastCritical: UserDefaults.standard.object(forKey: Notifier.lastCriticalKey) as? Date)
    private var task: Task<Void, Never>?

    init(store: Store) { self.store = store }

    func start() {
        // Notifications need a bundled app (not `swift run`).
        guard Bundle.main.bundleIdentifier != nil, task == nil else { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        task = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                self?.tick()
            }
        }
    }

    private func tick() {
        let due = policy.evaluate(now: .now, state: store.state, snapshot: store.snapshot, queue: store.queue,
                                  prefs: NotificationPrefs.load(.standard))
        if let at = policy.lastCriticalAt { UserDefaults.standard.set(at, forKey: Notifier.lastCriticalKey) }
        for n in due {
            let content = UNMutableNotificationContent()
            content.title = n.title
            content.body = n.body
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: n.id, content: content, trigger: nil))
        }
    }
}
