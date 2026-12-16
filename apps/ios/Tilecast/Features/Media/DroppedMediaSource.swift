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
        try await load.value().move(into: directory, staging: staging)
    }

    /// Removes the copy of a drop nobody took.
    func discard() {
        let load = load
        Task {
            if let picked = try? await load.value() { MediaStaging().removeInbox(picked.url.deletingLastPathComponent()) }
        }
    }
}

/// The result of one item provider load, awaited later.
nonisolated private final class PendingTransfer: @unchecked Sendable {
    private let lock = NSLock()
    private var result: Result<PickedMedia, any Error>?
    private var waiting: [CheckedContinuation<PickedMedia, any Error>] = []

    func finish(_ result: Result<PickedMedia, any Error>) {
        let waiting = lock.withLock {
            self.result = result
            defer { self.waiting = [] }
            return self.waiting
        }
        waiting.forEach { $0.resume(with: result) }
    }

    func value() async throws -> PickedMedia {
        try await withCheckedThrowingContinuation { continuation in
            let result = lock.withLock {
                if self.result == nil { waiting.append(continuation) }
                return self.result
            }
            if let result { continuation.resume(with: result) }
        }
    }
}
