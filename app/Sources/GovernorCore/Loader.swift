import Foundation
import Observation

/// Loads one screen's data, optionally polling while the screen is visible (attach `run()` with `.task`).
@MainActor
@Observable
public final class Loader<T: Sendable> {
    public private(set) var value: T?
    public private(set) var error: String?
    public private(set) var isLoading = false

    private let every: Duration?
    private let fetch: @Sendable () async throws -> T

    public init(every: Duration?, fetch: @escaping @Sendable () async throws -> T) {
        self.every = every
        self.fetch = fetch
    }

    /// Success replaces the value and clears the error; failure keeps the last value and sets the error.
    public func reload() async {
        isLoading = true
        defer { isLoading = false }
        do {
            value = try await fetch()
            error = nil
        } catch {
            self.error = errorMessage(error)
        }
    }

    /// Reload now, then every `every` until the surrounding task is cancelled.
    public func run() async {
        await reload()
        guard let every else { return }
        while !Task.isCancelled {
            try? await Task.sleep(for: every)
            if Task.isCancelled { break }
            await reload()
        }
    }

    /// Run an action; its error (if any) is shown, and the data is reloaded either way.
    public func perform(_ action: @escaping @Sendable () async throws -> Void) async {
        var failure: String?
        do { try await action() } catch { failure = errorMessage(error) }
        await reload()
        if let failure { error = failure }
    }
}
