import BackgroundTasks
import TilecastCore
import UIKit

/// Media uploads as `BGContinuedProcessingTask`s, so an upload the person
/// started keeps going for a while after they leave Tilecast. The system
/// shows its progress, and it can end the time whenever conditions change
/// or the person stops it. The upload then pauses with its checkpoint, and
/// the progress sheet offers to resume it.
///
/// The work runs in this app's process with the app's one native
/// credential session, so no second process ever rotates the refresh token.
@MainActor
final class ContinuedUploadTasks: ContinuedProcessing {
    /// `BGTaskSchedulerPermittedIdentifiers` in Info.plist names this
    /// prefix followed by `.*`.
    private static var prefix: String? {
        Bundle.main.bundleIdentifier.map { "\($0).media-upload" }
    }

    func begin(fileCount: Int, onExpire: @escaping @MainActor () -> Void) -> (any ContinuedProcessingTask)? {
        // Only a person in the app can start continued processing.
        guard let prefix = Self.prefix, UIApplication.shared.applicationState == .active else { return nil }
        let identifier = "\(prefix).\(UUID().uuidString)"
        let handle = ContinuedUploadTask(onExpire: onExpire)
        let registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            MainActor.assumeIsolated {
                guard let task = task as? BGContinuedProcessingTask else {
                    task.setTaskCompleted(success: false)
                    return
                }
                handle.attach(task)
            }
        }
        guard registered else { return nil }
        let request = BGContinuedProcessingTaskRequest(
            identifier: identifier,
            title: String(localized: "Uploading Media"),
            subtitle: String(localized: "Preparing…")
        )
        // Running later would be no help: the upload has already started.
        request.strategy = .fail
        do {
            try BGTaskScheduler.shared.submit(request)
        } catch {
            return nil
        }
        return handle
    }
}

/// One submitted task. The system may start it a moment after submission;
/// progress and the end are applied whenever it arrives.
@MainActor
private final class ContinuedUploadTask: ContinuedProcessingTask {
    private var task: BGContinuedProcessingTask?
    private var progress: (bytes: Int64, total: Int64, files: Int, totalFiles: Int)?
    private var shownFiles: (Int, Int)?
    private var outcome: Bool?
    private let onExpire: @MainActor () -> Void

    init(onExpire: @escaping @MainActor () -> Void) {
        self.onExpire = onExpire
    }

    func attach(_ task: BGContinuedProcessingTask) {
        if let outcome {
            task.setTaskCompleted(success: outcome)
            return
        }
        self.task = task
        task.expirationHandler = { [weak self] in
            Task { @MainActor in self?.expire() }
        }
        apply()
    }

    func report(completedBytes: Int64, totalBytes: Int64, completedFiles: Int, totalFiles: Int) {
        progress = (completedBytes, totalBytes, completedFiles, totalFiles)
        apply()
    }

    func end(success: Bool) {
        guard outcome == nil else { return }
        outcome = success
        task?.setTaskCompleted(success: success)
        task = nil
    }

    private func apply() {
        guard let task, let progress else { return }
        let total = max(1, progress.total)
        task.progress.totalUnitCount = total
        task.progress.completedUnitCount = min(max(0, progress.bytes), total)
        if shownFiles.map({ $0 != (progress.files, progress.totalFiles) }) ?? true {
            shownFiles = (progress.files, progress.totalFiles)
            task.updateTitle(task.title, subtitle: String(localized: "\(progress.files) of \(progress.totalFiles) uploaded"))
        }
    }

    private func expire() {
        guard outcome == nil else { return }
        outcome = false
        // The upload stops, keeping its checkpoint; the person can resume it.
        onExpire()
        task?.setTaskCompleted(success: false)
        task = nil
    }
}
