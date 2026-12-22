import Foundation
import TilecastCore

/// An item dropped from another app. Loading starts when the source is
/// made, during the drop, through the same `PickedMedia` transfer the Photos
/// picker uses: the file is copied into a staging inbox at once, so the
/// upload never depends on the other app keeping it.
struct DroppedMediaSource: MediaIntakeSource {
    private let load = PendingTransfer()

    init(provider: NSItemProvider) {
        let load = load
        _ = provider.loadTransferable(type: PickedMedia.self) { load.finish($0) }
    }

    func materialize(into directory: URL, staging: MediaStaging) async throws -> MediaIntakeFile {
        let picked = try await load.value()
        // Ownership has moved from the pending transfer to this method.
        defer { MediaStaging().removeInbox(picked.url.deletingLastPathComponent()) }
        try Task.checkCancellation()
        return try picked.move(into: directory, staging: staging)
    }

    /// Removes an unclaimed copy and arranges cleanup of late arrivals.
    nonisolated func discard() {
        load.discard()
    }
}

/// A single-consumer item provider result. Claiming and discarding are
/// mutually exclusive; late results are removed rather than retained.
nonisolated private final class PendingTransfer: @unchecked Sendable {
    private typealias Waiter = CheckedContinuation<PickedMedia, any Error>

    private let lock = NSLock()
    private var result: Result<PickedMedia, any Error>?
    private var waiting: Waiter?
    private var discarded = false
    private var finished = false

    func finish(_ result: Result<PickedMedia, any Error>) {
        // The closure types are written out: Xcode 26.6 fails to infer them.
        let (discarded, waiter) = lock.withLock { () -> (Bool, Waiter?) in
            finished = true
            let waiter = waiting
            waiting = nil
            if !discarded, waiter == nil { self.result = result }
            return (discarded, waiter)
        }
        if discarded {
            removeCopy(result)
        } else {
            waiter?.resume(with: result)
        }
    }

    func value() async throws -> PickedMedia {
        try await withCheckedThrowingContinuation { continuation in
            let immediate: Result<PickedMedia, any Error>? = lock.withLock {
                if discarded { return .failure(CancellationError()) }
                if let result {
                    self.result = nil
                    return result
                }
                if finished || waiting != nil { return .failure(CocoaError(.fileReadUnknown)) }
                waiting = continuation
                return nil
            }
            if let immediate { continuation.resume(with: immediate) }
        }
    }

    func discard() {
        let (result, waiter) = lock.withLock { () -> (Result<PickedMedia, any Error>?, Waiter?) in
            discarded = true
            let result = self.result
            let waiter = waiting
            self.result = nil
            waiting = nil
            return (result, waiter)
        }
        if let result { removeCopy(result) }
        waiter?.resume(throwing: CancellationError())
    }

    private func removeCopy(_ result: Result<PickedMedia, any Error>) {
        if case .success(let picked) = result {
            MediaStaging().removeInbox(picked.url.deletingLastPathComponent())
        }
    }
}
