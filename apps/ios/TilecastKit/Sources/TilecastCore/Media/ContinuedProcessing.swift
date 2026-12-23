import Foundation

/// Lets an upload the person started keep running after they leave the
/// app. The app implements it with `BGContinuedProcessingTask`; the system
/// shows the progress and can end the time at any moment.
@MainActor
public protocol ContinuedProcessing: AnyObject {
    /// Asks the system to keep the work running in the background. Call
    /// only in the foreground, right after the person starts or resumes the
    /// work. Nil when the system declined: the work then continues only
    /// while the app is open. `onExpire` runs when the system ends the time.
    func begin(fileCount: Int, onExpire: @escaping @MainActor () -> Void) -> (any ContinuedProcessingTask)?
}

@MainActor
public protocol ContinuedProcessingTask: AnyObject {
    /// The progress the system shows. The system ends tasks that look
    /// stalled, so it is reported as bytes reach the server.
    func report(completedBytes: Int64, totalBytes: Int64, completedFiles: Int, totalFiles: Int)
    /// The work ended. Call once.
    func end(success: Bool)
}

/// Set once, when the system ends an upload's time, so the uploader can
/// tell an interruption from a cancellation.
final class InterruptionFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false

    var isSet: Bool { lock.withLock { value } }
    func set() { lock.withLock { value = true } }
}

/// The checkpoint of the intake in progress, written as each step happens.
/// Steps arrive from the uploader off the main actor and are written at
/// once, so a step is on disk before the next request is sent.
final class CheckpointJournal: @unchecked Sendable {
    private let lock = NSLock()
    private var value: UploadCheckpoint
    private var writeFailed = false
    let directory: URL
    private let staging: MediaStaging

    init(_ checkpoint: UploadCheckpoint, directory: URL, staging: MediaStaging) {
        value = checkpoint
        self.directory = directory
        self.staging = staging
        // New intakes persist before sending; restored intakes already have a checkpoint.
    }

    var checkpoint: UploadCheckpoint { lock.withLock { value } }

    var hasWriteFailure: Bool { lock.withLock { writeFailed } }

    func persist() throws(MediaUploadError) {
        lock.lock()
        defer { lock.unlock() }
        try save(value)
    }

    func update(_ index: Int, _ change: (inout UploadCheckpoint.Item) -> Void) throws(MediaUploadError) {
        lock.lock()
        defer { lock.unlock() }
        guard value.items.indices.contains(index) else { throw .unreadable }
        var next = value
        change(&next.items[index])
        try save(next)
    }

    private func save(_ next: UploadCheckpoint) throws(MediaUploadError) {
        do {
            try staging.write(next, in: directory)
            value = next
            writeFailed = false
        } catch {
            writeFailed = true
            throw .insufficientStorage
        }
    }

    func record(_ step: UploadStep, at index: Int) throws(MediaUploadError) {
        try update(index) { item in
            switch step {
            case .session(let id):
                item.sessionID = id
                item.state = .sending
            case .finalizing:
                item.state = .finalizing
            }
        }
    }
}
